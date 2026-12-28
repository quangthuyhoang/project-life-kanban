"""Card services against local Supabase: permissions, events, versions and ordering."""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ConflictError, ForbiddenError, InvalidError, NotFoundError
from app.models.board_column import BoardColumn
from app.models.card import Card
from app.models.enums import (
    ColumnCategory,
    EventKind,
    EventOrigin,
    MemberRole,
    SyncState,
)
from app.schemas.cards import CardCreate, CardUpdate
from app.services import cards
from tests.factories import (
    Board,
    card_events,
    make_board,
    make_card,
    make_inbox_card,
    titles_in_order,
)

pytestmark = pytest.mark.db


@pytest.fixture
async def board(db_session: AsyncSession) -> Board:
    return await make_board(db_session)


async def update(session: AsyncSession, user_id: uuid.UUID, card: Card, **fields: object) -> Card:
    data = CardUpdate.model_validate({"version": card.version, **fields})
    return await cards.update_card(
        session, user_id=user_id, origin=EventOrigin.USER, card_id=card.id, data=data
    )


async def complete(session: AsyncSession, user_id: uuid.UUID, card: Card) -> Card:
    return await cards.complete_card(
        session, user_id=user_id, origin=EventOrigin.USER, card_id=card.id, version=card.version
    )


async def kinds(session: AsyncSession, card: Card) -> list[str]:
    return [event.kind for event in await card_events(session, card.id)]


# --- create -----------------------------------------------------------------


async def test_create_defaults_to_end_of_first_column(
    db_session: AsyncSession, board: Board
) -> None:
    first = await make_card(db_session, board, "backlog", title="first")
    data = CardCreate(title="  second  ")

    card = await cards.create_card(
        db_session,
        user_id=board.users[MemberRole.EDITOR],
        origin=EventOrigin.CLAUDE,
        project_id=board.project_id,
        data=data,
    )

    assert card.title == "second"
    assert card.column_id == board.columns["backlog"]
    assert card.position > first.position
    assert (card.version, card.completed_at) == (1, None)
    [event] = await card_events(db_session, card.id)
    assert (event.kind, event.origin, event.sync_state) == (
        EventKind.CREATED,
        EventOrigin.CLAUDE,
        SyncState.NONE,
    )
    assert event.actor_id == board.users[MemberRole.EDITOR]
    assert event.diff["title"] == {"from": None, "to": "second"}


async def test_repeating_a_create_returns_the_same_card_with_one_event(
    db_session: AsyncSession, board: Board
) -> None:
    card_id = uuid.uuid4()
    first = await make_card(db_session, board, id=card_id, title="once")

    again = await make_card(db_session, board, "backlog", id=card_id, title="changed")

    assert (again.id, again.title, again.column_id) == (card_id, "once", first.column_id)
    assert (again.version, await kinds(db_session, again)) == (1, [EventKind.CREATED])


@pytest.mark.parametrize("taken_by", ["another project", "another member", "the caller elsewhere"])
async def test_create_with_a_taken_id_is_refused_without_saying_why(
    db_session: AsyncSession, board: Board, taken_by: str
) -> None:
    user = board.owner
    if taken_by == "the caller elsewhere":
        card = await make_inbox_card(db_session, user, ColumnCategory.TODO, title="secret")
    else:
        other = await make_board(db_session) if taken_by == "another project" else board
        card = await make_card(db_session, other, title="secret")
        if other is board:
            user = board.users[MemberRole.EDITOR]

    with pytest.raises(ConflictError) as error:
        await cards.create_card(
            db_session,
            user_id=user,
            origin=EventOrigin.USER,
            project_id=board.project_id,
            data=CardCreate(title="mine", id=card.id),
        )

    assert (error.value.code, error.value.message) == (
        "id_unavailable",
        "this card id cannot be used",
    )
    assert error.value.current_version is None


async def test_create_in_done_column_is_completed(db_session: AsyncSession, board: Board) -> None:
    card = await make_card(db_session, board, "done")

    assert card.completed_at is not None


@pytest.mark.parametrize("role", [MemberRole.VIEWER, MemberRole.APPROVER])
async def test_create_is_forbidden_without_the_right(
    db_session: AsyncSession, board: Board, role: MemberRole
) -> None:
    with pytest.raises(ForbiddenError):
        await cards.create_card(
            db_session,
            user_id=board.users[role],
            origin=EventOrigin.USER,
            project_id=board.project_id,
            data=CardCreate(title="no"),
        )


