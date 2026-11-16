"""Lyrics: YouTube Music first, LRCLIB (lrclib.net, a free public lyrics database) as the fallback.

Timed lyrics allow the "current line" mode. Order: YouTube Music timed → LRCLIB timed →
YouTube Music plain → LRCLIB plain. Only the song's title, first artist and length go to LRCLIB.
"""

import re
from typing import Any

import requests

LRCLIB = "https://lrclib.net/api"
USER_AGENT = "Synthicate/1.0"  # generic: nothing about the person running it
_LRC_TIME = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")


def parse_lrc(text: str) -> list[dict[str, Any]]:
    """`[mm:ss.xx] line` (one or more stamps per line) → [{startMs, text}] sorted by time.
    Metadata tags like [ar:…] are ignored."""
    lines: list[dict[str, Any]] = []
    for raw in (text or "").splitlines():
        stamps = list(_LRC_TIME.finditer(raw))
        if not stamps:
            continue
        words = _LRC_TIME.sub("", raw).strip()
        for m in stamps:
            mins, secs, frac = int(m.group(1)), int(m.group(2)), m.group(3) or "0"
            ms = int(frac.ljust(3, "0")[:3])
            lines.append({"start_ms": (mins * 60 + secs) * 1000 + ms, "text": words})
    lines.sort(key=lambda line: line["start_ms"])
    return lines


def first_artist(artist: str) -> str:
    return re.split(r",|&| feat\.? | ft\.? ", artist or "", maxsplit=1)[0].strip()


def fetch_lrclib(title: str, artist: str, duration: int, timeout: float = 6.0) -> dict[str, Any] | None:
    """LRCLIB's best match: {"synced": str|None, "plain": str|None}, or None."""
    if not title.strip():
        return None
    headers = {"User-Agent": USER_AGENT}
    params: dict[str, Any] = {"track_name": title, "artist_name": first_artist(artist)}
    if duration > 0:
        params["duration"] = duration
    r = requests.get(f"{LRCLIB}/get", params=params, headers=headers, timeout=timeout)
    if r.status_code == 200:
        d = r.json()
        return {"synced": d.get("syncedLyrics"), "plain": d.get("plainLyrics")}
    # No exact match: search, prefer a synced result with a close length.
    r = requests.get(f"{LRCLIB}/search", params={"track_name": title, "artist_name": first_artist(artist)}, headers=headers, timeout=timeout)
    if r.status_code != 200:
        return None
    results = [x for x in r.json() or [] if isinstance(x, dict)]
    if duration > 0:
        results = [x for x in results if abs((x.get("duration") or 0) - duration) <= 4] or results
    results.sort(key=lambda x: not x.get("syncedLyrics"))
    if not results:
        return None
    return {"synced": results[0].get("syncedLyrics"), "plain": results[0].get("plainLyrics")}
