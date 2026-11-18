package httpsec

import (
	"net/http/httptest"
	"testing"
)

func TestOriginAllowed(t *testing.T) {
	req := func(host, origin string) *httptestReq { return &httptestReq{host, origin} }
	cases := []struct {
		r       *httptestReq
		allowed []string
		want    bool
	}{
		{req("localhost:8090", ""), nil, true},                            // non-browser client
		{req("localhost:8090", "http://localhost:8090"), nil, true},       // same host
		{req("evil.example:8090", "http://evil.example:8090"), nil, true}, // same host (rebinding: stopped by HostAllowed)
		{req("localhost:8090", "https://evil.example"), nil, false},       // cross-site
		{req("localhost:8090", "https://a.trycloudflare.com"), []string{"https://a.trycloudflare.com/", "http://localhost:8090"}, true},
		{req("localhost:8090", "http://localhost:8090"), []string{"https://a.trycloudflare.com"}, false},
	}
	for i, c := range cases {
		r := httptest.NewRequest("POST", "http://"+c.r.host+"/api/session/host", nil)
		r.Host = c.r.host
		if c.r.origin != "" {
			r.Header.Set("Origin", c.r.origin)
		}
		if got := OriginAllowed(r, c.allowed); got != c.want {
			t.Errorf("case %d: got %v want %v", i, got, c.want)
		}
	}
}

type httptestReq struct{ host, origin string }

func TestCrossSite(t *testing.T) {
	r := httptest.NewRequest("POST", "http://localhost:8090/api/rooms", nil)
	if CrossSite(r, nil) {
		t.Fatal("plain local request")
	}
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	if !CrossSite(r, nil) {
		t.Fatal("Sec-Fetch-Site cross-site")
	}
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	r.Header.Set("Origin", "https://evil.example")
	if !CrossSite(r, nil) {
		t.Fatal("foreign Origin")
	}
}

func TestHostAllowed(t *testing.T) {
	allowed := append(append([]string{}, Loopback...), HostsFromURLs("https://abc-def.trycloudflare.com", "http://172.20.1.5:8090", "::not a url")...)
	for host, want := range map[string]bool{
		"localhost:8090": true, "LOCALHOST": true, "127.0.0.1:18080": true, "[::1]:8090": true,
		"abc-def.trycloudflare.com": true, "172.20.1.5:8090": true,
		"evil.example:8090": false, "": false, "localhost.evil.example": false, "abc-def.trycloudflare.com.evil": false,
	} {
		if got := HostAllowed(host, allowed); got != want {
			t.Errorf("%q: got %v want %v", host, got, want)
		}
	}
}
