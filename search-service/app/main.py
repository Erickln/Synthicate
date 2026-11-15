"""DemocraJam search service: YouTube Music search and radio as clean JSON.

Internal only: called by the Go backend, never by browsers.
"""

import asyncio
import logging
import re
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Annotated, Any, TypeVar

from fastapi import Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from ytmusicapi import YTMusic

from app.config import Settings, get_settings
from app.models import ErrorBody, HealthBody, Song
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
    app.state.ytm = YTMusic(language=settings.ytm_language)
    logger.info("search service started (language=%s)", settings.ytm_language)
    yield


app = FastAPI(title="DemocraJam search service", version="1.0.0", lifespan=lifespan)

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


def get_ytm(request: Request) -> YTMusic:
    return request.app.state.ytm


YTMDep = Annotated[YTMusic, Depends(get_ytm)]
SettingsDep = Annotated[Settings, Depends(get_settings)]


async def call_upstream(fn: Callable[[], T], settings: Settings, what: str) -> T:
    """Run a blocking ytmusicapi call in a thread with a timeout; map failures to ApiError."""
    try:
        return await asyncio.wait_for(asyncio.to_thread(fn), timeout=settings.search_timeout_seconds)
    except TimeoutError:
        logger.warning("%s timed out after %.1fs", what, settings.search_timeout_seconds)
        raise ApiError(504, "upstream_timeout", "YouTube Music did not respond in time") from None
    except Exception as exc:  # ytmusicapi raises assorted exception types
        logger.exception("%s failed", what)
        raise ApiError(502, "upstream_error", "YouTube Music request failed") from exc


@app.get("/health", response_model=HealthBody)
async def health() -> HealthBody:
    return HealthBody(status="ok")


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
    settings: SettingsDep,
    video_id: Annotated[str, Query(alias="videoId")] = "",
    limit: Annotated[int | None, Query(ge=1, le=MAX_LIMIT)] = None,
) -> list[Song]:
    vid = video_id.strip()
    if not VIDEO_ID_RE.match(vid):
        raise ApiError(400, "invalid_video_id", "query parameter 'videoId' must be an 11-character YouTube ID")
    n = limit or settings.radio_default_limit

    # Ask for one extra because the seed track usually comes back first and is excluded.
    raw = await call_upstream(
        lambda: ytm.get_watch_playlist(videoId=vid, radio=True, limit=n + 1), settings, "radio"
    )
    tracks = raw.get("tracks", []) if isinstance(raw, dict) else []
    return normalize(tracks, max_seconds=settings.max_duration_seconds, limit=n, exclude={vid})
