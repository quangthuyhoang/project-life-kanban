"""Repeated comment creates, on separate real connections. Rows are deleted afterwards."""

import asyncio
import uuid
from collections.abc import AsyncIterator

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db import create_session_factory
from app.errors import ConflictError, NotFoundError
from app.main import create_app
from app.models.card import CardEvent
from app.models.comment import Comment
from app.models.enums import EventKind, EventOrigin, MemberRole
from app.schemas.comments import CommentCreate
from app.services import comments
from tests.conftest import FakeJwkClient, TokenMinter, auth
from tests.factories import (
    Board,
    Sessions,
    Write,
    committed_board,
    make_card,
    run_second_while_first_is_open,
)

pytestmark = pytest.mark.db


@pytest.fixture
def sessions(db_engine: AsyncEngine) -> Sessions:
    return create_session_factory(db_engine)


@pytest.fixture
async def board(sessions: Sessions) -> AsyncIterator[Board]:
    async with committed_board(sessions) as board:
        yield board


@pytest.fixture
async def other_board(sessions: Sessions) -> AsyncIterator[Board]:
    async with committed_board(sessions) as board:
        yield board


async def new_card(sessions: Sessions, board: Board) -> uuid.UUID:
    async with sessions.begin() as session:
        return (await make_card(session, board)).id


def add(
    user_id: uuid.UUID, card_id: uuid.UUID, comment_id: uuid.UUID, body: str = "hello"
) -> Write:
    async def write(session: AsyncSession) -> Comment:
        return await comments.create_comment(
            session,
            user_id=user_id,
            origin=EventOrigin.USER,
            card_id=card_id,
            data=CommentCreate(id=comment_id, body=body),
        )

    return write


async def stored(sessions: Sessions, card_id: uuid.UUID) -> tuple[list[str], int]:
    """The card's note bodies and how many `commented` events it has."""
    async with sessions() as session:
        bodies = await session.scalars(select(Comment.body).where(Comment.card_id == card_id))
        events = await session.scalar(
            select(func.count())
            .select_from(CardEvent)
            .where(CardEvent.card_id == card_id, CardEvent.kind == EventKind.COMMENTED)
        )
        return list(bodies), events or 0


async def refusal(sessions: Sessions, write: Write) -> str:
    with pytest.raises(ConflictError) as error:
        async with sessions.begin() as session:
            await write(session)
    return error.value.code


async def test_the_note_gets_the_id_the_client_chose_and_a_repeat_returns_it(
    sessions: Sessions, board: Board
) -> None:
    card_id = await new_card(sessions, board)
    comment_id = uuid.uuid4()
    async with sessions.begin() as session:
        await add(board.owner, card_id, comment_id)(session)

    async with sessions.begin() as session:
        again = await add(board.owner, card_id, comment_id, body="changed")(session)

    assert isinstance(again, Comment)
    assert (again.id, again.body) == (comment_id, "hello")
    assert await stored(sessions, card_id) == (["hello"], 1)


async def test_another_authors_id_is_refused(sessions: Sessions, board: Board) -> None:
    card_id = await new_card(sessions, board)
    comment_id = uuid.uuid4()
    async with sessions.begin() as session:
        await add(board.owner, card_id, comment_id)(session)

    editor = board.users[MemberRole.EDITOR]
    assert await refusal(sessions, add(editor, card_id, comment_id)) == "id_unavailable"
    assert await stored(sessions, card_id) == (["hello"], 1)


async def test_the_same_id_on_another_card_is_refused(sessions: Sessions, board: Board) -> None:
    first, second = await new_card(sessions, board), await new_card(sessions, board)
    comment_id = uuid.uuid4()
    async with sessions.begin() as session:
        await add(board.owner, first, comment_id)(session)

    assert await refusal(sessions, add(board.owner, second, comment_id)) == "id_unavailable"
    assert await stored(sessions, second) == ([], 0)


async def test_two_at_once_give_one_note_and_one_event(sessions: Sessions, board: Board) -> None:
    card_id = await new_card(sessions, board)
    comment_id = uuid.uuid4()

    second = await run_second_while_first_is_open(
        sessions,
        add(board.owner, card_id, comment_id),
        add(board.owner, card_id, comment_id),
    )

    assert isinstance(second, Comment)
    assert second.id == comment_id
    assert await stored(sessions, card_id) == (["hello"], 1)


async def test_an_id_taken_meanwhile_in_another_project_is_refused_not_a_crash(
    sessions: Sessions, board: Board, other_board: Board
) -> None:
    here, there = await new_card(sessions, board), await new_card(sessions, other_board)
    comment_id = uuid.uuid4()

    with pytest.raises(ConflictError) as error:
        await run_second_while_first_is_open(
            sessions,
            add(other_board.owner, there, comment_id),
            add(board.owner, here, comment_id),
        )

    assert error.value.code == "id_unavailable"
    assert await stored(sessions, here) == ([], 0)


async def test_a_repeat_by_someone_who_cannot_see_the_card_says_nothing(
    sessions: Sessions, board: Board
) -> None:
    card_id = await new_card(sessions, board)
    comment_id = uuid.uuid4()
    async with sessions.begin() as session:
        await add(board.owner, card_id, comment_id)(session)

    with pytest.raises(NotFoundError):
        async with sessions.begin() as session:
            await add(board.outsider, card_id, comment_id)(session)


async def test_the_same_post_twice_at_once_over_http_is_one_note(
    sessions: Sessions, board: Board, jwk_client: FakeJwkClient, mint_token: TokenMinter
) -> None:
    card_id = await new_card(sessions, board)
    body = {"id": str(uuid.uuid4()), "body": "hello"}
    headers = auth(mint_token, board.owner)
    app = create_app()

    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        app.state.jwk_client = jwk_client  # the lifespan sets its own
        url = f"/api/cards/{card_id}/comments"
        first, second = await asyncio.gather(
            client.post(url, json=body, headers=headers),
            client.post(url, json=body, headers=headers),
        )

    assert (first.status_code, second.status_code) == (201, 201)
    assert first.json() == second.json()
    assert first.json()["id"] == body["id"]
    assert await stored(sessions, card_id) == (["hello"], 1)
