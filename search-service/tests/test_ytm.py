import pytest

from app.ytm import join_artists, normalize, parse_duration, pick_thumbnail, to_song


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("3:45", 225),
        ("0:07", 7),
        ("1:02:03", 3723),
        ("45", 45),
        (212, 212),
        (212.9, 212),
        ("", None),
        ("  ", None),
        ("abc", None),
        ("1:xx", None),
        ("1:2:3:4", None),
        (None, None),
        (-5, None),
        (True, None),
    ],
)
def test_parse_duration(value, expected):
    assert parse_duration(value) == expected


def test_pick_thumbnail_widest():
    thumbs = [
        {"url": "small", "width": 60, "height": 60},
        {"url": "big", "width": 544, "height": 544},
        {"url": "mid", "width": 120, "height": 120},
    ]
    assert pick_thumbnail(thumbs) == "big"
    assert pick_thumbnail([]) == ""
    assert pick_thumbnail(None) == ""


def test_pick_thumbnail_upscales_google_urls():
    url = "https://yt3.googleusercontent.com/abc=w120-h120-l90-rj"
    assert pick_thumbnail([{"url": url, "width": 120}]) == "https://yt3.googleusercontent.com/abc=w544-h544-l90-rj"
    assert pick_thumbnail([{"url": "https://i.ytimg.com/vi/x/hq.jpg=w120-h120", "width": 120}]).endswith("w120-h120")


def test_pick_thumbnail_drops_expiring_ytimg_signatures():
    signed = "https://i.ytimg.com/vi/yydNF8tuVmU/hqdefault.jpg?sqp=-oaymwEWCJADEOEBIAQqCggAEOADGC0guwJIWg&rs=AMzJL3nf5PKD"
    assert pick_thumbnail([{"url": signed, "width": 400}]) == "https://i.ytimg.com/vi/yydNF8tuVmU/hqdefault.jpg"
    assert pick_thumbnail([{"url": "https://i9.ytimg.com/vi_webp/yydNF8tuVmU/mqdefault.webp?x=1", "width": 1}]) == "https://i.ytimg.com/vi/yydNF8tuVmU/hqdefault.jpg"
    assert pick_thumbnail([{"url": "https://lh3.googleusercontent.com/a=w60-h60", "width": 60}]) == "https://lh3.googleusercontent.com/a=w544-h544"


def test_join_artists():
    assert join_artists([{"name": "Daft Punk"}, {"name": "Pharrell Williams"}]) == "Daft Punk, Pharrell Williams"
    assert join_artists([{"id": "x"}]) == ""
    assert join_artists(None) == ""


def test_to_song_uses_duration_seconds_then_strings():
    assert to_song({"videoId": "a", "title": "t", "duration_seconds": 100}, "song").duration_seconds == 100
    assert to_song({"videoId": "a", "title": "t", "duration": "2:00"}, "song").duration_seconds == 120
    assert to_song({"videoId": "a", "title": "t", "length": "3:00"}, "song").duration_seconds == 180


@pytest.mark.parametrize(
    ("video_type", "default", "expected"),
    [
        ("MUSIC_VIDEO_TYPE_ATV", None, "song"),
        ("MUSIC_VIDEO_TYPE_OMV", None, "video"),
        ("MUSIC_VIDEO_TYPE_UGC", "song", None),  # user uploads are never accepted
        ("MUSIC_VIDEO_TYPE_PODCAST_EPISODE", None, None),
        (None, "song", "song"),  # missing type: caller's default (songs filter)
        (None, None, None),
    ],
)
def test_kind_mapping(video_type, default, expected):
    raw = {"videoId": "a", "title": "t", "duration": "3:00"}
    if video_type:
        raw["videoType"] = video_type
    song = to_song(raw, default)
    assert (song.kind if song else None) == expected


@pytest.mark.parametrize(
    "raw",
    [
        {"title": "no id", "duration": "3:00"},
        {"videoId": "a", "duration": "3:00"},
        {"videoId": "a", "title": "no duration"},
        "not a dict",
        None,
    ],
)
def test_to_song_rejects_incomplete(raw):
    assert to_song(raw) is None


def test_normalize_filters_dedupes_excludes_and_limits():
    items = [
        {"videoId": "seed", "title": "Seed", "duration": "3:00"},
        {"videoId": "a", "title": "A", "duration": "3:00"},
        {"videoId": "a", "title": "A dup", "duration": "3:00"},
        {"videoId": "long", "title": "Too long", "duration": "10:01"},
        {"videoId": "edge", "title": "Exactly 10 min", "duration": "10:00"},
        {"videoId": "b", "title": "B", "duration": "2:00"},
        {"videoId": "c", "title": "C", "duration": "2:00"},
    ]
    out = normalize(items, max_seconds=600, limit=3, exclude={"seed"}, default_kind="song")
    assert [s.video_id for s in out] == ["a", "edge", "b"]
