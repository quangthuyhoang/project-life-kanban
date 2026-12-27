"""Async SQLAlchemy engine, session factory and the FastAPI session dependency."""

from collections.abc import AsyncIterator
from uuid import uuid4

from fastapi import Request
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import Settings
from app.db_redaction import redact_errors

TRANSACTION_POOLER_PORT = 6543


def create_engine(settings: Settings) -> AsyncEngine:
    """Build the async engine for `settings.supabase_db_url` (connects lazily)."""
    url = make_url(settings.supabase_db_url)
    connect_args: dict[str, object] = {}
    if url.port == TRANSACTION_POOLER_PORT:
        # The Supabase transaction pooler (pgbouncer) may give each transaction a different
        # backend connection, so prepared statements cannot be reused or safely named. Turn off
        # both statement caches (asyncpg's and SQLAlchemy's adapter's) and give every statement
        # a unique name so names never collide on a shared backend (SQLAlchemy docs: "Prepared
        # Statement Name with PGBouncer").
        connect_args = {
            "statement_cache_size": 0,
            "prepared_statement_cache_size": 0,
            "prepared_statement_name_func": lambda: f"__asyncpg_{uuid4()}__",
        }
    # Exceptions reach the logs, so they must not carry card contents.
    engine = create_async_engine(
        url,
        pool_pre_ping=True,
        pool_size=5,
        connect_args=connect_args,
        hide_parameters=True,
    )
    redact_errors(engine)
    return engine


def create_session_factory(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    """Build the session factory; objects stay readable after commit."""
    return async_sessionmaker(engine, expire_on_commit=False)


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    """Yield one session per request from the factory created in the app lifespan."""
    factory: async_sessionmaker[AsyncSession] = request.app.state.session_factory
    async with factory() as session:
        yield session
