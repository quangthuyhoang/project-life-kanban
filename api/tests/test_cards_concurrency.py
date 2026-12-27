"""Concurrent card writes on separate real connections. Rows are committed, then deleted."""

import asyncio
import uuid
from collections.abc import AsyncIterator

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.db import create_session_factory
from app.errors import ConflictError, ForbiddenError
from app.main import create_app
from app.models.card import Card
from app.models.enums import EventOrigin, MemberRole
from app.models.project import ProjectMember
from app.schemas.cards import CardUpdate
from app.services import cards
from app.services.locks import lock_project
from tests.conftest import FakeJwkClient, TokenMinter
from tests.factories import (
    Board,
    card_events,
    committed_board,
    make_card,
    run_second_while_first_is_open,
    titles_in_order,
)

pytestmark = pytest.mark.db

# Long enough for an unblocked write to finish, so "still pending" means it is waiting on a lock.
BLOCKED_AFTER_SECONDS = 0.5

type Sessions = async_sessionmaker[AsyncSession]


@pytest.fixture
def sessions(db_engine: AsyncEngine) -> Sessions:
    return create_session_factory(db_engine)


@pytest.fixture
async def board(sessions: Sessions) -> AsyncIterator[Board]:
    async with committed_board(sessions) as board:
        yield board


async def move(session: AsyncSession, board: Board, card: Card, **fields: object) -> Card:
    data = CardUpdate.model_validate({"version": card.version, **fields})
    return await cards.update_card(
        session, user_id=board.owner, origin=EventOrigin.USER, card_id=card.id, data=data
    )


async def test_second_update_with_the_same_version_waits_then_conflicts(
    sessions: Sessions, board: Board
) -> None:
    async with sessions.begin() as session:
        card = await make_card(session, board)

    async def second_write() -> None:
        async with sessions.begin() as session:
            await move(session, board, card, title="second")

    async with sessions.begin() as first:
        await move(first, board, card, title="first")
        second = asyncio.create_task(second_write())
        done, _ = await asyncio.wait({second}, timeout=BLOCKED_AFTER_SECONDS)
        assert not done

    with pytest.raises(ConflictError) as error:
        await second
    assert error.value.current_version == 2
    async with sessions() as session:
        saved = await session.get_one(Card, card.id)
        assert saved.title == "first"
        assert len(await card_events(session, card.id)) == 2


async def test_two_moves_into_a_crowded_column_serialise(sessions: Sessions, board: Board) -> None:
    async with sessions.begin() as session:
        await make_card(session, board, title="a", position=1.0)
        await make_card(session, board, title="b", position=2.0)
        c = await make_card(session, board, "backlog", title="c")
        d = await make_card(session, board, "backlog", title="d")
    target = board.columns["to-do"]

    async def second_move() -> None:
        async with sessions.begin() as session:
            await move(session, board, d, column_id=target, position=1.0)

    async with sessions.begin() as first:
        await move(first, board, c, column_id=target, position=1.0 + 1e-9)
        second = asyncio.create_task(second_move())
        done, _ = await asyncio.wait({second}, timeout=BLOCKED_AFTER_SECONDS)
        assert not done
    await second

    async with sessions() as session:
        # c's move renumbered a, c, b to 1000, 2000, 3000 before d asked for position 1.
        assert await titles_in_order(session, target) == ["d", "a", "c", "b"]


async def test_member_demoted_while_their_write_waits_is_refused(
    sessions: Sessions, board: Board
) -> None:
    async with sessions.begin() as session:
        card = await make_card(session, board)
    editor = board.users[MemberRole.EDITOR]

    async def editor_write() -> None:
        async with sessions.begin() as session:
            data = CardUpdate.model_validate({"version": card.version, "title": "too late"})
            await cards.update_card(
                session, user_id=editor, origin=EventOrigin.USER, card_id=card.id, data=data
            )

    async with sessions.begin() as demotion:
        await lock_project(demotion, board.project_id, board.owner)
        member = await demotion.get_one(ProjectMember, (board.project_id, editor))
        member.role = MemberRole.VIEWER
        await demotion.flush()
        write = asyncio.create_task(editor_write())
        done, _ = await asyncio.wait({write}, timeout=BLOCKED_AFTER_SECONDS)
        assert not done

    with pytest.raises(ForbiddenError):
        await write


