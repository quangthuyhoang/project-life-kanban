"""Application settings loaded from environment variables and api/.env."""

from functools import lru_cache
from typing import Annotated, Any, Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    """Typed settings; every field maps to an env var of the same name (upper-case)."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_env: Literal["local", "home", "prod"] = "local"
    # NoDecode: accept a plain comma-separated string instead of requiring JSON.
    cors_origins: Annotated[list[str], NoDecode] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        # `npm run preview` (production build with the service worker).
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ]
    supabase_url: str = "http://127.0.0.1:54321"
    supabase_db_url: str = "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres"
    supabase_jwt_secret: str | None = None
    jwt_audience: str = "authenticated"

    @field_validator("supabase_url")
    @classmethod
    def strip_trailing_slash(cls, value: str) -> str:
        """A trailing slash would break the JWKS URL and the token issuer match."""
        return value.rstrip("/")

    @field_validator("cors_origins", mode="before")
    @classmethod
    def split_origins(cls, value: Any) -> Any:
        if isinstance(value, str):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value


@lru_cache
def get_settings() -> Settings:
    """Return the process-wide settings, built once."""
    return Settings()
