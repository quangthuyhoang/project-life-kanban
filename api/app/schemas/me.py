"""Response body for GET /api/me."""

from uuid import UUID

from pydantic import BaseModel


class MeOut(BaseModel):
    """The signed-in user's identity (from the token) and profile (from the database)."""

    id: UUID
    email: str | None
    display_name: str
    avatar_url: str | None
    timezone: str
