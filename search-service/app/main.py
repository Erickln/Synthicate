"""Synthicate search service: YouTube Music search and radio as clean JSON.

Internal only: called by the Go backend, never by browsers.
"""

import asyncio
import copy
import json
import logging
import os
import random
import re
import threading
import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Annotated, Any, TypeVar

from fastapi import Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware
from ytmusicapi import YTMusic

from app.config import Settings, get_settings
from collections import OrderedDict

from app.lyrics import fetch_lrclib, parse_lrc
from app.models import AccountBody, ErrorBody, HealthBody, HistoryAddedBody, HistoryBody, LikeStatusBody, LyricLineBody, LyricsBody, PlaylistBody, RateBody, Song
from app.ytm import normalize

logger = logging.getLogger("search-service")

MAX_QUERY_LENGTH = 200
MAX_LIMIT = 50
VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")

T = TypeVar("T")


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def error_response(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message}})


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    logging.basicConfig(
        level=settings.log_level.upper(),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    app.state.ytm = remember_web_client(YTMusic(language=settings.ytm_language))
    app.state.ytm_auth = remember_web_client(load_account(settings))
    # Timed lyrics need ytmusicapi's `as_mobile()`, which rewrites the client's context in place and
    # is not thread-safe: two lookups at once can leave a client stuck in mobile mode, and then
    # every search on it comes back empty. Lyrics get their own client so search never shares it
    # (anonymous: lyrics aren't personal, and a signed-in client gets HTTP 400 in mobile mode).
    app.state.lyrics_ytm = remember_web_client(YTMusic(language=settings.ytm_language))
    logger.info(
        "search service started (language=%s, account=%s)",
        settings.ytm_language,
        "connected" if app.state.ytm_auth else "none",
    )
    yield


# Headers copied from Chrome can carry lines that break every signed-in request: a
# `content-encoding: gzip` makes YouTube reject the (uncompressed) JSON body with 400, and newer
# Chrome copies also include the request line and host as fake "header names".
_DROP_HEADERS = {"content-encoding", "accept-encoding", "content-length", "content-type", "host", "priority"}


def clean_auth_headers(raw: Any) -> dict[str, str]:
    """Keep only real, safe request headers from a `ytmusicapi browser` headers file."""
    if not isinstance(raw, dict):
        raise ValueError("headers file must be a JSON object")
    return {
        k.lower(): str(v)
        for k, v in raw.items()
        if isinstance(k, str)
        and re.fullmatch(r"[a-z0-9-]+", k.lower())
        and k.lower() not in _DROP_HEADERS
        and not k.lower().startswith("sec-")
    }


def load_account(settings: Settings) -> YTMusic | None:
    """The signed-in client, if a YouTube Music headers file is configured and readable."""
    path = settings.ytm_auth_file.strip()
    if not path:
        return None
    if not os.path.isfile(path):
        logger.warning("YTM_AUTH_FILE %s not found: running without an account", path)
        return None
    try:
        with open(path, encoding="utf-8") as f:
            headers = clean_auth_headers(json.load(f))
        return YTMusic(auth=headers, language=settings.ytm_language)
    except Exception:  # bad or expired file: never block startup
        logger.exception("couldn't load the YouTube Music account: running without it")
        return None


app = FastAPI(title="Synthicate search service", version="1.0.0", lifespan=lifespan)

LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"]


def allowed_hosts(settings: Settings) -> list[str]:
    extra = [h.strip() for h in settings.allowed_hosts.split(",") if h.strip()]
    return LOOPBACK_HOSTS + extra


# Only the backend on this machine calls this service (it holds the YouTube Music login).
app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts(get_settings()), www_redirect=False)

ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    400: {"model": ErrorBody},
    502: {"model": ErrorBody},
    504: {"model": ErrorBody},
}


@app.exception_handler(ApiError)
async def handle_api_error(_: Request, exc: ApiError) -> JSONResponse:
    return error_response(exc.status, exc.code, exc.message)


@app.exception_handler(RequestValidationError)
async def handle_validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    first = exc.errors()[0] if exc.errors() else {}
    field = ".".join(str(p) for p in first.get("loc", ()) if p != "query")
    msg = first.get("msg", "invalid request")
    return error_response(400, "invalid_request", f"{field}: {msg}" if field else msg)


@app.exception_handler(Exception)
async def handle_unexpected(_: Request, exc: Exception) -> JSONResponse:
    logger.exception("unhandled error", exc_info=exc)
    return error_response(500, "internal_error", "internal server error")


_WEB_CLIENT_ATTR = "_synthicate_web_client"


def _client_ctx(ytm: Any) -> dict | None:
    ctx = getattr(ytm, "context", None)
    try:
        client = ctx["context"]["client"]  # type: ignore[index]
    except (TypeError, KeyError):
        return None
    return client if isinstance(client, dict) else None


def remember_web_client(ytm: YTMusic | None) -> YTMusic | None:
    """Save the client's normal (web) context so `ensure_web_client` can put it back."""
    client = _client_ctx(ytm)
    if client is not None:
        setattr(ytm, _WEB_CLIENT_ATTR, copy.deepcopy(client))
    return ytm