async def test_non_member_cannot_tell_a_project_or_card_from_a_missing_one(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)
    messages: list[str] = []
    for project_id in (board.project_id, uuid.uuid4()):
        with pytest.raises(NotFoundError) as error:
            await cards.create_card(
                db_session,
                user_id=board.outsider,
                origin=EventOrigin.USER,
                project_id=project_id,
                data=CardCreate(title="no", column_id=uuid.uuid4()),
            )
        messages.append(error.value.message)
    for card_id in (card.id, uuid.uuid4()):
        with pytest.raises(NotFoundError) as error:
            await cards.update_card(
                db_session,
                user_id=board.outsider,
                origin=EventOrigin.USER,
                card_id=card_id,
                data=CardUpdate(version=99, title="no"),
            )
        messages.append(error.value.message)
        with pytest.raises(NotFoundError) as error:
            await cards.complete_card(
                db_session,
                user_id=board.outsider,
                origin=EventOrigin.USER,
                card_id=card_id,
                version=99,
            )
        messages.append(error.value.message)

    assert messages == ["project not found"] * 2 + ["card not found"] * 4


@pytest.mark.parametrize("field", ["column_id", "assignee_id"])
async def test_create_rejects_outside_references(
    db_session: AsyncSession, board: Board, field: str
) -> None:
    other = await make_board(db_session)
    value = other.columns["to-do"] if field == "column_id" else board.outsider

    with pytest.raises(InvalidError):
        await cards.create_card(
            db_session,
            user_id=board.owner,
            origin=EventOrigin.USER,
            project_id=board.project_id,
            data=CardCreate.model_validate({"title": "no", field: value}),
        )


# --- permissions on update and complete --------------------------------------


async def test_editor_can_edit_and_move(db_session: AsyncSession, board: Board) -> None:
    card = await make_card(db_session, board)
    editor = board.users[MemberRole.EDITOR]

    card = await update(
        db_session, editor, card, title="new", column_id=board.columns["in-progress"]
    )

    assert (card.title, card.column_id) == ("new", board.columns["in-progress"])


async def test_editor_can_move_into_and_within_but_not_out_of_approval(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)
    editor = board.users[MemberRole.EDITOR]
    card = await update(db_session, editor, card, column_id=board.columns["pending-approval"])
    card = await update(db_session, editor, card, position=5.0, body_md="still editable")

    with pytest.raises(ForbiddenError):
        await update(db_session, editor, card, column_id=board.columns["to-do"])
    with pytest.raises(ForbiddenError):
        await complete(db_session, editor, card)


@pytest.mark.parametrize("role", [MemberRole.APPROVER, MemberRole.OWNER])
async def test_approver_and_owner_can_move_out_of_approval(
    db_session: AsyncSession, board: Board, role: MemberRole
) -> None:
    card = await make_card(db_session, board, "pending-approval")

    card = await update(
        db_session, board.users[role], card, column_id=board.columns["to-do"], position=10.0
    )

    assert (card.column_id, card.position) == (board.columns["to-do"], 10.0)


async def test_approver_can_complete_from_approval_and_retry(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board, "pending-approval")
    approver = board.users[MemberRole.APPROVER]

    card = await complete(db_session, approver, card)
    again = await complete(db_session, approver, card)

    assert card.column_id == board.columns["done"]
    assert again.version == card.version


@pytest.mark.parametrize(
    ("column", "change"),
    [
        ("to-do", {"column": "in-progress"}),
        ("to-do", {"column": "done"}),
        ("to-do", {"position": 1.0}),
        ("pending-approval", {"position": 1.0}),
        ("pending-approval", {"title": "x"}),
        ("pending-approval", {"column": "done", "title": "x"}),
    ],
)
async def test_approver_can_do_nothing_else(
    db_session: AsyncSession, board: Board, column: str, change: dict[str, object]
) -> None:
    card = await make_card(db_session, board, column)
    fields = dict(change)
    if "column" in fields:
        fields["column_id"] = board.columns[str(fields.pop("column"))]

    with pytest.raises(ForbiddenError):
        await update(db_session, board.users[MemberRole.APPROVER], card, **fields)


async def test_viewer_cannot_write(db_session: AsyncSession, board: Board) -> None:
    card = await make_card(db_session, board)
    done = await make_card(db_session, board, "done")
    viewer = board.users[MemberRole.VIEWER]

    for fields in ({"title": "x"}, {}):
        with pytest.raises(ForbiddenError):
            await update(db_session, viewer, card, **fields)
    for target in (card, done):
        with pytest.raises(ForbiddenError):
            await complete(db_session, viewer, target)


async def test_permission_is_checked_before_version_and_validity(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)
    stale = CardUpdate(version=99, column_id=uuid.uuid4())

    with pytest.raises(ForbiddenError):
        await cards.update_card(
            db_session,
            user_id=board.users[MemberRole.VIEWER],
            origin=EventOrigin.USER,
            card_id=card.id,
            data=stale,
        )


# --- versions, events and completion -----------------------------------------


async def test_stale_version_is_a_conflict_with_the_current_one(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)
    await update(db_session, board.owner, card, title="newer")
    data = CardUpdate(version=1, title="older")

    with pytest.raises(ConflictError) as error:
        await cards.update_card(
            db_session, user_id=board.owner, origin=EventOrigin.USER, card_id=card.id, data=data
        )

    assert (error.value.code, error.value.current_version) == ("version_conflict", 2)


