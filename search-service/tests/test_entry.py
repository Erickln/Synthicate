import json

import synthicate_search


def test_connect_saves_clean_headers(tmp_path, monkeypatch):
    raw = json.dumps({"cookie": "SID=x", "x-goog-authuser": "0", "content-encoding": "gzip", "sec-fetch-mode": "cors"})
    monkeypatch.setattr("ytmusicapi.setup", lambda *a, **k: raw)

    class FakeYT:
        def __init__(self, auth):
            assert "content-encoding" not in auth and "sec-fetch-mode" not in auth

        def get_liked_songs(self, limit):
            return {"tracks": [1, 2]}

    monkeypatch.setattr("ytmusicapi.YTMusic", FakeYT)
    out = tmp_path / "auth" / "browser.json"
    assert synthicate_search.main(["connect", str(out)]) == 0
    assert json.loads(out.read_text()) == {"cookie": "SID=x", "x-goog-authuser": "0"}


def test_connect_rejected_login_saves_nothing(tmp_path, monkeypatch):
    monkeypatch.setattr("ytmusicapi.setup", lambda *a, **k: json.dumps({"cookie": "x"}))

    class Rejecting:
        def __init__(self, auth):
            pass

        def get_liked_songs(self, limit):
            raise RuntimeError("Server returned HTTP 401")

    monkeypatch.setattr("ytmusicapi.YTMusic", Rejecting)
    out = tmp_path / "browser.json"
    assert synthicate_search.main(["connect", str(out)]) == 1
    assert not out.exists()
