"""ORM mirror of public.comments."""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, FetchedValue
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.enums import CommentAuthor, CommentKind, pg_enum


class Comment(Base):
    """A note on a card, or a question from Claude and its answer."""

    __tablename__ = "comments"
    __table_args__ = {"schema": "public"}

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    project_id: Mapped[uuid.UUID]
    card_id: Mapped[uuid.UUID]
    author_type: Mapped[CommentAuthor] = mapped_column(pg_enum("comment_author"))
    # Null once the author's account is deleted.
    author_id: Mapped[uuid.UUID | None]
    kind: Mapped[CommentKind] = mapped_column(
        pg_enum("comment_kind"), server_default=FetchedValue()
    )
    body: Mapped[str]
    options: Mapped[list[object] | None] = mapped_column(JSONB(none_as_null=True))
    answer_to: Mapped[uuid.UUID | None]
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue(), server_onupdate=FetchedValue()
    )