async def test_completion_over_http_is_committed(
    sessions: Sessions, board: Board, jwk_client: FakeJwkClient, mint_token: TokenMinter
) -> None:
    async with sessions.begin() as session:
        card = await make_card(session, board)
    app = create_app()
    headers = {"Authorization": f"Bearer {mint_token(user_id=board.owner)}"}

    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        app.state.jwk_client = jwk_client
        response = await client.post(
            f"/api/cards/{card.id}/complete", json={"version": 1}, headers=headers
        )

    assert response.status_code == 200
    async with sessions() as session:
        saved = await session.get_one(Card, card.id)
        assert (saved.column_id, saved.version) == (board.columns["done"], 2)
        assert saved.completed_at is not None


async def test_concurrent_requests_give_one_200_and_one_409_committed_before_responding(
    sessions: Sessions,
    board: Board,
    jwk_client: FakeJwkClient,
    mint_token: TokenMinter,
) -> None:
    async with sessions.begin() as session:
        card = await make_card(session, board)
    app = create_app()
    titles_at_response: list[str] = []

    async def observe(scope: Scope, receive: Receive, send: Send) -> None:
        async def checked_send(message: Message) -> None:
            if message["type"] == "http.response.start" and message["status"] == 200:
                # Another connection only sees the change if it is already committed.
                async with sessions() as session:
                    titles_at_response.append((await session.get_one(Card, card.id)).title)
            await send(message)

        await app(scope, receive, checked_send)

    observed: ASGIApp = observe
    headers = {"Authorization": f"Bearer {mint_token(user_id=board.owner)}"}
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=observed), base_url="http://test") as client,
    ):
        app.state.jwk_client = jwk_client
        responses = await asyncio.gather(
            *(
                client.patch(
                    f"/api/cards/{card.id}",
                    json={"version": 1, "title": title},
                    headers=headers,
                )
                for title in ("one", "two")
            )
        )

    assert sorted(response.status_code for response in responses) == [200, 409]
    winner = next(r for r in responses if r.status_code == 200).json()["title"]
    assert titles_at_response == [winner]


async def test_identical_creates_at_once_give_one_card_and_two_201s(
    sessions: Sessions, board: Board, jwk_client: FakeJwkClient, mint_token: TokenMinter
) -> None:
    card_id = uuid.uuid4()
    app = create_app()
    headers = {"Authorization": f"Bearer {mint_token(user_id=board.owner)}"}
    body = {"id": str(card_id), "title": "once", "column_id": str(board.columns["to-do"])}

    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        app.state.jwk_client = jwk_client
        url = f"/api/projects/{board.project_id}/cards"
        responses = await asyncio.gather(
            *(client.post(url, json=body, headers=headers) for _ in range(2))
        )

    assert [response.status_code for response in responses] == [201, 201]
    assert responses[0].json() == responses[1].json()
    async with sessions() as session:
        assert await titles_in_order(session, board.columns["to-do"]) == ["once"]
        assert len(await card_events(session, card_id)) == 1


async def test_a_create_repeated_while_the_first_is_open_waits_and_returns_it(
    sessions: Sessions, board: Board
) -> None:
    card_id = uuid.uuid4()

    async def create(session: AsyncSession) -> object:
        return (await make_card(session, board, id=card_id)).id

    assert await run_second_while_first_is_open(sessions, create, create) == card_id
    async with sessions() as session:
        assert len(await card_events(session, card_id)) == 1


async def test_one_id_in_two_projects_at_once_gives_one_card_and_a_conflict(
    sessions: Sessions, board: Board
) -> None:
    card_id = uuid.uuid4()

    async with committed_board(sessions) as other:

        async def first(session: AsyncSession) -> object:
            return await make_card(session, board, id=card_id)

        async def second(session: AsyncSession) -> object:
            return await make_card(session, other, id=card_id)

        with pytest.raises(ConflictError) as error:
            await run_second_while_first_is_open(sessions, first, second)

    assert error.value.code == "id_unavailable"
