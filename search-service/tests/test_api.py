import time

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.main import app, get_ytm

SEARCH_RESULTS = [
    {
        "videoId": "aaaaaaaaaaa",
        "title": "Get Lucky",
        "artists": [{"name": "Daft Punk"}, {"name": "Pharrell Williams"}],
        "thumbnails": [{"url": "s.jpg", "width": 60}, {"url": "l.jpg", "width": 544}],
        "duration": "6:09",
        "duration_seconds": 369,
    },
    {
        "videoId": "bbbbbbbbbbb",
        "title": "Extended Mix",
        "artists": [{"name": "Someone"}],
        "thumbnails": [{"url": "x.jpg", "width": 60}],
        "duration": "11:00",
        "duration_seconds": 660,
    },
    {"title": "No videoId", "duration": "3:00"},
    {"videoId": "ccccccccccc", "title": "No duration"},
]

SEED = "seedseedsee"
RADIO_RESULT = {
    "tracks": [
        {"videoId": SEED, "title": "Seed", "artists": [{"name": "X"}], "length": "3:00", "thumbnail": []},
        {"videoId": "r1r1r1r1r1r", "title": "R1", "artists": [{"name": "Y"}], "length": "4:00",
         "thumbnail": [{"url": "r1.jpg", "width": 120}]},
        {"videoId": "r2r2r2r2r2r", "title": "R2", "artists": [{"name": "Z"}], "length": "15:00", "thumbnail": []},
        {"videoId": "r3r3r3r3r3r", "title": "R3", "artists": [], "length": "2:30", "thumbnail": []},
        {"videoId": "r4r4r4r4r4r", "title": "R4", "artists": [], "length": "2:30", "thumbnail": []},
    ]
}


class FakeYTMusic:
    def __init__(self, *, fail: bool = False, delay: float = 0.0):
        self.fail = fail
        self.delay = delay
        self.calls: list[tuple] = []

    def _maybe_fail(self):
        if self.delay:
            time.sleep(self.delay)
        if self.fail:
            raise RuntimeError("upstream exploded")

    def search(self, query, filter=None, limit=20):
        self.calls.append(("search", query, filter, limit))
        self._maybe_fail()
        return SEARCH_RESULTS

    def get_watch_playlist(self, videoId=None, radio=False, limit=25):
        self.calls.append(("radio", videoId, radio, limit))
        self._maybe_fail()
        return RADIO_RESULT


@pytest.fixture
def make_client():
    def _make(fake: FakeYTMusic, timeout: float = 2.0) -> TestClient:
        app.dependency_overrides[get_ytm] = lambda: fake
        app.dependency_overrides[get_settings] = lambda: Settings(search_timeout_seconds=timeout)
        return TestClient(app, raise_server_exceptions=False)

    yield _make
    app.dependency_overrides.clear()


def assert_error(resp, status, code):
    assert resp.status_code == status, resp.text
    body = resp.json()
    assert set(body) == {"error"}
    assert body["error"]["code"] == code
    assert body["error"]["message"]


def test_health(make_client):
    resp = make_client(FakeYTMusic()).get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


def test_search_maps_and_filters(make_client):
    fake = FakeYTMusic()
    resp = make_client(fake).get("/search", params={"q": "  daft punk  "})
    assert resp.status_code == 200
    assert resp.json() == [
        {
            "videoId": "aaaaaaaaaaa",
            "title": "Get Lucky",
            "artist": "Daft Punk, Pharrell Williams",
            "thumbnail": "l.jpg",
            "durationSeconds": 369,
        }
    ]
    assert fake.calls == [("search", "daft punk", "songs", 20)]


def test_search_custom_limit(make_client):
    fake = FakeYTMusic()
    make_client(fake).get("/search", params={"q": "x", "limit": 5})
    assert fake.calls[0][3] == 5


@pytest.mark.parametrize("q", [None, "", "   "])
def test_search_empty_query(make_client, q):
    params = {} if q is None else {"q": q}
    assert_error(make_client(FakeYTMusic()).get("/search", params=params), 400, "empty_query")


def test_search_query_too_long(make_client):
    assert_error(make_client(FakeYTMusic()).get("/search", params={"q": "x" * 201}), 400, "query_too_long")


@pytest.mark.parametrize("limit", [0, 51, "abc"])
def test_search_bad_limit(make_client, limit):
    resp = make_client(FakeYTMusic()).get("/search", params={"q": "x", "limit": limit})
    assert_error(resp, 400, "invalid_request")


def test_search_upstream_error(make_client):
    assert_error(make_client(FakeYTMusic(fail=True)).get("/search", params={"q": "x"}), 502, "upstream_error")


def test_search_upstream_timeout(make_client):
    client = make_client(FakeYTMusic(delay=0.5), timeout=0.1)
    assert_error(client.get("/search", params={"q": "x"}), 504, "upstream_timeout")


def test_radio_excludes_seed_and_filters(make_client):
    fake = FakeYTMusic()
    resp = make_client(fake).get("/radio", params={"videoId": SEED})
    assert resp.status_code == 200
    assert [s["videoId"] for s in resp.json()] == ["r1r1r1r1r1r", "r3r3r3r3r3r", "r4r4r4r4r4r"]
    assert resp.json()[0] == {
        "videoId": "r1r1r1r1r1r",
        "title": "R1",
        "artist": "Y",
        "thumbnail": "r1.jpg",
        "durationSeconds": 240,
    }
    assert fake.calls == [("radio", SEED, True, 11)]


def test_radio_respects_limit(make_client):
    resp = make_client(FakeYTMusic()).get("/radio", params={"videoId": SEED, "limit": 2})
    assert [s["videoId"] for s in resp.json()] == ["r1r1r1r1r1r", "r3r3r3r3r3r"]


@pytest.mark.parametrize("vid", [None, "", "short", "has spaces!", "x" * 12])
def test_radio_invalid_video_id(make_client, vid):
    params = {} if vid is None else {"videoId": vid}
    assert_error(make_client(FakeYTMusic()).get("/radio", params=params), 400, "invalid_video_id")


def test_radio_upstream_error(make_client):
    resp = make_client(FakeYTMusic(fail=True)).get("/radio", params={"videoId": SEED})
    assert_error(resp, 502, "upstream_error")
