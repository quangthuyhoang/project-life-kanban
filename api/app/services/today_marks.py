"""The Today "done" marks of cards. Apart from today.py so the card services can use it too."""

from collections.abc import Collection
from uuid import UUID

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.today_item import TodayItem


async def clear_done_marks(session: AsyncSession, card_ids: Collection[UUID]) -> None:
    """Uncheck reopened cards on every user's list, for every day.

    The caller holds the project lock and owns the transaction that reopens the cards.
    """
    await session.execute(
        update(TodayItem)
        .where(TodayItem.card_id.in_(card_ids), TodayItem.done_at.is_not(None))
        .values(done_at=None)
    )
