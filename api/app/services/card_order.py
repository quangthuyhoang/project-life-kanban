"""Float positions of cards within a column. Callers must hold the project lock."""

from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.card import Card

POSITION_STEP = 1000.0
# Neighbours closer than this leave too little room for further midpoints.
MIN_GAP = 1e-6
# Far beyond this, doubles are too coarse to hold MIN_GAP apart.
MAX_POSITION = 1e9


async def end_position(session: AsyncSession, column_id: UUID) -> float:
    """A position after every card currently in the column."""
    last = await session.scalar(select(func.max(Card.position)).where(Card.column_id == column_id))
    return POSITION_STEP if last is None else last + POSITION_STEP


async def renumber_if_crowded(session: AsyncSession, card: Card) -> None:
    """Respace the card's column when the card just placed has no room next to it.

    Order is preserved; a card placed exactly on another one goes before it. Writes no events.
    """
    crowded = await session.scalar(
        select(Card.id)
        .where(
            Card.column_id == card.column_id,
            Card.id != card.id,
            func.abs(Card.position - card.position) < MIN_GAP,
        )
        .limit(1)
    )
    if crowded is None and abs(card.position) <= MAX_POSITION:
        return
    in_order = (
        select(Card)
        .where(Card.column_id == card.column_id)
        .order_by(Card.position, Card.id != card.id, Card.created_at, Card.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    for index, row in enumerate(await session.scalars(in_order), start=1):
        row.position = index * POSITION_STEP
    await session.flush()
