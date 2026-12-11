"""Integration tests against local Supabase (skipped automatically when it is not running)."""

import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.models.profile import Profile

pytestmark = pytest.mark.db


async def test_health_reports_db_ok_against_real_database(live_client: AsyncClient) -> None:
    response = await live_client.get("/health")
    assert response.status_code == 200
    assert response.json()["db"] == "ok"


async def test_profile_created_by_signup_trigger_is_selectable(
    db_connection: AsyncConnection,
) -> None:
    user_id = uuid.uuid4()
    await db_connection.execute(
        text("insert into auth.users (id, email) values (:id, :email)"),
        {"id": user_id, "email": f"{user_id}@example.test"},
    )
    session = AsyncSession(bind=db_connection, expire_on_commit=False)
    profile = await session.get(Profile, user_id)
    assert profile is not None
    assert profile.display_name == f"{user_id}"
    assert profile.avatar_url is None
    assert profile.created_at.tzinfo is not None
    assert profile.updated_at.tzinfo is not None
