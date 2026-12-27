"""Float order of cards in a column, columns on a board and pins on a Today list.

Callers hold the lock that serialises writes to the list: the project's, or the user's Today one.
"""

from uuid import UUID

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.models.board_column import BoardColumn
from app.models.card import Card
from app.models.today_item import TodayItem

POSITION_STEP = 1000.0
# Neighbours closer than this leave too little room for further midpoints.
MIN_GAP = 1e-6
# Far beyond this, doubles are too coarse to hold MIN_GAP apart.
MAX_POSITION = 1e9


async def end_position(session: AsyncSession, column_id: UUID) -> float:
    """A position after every card currently in the column."""
    return await position_after(session, Card.position, Card.column_id == column_id)


async def end_column_position(session: AsyncSession, project_id: UUID) -> float:
    """A position after every column currently on the project's board."""
    return await position_after(session, BoardColumn.position, BoardColumn.project_id == project_id)


async def position_after(
    session: AsyncSession,
    position: InstrumentedAttribute[float],
    *siblings: ColumnElement[bool],
) -> float:
    """A position after every sibling."""
    last = await session.scalar(select(func.max(position)).where(*siblings))
    return POSITION_STEP if last is None else last + POSITION_STEP


async def renumber_if_crowded(session: AsyncSession, card: Card) -> None:
    """Respace the card's column when the card just placed has no room next to it."""
    await respace_if_crowded(
        session, Card, card, Card.column_id == card.column_id, key=Card.id, position=Card.position
    )


async def renumber_columns_if_crowded(session: AsyncSession, column: BoardColumn) -> None:
    """Respace the board's columns when the column just placed has no room next to it."""
    await respace_if_crowded(
        session,
        BoardColumn,
        column,
        BoardColumn.project_id == column.project_id,
        key=BoardColumn.id,
        position=BoardColumn.position,
    )


async def respace_if_crowded[Row: (Card, BoardColumn, TodayItem)](
    session: AsyncSession,
    model: type[Row],
    placed: Row,
    *siblings: ColumnElement[bool],
    key: InstrumentedAttribute[UUID],
    position: InstrumentedAttribute[float],
) -> None:
    """Space the siblings evenly if `placed` is too close to one or too far out.

    `key` tells siblings apart and `position` orders them. Order is preserved; a row placed
    exactly on another one goes before it. Writes no events.
    """
    placed_key: UUID = getattr(placed, key.key)
    at: float = getattr(placed, position.key)
    crowded = await session.scalar(
        select(key)
        .where(
            *siblings,
            key != placed_key,
            # Not abs(position - at): that overflows in Postgres for very large values.
            position > at - MIN_GAP,
            position < at + MIN_GAP,
        )
        .limit(1)
    )
    if crowded is None and abs(at) <= MAX_POSITION:
        return
    in_order = (
        select(model)
        .where(*siblings)
        .order_by(position, key != placed_key, model.created_at, key)
        # NO KEY: rows that reference these can still be inserted meanwhile.
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    for index, row in enumerate(await session.scalars(in_order), start=1):
        setattr(row, position.key, index * POSITION_STEP)
    await session.flush()
