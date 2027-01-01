"""FastAPI application factory: lifespan, CORS and router wiring."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from urllib.parse import urlparse

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import __version__
from app.auth import create_jwk_client
from app.config import Settings, get_settings
from app.db import create_engine, create_session_factory
from app.logging_config import configure_logging
from app.routers import cards, columns, comments, health, invites, me, projects, today
from app.routers.errors import register_error_handlers

log = logging.getLogger(__name__)

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def warn_if_loopback_supabase(settings: Settings) -> None:
    """Warn when a deployed app points at local Supabase: cloud tokens would be rejected."""
    host = urlparse(settings.supabase_url).hostname
    if settings.app_env != "local" and host in LOOPBACK_HOSTS:
        log.warning(
            "APP_ENV=%s but SUPABASE_URL host is %s; tokens from the cloud project "
            "will be rejected (issuer mismatch)",
            settings.app_env,
            host,
        )


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Start and stop long-lived resources."""
    warn_if_loopback_supabase(get_settings())
    # The engine connects lazily, so the app starts even when the database is down.
    engine = create_engine(get_settings())
    app.state.engine = engine
    app.state.session_factory = create_session_factory(engine)
    app.state.jwk_client = create_jwk_client(get_settings())
    # Start: MCP session manager and outbox worker (later phases).
    yield
    # Stop: MCP session manager and worker here (later phases).
    await engine.dispose()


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
    app.include_router(me.router)
    app.include_router(cards.router)
    app.include_router(projects.router)
    app.include_router(columns.router)
    app.include_router(comments.router)
    app.include_router(today.router)
    app.include_router(invites.router)
    register_error_handlers(app)
    return app


app = create_app()
