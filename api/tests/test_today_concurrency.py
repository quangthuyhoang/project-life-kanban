"""Overlapping Today writes on separate real connections. Rows are committed, then deleted."""

import asyncio
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import date, timedelta

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db import create_session_factory
from app.models.card import Card
from app.models.enums import ColumnCategory, EventOrigin, MemberRole
from app.models.today_item import TodayItem
from app.schemas.cards import CardUpdate
from app.schemas.columns import ColumnUpdate
from app.services import today
from app.services.cards import update_card
from app.services.columns import update_column
from app.services.today_marks import clear_done_marks
from tests.factories import (
    BLOCKED_AFTER_SECONDS,
    Board,
    Sessions,
    Write,
    committed_board,
    make_card,
    run_second_while_first_is_open,
    today_pins,
)

pytestmark = pytest.mark.db

DAY = date(2027, 1, 10)

NOT_BLOCKED_WITHIN_SECONDS = 15


@pytest.fixture
def sessions(db_engine: AsyncEngine) -> Sessions:
    return create_session_factory(db_engine)


@pytest.fixture
async def board(sessions: Sessions) -> AsyncIterator[Board]:
    async with committed_board(sessions) as board:
        yield board


async def new_cards(
    sessions: Sessions, board: Board, count: int, column: str = "to-do"
) -> list[Card]:
    """Committed cards, ordered by id."""
    async with sessions.begin() as session:
        cards = [await make_card(session, board, column) for _ in range(count)]
    return sorted(cards, key=lambda card: card.id)


def pin(user_id: uuid.UUID, card: Card, day: date = DAY, rank: float | None = None) -> Write:
    async def write(session: AsyncSession) -> None:
        await today.pin_card(session, user_id=user_id, card_id=card.id, day=day, rank=rank)

    return write


def today_write(name: str, user_id: uuid.UUID, card: Card, day: date) -> Write:
    async def write(session: AsyncSession) -> None:
        match name:
            case "pin":
                await pin(user_id, card, day)(session)
            case "unpin":
                await today.unpin_card(session, user_id=user_id, card_id=card.id, day=day)
            case "done":
                await today.finish_card(
                    session,
                    user_id=user_id,
                    origin=EventOrigin.USER,
                    card_id=card.id,
                    day=day,
                    version=card.version,
                )
            case _:
                await today.move_to_tomorrow(
                    session,
                    user_id=user_id,
                    origin=EventOrigin.USER,
                    card_id=card.id,
                    day=day,
                    version=card.version,
                )

    return write


async def assert_not_blocked(sessions: Sessions, write: Write) -> None:
    # Generous: a blocked write would wait for ever, and a busy machine must not look like one.
    async with asyncio.timeout(NOT_BLOCKED_WITHIN_SECONDS):
        async with sessions.begin() as session:
            await write(session)


@pytest.mark.parametrize("second", ["pin", "unpin", "done", "tomorrow"])
async def test_one_persons_today_writes_wait_for_each_other(
    sessions: Sessions, board: Board, second: str
) -> None:
    a, b = await new_cards(sessions, board, 2)

    # Different cards and days: only the per-user lock can make the second one wait.
    await run_second_while_first_is_open(
        sessions,
        pin(board.owner, a),
        today_write(second, board.owner, b, DAY + timedelta(days=5)),
    )


async def test_different_people_do_not_wait_for_each_other(
    sessions: Sessions, board: Board
) -> None:
    [card] = await new_cards(sessions, board, 1)

    async with sessions.begin() as session:
        await pin(board.owner, card)(session)
        await assert_not_blocked(sessions, pin(board.users[MemberRole.EDITOR], card))


async def test_simultaneous_swipes_to_tomorrow_get_distinct_ranks(
    sessions: Sessions, board: Board
) -> None:
    cards = await new_cards(sessions, board, 4)

    async def swipe(card: Card) -> None:
        async with sessions.begin() as session:
            await today_write("tomorrow", board.owner, card, DAY)(session)

    await asyncio.gather(*(swipe(card) for card in cards))

    async with sessions() as session:
        assert [item.rank for item in await today_pins(session, board.owner)] == [
            1000,
            2000,
            3000,
            4000,
        ]


def pause_before(monkeypatch: pytest.MonkeyPatch, name: str) -> tuple[asyncio.Event, asyncio.Event]:
    """Hold the first call of `today.<name>`; returns (reached, release)."""
    reached, release = asyncio.Event(), asyncio.Event()
    original: Callable[..., Awaitable[object]] = getattr(today, name)

    async def paused(*args: object, **kwargs: object) -> object:
        if not reached.is_set():
            reached.set()
            await release.wait()
        return await original(*args, **kwargs)

    monkeypatch.setattr(today, name, paused)
    return reached, release


async def commit(sessions: Sessions, write: Write) -> None:
    async with sessions.begin() as session:
        await write(session)


