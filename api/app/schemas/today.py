"""Today request and response bodies."""

from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.cards import CardOut
from app.schemas.common import Position

# Bounded so that the next day, and times on it in any zone, can still be represented.
Day = Annotated[date, Field(ge=date(1970, 1, 1), le=date(9998, 12, 31))]


class TodayPin(BaseModel):
    """Body of POST /api/today/items."""

    model_config = ConfigDict(extra="forbid")

    card_id: UUID
    day: Day
    # Null or absent: a new pin goes to the end of the day; an existing one stays put.
    rank: Position | None = None


class TodayDone(BaseModel):
    """Body of POST /api/today/items/{day}/{card_id}/done."""

    model_config = ConfigDict(extra="forbid")

    version: int
    rank: Position | None = None


class TodayTomorrow(BaseModel):
    """Body of POST /api/today/items/{day}/{card_id}/tomorrow."""

    model_config = ConfigDict(extra="forbid")

    # The card's version; only checked when its due date has to move.
    version: int


class TodayItemOut(BaseModel):
    """One of the caller's pins."""

    model_config = ConfigDict(from_attributes=True)

    card_id: UUID
    day: date
    rank: float
    done_at: datetime | None


class TodayCardOut(BaseModel):
    """A pin together with its card, for the writes that can change both."""

    item: TodayItemOut
    card: CardOut
