"""Shared fixtures: a DB-free app client and local-Supabase fixtures that skip when it is down."""

import os
import socket
from collections.abc import AsyncIterator, Iterator

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.config import get_settings
from app.db import create_engine
from app.main import create_app

# Test-only override so the skip path can be exercised without stopping Supabase.
DB_HOST = os.environ.get("TEST_DB_HOST", "127.0.0.1")
DB_PORT = 54322


def is_local_db_reachable() -> bool:
    """Return True when something accepts TCP connections on the local Supabase DB port."""
    try:
        with socket.create_connection((DB_HOST, DB_PORT), timeout=0.5):
            return True
    except OSError:
        return False


def is_settings_db_local() -> bool:
    """Return True only when the configured DB URL is the local Supabase DB.

    Guards against db tests writing to a home or cloud database named in api/.env.
    """
    url = make_url(get_settings().supabase_db_url)
    return url.host == DB_HOST and url.port == DB_PORT


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Skip tests marked `db` unless local Supabase is running and is the configured DB."""
    if is_local_db_reachable() and is_settings_db_local():
        return
    skip = pytest.mark.skip(
        reason=f"local Supabase not reachable on {DB_HOST}:{DB_PORT} or not the configured DB"
    )
    for item in items:
        if "db" in item.keywords:
            item.add_marker(skip)


@pytest.fixture(autouse=True)
def clear_settings_cache() -> Iterator[None]:
    """Rebuild settings per test so monkeypatched env vars take effect."""
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture
async def db_engine() -> AsyncIterator[AsyncEngine]:
    """Engine for the local Supabase database from the default settings."""
    engine = create_engine(get_settings())
    yield engine
    await engine.dispose()


@pytest.fixture
async def db_connection(db_engine: AsyncEngine) -> AsyncIterator[AsyncConnection]:
    """A connection inside a transaction that is always rolled back."""
    async with db_engine.connect() as connection:
        transaction = await connection.begin()
        yield connection
        await transaction.rollback()


@pytest.fixture
async def live_client() -> AsyncIterator[AsyncClient]:
    """Client against the real app with its lifespan running (real engine, no overrides)."""
    app = create_app()
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        yield client