def ensure_web_client(ytm: YTMusic | None, name: str = "client") -> YTMusic | None:
    """Safety net: if anything left the client in another mode (e.g. ytmusicapi's mobile mode),
    restore its web context. Searches on a mobile-mode client silently return nothing."""
    saved = getattr(ytm, _WEB_CLIENT_ATTR, None)
    client = _client_ctx(ytm)
    if saved is None or client is None or client == saved:
        return ytm
    logger.warning("%s was left in %s mode: restoring the web client", name, client.get("clientName"))
    ytm.context["context"]["client"] = copy.deepcopy(saved)  # type: ignore[union-attr]
    return ytm


def get_ytm(request: Request) -> YTMusic:
    return ensure_web_client(request.app.state.ytm, "search client")  # type: ignore[return-value]


def get_ytm_auth(request: Request) -> YTMusic | None:
    return ensure_web_client(getattr(request.app.state, "ytm_auth", None), "account client")


def get_lyrics_ytm(request: Request) -> YTMusic:
    return ensure_web_client(request.app.state.lyrics_ytm, "lyrics client")  # type: ignore[return-value]


YTMDep = Annotated[YTMusic, Depends(get_ytm)]
YTMAuthDep = Annotated[YTMusic | None, Depends(get_ytm_auth)]
LyricsYTMDep = Annotated[YTMusic, Depends(get_lyrics_ytm)]
SettingsDep = Annotated[Settings, Depends(get_settings)]


LOGIN_EXPIRED = "The YouTube Music login expired. Run ./scripts/connect-ytmusic.sh again."


def is_auth_error(exc: BaseException) -> bool:
    """An expired/rejected login: YouTube answers 401/403, or serves the signed-out page layout."""
    msg = str(exc)
    return "HTTP 401" in msg or "HTTP 403" in msg or "singleColumnBrowseResultsRenderer" in msg


async def call_upstream(fn: Callable[[], T], settings: Settings, what: str, timeout: float | None = None) -> T:
    """Run a blocking ytmusicapi call in a thread with a timeout; map failures to ApiError."""
    limit = timeout or settings.search_timeout_seconds
    try:
        return await asyncio.wait_for(asyncio.to_thread(fn), timeout=limit)
    except TimeoutError:
        logger.warning("%s timed out after %.1fs", what, limit)
        raise ApiError(504, "upstream_timeout", "YouTube Music did not respond in time") from None
    except Exception as exc:  # ytmusicapi raises assorted exception types
        if is_auth_error(exc):
            logger.warning("%s: the YouTube Music login was rejected (expired?)", what)
            raise ApiError(409, "login_expired", LOGIN_EXPIRED) from exc
        logger.exception("%s failed", what)
        raise ApiError(502, "upstream_error", "YouTube Music request failed") from exc


async def call_preferring_account(
    auth: YTMusic | None,
    anon: YTMusic,
    fn: Callable[[YTMusic], T],
    settings: Settings,
    what: str,
    timeout: float | None = None,
) -> T:
    """Use the signed-in client when there is one (personalized results); if it fails (e.g. the
    login expired), fall back to the anonymous client so the party keeps working."""
    if auth is not None:
        try:
            return await call_upstream(lambda: fn(auth), settings, f"{what} (account)", timeout)
        except ApiError as err:
            logger.warning("%s with the account failed (%s): retrying without it", what, err.code)
    return await call_upstream(lambda: fn(anon), settings, what, timeout)


@app.get("/health", response_model=HealthBody)
async def health(auth: YTMAuthDep) -> HealthBody:
    return HealthBody(status="ok", personalized=auth is not None)


