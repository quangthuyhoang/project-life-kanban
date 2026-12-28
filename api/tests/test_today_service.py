"""Today service against local Supabase: privacy, permissions, ranks, done, tomorrow, reopen."""

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ConflictError, ForbiddenError, NotFoundError
from app.models.card import Card
from app.models.enums import EventKind, EventOrigin, MemberRole
from app.models.profile import Profile
from app.models.today_item import TodayItem
from app.schemas.cards import CardUpdate
from app.services import cards, today
from tests.factories import Board, card_events, make_board, make_card, today_pins

pytestmark = pytest.mark.db

DAY = date(2027, 1, 10)
NEXT_DAY = DAY + timedelta(days=1)
# 12:00 on DAY in Chicago, the default profile timezone.
DUE_ON_DAY = "2027-01-10T18:00:00+00:00"


@pytest.fixture
async def board(db_session: AsyncSession) -> Board:
    return await make_board(db_session)


async def pin(
    session: AsyncSession,
    user_id: uuid.UUID,
    card: Card,
    day: date = DAY,
    rank: float | None = None,
) -> TodayItem:
    return await today.pin_card(session, user_id=user_id, card_id=card.id, day=day, rank=rank)


async def done(
    session: AsyncSession,
    user_id: uuid.UUID,
    card: Card,
    day: date = DAY,
    rank: float | None = None,
    version: int | None = None,
) -> tuple[TodayItem, Card]:
    return await today.finish_card(
        session,
        user_id=user_id,
        origin=EventOrigin.USER,
        card_id=card.id,
        day=day,
        version=card.version if version is None else version,
        rank=rank,
    )


async def tomorrow(
    session: AsyncSession, user_id: uuid.UUID, card: Card, version: int | None = None
) -> tuple[TodayItem, Card]:
    return await today.move_to_tomorrow(
        session,
        user_id=user_id,
        origin=EventOrigin.USER,
        card_id=card.id,
        day=DAY,
        version=card.version if version is None else version,
    )


async def ranks(session: AsyncSession, user_id: uuid.UUID) -> list[tuple[date, uuid.UUID, float]]:
    return [(item.day, item.card_id, item.rank) for item in await today_pins(session, user_id)]


# --- pin and unpin -------------------------------------------------------------


async def test_a_viewer_can_pin_to_the_end_without_logging_anything(
    db_session: AsyncSession, board: Board
) -> None:
    viewer = board.users[MemberRole.VIEWER]
    first, second = await make_card(db_session, board), await make_card(db_session, board)
    events = len(await card_events(db_session, first.id))

    await pin(db_session, viewer, first)
    await pin(db_session, viewer, second)

    assert await ranks(db_session, viewer) == [(DAY, first.id, 1000), (DAY, second.id, 2000)]
    assert len(await card_events(db_session, first.id)) == events


async def test_pinning_again_re_ranks_only_when_a_rank_is_given(
    db_session: AsyncSession, board: Board
) -> None:
    first, second = await make_card(db_session, board), await make_card(db_session, board)
    await pin(db_session, board.owner, first)
    await pin(db_session, board.owner, second)

    kept = await pin(db_session, board.owner, first)
    assert kept.rank == 1000
    moved = await pin(db_session, board.owner, first, rank=2500)

    assert moved.rank == 2500
    assert await ranks(db_session, board.owner) == [(DAY, second.id, 2000), (DAY, first.id, 2500)]


async def test_non_members_get_not_found_from_every_today_write(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board, due_at=DUE_ON_DAY)

    for card_id in (card.id, uuid.uuid4()):
        target = Card(id=card_id, version=1)
        with pytest.raises(NotFoundError, match="^card not found$"):
            await pin(db_session, board.outsider, target)
        with pytest.raises(NotFoundError, match="^card not found$"):
            await today.unpin_card(db_session, user_id=board.outsider, card_id=card_id, day=DAY)
        with pytest.raises(NotFoundError, match="^card not found$"):
            await done(db_session, board.outsider, target)
        with pytest.raises(NotFoundError, match="^card not found$"):
            await tomorrow(db_session, board.outsider, target)

    assert await today_pins(db_session, board.outsider) == []


async def test_unpin_can_be_repeated_and_touches_one_day(
    db_session: AsyncSession, board: Board
) -> None:
    card, other = await make_card(db_session, board), await make_card(db_session, board)
    await pin(db_session, board.owner, card)
    await pin(db_session, board.owner, other)
    await pin(db_session, board.owner, card, NEXT_DAY)

    for _ in range(2):
        await today.unpin_card(db_session, user_id=board.owner, card_id=card.id, day=DAY)

    assert await ranks(db_session, board.owner) == [
        (DAY, other.id, 2000),
        (NEXT_DAY, card.id, 1000),
    ]


