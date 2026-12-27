"""Health endpoint used by the home server, Docker and smoke tests."""

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app import __version__
from app.config import get_settings
from app.routers.common import Session
from app.services.health import is_database_reachable

router = APIRouter()


@router.get("/health")
async def health(session: Session) -> JSONResponse:
    """Report API and database status: 200 when both are up, 503 when the DB is not."""
    is_db_ok = await is_database_reachable(session)
    body = {
        "status": "ok" if is_db_ok else "degraded",
        "db": "ok" if is_db_ok else "error",
        "env": get_settings().app_env,
        "version": __version__,
    }
    return JSONResponse(body, status_code=200 if is_db_ok else 503)