@app.get("/search", response_model=list[Song], responses=ERROR_RESPONSES)
async def search(
    ytm: YTMDep,
    settings: SettingsDep,
    q: Annotated[str, Query()] = "",
    limit: Annotated[int | None, Query(ge=1, le=MAX_LIMIT)] = None,
) -> list[Song]:
    query = q.strip()
    if not query:
        raise ApiError(400, "empty_query", "query parameter 'q' must not be empty")
    if len(query) > MAX_QUERY_LENGTH:
        raise ApiError(400, "query_too_long", f"query must be at most {MAX_QUERY_LENGTH} characters")
    n = limit or settings.search_default_limit

    # YouTube Music songs and official music videos, searched in parallel. Songs come first.
    n_videos = max(3, min(8, n // 2))
    results = await asyncio.gather(
        call_upstream(lambda: ytm.search(query, filter="songs", limit=n), settings, "search songs"),
        call_upstream(lambda: ytm.search(query, filter="videos", limit=n_videos), settings, "search videos"),
        return_exceptions=True,
    )
    songs_raw, videos_raw = results
    if isinstance(songs_raw, BaseException) and isinstance(videos_raw, BaseException):
        raise songs_raw
    max_s = settings.max_duration_seconds
    songs = [] if isinstance(songs_raw, BaseException) else normalize(songs_raw or [], max_seconds=max_s, limit=n, default_kind="song")
    seen = {s.video_id for s in songs}
    videos = (
        []
        if isinstance(videos_raw, BaseException)
        else normalize(videos_raw or [], max_seconds=max_s, limit=n_videos, exclude=seen)
    )
    return songs + videos


@app.get("/radio", response_model=list[Song], responses=ERROR_RESPONSES)
async def radio(
    ytm: YTMDep,
    auth: YTMAuthDep,
    settings: SettingsDep,
    video_id: Annotated[str, Query(alias="videoId")] = "",
    limit: Annotated[int | None, Query(ge=1, le=MAX_LIMIT)] = None,
    videos: Annotated[bool, Query()] = True,
) -> list[Song]:
    """Tracks related to a song, songs first: at most a few official videos (none with videos=0)."""
    vid = video_id.strip()
    if not VIDEO_ID_RE.match(vid):
        raise ApiError(400, "invalid_video_id", "query parameter 'videoId' must be an 11-character YouTube ID")
    n = limit or settings.radio_default_limit

    # Ask for more than needed: the seed usually comes back first, and videos get thinned out.
    raw = await call_preferring_account(
        auth, ytm, lambda y: y.get_watch_playlist(videoId=vid, radio=True, limit=n * 2 + 1), settings, "radio"
    )
    tracks = raw.get("tracks", []) if isinstance(raw, dict) else []
    found = normalize(tracks, max_seconds=settings.max_duration_seconds, limit=n * 2 + 1, exclude={vid})
    return prefer_songs(found, n, allow_videos=videos)


def prefer_songs(found: list[Song], n: int, *, allow_videos: bool = True) -> list[Song]:
    """Keep the order but favor YouTube Music songs: official videos are capped at a fifth of the
    result (none when videos aren't allowed), unless there are no songs at all."""
    has_songs = any(s.kind == "song" for s in found)
    video_cap = (n // 5 if has_songs else n) if allow_videos else 0
    out: list[Song] = []
    videos = 0
    for song in found:
        if song.kind == "video":
            if videos >= video_cap:
                continue
            videos += 1
        out.append(song)
        if len(out) >= n:
            break
    return out


PLAYLIST_ID_RE = re.compile(r"^[A-Za-z0-9_-]{10,80}$")
MAX_PLAYLIST = 500


@app.get("/playlist", response_model=PlaylistBody, responses={**ERROR_RESPONSES, 404: {"model": ErrorBody}})
async def playlist(
    ytm: YTMDep,
    auth: YTMAuthDep,
    settings: SettingsDep,
    playlist_id: Annotated[str, Query(alias="id")] = "",
    limit: Annotated[int, Query(ge=1, le=MAX_PLAYLIST)] = 200,
) -> PlaylistBody:
    """A public YouTube Music playlist's songs and official videos (same filtering as search)."""
    pid = playlist_id.strip()
    if pid.startswith("VL"):  # music.youtube.com/browse/VL<id>
        pid = pid[2:]
    if not PLAYLIST_ID_RE.match(pid):
        raise ApiError(400, "invalid_playlist", "query parameter 'id' must be a YouTube Music playlist ID")
    try:
        raw = await call_preferring_account(
            auth, ytm, lambda y: y.get_playlist(pid, limit=limit), settings, "playlist", timeout=settings.search_timeout_seconds * 2
        )
    except ApiError as err:
        if err.code == "upstream_error":
            raise ApiError(
                404,
                "playlist_unavailable",
                "Playlist not found or not public (auto-generated mixes need a signed-in account)",
            ) from err
        raise
    tracks = [t for t in (raw.get("tracks") or []) if isinstance(t, dict) and t.get("isAvailable", True) is not False]
    songs = normalize(tracks, max_seconds=settings.max_duration_seconds, limit=limit)
    return PlaylistBody(title=str(raw.get("title") or "Playlist"), songs=songs, total=len(raw.get("tracks") or []))


MAX_MIX = 100


@app.get("/mix", response_model=PlaylistBody, responses={**ERROR_RESPONSES, 404: {"model": ErrorBody}})
async def mix(
    ytm: YTMDep,
    auth: YTMAuthDep,
    settings: SettingsDep,
    video_id: Annotated[str, Query(alias="videoId")] = "",
    limit: Annotated[int, Query(ge=1, le=MAX_MIX)] = 50,
) -> PlaylistBody:
    """The YouTube Music mix ("radio") of one song, the song itself first: what a
    music.youtube.com/watch?v=… link plays. Same filtering as playlists."""
    vid = video_id.strip()
    if not VIDEO_ID_RE.match(vid):
        raise ApiError(400, "invalid_video_id", "query parameter 'videoId' must be an 11-character YouTube ID")
    try:
        raw = await call_preferring_account(
            auth, ytm, lambda y: y.get_watch_playlist(videoId=vid, radio=True, limit=limit), settings, "mix",
            timeout=settings.search_timeout_seconds * 2,
        )
    except ApiError as err:
        if err.code == "upstream_error":
            raise ApiError(404, "mix_unavailable", "Couldn't build a mix from that song") from err
        raise
    tracks = [t for t in (raw.get("tracks") or []) if isinstance(t, dict)] if isinstance(raw, dict) else []
    seed = next((t for t in tracks if t.get("videoId") == vid), tracks[0] if tracks else {})
    tracks.sort(key=lambda t: t.get("videoId") != vid)  # the song itself first (stable for the rest)
    songs = normalize(tracks, max_seconds=settings.max_duration_seconds, limit=limit)
    title = str(seed.get("title") or "this song")
    return PlaylistBody(title=f"Mix – {title}", songs=songs, total=len(tracks))


# --- Personalized autoplay ("For you"), only with a connected account -----------------------

HOME_TTL = 3600.0
POOL_TTL = 1800.0
_home_cache: dict[str, Any] = {"at": 0.0, "mixes": [], "seeds": []}
_pool_cache: dict[str, Any] = {"at": 0.0, "pool": [], "liked": [], "history": []}
# Pools of the other autoplay styles (one entry per style, so bounded).
_style_cache: dict[str, dict[str, Any]] = {}
# Personal mixes in order of how familiar they are. Discover Mix / New Release Mix are, by design,
# music the account hasn't heard: they're skipped (they made autoplay feel random).
_MIX_RANK = ("supermix", "my mix", "archive")
_MIX_SKIP = ("discover", "new release")


def home_picks(home: Any) -> tuple[list[str], list[str]]:
    """From the account's YouTube Music home page: its familiar personal mixes (RDTMAK…: My
    Supermix, My Mix N, Archive Mix, then other "Mixed for you"; never Discover / New Release
    Mix) and the songs on its "Listen again" shelf."""
    sections = home if isinstance(home, list) else []
    ranked: list[tuple[int, int, str]] = []
    seeds: list[str] = []
    for order, section in enumerate(sections):
        if not isinstance(section, dict):
            continue
        stitle = str(section.get("title") or "").lower()
        for item in section.get("contents") or []:
            if not isinstance(item, dict):
                continue
            pid, vid = item.get("playlistId"), item.get("videoId")
            title = str(item.get("title") or "").lower()
            if isinstance(pid, str) and pid.startswith("RDTMAK"):
                if any(skip in title for skip in _MIX_SKIP):
                    continue
                rank = next((i for i, key in enumerate(_MIX_RANK) if key in title), None)
                if rank is None:
                    rank = len(_MIX_RANK) if "mixed for you" in stitle else len(_MIX_RANK) + 1
                ranked.append((rank, order, pid))
            elif isinstance(vid, str) and VIDEO_ID_RE.match(vid) and "listen again" in stitle:
                seeds.append(vid)
    mixes = list(dict.fromkeys(pid for _, _, pid in sorted(ranked)))
    return mixes, list(dict.fromkeys(seeds))


def home_mix_ids(home: Any) -> list[str]:
    return home_picks(home)[0]


async def cached_home(auth: YTMusic, settings: Settings) -> tuple[list[str], list[str]]:
    now = time.monotonic()
    if (_home_cache["mixes"] or _home_cache["seeds"]) and now - _home_cache["at"] < HOME_TTL:
        return list(_home_cache["mixes"]), list(_home_cache["seeds"])
    home = await call_upstream(lambda: auth.get_home(limit=12), settings, "home", timeout=settings.search_timeout_seconds * 2)
    mixes, seeds = home_picks(home)
    if mixes or seeds:
        _home_cache.update(at=now, mixes=mixes, seeds=seeds)
    return mixes, seeds


def _first_artist(track: dict) -> str:
    artists = track.get("artists")
    if isinstance(artists, list) and artists and isinstance(artists[0], dict):
        return str(artists[0].get("name") or "").strip().lower()
    return ""


def blend(*sources: list[dict]) -> list[dict]:
    """Shuffle each source, then take from them in turn: a big source (500 liked songs) no longer
    drowns the small ones (history, mixes), so autoplay sounds less like one long playlist."""
    shuffled = [random.sample(src, len(src)) for src in sources if src]
    out: list[dict] = []
    for i in range(max((len(src) for src in shuffled), default=0)):
        out.extend(src[i] for src in shuffled if i < len(src))
    return out


def familiar_pool(liked: list[dict], history: list[dict], mixes: list[list[dict]]) -> list[dict]:
    """Songs the account knows: its liked songs and listening history, plus personal-mix tracks by
    artists it already likes or listens to (mixes also slip in strangers; those are dropped unless
    there's too little else to play). Blended, so likes, history and mixes take turns."""
    liked = [t for t in liked if isinstance(t, dict)]
    history = [t for t in history if isinstance(t, dict)]
    artists = {a for a in (_first_artist(t) for t in liked + history) if a}
    mix_tracks = [t for m in mixes for t in m if isinstance(t, dict)]
    familiar_mix = [t for t in mix_tracks if _first_artist(t) in artists]
    pool = blend(liked, history, familiar_mix)
    if len(pool) < 40:  # a brand-new account: take the mixes as they are
        pool += mix_tracks
    seen: set[str] = set()
    out = []
    for t in pool:
        vid = t.get("videoId")
        if isinstance(vid, str) and vid not in seen:
            seen.add(vid)
            out.append(t)
    return out


async def cached_pool(auth: YTMusic, settings: Settings) -> list[dict]:
    now = time.monotonic()
    if _pool_cache["pool"] and now - _pool_cache["at"] < POOL_TTL:
        return list(_pool_cache["pool"])
    try:
        mix_ids, _ = await cached_home(auth, settings)
    except ApiError as err:
        if err.code == "login_expired":
            raise
        mix_ids = []
    calls = [call_upstream(lambda pid=pid: auth.get_watch_playlist(playlistId=pid, limit=50), settings, "foryou mix") for pid in mix_ids[:5]]
    calls.append(call_upstream(lambda: auth.get_liked_songs(limit=500), settings, "liked songs", timeout=settings.search_timeout_seconds * 3))
    calls.append(call_upstream(lambda: auth.get_history(), settings, "history"))
    *mix_results, liked_raw, history_raw = await asyncio.gather(*calls, return_exceptions=True)
    failures = [r for r in (*mix_results, liked_raw, history_raw) if isinstance(r, BaseException)]
    if failures and _pool_cache["pool"] and (isinstance(liked_raw, BaseException) or not mix_results):
        # The login stopped working (or YouTube hiccuped): keep the account's last known music
        # rather than falling back to strangers' radio.
        logger.warning("for-you: couldn't refresh the account's music; using the last known list")
        _pool_cache["at"] = now
        return list(_pool_cache["pool"])
    if len(failures) == len(mix_results) + 2:
        if any(isinstance(f, ApiError) and f.code == "login_expired" for f in failures):
            raise next(f for f in failures if isinstance(f, ApiError) and f.code == "login_expired")
        raise ApiError(502, "upstream_error", "YouTube Music request failed")
    liked = [] if isinstance(liked_raw, BaseException) else [t for t in (liked_raw or {}).get("tracks") or [] if isinstance(t, dict)]
    history = [] if isinstance(history_raw, BaseException) else [t for t in history_raw or [] if isinstance(t, dict)]
    mixes = [list(m.get("tracks") or []) for m in mix_results if isinstance(m, dict)]
    pool = familiar_pool(liked, history, mixes)
    if pool:
        _pool_cache.update(at=now, pool=pool, liked=liked, history=history)
    return pool


# --- Autoplay styles --------------------------------------------------------------------------

STYLES = ("familiar", "discover", "deepcuts", "party", "chill")
ACCOUNT_STYLES = ("familiar", "discover", "deepcuts")
# YouTube Music mood categories behind the anonymous styles.
_STYLE_MOODS = {"party": ("party", "energize"), "chill": ("chill", "focus")}


def spread_artists(songs: list[Song], limit: int, per_artist: int = 2) -> list[Song]:
    """Pick up to `limit` songs, in order of preference, so a batch doesn't sound like one artist:
    first at most `per_artist` per artist and never the same artist twice in a row; if that leaves
    too few, lift the per-artist cap; only a tiny pool may repeat an artist back to back."""
    def artist(x: Song) -> str:
        return x.artist.split(",")[0].strip().lower() or x.video_id

    picked: list[Song] = []
    counts: dict[str, int] = {}
    remaining = list(songs)
    for cap, no_repeat in ((per_artist, True), (None, True), (None, False)):
        progress = True
        while progress and len(picked) < limit and remaining:
            progress = False
            for song in list(remaining):
                if len(picked) >= limit:
                    break
                a = artist(song)
                if cap is not None and counts.get(a, 0) >= cap:
                    continue
                if no_repeat and picked and artist(picked[-1]) == a:
                    continue
                picked.append(song)
                counts[a] = counts.get(a, 0) + 1
                remaining.remove(song)
                progress = True
    return picked


def known_ids(liked: list[dict], history: list[dict]) -> set[str]:
    return {t["videoId"] for t in liked + history if isinstance(t, dict) and isinstance(t.get("videoId"), str)}


def _tracks(raw: Any) -> list[dict]:
    return [t for t in (raw or {}).get("tracks") or [] if isinstance(t, dict)] if isinstance(raw, dict) else []


async def _gather_ok(calls: list[Any]) -> list[Any]:
    """Run upstream calls together; failed ones are skipped (a style pool is best-effort)."""
    results = await asyncio.gather(*calls, return_exceptions=True)
    for r in results:
        if isinstance(r, ApiError) and r.code == "login_expired":
            raise r
    return [r for r in results if not isinstance(r, BaseException)]


async def discover_pool(auth: YTMusic, settings: Settings) -> list[dict]:
    """Music new to the account: its Discover / New Release mixes and the radio of a few of its
    liked songs, minus anything it already liked or played."""
    await cached_pool(auth, settings)  # loads liked + history
    liked, history = _pool_cache["liked"], _pool_cache["history"]
    known = known_ids(liked, history)
    home = await call_upstream(lambda: auth.get_home(limit=12), settings, "home", timeout=settings.search_timeout_seconds * 2)
    discover_mixes = [
        item["playlistId"]
        for section in (home if isinstance(home, list) else [])
        if isinstance(section, dict)
        for item in section.get("contents") or []
        if isinstance(item, dict) and str(item.get("playlistId") or "").startswith("RDTMAK")
        and any(k in str(item.get("title") or "").lower() for k in _MIX_SKIP)
    ]
    seeds = [t["videoId"] for t in random.sample(liked, min(4, len(liked))) if isinstance(t.get("videoId"), str)]
    calls = [call_upstream(lambda pid=pid: auth.get_watch_playlist(playlistId=pid, limit=50), settings, "discover mix") for pid in discover_mixes[:2]]
    calls += [call_upstream(lambda v=v: auth.get_watch_playlist(videoId=v, radio=True, limit=40), settings, "discover radio") for v in seeds]
    found = [t for r in await _gather_ok(calls) for t in _tracks(r)]
    return [t for t in blend(found) if t.get("videoId") not in known]


async def deep_cuts_pool(auth: YTMusic, settings: Settings) -> list[dict]:
    """Album tracks by the artists the account likes most that aren't their top songs and that the
    account hasn't liked: the B-sides of artists it already loves."""
    await cached_pool(auth, settings)
    liked, history = _pool_cache["liked"], _pool_cache["history"]
    known = known_ids(liked, history)
    counts: dict[str, int] = {}
    for t in liked + history:
        artists = t.get("artists") if isinstance(t, dict) else None
        aid = artists[0].get("id") if isinstance(artists, list) and artists and isinstance(artists[0], dict) else None
        if isinstance(aid, str) and aid:
            counts[aid] = counts.get(aid, 0) + 1
    top = sorted(counts, key=counts.get, reverse=True)[:15]
    chosen = random.sample(top, min(6, len(top)))
    artists = await _gather_ok([call_upstream(lambda a=a: auth.get_artist(a), settings, "deep cuts artist") for a in chosen])
    top_songs: set[str] = set()
    albums: list[str] = []
    for art in artists:
        if not isinstance(art, dict):
            continue
        top_songs |= {x.get("videoId") for x in ((art.get("songs") or {}).get("results") or []) if isinstance(x, dict)}
        results = [a.get("browseId") for a in ((art.get("albums") or {}).get("results") or []) if isinstance(a, dict) and a.get("browseId")]
        albums += random.sample(results, min(2, len(results)))
    found: list[dict] = []
    for album in await _gather_ok([call_upstream(lambda b=b: auth.get_album(b), settings, "deep cuts album") for b in albums]):
        if not isinstance(album, dict):
            continue
        art = album.get("thumbnails")
        for t in album.get("tracks") or []:
            if isinstance(t, dict) and t.get("isAvailable", True) is not False:
                found.append({**t, "thumbnails": t.get("thumbnails") or art, "videoType": t.get("videoType") or "MUSIC_VIDEO_TYPE_ATV"})
    return [t for t in blend(found) if t.get("videoId") not in known | top_songs]


async def mood_pool(style: str, anon: YTMusic, settings: Settings) -> list[dict]:
    """Tracks from YouTube Music's public mood playlists ("Party", "Chill"…): no account needed.
    Songs by artists the account knows (when one is connected) come first."""
    cats = await call_upstream(lambda: anon.get_mood_categories(), settings, "moods")
    wanted = _STYLE_MOODS[style]
    params = [
        c["params"]
        for section in (cats.values() if isinstance(cats, dict) else [])
        for c in section
        if isinstance(c, dict) and str(c.get("title") or "").lower() in wanted and c.get("params")
    ]
    lists = await _gather_ok([call_upstream(lambda p=p: anon.get_mood_playlists(p), settings, "mood playlists") for p in params])
    playlist_ids = [x["playlistId"] for pl in lists for x in (pl or []) if isinstance(x, dict) and x.get("playlistId")]
    chosen = random.sample(playlist_ids, min(5, len(playlist_ids)))
    found = [t for r in await _gather_ok([call_upstream(lambda pid=pid: anon.get_playlist(pid, limit=60), settings, "mood playlist") for pid in chosen]) for t in _tracks(r)]
    artists = {a for a in (_first_artist(t) for t in _pool_cache["liked"] + _pool_cache["history"] if isinstance(t, dict)) if a}
    mixed = blend(found)
    return [t for t in mixed if _first_artist(t) in artists] + [t for t in mixed if _first_artist(t) not in artists]


async def style_pool(style: str, anon: YTMusic, auth: YTMusic | None, settings: Settings) -> list[dict]:
    if style == "familiar":
        return await cached_pool(auth, settings)  # type: ignore[arg-type]
    now = time.monotonic()
    hit = _style_cache.get(style)
    if hit and hit["pool"] and now - hit["at"] < POOL_TTL:
        return list(hit["pool"])
    if style == "discover":
        pool = await discover_pool(auth, settings)  # type: ignore[arg-type]
    elif style == "deepcuts":
        pool = await deep_cuts_pool(auth, settings)  # type: ignore[arg-type]
    else:
        pool = await mood_pool(style, anon, settings)
    if pool:
        _style_cache[style] = {"at": now, "pool": pool}
    elif hit and hit["pool"]:
        return list(hit["pool"])  # YouTube hiccuped: keep the last known pool
    return pool


@app.get("/foryou", response_model=list[Song], responses={**ERROR_RESPONSES, 409: {"model": ErrorBody}})
async def for_you(
    ytm: YTMDep,
    auth: YTMAuthDep,
    settings: SettingsDep,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 25,
    exclude: Annotated[str, Query(max_length=12 * 800)] = "",
    videos: Annotated[bool, Query()] = True,
    style: Annotated[str, Query()] = "familiar",
) -> list[Song]:
    """Autoplay picks in the room's style (familiar, discover, deepcuts need the connected account;
    party and chill come from public mood playlists). Never the IDs in `exclude` (queued, recently
    played, disliked), songs over music videos, spread across artists."""
    if style not in STYLES:
        raise ApiError(400, "invalid_style", f"style must be one of {', '.join(STYLES)}")
    if auth is None and style in ACCOUNT_STYLES:
        raise ApiError(409, "not_connected", "no YouTube Music account is connected")
    pool = await style_pool(style, ytm, auth, settings)
    skip = {v for v in exclude.split(",") if VIDEO_ID_RE.match(v)}
    if style == "familiar":
        # Already blended (likes, history and mixes take turns): keep that order, from a random point.
        k = random.randrange(len(pool)) if pool else 0
        ordered = pool[k:] + pool[:k]
    else:
        ordered = random.sample(pool, len(pool))
    playable = [t for t in ordered if t.get("isAvailable") is not False]
    fresh = normalize(playable, max_seconds=settings.max_duration_seconds, limit=len(playable) or 1, exclude=skip)
    songs = [x for x in fresh if x.kind == "song"]
    preferred = prefer_songs(songs + [x for x in fresh if x.kind != "song"], len(fresh) or 1, allow_videos=videos)
    return spread_artists(preferred, limit)


# --- Host "like" on the connected account ----------------------------------------------------


def require_account(auth: YTMusic | None) -> YTMusic:
    if auth is None:
        raise ApiError(409, "not_connected", "no YouTube Music account is connected")
    return auth


@app.get("/likestatus", response_model=LikeStatusBody, responses={**ERROR_RESPONSES, 409: {"model": ErrorBody}})
async def like_status(
    auth: YTMAuthDep,
    settings: SettingsDep,
    video_id: Annotated[str, Query(alias="videoId")] = "",
) -> LikeStatusBody:
    """The connected account's rating of this song (YouTube Music's own like / dislike)."""
    account = require_account(auth)
    vid = video_id.strip()
    if not VIDEO_ID_RE.match(vid):
        raise ApiError(400, "invalid_video_id", "query parameter 'videoId' must be an 11-character YouTube ID")
    raw = await call_upstream(lambda: account.get_watch_playlist(videoId=vid, limit=1), settings, "like status")
    tracks = raw.get("tracks") or [] if isinstance(raw, dict) else []
    track = next((t for t in tracks if isinstance(t, dict) and t.get("videoId") == vid), None)
    status = track.get("likeStatus") if track else None
    return LikeStatusBody(liked=status == "LIKE", disliked=status == "DISLIKE")


@app.post("/rate", response_model=LikeStatusBody, responses={**ERROR_RESPONSES, 409: {"model": ErrorBody}})
async def rate(auth: YTMAuthDep, settings: SettingsDep, body: RateBody) -> LikeStatusBody:
    """Like (LIKE) or clear the like (INDIFFERENT) of a song on the connected account."""
    account = require_account(auth)
    vid = body.video_id.strip()
    if not VIDEO_ID_RE.match(vid):
        raise ApiError(400, "invalid_video_id", "videoId must be an 11-character YouTube ID")
    if body.rating not in ("LIKE", "DISLIKE", "INDIFFERENT"):
        raise ApiError(400, "invalid_rating", "rating must be LIKE, DISLIKE or INDIFFERENT")
    await call_upstream(lambda: account.rate_song(vid, body.rating), settings, "rate song")
    return LikeStatusBody(liked=body.rating == "LIKE", disliked=body.rating == "DISLIKE")


@app.post("/history", response_model=HistoryAddedBody, responses={**ERROR_RESPONSES, 409: {"model": ErrorBody}})
async def add_history(auth: YTMAuthDep, settings: SettingsDep, body: HistoryBody) -> HistoryAddedBody:
    """Add a song to the connected account's YouTube Music watch history (what YouTube Music
    itself does when you listen), so the party's music keeps shaping the owner's recommendations."""
    account = require_account(auth)
    vid = body.video_id.strip()
    if not VIDEO_ID_RE.match(vid):
        raise ApiError(400, "invalid_video_id", "videoId must be an 11-character YouTube ID")

    def record() -> int:
        song = account.get_song(vid)  # the history ping must come from the same client
        if not isinstance(song, dict) or not song.get("playbackTracking"):
            raise RuntimeError("no playback tracking for this song")
        return getattr(account.add_history_item(song), "status_code", 0)

    status = await call_upstream(record, settings, "add history")
    if not 200 <= status < 300:
        logger.warning("add history: YouTube answered %s", status)
        raise ApiError(502, "upstream_error", "YouTube Music did not record the song")
    return HistoryAddedBody(added=True)


# --- Account check -----------------------------------------------------------------------------

ACCOUNT_TTL = 300.0
_account_cache: dict[str, Any] = {"at": 0.0, "valid": None}


@app.get("/account", response_model=AccountBody)
async def account_status(auth: YTMAuthDep, settings: SettingsDep) -> AccountBody:
    """Is a YouTube Music account connected, and does YouTube still accept its login? (cached 5 min)"""
    if auth is None:
        return AccountBody(connected=False, valid=False)
    now = time.monotonic()
    if _account_cache["valid"] is not None and now - _account_cache["at"] < ACCOUNT_TTL:
        return AccountBody(connected=True, valid=_account_cache["valid"])
    try:
        # A half-dead login (cookies the browser already rotated) still passes account info, but
        # library pages come back signed out: reading one liked song tells them apart.
        await call_upstream(lambda: auth.get_account_info(), settings, "account info")
        await call_upstream(lambda: auth.get_liked_songs(limit=1), settings, "account check")
        valid = True
    except ApiError as err:
        if err.code != "login_expired":
            return AccountBody(connected=True, valid=True)  # YouTube hiccup: don't claim it expired
        valid = False
    _account_cache.update(at=now, valid=valid)
    return AccountBody(connected=True, valid=valid)


# --- Lyrics ------------------------------------------------------------------------------------

LYRICS_TTL = 6 * 3600.0
LYRICS_MISS_TTL = 1800.0
LYRICS_MAX = 300
_lyrics_cache: "OrderedDict[str, tuple[float, LyricsBody | None]]" = OrderedDict()


def _lyrics_get(vid: str) -> tuple[bool, LyricsBody | None]:
    hit = _lyrics_cache.get(vid)
    if not hit:
        return False, None
    at, body = hit
    if time.monotonic() - at > (LYRICS_TTL if body else LYRICS_MISS_TTL):
        _lyrics_cache.pop(vid, None)
        return False, None
    _lyrics_cache.move_to_end(vid)
    return True, body


def _lyrics_put(vid: str, body: LyricsBody | None) -> None:
    _lyrics_cache[vid] = (time.monotonic(), body)
    _lyrics_cache.move_to_end(vid)
    while len(_lyrics_cache) > LYRICS_MAX:
        _lyrics_cache.popitem(last=False)


def _field(obj: Any, name: str) -> Any:
    return obj.get(name) if isinstance(obj, dict) else getattr(obj, name, None)


# Only one timed-lyrics call (mobile mode) at a time, and only on the dedicated lyrics client.
_mobile_lock = threading.Lock()


def _timed_lyrics(client: YTMusic, browse: str) -> Any:
    with _mobile_lock:
        try:
            return client.get_lyrics(browse, timestamps=True)
        finally:
            ensure_web_client(client, "lyrics client")


async def _ytmusic_lyrics(
    ytm: YTMusic, auth: YTMusic | None, lyr_ytm: YTMusic, vid: str, settings: Settings
) -> tuple[list[dict], str]:
    """(timed lines, plain text) from YouTube Music; either may be empty. The lyrics id comes from
    the normal clients; the mobile-mode lyrics call runs on the dedicated lyrics client."""
    try:
        wp = await call_preferring_account(auth, ytm, lambda y: y.get_watch_playlist(videoId=vid, limit=1), settings, "lyrics id")
        browse = wp.get("lyrics") if isinstance(wp, dict) else None
        if not browse:
            return [], ""
        raw = await call_upstream(lambda: _timed_lyrics(lyr_ytm, browse), settings, "lyrics")
    except ApiError:
        return [], ""
    if not raw:
        return [], ""
    lyr = _field(raw, "lyrics")
    if _field(raw, "hasTimestamps") and isinstance(lyr, list):
        lines = [{"start_ms": int(_field(x, "start_time") or 0), "text": str(_field(x, "text") or "")} for x in lyr]
        return [x for x in lines if x["text"].strip() or x["start_ms"]], ""
    return [], str(lyr or "")


@app.get("/lyrics", response_model=LyricsBody, responses={**ERROR_RESPONSES, 404: {"model": ErrorBody}})
async def lyrics(
    ytm: YTMDep,
    auth: YTMAuthDep,
    lyr_ytm: LyricsYTMDep,
    settings: SettingsDep,
    video_id: Annotated[str, Query(alias="videoId")] = "",
    title: Annotated[str, Query(max_length=300)] = "",
    artist: Annotated[str, Query(max_length=300)] = "",
    duration: Annotated[int, Query(ge=0, le=7200)] = 0,
) -> LyricsBody:
    """The song's lyrics, timed when possible: YouTube Music, then LRCLIB."""
    vid = video_id.strip()
    if not VIDEO_ID_RE.match(vid):
        raise ApiError(400, "invalid_video_id", "query parameter 'videoId' must be an 11-character YouTube ID")
    cached, body = _lyrics_get(vid)
    if not cached:
        # Everyone opens the lyrics when a song starts: share one lookup per song.
        task = _lyrics_inflight.get(vid)
        if task is None:
            task = asyncio.create_task(_find_lyrics(ytm, auth, lyr_ytm, vid, title, artist, duration, settings))
            _lyrics_inflight[vid] = task
            task.add_done_callback(lambda t, v=vid: _lyrics_done(v, t))
        body = await asyncio.shield(task)
    if body is None:
        raise ApiError(404, "no_lyrics", "No lyrics available for this song")
    return body


_lyrics_inflight: "dict[str, asyncio.Task[LyricsBody | None]]" = {}


def _lyrics_done(vid: str, task: "asyncio.Task[LyricsBody | None]") -> None:
    if _lyrics_inflight.get(vid) is task:
        del _lyrics_inflight[vid]
    if not task.cancelled() and task.exception() is None:
        _lyrics_put(vid, task.result())


async def _find_lyrics(ytm, auth, lyr_ytm, vid, title, artist, duration, settings) -> LyricsBody | None:
    yt_lines, yt_plain = await _ytmusic_lyrics(ytm, auth, lyr_ytm, vid, settings)
    if yt_lines:
        return LyricsBody(source="ytmusic", synced=True, lines=[LyricLineBody(**x) for x in yt_lines])
    lrc = None
    try:
        lrc = await asyncio.wait_for(asyncio.to_thread(fetch_lrclib, title, artist, duration), timeout=settings.search_timeout_seconds)
    except Exception:  # LRCLIB down or slow: just a fallback
        logger.warning("LRCLIB lookup failed", exc_info=True)
    if lrc and lrc.get("synced"):
        lines = parse_lrc(lrc["synced"])
        if lines:
            return LyricsBody(source="lrclib", synced=True, lines=[LyricLineBody(**x) for x in lines])
    if yt_plain.strip():
        return LyricsBody(source="ytmusic", synced=False, text=yt_plain)
    if lrc and (lrc.get("plain") or "").strip():
        return LyricsBody(source="lrclib", synced=False, text=lrc["plain"])
    return None
