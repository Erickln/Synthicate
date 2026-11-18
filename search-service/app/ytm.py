"""Normalize raw ytmusicapi results into `Song` objects."""

import re
from collections.abc import Iterable
from typing import Any

from app.models import Song


def parse_duration(value: Any) -> int | None:
    """Parse "m:ss" / "h:mm:ss" strings (or ints) into seconds. Returns None if unknown."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value) if value >= 0 else None
    if not isinstance(value, str) or not value.strip():
        return None
    parts = value.strip().split(":")
    if not 1 <= len(parts) <= 3 or not all(p.isdigit() for p in parts):
        return None
    seconds = 0
    for part in parts:
        seconds = seconds * 60 + int(part)
    return seconds


THUMB_SIZE = 544
_GOOGLE_SIZE_RE = re.compile(r"=w\d+-h\d+")


# YouTube video thumbnails come signed (`?sqp=…&rs=…`), and those signatures stop working after a
# while: a song that stays queued for long, or a saved party, then shows a broken image. The plain
# `hqdefault.jpg` of every public video never expires.
_YTIMG_RE = re.compile(r"^(?:https?:)?//i\d*\.ytimg\.com/(?:vi|vi_webp)/([A-Za-z0-9_-]{11})/")


def stable_ytimg(url: str) -> str:
    m = _YTIMG_RE.match(url)
    return f"https://i.ytimg.com/vi/{m.group(1)}/hqdefault.jpg" if m else url


def upscale_thumbnail(url: str) -> str:
    """Search results only carry 60/120px art; Google image URLs accept a larger size suffix.
    YouTube video thumbnails become their stable, unsigned form."""
    if "googleusercontent.com" not in url:
        return stable_ytimg(url)
    return _GOOGLE_SIZE_RE.sub(f"=w{THUMB_SIZE}-h{THUMB_SIZE}", url, count=1)


def pick_thumbnail(thumbs: Any) -> str:
    """Return the URL of the widest thumbnail (upscaled when possible), or "" if there are none."""
    if not isinstance(thumbs, list):
        return ""
    candidates = [t for t in thumbs if isinstance(t, dict) and t.get("url")]
    if not candidates:
        return ""
    return upscale_thumbnail(max(candidates, key=lambda t: t.get("width") or 0)["url"])


ARTIST_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def first_artist_id(artists: Any) -> str:
    """The first artist's YouTube Music channel ID (for links), or "" when unknown."""
    if not isinstance(artists, list):
        return ""
    for a in artists:
        aid = a.get("id") if isinstance(a, dict) else None
        if isinstance(aid, str) and ARTIST_ID_RE.match(aid):
            return aid
    return ""


def join_artists(artists: Any) -> str:
    if not isinstance(artists, list):
        return ""
    names = [a.get("name") for a in artists if isinstance(a, dict) and a.get("name")]
    return ", ".join(names)


# YouTube Music catalog types we accept: official audio tracks and official music videos.
# User uploads (UGC), podcasts and everything else are dropped.
KIND_BY_VIDEO_TYPE = {"MUSIC_VIDEO_TYPE_ATV": "song", "MUSIC_VIDEO_TYPE_OMV": "video"}


def kind_of(raw: dict, default: str | None) -> str | None:
    vt = raw.get("videoType")
    if vt is None:
        return default
    return KIND_BY_VIDEO_TYPE.get(vt)


def to_song(raw: Any, default_kind: str | None = None) -> Song | None:
    """Convert one raw track dict. Returns None when required fields are missing or the track is
    not a YouTube Music song / official video. `default_kind` applies when videoType is absent."""
    if not isinstance(raw, dict):
        return None
    video_id = raw.get("videoId")
    title = raw.get("title")
    if not video_id or not title:
        return None
    kind = kind_of(raw, default_kind)
    if kind is None:
        return None
    duration = parse_duration(raw.get("duration_seconds"))
    if duration is None:
        duration = parse_duration(raw.get("duration") or raw.get("length"))
    if duration is None:
        return None
    return Song(
        video_id=video_id,
        title=title,
        artist=join_artists(raw.get("artists")),
        thumbnail=pick_thumbnail(raw.get("thumbnails") or raw.get("thumbnail")),
        duration_seconds=duration,
        kind=kind,
        artist_id=first_artist_id(raw.get("artists")),
    )


def normalize(
    items: Iterable[Any],
    *,
    max_seconds: int,
    limit: int,
    exclude: set[str] | None = None,
    default_kind: str | None = None,
) -> list[Song]:
    """Convert, drop unusable or too-long tracks, de-duplicate by videoId, and cap at `limit`."""
    seen: set[str] = set(exclude or ())
    out: list[Song] = []
    for raw in items:
        song = to_song(raw, default_kind)
        if song is None or song.duration_seconds > max_seconds or song.video_id in seen:
            continue
        seen.add(song.video_id)
        out.append(song)
        if len(out) >= limit:
            break
    return out
