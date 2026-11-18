from functools import lru_cache

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Service configuration, read from environment variables (case-insensitive)."""

    search_timeout_seconds: float = 8.0
    search_default_limit: int = 20
    radio_default_limit: int = 10
    max_duration_seconds: int = 600
    ytm_language: str = "en"
    log_level: str = "info"
    # Optional YouTube Music sign-in (browser headers file from `ytmusicapi browser`, made by
    # scripts/connect-ytmusic.sh). Enables personalized radio, /foryou and private playlists.
    ytm_auth_file: str = ""
    # Extra host names this service answers to (comma-separated); loopback is always allowed.
    # Anything else gets 400, so a web page can't reach it through DNS rebinding.
    allowed_hosts: str = ""


@lru_cache
def get_settings() -> Settings:
    return Settings()
