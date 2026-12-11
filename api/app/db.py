"""Async SQLAlchemy engine, session factory and the FastAPI session dependency."""

from collections.abc import AsyncIterator

from fastapi import Request
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import Settings

TRANSACTION_POOLER_PORT = 6543


def create_engine(settings: Settings) -> AsyncEngine:
    """Build the async engine for `settings.supabase_db_url` (connects lazily)."""
    url = make_url(settings.supabase_db_url)
    connect_args: dict[str, int] = {}
    if url.port == TRANSACTION_POOLER_PORT:
        # The Supabase transaction pooler (pgbouncer) hands each statement to any backend
        # connection, so asyncpg's server-side prepared statements would vanish or collide.
        connect_args["statement_cache_size"] = 0
    return create_async_engine(url, pool_pre_ping=True, pool_size=5, connect_args=connect_args)


def create_session_factory(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    """Build the session factory; objects stay readable after commit."""
    return async_sessionmaker(engine, expire_on_commit=False)


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    """Yield one session per request from the factory created in the app lifespan."""
    factory: async_sessionmaker[AsyncSession] = request.app.state.session_factory
    async with factory() as session:
        yield session
