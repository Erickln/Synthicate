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


@lru_cache
def get_settings() -> Settings:
    return Settings()
