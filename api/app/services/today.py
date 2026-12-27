"""A person's own Today list: pin, unpin, done and tomorrow.

Every query is filtered on the caller's `user_id`: nobody reads or changes another's list.
Pins are private, so they take no project lock and write no card_events. Done and a due date
change are card writes: they go through the card service, which locks and logs.
One person's writes run one at a time (ARCHITECTURE §11, "Locks"), so a function here must
come before any other write in its transaction.
Every function flushes but never commits: the caller owns the transaction.
"""

from datetime import UTC, date, datetime, timedelta, tzinfo
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import NotFoundError
from app.models.card import Card
from app.models.enums import EventOrigin, MemberRole
from app.models.profile import Profile
from app.models.today_item import TodayItem
from app.permissions import ROLE_ACTIONS, Action, get_role, require
from app.schemas.cards import CardUpdate
from app.services.card_order import position_after, respace_if_crowded
from app.services.cards import complete_card, update_card

# First key of the per-user advisory lock, so it cannot collide with other advisory locks.
TODAY_LOCK_NAMESPACE = 0x746F6479


async def pin_card(
    session: AsyncSession, *, user_id: UUID, card_id: UUID, day: date, rank: float | None = None
) -> TodayItem:
    """Put a card on the caller's list, or re-rank it. Without a rank a pin stays where it is."""
    await _lock_list(session, user_id)
    await _require_visible(session, card_id, user_id)
    return await _save_pin(session, user_id=user_id, card_id=card_id, day=day, rank=rank)


async def unpin_card(session: AsyncSession, *, user_id: UUID, card_id: UUID, day: date) -> None:
    """Take a card off the caller's list for a day; repeating it changes nothing.

    Unfinished pins of earlier days go too, or the card would carry over and come back.
    """
    await _lock_list(session, user_id)
    await _require_visible(session, card_id, user_id)
    await _delete_unfinished_before(session, user_id=user_id, card_id=card_id, day=day)
    await _delete_pin(session, user_id=user_id, card_id=card_id, day=day)


async def finish_card(
    session: AsyncSession,
    *,
    user_id: UUID,
    origin: EventOrigin,
    card_id: UUID,
    day: date,
    version: int,
    rank: float | None = None,
) -> tuple[TodayItem, Card]:
    """Complete the card and check it off on the caller's list, pinning it if it was not."""
    await _lock_list(session, user_id)
    card = await complete_card(
        session, user_id=user_id, origin=origin, card_id=card_id, version=version
    )
    item = await _save_pin(
        session,
        user_id=user_id,
        card_id=card_id,
        day=day,
        rank=rank,
        done_at=datetime.now(UTC),
    )
    return item, card


async def move_to_tomorrow(
    session: AsyncSession,
    *,
    user_id: UUID,
    origin: EventOrigin,
    card_id: UUID,
    day: date,
    version: int,
) -> tuple[TodayItem, Card]:
    """Move the pin to the next day, and with it the due date of a card that is due by `day`.

    A caller who may not edit the card moves only their pin. `version` is checked only when
    the due date has to change. Unfinished pins of earlier days are removed. Returns the next
    day's pin.
    """
    await _lock_list(session, user_id)
    card, role = await _require_visible(session, card_id, user_id)
    next_day = day + timedelta(days=1)

    if card.due_at is not None and Action.EDIT_CARD in ROLE_ACTIONS[role]:
        profile = await session.get_one(Profile, user_id)
        zone = ZoneInfo(profile.timezone)
        if card.due_at.astimezone(zone).date() <= day:
            # First, so card writes keep their lock order: project, card, then list rows.
            card = await update_card(
                session,
                user_id=user_id,
                origin=origin,
                card_id=card_id,
                data=CardUpdate(version=version, due_at=same_time_on(card.due_at, next_day, zone)),
            )

    await _delete_unfinished_before(session, user_id=user_id, card_id=card_id, day=day)
    await _delete_pin(session, user_id=user_id, card_id=card_id, day=day)
    item = await _save_pin(session, user_id=user_id, card_id=card_id, day=next_day, rank=None)
    return item, card


