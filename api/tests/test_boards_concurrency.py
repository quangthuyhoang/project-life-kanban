"""Concurrent project and column writes on separate real connections. Rows are deleted after."""

import asyncio
import uuid
from collections.abc import AsyncIterator

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db import create_session_factory
from app.errors import ConflictError
from app.main import create_app
from app.models.board_column import BoardColumn
from app.models.enums import ColumnCategory, EventOrigin
from app.models.project import Project
from app.schemas.columns import ColumnCreate, ColumnUpdate
from app.schemas.projects import ProjectCreate, ProjectTemplate, ProjectUpdate
from app.services.columns import create_column, update_column
from app.services.projects import create_project, update_project
from tests.conftest import FakeJwkClient, TokenMinter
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


def add_column(board: Board, slugs: list[str]) -> Write:
    async def write(session: AsyncSession) -> None:
        data = ColumnCreate(name="QA", category=ColumnCategory.TODO)
        column = await create_column(
            session,
            user_id=board.owner,
            origin=EventOrigin.USER,
            project_id=board.project_id,
            data=data,
        )
        slugs.append(column.slug)

    return write


def set_category(board: Board, slug: str, category: ColumnCategory) -> Write:
    async def write(session: AsyncSession) -> None:
        await update_column(
            session,
            user_id=board.owner,
            origin=EventOrigin.USER,
            column_id=board.columns[slug],
            data=ColumnUpdate(category=category),
        )

    return write


async def test_the_same_name_added_twice_at_once_gets_two_slugs(
    sessions: Sessions, board: Board
) -> None:
    slugs: list[str] = []

    await run_second_while_first_is_open(
        sessions, add_column(board, slugs), add_column(board, slugs)
    )

    assert slugs == ["qa", "qa-2"]


async def test_two_done_columns_cannot_both_stop_being_done(
    sessions: Sessions, board: Board
) -> None:
    async with sessions.begin() as session:
        await set_category(board, "backlog", ColumnCategory.DONE)(session)

    with pytest.raises(ConflictError) as error:
        await run_second_while_first_is_open(
            sessions,
            set_category(board, "backlog", ColumnCategory.TODO),
            set_category(board, "done", ColumnCategory.TODO),
        )

    assert error.value.code == "needs_done_column"


async def test_a_card_write_waiting_on_an_archive_is_refused(
    sessions: Sessions, board: Board
) -> None:
    async def archive(session: AsyncSession) -> None:
        await update_project(
            session,
            user_id=board.owner,
            origin=EventOrigin.USER,
            project_id=board.project_id,
            data=ProjectUpdate(archived=True),
        )

    with pytest.raises(ConflictError) as error:
        await run_second_while_first_is_open(
            sessions, archive, lambda session: make_card(session, board)
        )

    assert error.value.code == "project_archived"


async def column_count(sessions: Sessions, project_id: uuid.UUID) -> int:
    query = select(func.count()).where(BoardColumn.project_id == project_id)
    async with sessions() as session:
        return (await session.scalars(query)).one()


@pytest.fixture
async def new_project_id(sessions: Sessions, board: Board) -> AsyncIterator[uuid.UUID]:
    """An id for a project a test commits; removed before the board's users are."""
    project_id = uuid.uuid4()
    yield project_id
    async with sessions.begin() as session:
        await session.execute(
            text("delete from public.projects where id = :id"), {"id": project_id}
        )


async def test_identical_project_creates_at_once_give_one_project_and_two_201s(
    sessions: Sessions,
    board: Board,
    new_project_id: uuid.UUID,
    jwk_client: FakeJwkClient,
    mint_token: TokenMinter,
) -> None:
    app = create_app()
    headers = {"Authorization": f"Bearer {mint_token(user_id=board.owner)}"}
    body = {"id": str(new_project_id), "name": "Once", "template": "business"}

    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        app.state.jwk_client = jwk_client
        responses = await asyncio.gather(
            *(client.post("/api/projects", json=body, headers=headers) for _ in range(2))
        )

    assert [response.status_code for response in responses] == [201, 201]
    assert responses[0].json() == responses[1].json()
    assert await column_count(sessions, new_project_id) == 5


async def test_a_project_create_repeated_while_the_first_is_open_waits_and_adds_nothing(
    sessions: Sessions, board: Board, new_project_id: uuid.UUID
) -> None:
    async def create(session: AsyncSession) -> object:
        data = ProjectCreate(id=new_project_id, name="Once", template=ProjectTemplate.FAMILY)
        project = await create_project(
            session, user_id=board.owner, origin=EventOrigin.USER, data=data
        )
        return project.id

    assert await run_second_while_first_is_open(sessions, create, create) == new_project_id
    assert await column_count(sessions, new_project_id) == 3
    async with sessions() as session:
        assert (await session.get_one(Project, new_project_id)).name == "Once"


async def test_identical_column_creates_at_once_give_one_column(
    sessions: Sessions, board: Board
) -> None:
    column_id = uuid.uuid4()
    data = ColumnCreate(id=column_id, name="QA", category=ColumnCategory.TODO)

    async def create(session: AsyncSession) -> object:
        column = await create_column(
            session,
            user_id=board.owner,
            origin=EventOrigin.USER,
            project_id=board.project_id,
            data=data,
        )
        return column.slug

    before = await column_count(sessions, board.project_id)

    assert await run_second_while_first_is_open(sessions, create, create) == "qa"
    assert await column_count(sessions, board.project_id) == before + 1


async def test_one_column_id_in_two_projects_at_once_gives_one_column_and_a_conflict(
    sessions: Sessions, board: Board
) -> None:
    data = ColumnCreate(id=uuid.uuid4(), name="QA", category=ColumnCategory.TODO)

    async with committed_board(sessions) as other:

        def create(target: Board) -> Write:
            async def write(session: AsyncSession) -> object:
                return await create_column(
                    session,
                    user_id=target.owner,
                    origin=EventOrigin.USER,
                    project_id=target.project_id,
                    data=data,
                )

            return write

        with pytest.raises(ConflictError) as error:
            await run_second_while_first_is_open(sessions, create(board), create(other))

    assert error.value.code == "id_unavailable"
