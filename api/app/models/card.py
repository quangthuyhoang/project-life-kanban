"""ORM mirrors of public.cards and public.card_events."""

import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, FetchedValue, Identity, SmallInteger
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.enums import CardSource, EventOrigin, SyncState, pg_enum


class Card(Base):
    """A task on a board. `version` and `updated_at` are maintained by database triggers."""

    __tablename__ = "cards"
    __table_args__ = {"schema": "public"}

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    project_id: Mapped[uuid.UUID]
    column_id: Mapped[uuid.UUID]
    title: Mapped[str]
    body_md: Mapped[str] = mapped_column(server_default=FetchedValue())
    position: Mapped[float]
    priority: Mapped[int] = mapped_column(SmallInteger, server_default=FetchedValue())
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    start_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    assignee_id: Mapped[uuid.UUID | None]
    critical: Mapped[bool] = mapped_column(server_default=FetchedValue())
    critical_reason: Mapped[str | None]
    source: Mapped[CardSource] = mapped_column(
        pg_enum("card_source"), server_default=FetchedValue()
    )
    external_ref: Mapped[str | None]
    external_url: Mapped[str | None]
    version: Mapped[int] = mapped_column(
        server_default=FetchedValue(), server_onupdate=FetchedValue()
    )
    # Null once the author's account is deleted.
    created_by: Mapped[uuid.UUID | None]
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue(), server_onupdate=FetchedValue()
    )


class CardEvent(Base):
    """Activity feed entry that doubles as the outbound sync outbox."""

    __tablename__ = "card_events"
    __table_args__ = {"schema": "public"}

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    card_id: Mapped[uuid.UUID | None]
    project_id: Mapped[uuid.UUID]
    actor_id: Mapped[uuid.UUID | None]
    origin: Mapped[EventOrigin] = mapped_column(pg_enum("event_origin"))
    kind: Mapped[str]
    diff: Mapped[dict[str, object]] = mapped_column(JSONB, server_default=FetchedValue())
    sync_state: Mapped[SyncState] = mapped_column(
        pg_enum("sync_state"), server_default=FetchedValue()
    )
    attempts: Mapped[int] = mapped_column(server_default=FetchedValue())
    last_error: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue()
    )
