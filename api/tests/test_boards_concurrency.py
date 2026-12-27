"""Concurrent project and column writes on separate real connections. Rows are deleted after."""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.db import create_session_factory
from app.errors import ConflictError
from app.models.enums import ColumnCategory, EventOrigin
from app.schemas.columns import ColumnCreate, ColumnUpdate
from app.schemas.projects import ProjectUpdate
from app.services.columns import create_column, update_column
from app.services.projects import update_project
from tests.factories import Board, committed_board, make_card

pytestmark = pytest.mark.db

# Long enough for an unblocked write to finish, so "still pending" means it is waiting on a lock.
BLOCKED_AFTER_SECONDS = 0.5

type Sessions = async_sessionmaker[AsyncSession]
type Write = Callable[[AsyncSession], Awaitable[object]]


@pytest.fixture
def sessions(db_engine: AsyncEngine) -> Sessions:
    return create_session_factory(db_engine)


@pytest.fixture
async def board(sessions: Sessions) -> AsyncIterator[Board]:
    async with committed_board(sessions) as board:
        yield board


async def run_second_while_first_is_open(sessions: Sessions, first: Write, second: Write) -> object:
    """Start `second` while `first` is uncommitted, check it waits, then return its result."""

    async def in_transaction() -> object:
        async with sessions.begin() as session:
            return await second(session)

    async with sessions.begin() as session:
        await first(session)
        task = asyncio.create_task(in_transaction())
        done, _ = await asyncio.wait({task}, timeout=BLOCKED_AFTER_SECONDS)
        assert not done
    return await task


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
