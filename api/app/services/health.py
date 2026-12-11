"""Database reachability check used by /health."""

import asyncio
import logging

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

log = logging.getLogger(__name__)

DB_CHECK_TIMEOUT_SECONDS = 2.0


async def is_database_reachable(session: AsyncSession) -> bool:
    """Run `select 1` and report success; never raises.

    The session connects lazily, so the timeout covers connecting as well as the query.
    """
    try:
        async with asyncio.timeout(DB_CHECK_TIMEOUT_SECONDS):
            await session.execute(text("select 1"))
    except Exception:
        log.exception("database health check failed")
        return False
    return True