async def test_re_ranking_while_a_column_reopens_its_cards_does_not_deadlock(
    sessions: Sessions, board: Board, monkeypatch: pytest.MonkeyPatch
) -> None:
    low, high = await new_cards(sessions, board, 2)
    for card, rank in ((low, 1.0), (high, 2.0)):
        await commit(sessions, pin(board.owner, card, rank=rank))
        await commit(sessions, today_write("done", board.owner, card, DAY))

    async def keep_a_done_column_and_reopen(session: AsyncSession) -> None:
        for slug, category in (("backlog", ColumnCategory.DONE), ("done", ColumnCategory.TODO)):
            await update_column(
                session,
                user_id=board.owner,
                origin=EventOrigin.USER,
                column_id=board.columns[slug],
                data=ColumnUpdate(category=category),
            )

    # The re-rank holds the higher row, then needs the lower one to renumber.
    reached, release = pause_before(monkeypatch, "_renumber_if_crowded")
    rerank = asyncio.create_task(commit(sessions, pin(board.owner, high, rank=1.0)))
    await reached.wait()
    reopen = asyncio.create_task(commit(sessions, keep_a_done_column_and_reopen))
    try:
        done, _ = await asyncio.wait({reopen}, timeout=BLOCKED_AFTER_SECONDS)
        assert not done
    finally:
        release.set()  # a failure here must not leave the held transaction open
    await asyncio.gather(rerank, reopen)

    async with sessions() as session:
        pins = await today_pins(session, board.owner)
    assert [(item.card_id, item.done_at) for item in pins] == [(high.id, None), (low.id, None)]


def lock_pin(card: Card) -> Write:
    """Lock the card's pin, failing at once if another transaction holds it."""

    async def write(session: AsyncSession) -> None:
        await session.execute(
            select(TodayItem.card_id)
            .where(TodayItem.card_id == card.id)
            .with_for_update(nowait=True)
        )

    return write


async def pins_stored_high_key_first(
    sessions: Sessions, board: Board, *, done: bool = False
) -> tuple[Card, Card]:
    """Two pins on one day, returned as (low, high) by card id.

    The higher key is stored first, so reading them without an order would lock it first.
    """
    low, high = await new_cards(sessions, board, 2)
    async with sessions.begin() as session:
        for card, rank in ((high, 2000), (low, 1000)):
            done_at = card.created_at if done else None
            session.add(
                TodayItem(user_id=board.owner, day=DAY, card_id=card.id, rank=rank, done_at=done_at)
            )
            await session.flush()
    return low, high


async def assert_takes_low_before_high(
    sessions: Sessions, low: Card, high: Card, write: Write
) -> None:
    """While the low row is held, `write` waits for it without having locked the high one."""
    async with sessions.begin() as holder:
        await lock_pin(low)(holder)
        task = asyncio.create_task(commit(sessions, write))
        done, _ = await asyncio.wait({task}, timeout=BLOCKED_AFTER_SECONDS)
        assert not done
        await commit(sessions, lock_pin(high))
    await task


async def test_unchecking_takes_the_rows_in_key_order(sessions: Sessions, board: Board) -> None:
    low, high = await pins_stored_high_key_first(sessions, board, done=True)

    async def uncheck(session: AsyncSession) -> None:
        await clear_done_marks(session, [low.id, high.id])

    await assert_takes_low_before_high(sessions, low, high, uncheck)


async def test_a_today_write_takes_the_days_rows_in_key_order(
    sessions: Sessions, board: Board
) -> None:
    low, high = await pins_stored_high_key_first(sessions, board)
    [third] = await new_cards(sessions, board, 1)

    await assert_takes_low_before_high(sessions, low, high, pin(board.owner, third))


@pytest.mark.parametrize("write", ["edit", "recategorise", "renumber"])
async def test_a_new_pin_does_not_wait_for_a_write_to_its_card(
    sessions: Sessions, board: Board, write: str
) -> None:
    async with sessions.begin() as session:
        pinned = await make_card(session, board, position=1.0)
        await make_card(session, board, position=2.0)
        moving = await make_card(session, board, "backlog")

    async def card_write(session: AsyncSession) -> None:
        match write:
            case "recategorise":
                await update_column(
                    session,
                    user_id=board.owner,
                    origin=EventOrigin.USER,
                    column_id=board.columns["to-do"],
                    data=ColumnUpdate(category=ColumnCategory.DONE),
                )
            case _:
                # "edit" writes the pinned card; "renumber" only locks it as a neighbour.
                card, changes = (
                    (pinned, {"title": "new"})
                    if write == "edit"
                    else (moving, {"column_id": board.columns["to-do"], "position": 1.0 + 1e-9})
                )
                await update_card(
                    session,
                    user_id=board.owner,
                    origin=EventOrigin.USER,
                    card_id=card.id,
                    data=CardUpdate.model_validate({"version": 1, **changes}),
                )

    async with sessions.begin() as session:
        await card_write(session)
        await assert_not_blocked(sessions, pin(board.users[MemberRole.VIEWER], pinned))


async def test_deleting_an_account_waits_for_its_own_today_write(
    sessions: Sessions, board: Board, monkeypatch: pytest.MonkeyPatch
) -> None:
    [card] = await new_cards(sessions, board, 1)
    viewer = board.users[MemberRole.VIEWER]

    async def delete_account(session: AsyncSession) -> None:
        await session.execute(text("delete from auth.users where id = :id"), {"id": viewer})

    reached, release = pause_before(monkeypatch, "_save_pin")
    pinning = asyncio.create_task(commit(sessions, pin(viewer, card)))
    await reached.wait()
    deleting = asyncio.create_task(commit(sessions, delete_account))
    try:
        done, _ = await asyncio.wait({deleting}, timeout=BLOCKED_AFTER_SECONDS)
        assert not done
    finally:
        release.set()  # a failure here must not leave the held transaction open

    await asyncio.gather(pinning, deleting)