async def test_one_persons_writes_never_touch_another_persons_list(
    db_session: AsyncSession, board: Board
) -> None:
    editor = board.users[MemberRole.EDITOR]
    card = await make_card(db_session, board, due_at=DUE_ON_DAY)
    other = await make_card(db_session, board)
    await pin(db_session, board.owner, card, rank=5)
    await pin(db_session, board.owner, other, rank=7)
    await pin(db_session, board.owner, card, NEXT_DAY, rank=9)
    mine = await ranks(db_session, board.owner)

    # A new pin ignores the owner's ranks, and crowding renumbers only the editor's day.
    assert (await pin(db_session, editor, card)).rank == 1000
    await pin(db_session, editor, other, rank=1000)
    await pin(db_session, editor, card, rank=5)
    await today.unpin_card(db_session, user_id=editor, card_id=card.id, day=DAY)
    _, moved = await tomorrow(db_session, editor, card)
    await done(db_session, editor, moved)

    assert await ranks(db_session, board.owner) == mine
    assert [item.done_at for item in await today_pins(db_session, board.owner)] == [None] * 3


@pytest.mark.parametrize("rank", [1000.0, 1000.0 + 1e-9, 1000.0 - 1e-9])
async def test_crowded_ranks_are_renumbered_with_the_placed_pin_first_on_a_tie(
    db_session: AsyncSession, board: Board, rank: float
) -> None:
    first, second = await make_card(db_session, board), await make_card(db_session, board)
    await pin(db_session, board.owner, first, rank=1000)
    await pin(db_session, board.owner, first, NEXT_DAY, rank=7)

    placed = await pin(db_session, board.owner, second, rank=rank)

    order = [second.id, first.id] if rank <= 1000 else [first.id, second.id]
    assert await ranks(db_session, board.owner) == [
        (DAY, order[0], 1000),
        (DAY, order[1], 2000),
        # Another day is not renumbered.
        (NEXT_DAY, first.id, 7),
    ]
    assert placed.rank == (1000 if rank <= 1000 else 2000)


async def test_huge_ranks_are_brought_back_into_range(
    db_session: AsyncSession, board: Board
) -> None:
    first, second = await make_card(db_session, board), await make_card(db_session, board)

    assert (await pin(db_session, board.owner, first, rank=1e308)).rank == 1000
    assert (await pin(db_session, board.owner, second, rank=-1e308)).rank == 1000

    assert await ranks(db_session, board.owner) == [(DAY, second.id, 1000), (DAY, first.id, 2000)]


# --- earlier unfinished pins ---------------------------------------------------

LAST_WEEK = DAY - timedelta(days=7)
YESTERDAY = DAY - timedelta(days=1)


async def pins_of_an_unfinished_card(
    session: AsyncSession, board: Board
) -> tuple[uuid.UUID, Card, Card]:
    """Pins on two earlier days, a checked-off one between them, another card and person."""
    editor = board.users[MemberRole.EDITOR]
    card, other = await make_card(session, board), await make_card(session, board)
    await pin(session, board.owner, card, LAST_WEEK)
    await pin(session, board.owner, card, YESTERDAY)
    checked = await pin(session, board.owner, card, DAY - timedelta(days=3))
    checked.done_at = datetime.now(UTC)
    await session.flush()
    await pin(session, board.owner, other, YESTERDAY)
    await pin(session, editor, card, YESTERDAY)
    return editor, card, other


async def assert_only_unfinished_pins_left(
    session: AsyncSession, board: Board, editor: uuid.UUID, card: Card, other: Card, *kept: date
) -> None:
    mine = {(item.day, item.card_id) for item in await today_pins(session, board.owner)}
    assert mine == {
        (DAY - timedelta(days=3), card.id),
        (YESTERDAY, other.id),
        *((day, card.id) for day in kept),
    }
    assert [item.day for item in await today_pins(session, editor)] == [YESTERDAY]


async def test_unpin_also_removes_the_callers_earlier_unfinished_pins(
    db_session: AsyncSession, board: Board
) -> None:
    editor, card, other = await pins_of_an_unfinished_card(db_session, board)
    await pin(db_session, board.owner, card, NEXT_DAY)

    await today.unpin_card(db_session, user_id=board.owner, card_id=card.id, day=DAY)

    await assert_only_unfinished_pins_left(db_session, board, editor, card, other, NEXT_DAY)


