"""Float positions of cards in a column and columns on a board. Callers hold the project lock."""

from uuid import UUID

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.models.board_column import BoardColumn
from app.models.card import Card

POSITION_STEP = 1000.0
# Neighbours closer than this leave too little room for further midpoints.
MIN_GAP = 1e-6
# Far beyond this, doubles are too coarse to hold MIN_GAP apart.
MAX_POSITION = 1e9


async def end_position(session: AsyncSession, column_id: UUID) -> float:
    """A position after every card currently in the column."""
    return await _after_last(session, Card.position, Card.column_id == column_id)


async def end_column_position(session: AsyncSession, project_id: UUID) -> float:
    """A position after every column currently on the project's board."""
    return await _after_last(session, BoardColumn.position, BoardColumn.project_id == project_id)


async def renumber_if_crowded(session: AsyncSession, card: Card) -> None:
    """Respace the card's column when the card just placed has no room next to it."""
    await _respace_if_crowded(session, Card, card, Card.column_id == card.column_id)


async def renumber_columns_if_crowded(session: AsyncSession, column: BoardColumn) -> None:
    """Respace the board's columns when the column just placed has no room next to it."""
    siblings = BoardColumn.project_id == column.project_id
    await _respace_if_crowded(session, BoardColumn, column, siblings)


async def _after_last(
    session: AsyncSession, position: InstrumentedAttribute[float], siblings: ColumnElement[bool]
) -> float:
    last = await session.scalar(select(func.max(position)).where(siblings))
    return POSITION_STEP if last is None else last + POSITION_STEP


async def _respace_if_crowded[Row: (Card, BoardColumn)](
    session: AsyncSession, model: type[Row], placed: Row, siblings: ColumnElement[bool]
) -> None:
    """Space the siblings evenly if `placed` is too close to one or too far out.

    Order is preserved; a row placed exactly on another one goes before it. Writes no events.
    """
    crowded = await session.scalar(
        select(model.id)
        .where(
            siblings,
            model.id != placed.id,
            func.abs(model.position - placed.position) < MIN_GAP,
        )
        .limit(1)
    )
    if crowded is None and abs(placed.position) <= MAX_POSITION:
        return
    in_order = (
        select(model)
        .where(siblings)
        .order_by(model.position, model.id != placed.id, model.created_at, model.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    for index, row in enumerate(await session.scalars(in_order), start=1):
        row.position = index * POSITION_STEP
    await session.flush()
