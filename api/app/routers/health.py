"""Liveness endpoint used by the home server, Docker and smoke tests."""

from fastapi import APIRouter

from app import __version__
from app.config import get_settings

router = APIRouter()


@router.get("/health")
async def health() -> dict[str, str]:
    """Report that the API is up, plus environment and version."""
    return {"status": "ok", "env": get_settings().app_env, "version": __version__}