async def test_tomorrow_also_removes_the_callers_earlier_unfinished_pins(
    db_session: AsyncSession, board: Board
) -> None:
    editor, card, other = await pins_of_an_unfinished_card(db_session, board)

    await tomorrow(db_session, board.owner, card)

    await assert_only_unfinished_pins_left(db_session, board, editor, card, other, NEXT_DAY)


async def test_done_and_pinning_keep_earlier_pins(db_session: AsyncSession, board: Board) -> None:
    card = await make_card(db_session, board)
    await pin(db_session, board.owner, card, YESTERDAY)

    await pin(db_session, board.owner, card)
    await done(db_session, board.owner, card)

    assert [item.day for item in await today_pins(db_session, board.owner)] == [YESTERDAY, DAY]


# --- done ----------------------------------------------------------------------


async def test_done_completes_the_card_and_pins_it_checked_off(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)

    item, completed = await done(db_session, board.users[MemberRole.EDITOR], card)

    assert completed.column_id == board.columns["done"]
    assert completed.completed_at is not None
    assert item.done_at is not None
    assert (item.day, item.rank) == (DAY, 1000)
    assert (await card_events(db_session, card.id))[-1].kind == EventKind.COMPLETED


async def test_repeating_done_keeps_the_first_done_at_and_rank(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)
    await pin(db_session, board.owner, card, rank=42)
    first, _ = await done(db_session, board.owner, card)
    first_done_at = first.done_at
    events = len(await card_events(db_session, card.id))

    second, _ = await done(db_session, board.owner, card, version=1)

    assert (second.done_at, second.rank) == (first_done_at, 42)
    assert len(await card_events(db_session, card.id)) == events


async def test_done_applies_a_given_rank(db_session: AsyncSession, board: Board) -> None:
    new, pinned = await make_card(db_session, board), await make_card(db_session, board)
    await pin(db_session, board.owner, pinned, rank=1)

    new_item, _ = await done(db_session, board.owner, new, rank=50)
    pinned_item, _ = await done(db_session, board.owner, pinned, rank=60)

    assert (new_item.rank, pinned_item.rank) == (50, 60)


async def test_done_follows_the_card_rules_and_pins_nothing_on_failure(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)
    viewer = board.users[MemberRole.VIEWER]

    with pytest.raises(ForbiddenError):
        await done(db_session, viewer, card)
    with pytest.raises(ConflictError) as error:
        await done(db_session, board.owner, card, version=99)

    assert error.value.code == "version_conflict"
    assert await today_pins(db_session, viewer) == []
    assert await today_pins(db_session, board.owner) == []


# --- reopen --------------------------------------------------------------------


async def test_reopening_a_card_unchecks_it_for_everyone_on_every_day(
    db_session: AsyncSession, board: Board
) -> None:
    editor = board.users[MemberRole.EDITOR]
    card, other = await make_card(db_session, board), await make_card(db_session, board)
    _, card = await done(db_session, board.owner, card)
    await done(db_session, editor, card, NEXT_DAY)
    await done(db_session, board.owner, other)

    await cards.update_card(
        db_session,
        user_id=board.owner,
        origin=EventOrigin.USER,
        card_id=card.id,
        data=CardUpdate(version=card.version, column_id=board.columns["to-do"]),
    )

    checked = {
        item.card_id
        for user_id in (board.owner, editor)
        for item in await today_pins(db_session, user_id)
        if item.done_at is not None
    }
    assert checked == {other.id}
    assert len(await today_pins(db_session, editor)) == 1


async def test_editing_a_done_card_keeps_it_checked_off(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)
    _, card = await done(db_session, board.owner, card)

    await cards.update_card(
        db_session,
        user_id=board.owner,
        origin=EventOrigin.USER,
        card_id=card.id,
        data=CardUpdate(version=card.version, title="renamed", position=1),
    )

    [item] = await today_pins(db_session, board.owner)
    assert item.done_at is not None


# --- tomorrow ------------------------------------------------------------------


