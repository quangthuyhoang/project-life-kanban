"""ORM mirrors of public.projects and public.project_members."""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, FetchedValue
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.enums import MemberRole, ProjectKind, pg_enum


class Project(Base):
    """A board and the sharing boundary."""

    __tablename__ = "projects"
    __table_args__ = {"schema": "public"}

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    name: Mapped[str]
    kind: Mapped[ProjectKind] = mapped_column(
        pg_enum("project_kind"), server_default=FetchedValue()
    )
    color: Mapped[str] = mapped_column(server_default=FetchedValue())
    icon: Mapped[str | None]
    is_private_inbox: Mapped[bool] = mapped_column(server_default=FetchedValue())
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Null once the author's account is deleted.
    created_by: Mapped[uuid.UUID | None]
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue()
    )


class ProjectMember(Base):
    """Who can see a project and with which role."""

    __tablename__ = "project_members"
    __table_args__ = {"schema": "public"}

    project_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    role: Mapped[MemberRole] = mapped_column(pg_enum("member_role"))
    added_by: Mapped[uuid.UUID | None]
    added_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue()
    )