async def test_no_op_writes_nothing(db_session: AsyncSession, board: Board) -> None:
    card = await make_card(db_session, board, due_at="2027-01-01T12:00:00Z")

    same = await update(
        db_session,
        board.owner,
        card,
        title=card.title,
        position=card.position,
        column_id=card.column_id,
        # The same instant written with another offset.
        due_at="2027-01-01T13:00:00+01:00",
    )

    assert same.version == 1
    assert await kinds(db_session, card) == ["created"]


async def test_edit_and_move_write_two_events(db_session: AsyncSession, board: Board) -> None:
    card = await make_card(db_session, board, critical_reason="because")

    card = await update(
        db_session,
        board.owner,
        card,
        priority=2,
        critical_reason=None,
        column_id=board.columns["backlog"],
    )

    _, updated, moved = await card_events(db_session, card.id)
    assert (updated.kind, moved.kind) == ("updated", "moved")
    assert updated.diff == {
        "priority": {"from": 0, "to": 2},
        "critical_reason": {"from": "because", "to": None},
    }
    assert moved.diff["column_id"] == {
        "from": str(board.columns["to-do"]),
        "to": str(board.columns["backlog"]),
    }


async def test_position_only_move_records_only_position(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)

    await update(db_session, board.owner, card, position=1.0)

    _, moved = await card_events(db_session, card.id)
    assert (moved.kind, moved.diff) == ("moved", {"position": {"from": 1000.0, "to": 1.0}})


async def test_completed_at_follows_the_done_boundary(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)

    card = await complete(db_session, board.owner, card)
    assert card.completed_at is not None
    assert (card.column_id, card.version) == (board.columns["done"], 2)
    card = await update(db_session, board.owner, card, column_id=board.columns["to-do"])

    assert card.completed_at is None
    assert await kinds(db_session, card) == ["created", "completed", "reopened"]


async def test_completing_a_completed_card_ignores_a_stale_version(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board, "done")

    same = await cards.complete_card(
        db_session, user_id=board.owner, origin=EventOrigin.USER, card_id=card.id, version=99
    )

    assert same.version == 1
    assert await kinds(db_session, card) == ["created"]


async def test_completing_an_open_card_with_a_stale_version_is_a_conflict(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)
    await update(db_session, board.owner, card, title="newer")

    with pytest.raises(ConflictError) as error:
        await cards.complete_card(
            db_session, user_id=board.owner, origin=EventOrigin.USER, card_id=card.id, version=1
        )

    assert (error.value.code, error.value.current_version) == ("version_conflict", 2)


async def test_complete_without_a_done_column_is_a_conflict(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board)
    done = await db_session.get_one(BoardColumn, board.columns["done"])
    await db_session.delete(done)
    await db_session.flush()

    with pytest.raises(ConflictError) as error:
        await complete(db_session, board.owner, card)

    assert error.value.code == "no_done_column"


# --- ordering ----------------------------------------------------------------


async def test_move_without_position_goes_to_the_end(
    db_session: AsyncSession, board: Board
) -> None:
    await make_card(db_session, board, "backlog", title="there")
    card = await make_card(db_session, board, title="moved")

    await update(db_session, board.owner, card, column_id=board.columns["backlog"])

    assert await titles_in_order(db_session, board.columns["backlog"]) == ["there", "moved"]


@pytest.mark.parametrize("position", [1.0 + 1e-9, 1.0])
async def test_crowded_column_is_renumbered_in_order_without_events(
    db_session: AsyncSession, board: Board, position: float
) -> None:
    a = await make_card(db_session, board, title="a", position=1.0)
    b = await make_card(db_session, board, title="b", position=2.0)
    moved = await make_card(db_session, board, title="moved", position=3.0)

    moved = await update(db_session, board.owner, moved, position=position)

    expected = ["moved", "a", "b"] if position == 1.0 else ["a", "moved", "b"]
    assert await titles_in_order(db_session, board.columns["to-do"]) == expected
    assert moved.position == (expected.index("moved") + 1) * 1000.0
    for card in (a, b):
        await db_session.refresh(card)
        assert card.position == (expected.index(card.title) + 1) * 1000.0
        assert await kinds(db_session, card) == ["created"]
    assert await kinds(db_session, moved) == ["created", "moved"]


async def test_huge_position_is_brought_back_into_range(
    db_session: AsyncSession, board: Board
) -> None:
    await make_card(db_session, board, title="a")

    card = await make_card(db_session, board, title="b", position=1e300)

    assert card.position == 2000.0


async def test_due_date_is_stored_as_the_same_instant(
    db_session: AsyncSession, board: Board
) -> None:
    card = await make_card(db_session, board, due_at="2027-01-01T06:00:00-06:00")

    assert card.due_at == datetime(2027, 1, 1, 12, tzinfo=UTC)
