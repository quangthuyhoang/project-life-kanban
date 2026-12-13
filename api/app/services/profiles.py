"""Profile lookups."""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.profile import Profile


async def get_profile(session: AsyncSession, user_id: UUID) -> Profile | None:
    """Return the profile for `user_id`, or None if it does not exist."""
    return await session.get(Profile, user_id)