def same_time_on(moment: datetime, day: date, zone: tzinfo) -> datetime:
    """The instant on `day` that reads the same on a clock in `zone` as `moment` does.

    A time that happens twice on `day` means the first one. A time that the clocks skip is
    read one hour later, or one hour earlier when later would already be the next day.
    """
    wall_time = moment.astimezone(zone).time().replace(fold=0)
    moved = datetime.combine(day, wall_time, zone)
    # Through UTC, because a skipped time only shows where it lands after a round trip.
    if moved.astimezone(UTC).astimezone(zone).date() != day:
        moved = moved.replace(fold=1)
    return moved.astimezone(UTC)


async def _lock_list(session: AsyncSession, user_id: UUID) -> None:
    """Make the user's Today writes wait for each other until commit. Must be the first lock."""
    key = func.hashtext(str(user_id))
    await session.execute(select(func.pg_advisory_xact_lock(TODAY_LOCK_NAMESPACE, key)))
    # Pins reference the profile. Held from the start, deleting the account waits for this write
    # instead of deadlocking with it.
    await session.execute(
        select(Profile.id).where(Profile.id == user_id).with_for_update(read=True, key_share=True)
    )


async def _lock_day(session: AsyncSession, user_id: UUID, day: date) -> None:
    """Lock the user's pins for the day in key order, as reopening cards does (today_marks)."""
    await session.execute(
        select(TodayItem.card_id)
        .where(TodayItem.user_id == user_id, TodayItem.day == day)
        .order_by(TodayItem.card_id)
        .with_for_update()
    )


async def _require_visible(
    session: AsyncSession, card_id: UUID, user_id: UUID
) -> tuple[Card, MemberRole]:
    """The card and the caller's role in its project; NotFoundError for non-members."""
    card = await session.get(Card, card_id, populate_existing=True)
    if card is None:
        raise NotFoundError("card not found")
    role = await get_role(session, card.project_id, user_id)
    return card, require(role, Action.VIEW, resource="card")


async def _save_pin(
    session: AsyncSession,
    *,
    user_id: UUID,
    card_id: UUID,
    day: date,
    rank: float | None,
    done_at: datetime | None = None,
) -> TodayItem:
    """Insert or update one pin. An existing pin keeps its first done_at."""
    await _lock_day(session, user_id, day)
    new_rank = await _end_rank(session, user_id, day) if rank is None else rank
    statement = insert(TodayItem).values(
        user_id=user_id, day=day, card_id=card_id, rank=new_rank, done_at=done_at
    )
    statement = statement.on_conflict_do_update(
        index_elements=[TodayItem.user_id, TodayItem.day, TodayItem.card_id],
        set_={
            "rank": TodayItem.rank if rank is None else statement.excluded.rank,
            "done_at": func.coalesce(TodayItem.done_at, statement.excluded.done_at),
        },
    ).returning(TodayItem)
    item = (await session.scalars(statement, execution_options={"populate_existing": True})).one()
    await _renumber_if_crowded(session, item)
    return item


async def _delete_pin(session: AsyncSession, *, user_id: UUID, card_id: UUID, day: date) -> None:
    await session.execute(
        delete(TodayItem).where(
            TodayItem.user_id == user_id, TodayItem.day == day, TodayItem.card_id == card_id
        )
    )


async def _delete_unfinished_before(
    session: AsyncSession, *, user_id: UUID, card_id: UUID, day: date
) -> None:
    """Drop the card's unchecked pins of days before `day`.

    Call it before touching the day's own pin, so rows are locked in day order. Reopening cards
    locks only checked pins, so the two never wait on each other here.
    """
    await session.execute(
        delete(TodayItem).where(
            TodayItem.user_id == user_id,
            TodayItem.card_id == card_id,
            TodayItem.day < day,
            TodayItem.done_at.is_(None),
        )
    )


async def _end_rank(session: AsyncSession, user_id: UUID, day: date) -> float:
    """A rank after every card on the caller's list for the day."""
    return await position_after(
        session, TodayItem.rank, TodayItem.user_id == user_id, TodayItem.day == day
    )


async def _renumber_if_crowded(session: AsyncSession, item: TodayItem) -> None:
    """Respace the caller's day when the pin just saved has no room next to it."""
    await respace_if_crowded(
        session,
        TodayItem,
        item,
        TodayItem.user_id == item.user_id,
        TodayItem.day == item.day,
        key=TodayItem.card_id,
        position=TodayItem.rank,
    )
