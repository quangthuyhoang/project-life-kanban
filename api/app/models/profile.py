"""ORM mirror of public.profiles (one row per auth user, created by the signup trigger)."""

import uuid
from datetime import datetime

from sqlalchemy import DateTime
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class Profile(Base):
    """A user's display profile."""

    __tablename__ = "profiles"
    # Explicit schema so queries do not depend on the connection's search_path.
    __table_args__ = {"schema": "public"}

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    display_name: Mapped[str]
    avatar_url: Mapped[str | None]
    timezone: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
