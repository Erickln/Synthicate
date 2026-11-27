import time

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
import app.main as main_mod
from app.main import (
    app,
    clean_auth_headers,
    ensure_web_client,
    get_lyrics_ytm,
    get_ytm,
    get_ytm_auth,
    home_mix_ids,
    home_picks,
    remember_web_client,
)

SEARCH_RESULTS = [
    {
        "videoId": "aaaaaaaaaaa",
        "videoType": "MUSIC_VIDEO_TYPE_ATV",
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

VIDEO_RESULTS = [
    {"videoId": "vvvvvvvvvvv", "videoType": "MUSIC_VIDEO_TYPE_OMV", "title": "Get Lucky (Official Video)",
     "artists": [{"name": "Daft Punk"}], "thumbnails": [{"url": "v.jpg", "width": 400}], "duration": "4:08"},
    {"videoId": "uuuuuuuuuuu", "videoType": "MUSIC_VIDEO_TYPE_UGC", "title": "fan cover",
     "artists": [{"name": "someone"}], "thumbnails": [], "duration": "3:00"},
    {"videoId": "aaaaaaaaaaa", "videoType": "MUSIC_VIDEO_TYPE_OMV", "title": "duplicate of the song",
     "artists": [], "thumbnails": [], "duration": "6:09"},
]

SEED = "seedseedsee"
RADIO_RESULT = {
    "tracks": [
        {"videoId": SEED, "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "Seed", "artists": [{"name": "X"}], "length": "3:00", "thumbnail": []},
        {"videoId": "r1r1r1r1r1r", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "R1", "artists": [{"name": "Y"}], "length": "4:00",
         "thumbnail": [{"url": "r1.jpg", "width": 120}]},
        {"videoId": "r2r2r2r2r2r", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "R2", "artists": [{"name": "Z"}], "length": "15:00", "thumbnail": []},
        {"videoId": "r3r3r3r3r3r", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "R3", "artists": [], "length": "2:30", "thumbnail": []},
        {"videoId": "r4r4r4r4r4r", "videoType": "MUSIC_VIDEO_TYPE_OMV", "title": "R4", "artists": [], "length": "2:30", "thumbnail": []},
    ]
}


PLAYLIST_RESULT = {
    "title": "Party Hits",
    "tracks": [
        {"videoId": "p1p1p1p1p1p", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "P1", "artists": [{"name": "A"}], "duration": "3:00", "thumbnails": []},
        {"videoId": "p2p2p2p2p2p", "videoType": "MUSIC_VIDEO_TYPE_OMV", "title": "P2", "artists": [{"name": "B"}], "duration": "4:00", "thumbnails": []},
        {"videoId": "p3p3p3p3p3p", "videoType": "MUSIC_VIDEO_TYPE_UGC", "title": "upload", "artists": [], "duration": "3:00", "thumbnails": []},
        {"videoId": "p4p4p4p4p4p", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "gone", "artists": [], "duration": "3:00", "isAvailable": False},
        {"videoId": "p5p5p5p5p5p", "videoType": None, "title": "unknown type", "artists": [], "duration": "3:00"},
        {"videoId": "p6p6p6p6p6p", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "too long", "artists": [], "duration": "12:00"},
    ],
}


HOME_RESULT = [
    {"title": "Quick picks", "contents": [{"title": "Some song", "videoId": "qqqqqqqqqqq"}]},
    {"title": "Mixed for you", "contents": [
        {"title": "My Mix 1", "playlistId": "RDTMAKmix1aaaaaa"},
        {"title": "Discover Mix", "playlistId": "RDTMAKdiscoverxx"},
        {"title": "My Supermix", "playlistId": "RDTMAKsupermixxx"},
        {"title": "no id"},
    ]},
]
MIX_TRACKS = {"tracks": [
    {"videoId": "m1m1m1m1m1m", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "M1", "artists": [{"name": "A"}], "length": "3:00", "thumbnail": []},
    {"videoId": "r1r1r1r1r1r", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "R1 dup", "artists": [], "length": "4:00", "thumbnail": []},
    {"videoId": "m2m2m2m2m2m", "videoType": "MUSIC_VIDEO_TYPE_UGC", "title": "upload", "artists": [], "length": "3:00", "thumbnail": []},
]}
HISTORY_RESULT = [
    {"videoId": "h1h1h1h1h1h", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "H1", "artists": [{"name": "A"}], "duration": "3:10", "thumbnails": []},
    {"videoId": "hvhvhvhvhvh", "videoType": "MUSIC_VIDEO_TYPE_OMV", "title": "HV", "artists": [{"name": "A"}], "duration": "3:10", "thumbnails": []},
]
LIKED_RESULT = {"tracks": [
    {"videoId": "l1l1l1l1l1l", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "L1", "artists": [{"name": "B", "id": "UCartistB"}], "duration": "3:30", "thumbnails": []},
]}


from ytmusicapi.models.lyrics import LyricLine

# Lyrics fixtures: "tttttttttt1" has timed YouTube Music lyrics, "ppppppppppp" only plain ones.
LYRICS_BROWSE = {"tttttttttt1": "MPLYt_timed", "ppppppppppp": "MPLYt_plain"}
LYRICS = {
    "MPLYt_timed": {"lyrics": [LyricLine("Hello", 1000, 2000, 1), LyricLine("World", 2500, 3000, 2)], "source": "LyricFind", "hasTimestamps": True},
    "MPLYt_plain": {"lyrics": "Plain words\nMore words", "source": "LyricFind", "hasTimestamps": False},
}


class FakeYTMusic:
    def __init__(self, *, fail: bool = False, delay: float = 0.0, fail_videos_only: bool = False, expired: bool = False):
        self.expired = expired
        self.fail = fail
        self.fail_videos_only = fail_videos_only
        self.delay = delay
        self.calls: list[tuple] = []

    def _maybe_fail(self):
        if self.delay:
            time.sleep(self.delay)
        if self.fail:
            raise RuntimeError("upstream exploded")

    def search(self, query, filter=None, limit=20):
        self.calls.append(("search", query, filter, limit))
        if filter == "videos" and self.fail_videos_only:
            raise RuntimeError("videos down")
        self._maybe_fail()
        return VIDEO_RESULTS if filter == "videos" else SEARCH_RESULTS

    def get_playlist(self, playlistId, limit=100):
        self.calls.append(("playlist", playlistId, limit))
        self._maybe_fail()
        return PLAYLIST_RESULT

    def get_watch_playlist(self, videoId=None, playlistId=None, radio=False, limit=25):
        if limit == 1 and videoId and not radio:
            self.calls.append(("like_status", videoId))
            self._maybe_fail()
            status = "LIKE" if videoId == SEED else "DISLIKE" if videoId == "dddddddddd1" else "INDIFFERENT"
            return {"tracks": [{"videoId": videoId, "likeStatus": status}],
                    "lyrics": LYRICS_BROWSE.get(videoId)}
        if playlistId:
            self.calls.append(("watch_playlist", playlistId, limit))
            self._maybe_fail()
            return MIX_TRACKS
        self.calls.append(("radio", videoId, radio, limit))
        self._maybe_fail()
        return RADIO_RESULT

    def get_song(self, videoId, signatureTimestamp=None):
        self.calls.append(("get_song", videoId))
        if self.expired:
            raise RuntimeError("Server returned HTTP 401: Unauthorized.")
        self._maybe_fail()
        return {"videoDetails": {"videoId": videoId}, "playbackTracking": {"videostatsPlaybackUrl": {"baseUrl": f"https://s.youtube.com/api/stats/playback?docid={videoId}"}}}

    def add_history_item(self, song):
        self.calls.append(("history", song["videoDetails"]["videoId"]))
        return type("Resp", (), {"status_code": self.history_status})()

    history_status = 204

    def rate_song(self, videoId, rating):
        self.calls.append(("rate", videoId, rating))
        self._maybe_fail()
        return {}

    def get_lyrics(self, browseId, timestamps=False):
        self.calls.append(("lyrics", browseId, timestamps))
        self._maybe_fail()
        return LYRICS.get(browseId)

    def get_account_info(self):
        self.calls.append(("account",))
        if self.expired:
            raise RuntimeError("Server returned HTTP 401: Unauthorized.")
        self._maybe_fail()
        return {"accountName": "x"}

    def get_artist(self, channelId):
        self.calls.append(("artist", channelId))
        self._maybe_fail()
        return {"name": "Artist B", "songs": {"results": [{"videoId": "topsong0001"}]},
                "albums": {"results": [{"browseId": "MPREalbum1"}]}}

    def get_album(self, browseId):
        self.calls.append(("album", browseId))
        self._maybe_fail()
        mk = lambda vid, title: {"videoId": vid, "title": title, "artists": [{"name": "B", "id": "UCartistB"}], "duration": "3:00", "isAvailable": True}
        return {"title": "Album", "thumbnails": [{"url": "https://lh3.googleusercontent.com/alb=w60-h60", "width": 60}],
                "tracks": [mk("topsong0001", "Hit"), mk("deepcut0001", "B-side"), mk("l1l1l1l1l1l", "Liked one")]}

    def get_mood_categories(self):
        self.calls.append(("moods",))
        return {"Moods & moments": [{"title": "Party", "params": "partyparams"}, {"title": "Chill", "params": "chillparams"}, {"title": "Sad", "params": "sad"}]}

    def get_mood_playlists(self, params):
        self.calls.append(("mood", params))
        return [{"playlistId": f"PL{params}", "title": params}]

    def get_home(self, limit=3):
        self.calls.append(("home", limit))
        self._maybe_fail()
        return HOME_RESULT

    def get_history(self):
        self.calls.append(("history",))
        self._maybe_fail()
        return HISTORY_RESULT

    def get_liked_songs(self, limit=100):
        self.calls.append(("liked", limit))
        self._maybe_fail()
        return LIKED_RESULT


@pytest.fixture
def make_client():
    def _make(
        fake: FakeYTMusic,
        timeout: float = 2.0,
        account: FakeYTMusic | None = None,
        lyrics: FakeYTMusic | None = None,
    ) -> TestClient:
        app.dependency_overrides[get_ytm] = lambda: fake
        app.dependency_overrides[get_ytm_auth] = lambda: account
        app.dependency_overrides[get_lyrics_ytm] = lambda: lyrics or fake
        main_mod._lyrics_inflight.clear()
        app.dependency_overrides[get_settings] = lambda: Settings(search_timeout_seconds=timeout)
        main_mod._home_cache.update(at=0.0, mixes=[], seeds=[])
        main_mod._pool_cache.update(at=0.0, pool=[], liked=[], history=[])
        main_mod._style_cache.clear()
        main_mod._account_cache.update(at=0.0, valid=None)
        main_mod._lyrics_cache.clear()
        return TestClient(app, raise_server_exceptions=False, base_url="http://127.0.0.1")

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
    assert resp.json() == {"status": "ok", "personalized": False}
    assert make_client(FakeYTMusic(), account=FakeYTMusic()).get("/health").json()["personalized"] is True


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
            "kind": "song",
            "artistId": "",
        },
        {
            "videoId": "vvvvvvvvvvv",
            "title": "Get Lucky (Official Video)",
            "artist": "Daft Punk",
            "thumbnail": "v.jpg",
            "durationSeconds": 248,
            "kind": "video",
            "artistId": "",
        },
    ]
    # Songs and official videos are both searched; user uploads and duplicates are dropped.
    assert sorted(c[2] for c in fake.calls) == ["songs", "videos"]


def test_search_survives_videos_failure(make_client):
    resp = make_client(FakeYTMusic(fail_videos_only=True)).get("/search", params={"q": "x"})
    assert resp.status_code == 200
    assert [s["kind"] for s in resp.json()] == ["song"]


def test_search_custom_limit(make_client):
    fake = FakeYTMusic()
    make_client(fake).get("/search", params={"q": "x", "limit": 5})
    assert ("search", "x", "songs", 5) in fake.calls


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
        "kind": "song",
        "artistId": "",
    }
    assert fake.calls == [("radio", SEED, True, 21)]  # asks for more, to thin out videos
    assert resp.json()[-1]["kind"] == "video"  # R4 is an official music video


