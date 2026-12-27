"""Comment service against local Supabase: who may write and edit, and what is logged."""

import uuid

import pytest
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ConflictError, ForbiddenError, NotFoundError
from app.models.card import Card
from app.models.comment import Comment
from app.models.enums import CommentAuthor, CommentKind, EventKind, EventOrigin, MemberRole
from app.models.project import ProjectMember
from app.schemas.comments import CommentCreate, CommentUpdate
from app.services import cards, comments
from tests.factories import Board, card_events, make_board, make_card

pytestmark = pytest.mark.db


@pytest.fixture
async def board(db_session: AsyncSession) -> Board:
    return await make_board(db_session)


@pytest.fixture
async def card(db_session: AsyncSession, board: Board) -> Card:
    return await make_card(db_session, board)


async def add(
    session: AsyncSession,
    user_id: uuid.UUID,
    card_id: uuid.UUID,
    origin: EventOrigin = EventOrigin.USER,
) -> Comment:
    return await comments.create_comment(
        session,
        user_id=user_id,
        origin=origin,
        card_id=card_id,
        data=CommentCreate(body="  secret words  "),
    )


async def edit(session: AsyncSession, user_id: uuid.UUID, comment_id: uuid.UUID) -> Comment:
    return await comments.update_comment(
        session, user_id=user_id, comment_id=comment_id, data=CommentUpdate(body="changed")
    )


@pytest.mark.parametrize("role", list(MemberRole))
async def test_every_member_can_add_a_note_and_only_its_id_is_logged(
    db_session: AsyncSession, board: Board, card: Card, role: MemberRole
) -> None:
    comment = await add(db_session, board.users[role], card.id)

    assert (comment.body, comment.kind, comment.author_type) == (
        "secret words",
        CommentKind.NOTE,
        CommentAuthor.USER,
    )
    assert (comment.project_id, comment.author_id) == (board.project_id, board.users[role])
    event = (await card_events(db_session, card.id))[-1]
    assert (event.kind, event.actor_id, event.origin) == (
        EventKind.COMMENTED,
        board.users[role],
        EventOrigin.USER,
    )
    assert event.diff == {"comment_id": {"from": None, "to": str(comment.id)}}


async def test_a_note_written_through_claude_is_marked_as_claude(
    db_session: AsyncSession, board: Board, card: Card
) -> None:
    comment = await add(db_session, board.owner, card.id, EventOrigin.CLAUDE)

    assert comment.author_type == CommentAuthor.CLAUDE


async def test_non_member_cannot_tell_a_card_from_a_missing_one(
    db_session: AsyncSession, board: Board, card: Card
) -> None:
    for card_id in (card.id, uuid.uuid4()):
        with pytest.raises(NotFoundError, match="^card not found$"):
            await add(db_session, board.outsider, card_id)


async def test_the_author_can_edit_and_no_event_is_written(
    db_session: AsyncSession, board: Board, card: Card
) -> None:
    viewer = board.users[MemberRole.VIEWER]
    comment = await add(db_session, viewer, card.id)
    before = len(await card_events(db_session, card.id))

    edited = await edit(db_session, viewer, comment.id)

    assert edited.body == "changed"
    assert len(await card_events(db_session, card.id)) == before


async def test_another_member_cannot_edit_even_as_owner(
    db_session: AsyncSession, board: Board, card: Card
) -> None:
    comment = await add(db_session, board.users[MemberRole.EDITOR], card.id)

    with pytest.raises(ForbiddenError, match="only the author"):
        await edit(db_session, board.owner, comment.id)


@pytest.mark.parametrize("kind", [CommentKind.QUESTION, CommentKind.ANSWER])
async def test_only_notes_can_be_edited(
    db_session: AsyncSession, board: Board, card: Card, kind: CommentKind
) -> None:
    comment = await add(db_session, board.owner, card.id)
    comment.kind = kind
    await db_session.flush()

    with pytest.raises(ForbiddenError, match="only notes"):
        await edit(db_session, board.owner, comment.id)


async def test_outsiders_and_removed_authors_cannot_tell_a_comment_from_a_missing_one(
    db_session: AsyncSession, board: Board, card: Card
) -> None:
    editor = board.users[MemberRole.EDITOR]
    comment = await add(db_session, editor, card.id)
    await db_session.execute(
        delete(ProjectMember).where(
            ProjectMember.project_id == board.project_id, ProjectMember.user_id == editor
        )
    )

    for user_id, comment_id in (
        (editor, comment.id),
        (board.outsider, comment.id),
        (board.owner, uuid.uuid4()),
    ):
        with pytest.raises(NotFoundError, match="^comment not found$"):
            await edit(db_session, user_id, comment_id)


async def test_adding_and_editing_go_through_the_project_lock(
    db_session: AsyncSession, board: Board, card: Card, monkeypatch: pytest.MonkeyPatch
) -> None:
    comment = await add(db_session, board.owner, card.id)

    async def refuse(*_args: object) -> None:
        raise ConflictError("locked out")

    # cards.lock_card takes the project lock for new comments.
    monkeypatch.setattr(cards, "lock_project", refuse)
    monkeypatch.setattr(comments, "lock_project", refuse)

    with pytest.raises(ConflictError):
        await add(db_session, board.owner, card.id)
    with pytest.raises(ConflictError):
        await edit(db_session, board.owner, comment.id)
