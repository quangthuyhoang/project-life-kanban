"""ORM mirror of public.board_columns."""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, FetchedValue
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.enums import ColumnCategory, pg_enum


class BoardColumn(Base):
    """One column of a project board."""

    __tablename__ = "board_columns"
    __table_args__ = {"schema": "public"}

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    project_id: Mapped[uuid.UUID]
    name: Mapped[str]
    slug: Mapped[str]
    category: Mapped[ColumnCategory] = mapped_column(pg_enum("column_category"))
    position: Mapped[float]
    wip_limit: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue()
    )