@pytest.mark.parametrize("pinned", [True, False])
async def test_tomorrow_moves_or_creates_the_pin(
    db_session: AsyncSession, board: Board, pinned: bool
) -> None:
    card, other = await make_card(db_session, board), await make_card(db_session, board)
    await pin(db_session, board.owner, other, NEXT_DAY, rank=5)
    if pinned:
        await pin(db_session, board.owner, card)

    # No due date to move, so a stale version does not matter.
    item, _ = await tomorrow(db_session, board.owner, card, version=99)

    assert (item.day, item.rank) == (NEXT_DAY, 1005)
    assert await ranks(db_session, board.owner) == [
        (NEXT_DAY, other.id, 5),
        (NEXT_DAY, card.id, 1005),
    ]


async def test_tomorrow_keeps_an_existing_next_day_pin(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)
    await pin(db_session, board.owner, card)
    await pin(db_session, board.owner, card, NEXT_DAY, rank=3)

    item, _ = await tomorrow(db_session, board.owner, card)

    assert item.rank == 3
    assert await ranks(db_session, board.owner) == [(NEXT_DAY, card.id, 3)]


@pytest.mark.parametrize(
    ("due", "expected"),
    [
        (DUE_ON_DAY, "2027-01-11T18:00:00+00:00"),
        # Overdue: it becomes the day after `day`, at its old time.
        ("2027-01-02T14:15:00+00:00", "2027-01-11T14:15:00+00:00"),
        # Already the 11th in UTC, but 21:00 on the 10th in Chicago.
        ("2027-01-11T03:00:00+00:00", "2027-01-12T03:00:00+00:00"),
    ],
)
async def test_tomorrow_moves_a_due_date(
    db_session: AsyncSession, board: Board, due: str, expected: str
) -> None:
    card = await make_card(db_session, board, due_at=due)

    _, moved = await tomorrow(db_session, board.users[MemberRole.EDITOR], card)

    assert moved.due_at == datetime.fromisoformat(expected)
    assert moved.version == 2
    event = (await card_events(db_session, card.id))[-1]
    assert (event.kind, set(event.diff)) == (EventKind.UPDATED, {"due_at"})


async def test_tomorrow_reads_the_day_in_the_callers_timezone(
    db_session: AsyncSession, board: Board
) -> None:
    profile = await db_session.get_one(Profile, board.owner)
    profile.timezone = "Asia/Tokyo"
    await db_session.flush()
    # 01:00 on the 11th in Tokyo, though still the 10th in UTC and Chicago.
    card = await make_card(db_session, board, due_at="2027-01-10T16:00:00+00:00")

    _, unchanged = await tomorrow(db_session, board.owner, card)

    assert unchanged.due_at == datetime(2027, 1, 10, 16, tzinfo=UTC)


async def test_tomorrow_leaves_a_later_due_date(db_session: AsyncSession, board: Board) -> None:
    card = await make_card(db_session, board, due_at="2027-01-20T18:00:00+00:00")

    _, unchanged = await tomorrow(db_session, board.owner, card, version=99)

    assert (unchanged.version, unchanged.due_at) == (1, datetime(2027, 1, 20, 18, tzinfo=UTC))


@pytest.mark.parametrize("role", [MemberRole.VIEWER, MemberRole.APPROVER])
async def test_tomorrow_without_the_right_to_edit_moves_only_the_pin(
    db_session: AsyncSession, board: Board, role: MemberRole
) -> None:
    card = await make_card(db_session, board, due_at=DUE_ON_DAY)
    await pin(db_session, board.users[role], card)

    item, unchanged = await tomorrow(db_session, board.users[role], card, version=99)

    assert item.day == NEXT_DAY
    assert (unchanged.version, unchanged.due_at) == (1, datetime(2027, 1, 10, 18, tzinfo=UTC))
    assert [event.kind for event in await card_events(db_session, card.id)] == ["created"]


async def test_tomorrow_with_a_stale_version_moves_nothing(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board, due_at=DUE_ON_DAY)
    await pin(db_session, board.owner, card)

    with pytest.raises(ConflictError) as error:
        await tomorrow(db_session, board.owner, card, version=99)

    assert (error.value.code, error.value.current_version) == ("version_conflict", 1)
    assert await ranks(db_session, board.owner) == [(DAY, card.id, 1000)]


async def test_repeating_tomorrow_changes_nothing(db_session: AsyncSession, board: Board) -> None:
    card = await make_card(db_session, board, due_at=DUE_ON_DAY)
    await tomorrow(db_session, board.owner, card)

    item, again = await tomorrow(db_session, board.owner, card, version=1)

    assert (item.day, again.version) == (NEXT_DAY, 2)
    assert await ranks(db_session, board.owner) == [(NEXT_DAY, card.id, 1000)]
