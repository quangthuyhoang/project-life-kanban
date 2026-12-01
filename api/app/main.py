"""FastAPI application factory: lifespan, CORS and router wiring."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import __version__
from app.config import get_settings
from app.logging_config import configure_logging
from app.routers import health


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Start and stop long-lived resources."""
    # Start: DB engine (#12), MCP session manager and outbox worker (later phases).
    yield
    # Stop: dispose the DB engine, MCP session manager and worker here.


def create_app() -> FastAPI:
    """Build the app from current settings (call get_settings.cache_clear() in tests)."""
    settings = get_settings()
    configure_logging(settings.app_env)

    # Interactive docs are exposed only for local development (ARCHITECTURE §12).
    docs_enabled = settings.app_env == "local"
    app = FastAPI(
        title="Life Kanban API",
        version=__version__,
        lifespan=lifespan,
        docs_url="/docs" if docs_enabled else None,
        redoc_url="/redoc" if docs_enabled else None,
        openapi_url="/openapi.json" if docs_enabled else None,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
        allow_credentials=False,
    )
    app.include_router(health.router)
    return app


app = create_app()
