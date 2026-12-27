"""The change log: one card_events row per change, in the caller's transaction."""

from collections.abc import Mapping
from uuid import UUID

from pydantic_core import to_jsonable_python
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.card import CardEvent
from app.models.enums import EventKind, EventOrigin

# field name -> (old value, new value)
type Changes = Mapping[str, tuple[object, object]]


def record_card_event(
    session: AsyncSession,
    *,
    card_id: UUID,
    project_id: UUID,
    actor_id: UUID,
    origin: EventOrigin,
    kind: EventKind,
    changes: Changes,
) -> None:
    """Add an event to the session; it commits or rolls back with the change it describes."""
    diff = {field: {"from": old, "to": new} for field, (old, new) in changes.items()}
    session.add(
        CardEvent(
            card_id=card_id,
            project_id=project_id,
            actor_id=actor_id,
            origin=origin,
            kind=kind,
            diff=to_jsonable_python(diff),
        )
    )
