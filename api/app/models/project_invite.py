"""ORM mirror of public.project_invites."""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, FetchedValue
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.enums import MemberRole, pg_enum


class ProjectInvite(Base):
    """A link that lets its holder join a project; only the token's hash is stored."""

    __tablename__ = "project_invites"
    __table_args__ = {"schema": "public"}

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    project_id: Mapped[uuid.UUID]
    role: Mapped[MemberRole] = mapped_column(pg_enum("member_role"))
    token_hash: Mapped[str]
    locked_email: Mapped[str | None]
    max_uses: Mapped[int]
    uses: Mapped[int] = mapped_column(server_default=FetchedValue())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[uuid.UUID]
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue()
    )