def test_radio_respects_limit(make_client):
    resp = make_client(FakeYTMusic()).get("/radio", params={"videoId": SEED, "videoType": "MUSIC_VIDEO_TYPE_ATV", "limit": 2})
    assert [s["videoId"] for s in resp.json()] == ["r1r1r1r1r1r", "r3r3r3r3r3r"]


@pytest.mark.parametrize("vid", [None, "", "short", "has spaces!", "x" * 12])
def test_radio_invalid_video_id(make_client, vid):
    params = {} if vid is None else {"videoId": vid}
    assert_error(make_client(FakeYTMusic()).get("/radio", params=params), 400, "invalid_video_id")


def test_radio_upstream_error(make_client):
    resp = make_client(FakeYTMusic(fail=True)).get("/radio", params={"videoId": SEED})
    assert_error(resp, 502, "upstream_error")


def test_playlist_filters_and_labels(make_client):
    fake = FakeYTMusic()
    resp = make_client(fake).get("/playlist", params={"id": "VLPL1234567890abc"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["title"] == "Party Hits" and body["total"] == 6
    assert [(s["videoId"], s["kind"]) for s in body["songs"]] == [("p1p1p1p1p1p", "song"), ("p2p2p2p2p2p", "video")]
    assert fake.calls == [("playlist", "PL1234567890abc", 200)]  # VL prefix stripped


@pytest.mark.parametrize("pid", ["", "short", "has spaces in it!", "x" * 81])
def test_playlist_invalid_id(make_client, pid):
    assert_error(make_client(FakeYTMusic()).get("/playlist", params={"id": pid}), 400, "invalid_playlist")


def test_playlist_unavailable(make_client):
    resp = make_client(FakeYTMusic(fail=True)).get("/playlist", params={"id": "PL1234567890abc"})
    assert_error(resp, 404, "playlist_unavailable")


# --- account (signed-in client) ---------------------------------------------------------------

def test_radio_prefers_the_account_and_falls_back(make_client):
    anon, account = FakeYTMusic(), FakeYTMusic()
    resp = make_client(anon, account=account).get("/radio", params={"videoId": SEED})
    assert resp.status_code == 200 and account.calls and not anon.calls
    anon2, broken = FakeYTMusic(), FakeYTMusic(fail=True)
    resp = make_client(anon2, account=broken).get("/radio", params={"videoId": SEED})
    assert resp.status_code == 200, resp.text
    assert broken.calls and anon2.calls  # expired login: the party keeps working anonymously


# --- /mix ---------------------------------------------------------------------------------------

def test_mix_puts_the_song_first_and_titles_it(make_client):
    fake = FakeYTMusic()
    resp = make_client(fake).get("/mix", params={"videoId": SEED, "limit": 50})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["title"] == "Mix – Seed"
    ids = [s["videoId"] for s in body["songs"]]
    assert ids[0] == SEED and "r2r2r2r2r2r" not in ids  # seed first; too-long track dropped
    assert body["total"] == len(RADIO_RESULT["tracks"])
    assert fake.calls[0] == ("radio", SEED, True, 50)


@pytest.mark.parametrize("vid", ["", "short", "x" * 12])
def test_mix_invalid_video_id(make_client, vid):
    assert_error(make_client(FakeYTMusic()).get("/mix", params={"videoId": vid}), 400, "invalid_video_id")


def test_mix_unavailable(make_client):
    assert_error(make_client(FakeYTMusic(fail=True)).get("/mix", params={"videoId": SEED}), 404, "mix_unavailable")


# --- /foryou ------------------------------------------------------------------------------------

def test_home_mix_ids_prefers_supermix():
    assert home_mix_ids(HOME_RESULT) == ["RDTMAKsupermixxx", "RDTMAKmix1aaaaaa"]  # "My Mix 1" after Supermix
    assert home_mix_ids([{"title": "Other", "contents": [{"playlistId": "RDTMAKzzz"}, {"playlistId": "PLx"}]}]) == ["RDTMAKzzz"]
    assert home_mix_ids(None) == []


def test_foryou_needs_an_account(make_client):
    assert_error(make_client(FakeYTMusic()).get("/foryou"), 409, "not_connected")


def test_foryou_uses_likes_history_and_familiar_mix_tracks(make_client):
    account = FakeYTMusic()
    resp = make_client(FakeYTMusic(), account=account).get("/foryou", params={"limit": 20})
    assert resp.status_code == 200, resp.text
    ids = [s["videoId"] for s in resp.json()]
    assert {"l1l1l1l1l1l", "h1h1h1h1h1h", "m1m1m1m1m1m"} <= set(ids)  # likes, history, mix
    assert "m2m2m2m2m2m" not in ids  # uploads dropped
    assert len(ids) == len(set(ids))
    kinds = [c[0] for c in account.calls]
    assert "history" in kinds and "liked" in kinds and kinds.count("watch_playlist") == 2
    assert not any(c[0] == "radio" for c in account.calls)  # no song radio: only music the account knows


def test_foryou_excludes_queued_and_prefers_songs(make_client):
    c = make_client(FakeYTMusic(), account=FakeYTMusic())
    ids = [s["videoId"] for s in c.get("/foryou", params={"limit": 20, "exclude": "l1l1l1l1l1l,h1h1h1h1h1h,bad"}).json()]
    assert "l1l1l1l1l1l" not in ids and "h1h1h1h1h1h" not in ids
    songs_only = c.get("/foryou", params={"limit": 20, "videos": "false"}).json()
    assert songs_only and all(s["kind"] == "song" for s in songs_only)


def test_familiar_pool_drops_strangers_from_mixes():
    from app.main import familiar_pool
    liked = [{"videoId": f"l{i:010d}", "artists": [{"name": "Known"}]} for i in range(45)]
    mix = [{"videoId": "mknownxxxxx", "artists": [{"name": "known"}]}, {"videoId": "mstrangerxx", "artists": [{"name": "Rammstein"}]}]
    ids = {t["videoId"] for t in familiar_pool(liked, [], [mix])}
    assert "mknownxxxxx" in ids and "mstrangerxx" not in ids
    # A brand-new account (few likes): the mixes are used as they are.
    ids = {t["videoId"] for t in familiar_pool(liked[:3], [], [mix])}
    assert "mstrangerxx" in ids


def test_radio_prefers_songs(make_client):
    from app.main import prefer_songs
    from app.models import Song

    def mk(i, kind):
        return Song(video_id=f"{kind[0]}{i:010d}", title="t", artist="a", thumbnail="", duration_seconds=100, kind=kind)
    found = [mk(i, "video") for i in range(6)] + [mk(i, "song") for i in range(10)]
    out = prefer_songs(found, 10)
    assert sum(1 for x in out if x.kind == "video") == 2 and len(out) == 10  # videos capped at a fifth
    assert all(x.kind == "song" for x in prefer_songs(found, 10, allow_videos=False))
    assert len(prefer_songs([mk(1, "video")], 5)) == 1  # nothing else: a video beats silence
    resp = make_client(FakeYTMusic()).get("/radio", params={"videoId": SEED, "videos": "false"})
    assert all(s["kind"] == "song" for s in resp.json())


def test_foryou_upstream_failure(make_client):
    assert_error(make_client(FakeYTMusic(), account=FakeYTMusic(fail=True)).get("/foryou"), 502, "upstream_error")


def test_home_picks_ranks_mixes_and_collects_seeds():
    home = [
        {"title": "Listen again", "contents": [
            {"title": "Discover Mix", "playlistId": "RDTMAKdiscover1"},
            {"title": "Chill Supermix", "playlistId": "RDTMAKchillsup1"},
            {"title": "A song", "videoId": "aaaaaaaaaaa"},
        ]},
        {"title": "Quick picks", "contents": [{"title": "Pick", "videoId": "bbbbbbbbbbb"}]},
        {"title": "Mixed for you", "contents": [{"title": "Dreamy Haze", "playlistId": "RDTMAKdreamy01"}, {"title": "New Release Mix", "playlistId": "RDTMAKnewrel01"}]},
        {"title": "Mindful instrumentals", "contents": [{"title": "x", "playlistId": "RDCLAKnotmine"}]},
        {"title": "Forgotten favorites", "contents": [{"title": "Archive Mix", "playlistId": "RDTMAKarchive1"}]},
    ]
    mixes, seeds = home_picks(home)
    # Familiar mixes only (no Discover / New Release Mix); Supermix first.
    assert mixes == ["RDTMAKchillsup1", "RDTMAKarchive1", "RDTMAKdreamy01"]
    assert seeds == ["aaaaaaaaaaa"]  # "Listen again" songs only (Quick picks are suggestions)


def test_clean_auth_headers_drops_what_breaks_signed_in_requests():
    raw = {
        "Cookie": "c", "Authorization": "a", "X-Goog-AuthUser": "0", "User-Agent": "ua",
        "content-encoding": "gzip", "accept-encoding": "gzip, br, zstd", "content-type": "application/json",
        "/youtubei/v1/browse?prettyPrint=false": "", "music.youtube.com": "", "sec-fetch-mode": "cors", "priority": "u=1",
    }
    assert clean_auth_headers(raw) == {"cookie": "c", "authorization": "a", "x-goog-authuser": "0", "user-agent": "ua"}
    with pytest.raises(ValueError):
        clean_auth_headers(["not", "a", "dict"])


# --- artistId, like status / rate ---------------------------------------------------------------

def test_songs_carry_the_first_artist_id(make_client):
    fake = FakeYTMusic()
    import app.main as m
    songs = m.normalize([{"videoId": "aaaaaaaaaaa", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "T", "duration": "3:00",
                          "artists": [{"name": "A", "id": "UCabc_DEF-123"}, {"name": "B", "id": "UCzzz"}]},
                         {"videoId": "bbbbbbbbbbb", "videoType": "MUSIC_VIDEO_TYPE_ATV", "title": "U", "duration": "3:00",
                          "artists": [{"name": "C", "id": None}]}], max_seconds=600, limit=5)
    assert songs[0].artist_id == "UCabc_DEF-123" and songs[1].artist_id == ""
    resp = make_client(fake).get("/search", params={"q": "x"})
    assert "artistId" in resp.json()[0]


def test_like_status_and_rate_need_an_account(make_client):
    c = make_client(FakeYTMusic())
    assert_error(c.get("/likestatus", params={"videoId": SEED}), 409, "not_connected")
    assert_error(c.post("/rate", json={"videoId": SEED, "rating": "LIKE"}), 409, "not_connected")


def test_like_status_and_rate(make_client):
    account = FakeYTMusic()
    c = make_client(FakeYTMusic(), account=account)
    assert c.get("/likestatus", params={"videoId": SEED}).json() == {"liked": True, "disliked": False}
    assert c.get("/likestatus", params={"videoId": "dddddddddd1"}).json() == {"liked": False, "disliked": True}
    assert c.get("/likestatus", params={"videoId": "r1r1r1r1r1r"}).json() == {"liked": False, "disliked": False}
    resp = c.post("/rate", json={"videoId": "r1r1r1r1r1r", "rating": "LIKE"})
    assert resp.status_code == 200 and resp.json() == {"liked": True, "disliked": False}
    assert ("rate", "r1r1r1r1r1r", "LIKE") in account.calls
    assert c.post("/rate", json={"videoId": "r1r1r1r1r1r", "rating": "DISLIKE"}).json() == {"liked": False, "disliked": True}
    assert ("rate", "r1r1r1r1r1r", "DISLIKE") in account.calls
    assert c.post("/rate", json={"videoId": "r1r1r1r1r1r", "rating": "INDIFFERENT"}).json() == {"liked": False, "disliked": False}
    assert_error(c.post("/rate", json={"videoId": "r1r1r1r1r1r", "rating": "MEH"}), 400, "invalid_rating")
    assert_error(c.get("/likestatus", params={"videoId": "bad"}), 400, "invalid_video_id")


# --- login expired, /account ---------------------------------------------------------------------

def test_expired_login_is_reported(make_client):
    from app.main import is_auth_error
    assert is_auth_error(RuntimeError("Server returned HTTP 401: Unauthorized."))
    assert is_auth_error(KeyError("Unable to find 'x' on {'singleColumnBrowseResultsRenderer': {}}"))
    assert not is_auth_error(RuntimeError("HTTP 500"))
    expired = FakeYTMusic(expired=True)
    expired.rate_song = lambda vid, rating: (_ for _ in ()).throw(RuntimeError("Server returned HTTP 401: Unauthorized."))
    c = make_client(FakeYTMusic(), account=expired)
    assert_error(c.post("/rate", json={"videoId": SEED, "rating": "LIKE"}), 409, "login_expired")
    assert c.get("/account").json() == {"connected": True, "valid": False}
    assert make_client(FakeYTMusic(), account=FakeYTMusic()).get("/account").json() == {"connected": True, "valid": True}
    assert make_client(FakeYTMusic()).get("/account").json() == {"connected": False, "valid": False}


# --- lyrics --------------------------------------------------------------------------------------

def test_parse_lrc():
    from app.lyrics import parse_lrc
    lines = parse_lrc("[ar:Someone]\n[00:01.50] One\n[00:03.2]Two\n[01:00.000][00:02.00] Again\nno stamp")
    assert [(x["start_ms"], x["text"]) for x in lines] == [(1500, "One"), (2000, "Again"), (3200, "Two"), (60000, "Again")]


def test_lyrics_ytmusic_timed_first(make_client, monkeypatch):
    monkeypatch.setattr(main_mod, "fetch_lrclib", lambda *a, **k: (_ for _ in ()).throw(AssertionError("LRCLIB not needed")))
    body = make_client(FakeYTMusic()).get("/lyrics", params={"videoId": "tttttttttt1", "title": "T", "artist": "A"}).json()
    assert body["source"] == "ytmusic" and body["synced"] is True
    assert body["lines"] == [{"startMs": 1000, "text": "Hello"}, {"startMs": 2500, "text": "World"}]


def test_lyrics_lrclib_timed_beats_ytmusic_plain(make_client, monkeypatch):
    monkeypatch.setattr(main_mod, "fetch_lrclib", lambda t, a, d: {"synced": "[00:01.00] Sync", "plain": "Sync"})
    body = make_client(FakeYTMusic()).get("/lyrics", params={"videoId": "ppppppppppp", "title": "T", "artist": "A", "duration": 200}).json()
    assert body["source"] == "lrclib" and body["synced"] and body["lines"] == [{"startMs": 1000, "text": "Sync"}]


def test_lyrics_plain_fallbacks_and_none(make_client, monkeypatch):
    monkeypatch.setattr(main_mod, "fetch_lrclib", lambda t, a, d: None)
    body = make_client(FakeYTMusic()).get("/lyrics", params={"videoId": "ppppppppppp", "title": "T"}).json()
    assert body == {"source": "ytmusic", "synced": False, "lines": [], "text": "Plain words\nMore words"}
    monkeypatch.setattr(main_mod, "fetch_lrclib", lambda t, a, d: {"synced": None, "plain": "From lrclib"})
    body = make_client(FakeYTMusic()).get("/lyrics", params={"videoId": "nnnnnnnnnnn", "title": "T"}).json()
    assert body["source"] == "lrclib" and body["text"] == "From lrclib"
    monkeypatch.setattr(main_mod, "fetch_lrclib", lambda t, a, d: None)
    c = make_client(FakeYTMusic())
    assert_error(c.get("/lyrics", params={"videoId": "zzzzzzzzzzz", "title": "T"}), 404, "no_lyrics")
    assert_error(c.get("/lyrics", params={"videoId": "bad"}), 400, "invalid_video_id")


def test_lyrics_are_cached(make_client, monkeypatch):
    calls = []
    monkeypatch.setattr(main_mod, "fetch_lrclib", lambda t, a, d: calls.append(1) or {"synced": "[00:01.00] x", "plain": "x"})
    c = make_client(FakeYTMusic())
    for _ in range(3):
        assert c.get("/lyrics", params={"videoId": "nnnnnnnnnnn", "title": "T"}).status_code == 200
    assert len(calls) == 1


def test_account_check_catches_a_half_dead_login(make_client):
    half_dead = FakeYTMusic()
    half_dead.get_liked_songs = lambda limit=100: (_ for _ in ()).throw(KeyError("Unable to find 'x' on {'singleColumnBrowseResultsRenderer': {}}"))
    assert make_client(FakeYTMusic(), account=half_dead).get("/account").json() == {"connected": True, "valid": False}


def test_foryou_keeps_the_last_known_music_when_the_login_dies(make_client):
    account = FakeYTMusic()
    c = make_client(FakeYTMusic(), account=account)
    first = {s["videoId"] for s in c.get("/foryou", params={"limit": 20}).json()}
    main_mod._pool_cache["at"] = 0.0  # due for a refresh...
    account.fail = True  # ...but the login no longer works
    resp = c.get("/foryou", params={"limit": 20})
    assert resp.status_code == 200 and {s["videoId"] for s in resp.json()} <= first and resp.json()


# --- The search clients must never get stuck in ytmusicapi's mobile mode ----------------------
# Timed lyrics use `as_mobile()`, which rewrites the client's context in place and is not
# thread-safe. Two lookups at once used to leave the shared client in mobile mode, and from then
# on every search returned nothing ("No songs found").


def _stuck_in_mobile(yt):
    """Reproduce the race: two overlapping as_mobile() blocks on one client."""
    first, second = yt.as_mobile(), yt.as_mobile()
    first.__enter__()
    second.__enter__()  # saves the *mobile* context as "the original"
    first.__exit__(None, None, None)
    second.__exit__(None, None, None)  # "restores" mobile mode


def test_overlapping_mobile_calls_stick_and_the_guard_restores_web():
    from ytmusicapi import YTMusic

    yt = remember_web_client(YTMusic(language="en"))
    web = dict(yt.context["context"]["client"])
    _stuck_in_mobile(yt)
    assert yt.context["context"]["client"]["clientName"] == "ANDROID_MUSIC"  # the bug
    assert ensure_web_client(yt) is yt
    assert yt.context["context"]["client"] == web
    assert ensure_web_client(None) is None and ensure_web_client(FakeYTMusic()) is not None


def test_search_heals_a_client_left_in_mobile_mode(make_client):
    from ytmusicapi import YTMusic

    class WebOnly(YTMusic):  # like YouTube Music: a mobile-mode search has no usable results
        def search(self, query, filter=None, limit=20, ignore_spelling=False):
            return SEARCH_RESULTS if self.context["context"]["client"]["clientName"] == "WEB_REMIX" else []

    yt = remember_web_client(WebOnly(language="en"))
    _stuck_in_mobile(yt)
    c = make_client(FakeYTMusic())
    del app.dependency_overrides[get_ytm]  # use the real getter, with its guard
    app.state.ytm = yt
    try:
        ids = [s["videoId"] for s in c.get("/search", params={"q": "get lucky"}).json()]
        assert "aaaaaaaaaaa" in ids
        assert yt.context["context"]["client"]["clientName"] == "WEB_REMIX"
    finally:
        del app.state.ytm


def test_timed_lyrics_run_on_the_lyrics_client_only(make_client, monkeypatch):
    monkeypatch.setattr(main_mod, "fetch_lrclib", lambda *a, **k: None)
    search, account, lyr = FakeYTMusic(), FakeYTMusic(), FakeYTMusic()
    c = make_client(search, account=account, lyrics=lyr)
    assert c.get("/lyrics", params={"videoId": "tttttttttt1", "title": "T"}).json()["synced"] is True
    assert not [x for x in search.calls + account.calls if x[0] == "lyrics"]
    assert ("lyrics", "MPLYt_timed", True) in lyr.calls


def test_timed_lyrics_calls_never_overlap():
    import threading

    active, peak, lock = [0], [0], threading.Lock()

    class Slow(FakeYTMusic):
        def get_lyrics(self, browseId, timestamps=False):
            with lock:
                active[0] += 1
                peak[0] = max(peak[0], active[0])
            time.sleep(0.05)
            with lock:
                active[0] -= 1
            return None

    clients = [Slow(), Slow()]
    threads = [threading.Thread(target=main_mod._timed_lyrics, args=(clients[i % 2], "MPLYt_timed")) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert peak[0] == 1


def test_simultaneous_lyrics_requests_share_one_lookup(make_client, monkeypatch):
    import asyncio

    import httpx

    monkeypatch.setattr(main_mod, "fetch_lrclib", lambda *a, **k: None)
    fake = FakeYTMusic(delay=0.2)
    make_client(fake)

    async def burst():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            return await asyncio.gather(*[client.get("/lyrics", params={"videoId": "tttttttttt1"}) for _ in range(5)])

    responses = asyncio.run(burst())
    assert [r.status_code for r in responses] == [200] * 5
    assert len([x for x in fake.calls if x[0] == "lyrics"]) == 1
    assert not main_mod._lyrics_inflight


def test_only_answers_to_this_machine(make_client):
    c = make_client(FakeYTMusic())
    assert c.get("/health").status_code == 200
    assert c.get("/health", headers={"host": "localhost:8002"}).status_code == 200
    # A web page reaching the service through DNS rebinding carries its own host name.
    assert c.get("/account", headers={"host": "evil.example:8002"}).status_code == 400
    assert c.post("/rate", json={"videoId": "aaaaaaaaaaa", "rating": "LIKE"}, headers={"host": "evil.example"}).status_code == 400


def test_allowed_hosts_setting():
    from app.main import allowed_hosts

    assert allowed_hosts(Settings(allowed_hosts=" search.internal , ")) == ["localhost", "127.0.0.1", "::1", "[::1]", "search.internal"]


def test_history_records_on_the_account(make_client):
    account = FakeYTMusic()
    c = make_client(FakeYTMusic(), account=account)
    assert c.post("/history", json={"videoId": "aaaaaaaaaaa"}).json() == {"added": True}
    assert ("get_song", "aaaaaaaaaaa") in account.calls and ("history", "aaaaaaaaaaa") in account.calls


def test_history_errors(make_client):
    assert_error(make_client(FakeYTMusic()).post("/history", json={"videoId": "aaaaaaaaaaa"}), 409, "not_connected")
    c = make_client(FakeYTMusic(), account=FakeYTMusic())
    assert_error(c.post("/history", json={"videoId": "bad"}), 400, "invalid_video_id")
    assert_error(make_client(FakeYTMusic(), account=FakeYTMusic(expired=True)).post("/history", json={"videoId": "aaaaaaaaaaa"}), 409, "login_expired")
    refused = FakeYTMusic()
    refused.history_status = 403
    assert_error(make_client(FakeYTMusic(), account=refused).post("/history", json={"videoId": "aaaaaaaaaaa"}), 502, "upstream_error")


# --- Phase 19: autoplay styles and variety ------------------------------------------------------

def _song(vid, artist):
    return main_mod.Song(video_id=vid, title=vid, artist=artist, thumbnail="", duration_seconds=180, kind="song")


def test_spread_artists_caps_and_never_repeats_back_to_back():
    songs = [_song(f"a{i:010d}", "Ann") for i in range(5)] + [_song(f"b{i:010d}", "Bob, Feat") for i in range(3)] + [_song("c0000000000", "Cy")]
    out = main_mod.spread_artists(songs, 6)
    artists = [s.artist.split(",")[0] for s in out]
    assert len(out) == 6
    assert artists.count("Ann") <= 3  # 2 by rule, +1 only when filling up
    assert all(artists[i] != artists[i + 1] for i in range(4))  # the spread part never repeats back to back
    assert main_mod.spread_artists(songs[:2], 5) == songs[:2]  # a small pool still plays


def test_blend_lets_small_sources_take_turns():
    big = [{"videoId": f"L{i}"} for i in range(100)]
    small = [{"videoId": f"H{i}"} for i in range(5)]
    first = main_mod.blend(big, small)[:10]
    assert sum(1 for t in first if t["videoId"].startswith("H")) == 5


def test_foryou_styles_need_the_right_client(make_client):
    c = make_client(FakeYTMusic())  # no account
    for style in ("familiar", "discover", "deepcuts"):
        assert_error(c.get("/foryou", params={"style": style}), 409, "not_connected")
    assert_error(c.get("/foryou", params={"style": "polka"}), 400, "invalid_style")
    party = c.get("/foryou", params={"style": "party", "limit": 10})
    assert party.status_code == 200 and {s["videoId"] for s in party.json()} <= {"p1p1p1p1p1p", "p2p2p2p2p2p"}


def test_foryou_party_uses_party_moods(make_client):
    anon = FakeYTMusic()
    make_client(anon).get("/foryou", params={"style": "chill"})
    assert ("mood", "chillparams") in anon.calls and ("mood", "partyparams") not in anon.calls


def test_foryou_discover_is_new_to_the_account(make_client):
    account = FakeYTMusic()
    c = make_client(FakeYTMusic(), account=account)
    got = {s["videoId"] for s in c.get("/foryou", params={"style": "discover", "limit": 20}).json()}
    known = {"l1l1l1l1l1l", "h1h1h1h1h1h", "hvhvhvhvhvh"}
    assert got and not got & known
    assert any(x[:2] == ("watch_playlist", "RDTMAKdiscoverxx") for x in account.calls)


def test_foryou_deep_cuts_skip_hits_and_likes(make_client):
    account = FakeYTMusic()
    c = make_client(FakeYTMusic(), account=account)
    got = c.get("/foryou", params={"style": "deepcuts", "limit": 20}).json()
    assert [s["videoId"] for s in got] == ["deepcut0001"]
    assert got[0]["thumbnail"].startswith("https://lh3.googleusercontent.com/alb=w544")  # the album's art
