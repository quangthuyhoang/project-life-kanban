"""Invites accepted and revoked on separate real connections. Rows are deleted after."""

import asyncio
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db import create_session_factory
from app.errors import ForbiddenError, NotFoundError
from app.models.enums import MemberRole
from app.models.project import ProjectMember
from app.models.project_invite import ProjectInvite
from app.schemas.invites import InviteAcceptOut, InviteCreate
from app.services.invites import accept_invite, create_invite, revoke_invite
from app.services.locks import lock_project_for_joiner
from tests.factories import (
    Board,
    Sessions,
    Write,
    committed_board,
    make_invite,
    make_user,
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
async def newcomers(sessions: Sessions, board: Board) -> AsyncIterator[list[uuid.UUID]]:
    """Two committed users who are not in the board's project."""
    async with sessions.begin() as session:
        users = [await make_user(session), await make_user(session)]
    yield users
    async with sessions.begin() as session:
        await session.execute(text("delete from auth.users where id = any(:ids)"), {"ids": users})


async def committed_invite(
    sessions: Sessions, board: Board, **fields: object
) -> tuple[uuid.UUID, str]:
    async with sessions.begin() as session:
        invite, token = await make_invite(session, board, **fields)
    return invite.id, token


def accept(user_id: uuid.UUID, token: str, results: list[InviteAcceptOut] | None = None) -> Write:
    async def write(session: AsyncSession) -> InviteAcceptOut:
        result = await accept_invite(session, user_id=user_id, email=None, token=token)
        if results is not None:
            results.append(result)
        return result

    return write


def revoke(board: Board, invite_id: uuid.UUID) -> Write:
    async def write(session: AsyncSession) -> None:
        await revoke_invite(session, user_id=board.owner, invite_id=invite_id)

    return write


async def uses_and_joined(
    sessions: Sessions, board: Board, invite_id: uuid.UUID, users: list[uuid.UUID]
) -> tuple[int, int]:
    query = select(ProjectMember.user_id).where(
        ProjectMember.project_id == board.project_id, ProjectMember.user_id.in_(users)
    )
    async with sessions() as session:
        joined = list(await session.scalars(query))
        return (await session.get_one(ProjectInvite, invite_id)).uses, len(joined)


async def test_two_people_racing_for_the_last_use_admit_exactly_one(
    sessions: Sessions, board: Board, newcomers: list[uuid.UUID]
) -> None:
    invite_id, token = await committed_invite(sessions, board)
    first, second = newcomers

    with pytest.raises(NotFoundError) as error:
        await run_second_while_first_is_open(sessions, accept(first, token), accept(second, token))

    assert error.value.code == "invite_unavailable"
    assert await uses_and_joined(sessions, board, invite_id, newcomers) == (1, 1)


async def test_two_people_accepting_at_once_with_no_order_forced_admit_exactly_one(
    sessions: Sessions, board: Board, newcomers: list[uuid.UUID]
) -> None:
    invite_id, token = await committed_invite(sessions, board)

    async def attempt(user_id: uuid.UUID) -> object:
        async with sessions.begin() as session:
            return await accept(user_id, token)(session)

    outcomes = await asyncio.gather(*map(attempt, newcomers), return_exceptions=True)

    assert sorted(type(outcome).__name__ for outcome in outcomes) == [
        "InviteAcceptOut",
        "NotFoundError",
    ]
    assert await uses_and_joined(sessions, board, invite_id, newcomers) == (1, 1)


async def test_one_person_accepting_twice_at_once_uses_one_use(
    sessions: Sessions, board: Board, newcomers: list[uuid.UUID]
) -> None:
    invite_id, token = await committed_invite(sessions, board, max_uses=5)
    results: list[InviteAcceptOut] = []
    write = accept(newcomers[0], token, results)

    await run_second_while_first_is_open(sessions, write, write)

    assert [result.already_member for result in results] == [False, True]
    assert await uses_and_joined(sessions, board, invite_id, newcomers) == (1, 1)


async def test_an_accept_waiting_on_a_revoke_is_refused(
    sessions: Sessions, board: Board, newcomers: list[uuid.UUID]
) -> None:
    invite_id, token = await committed_invite(sessions, board, max_uses=5)

    with pytest.raises(NotFoundError) as error:
        await run_second_while_first_is_open(
            sessions, revoke(board, invite_id), accept(newcomers[0], token)
        )

    assert error.value.code == "invite_unavailable"
    assert await uses_and_joined(sessions, board, invite_id, newcomers) == (0, 0)


async def test_a_revoke_waiting_on_an_accept_closes_the_link_behind_it(
    sessions: Sessions, board: Board, newcomers: list[uuid.UUID]
) -> None:
    invite_id, token = await committed_invite(sessions, board, max_uses=5)
    first, second = newcomers

    await run_second_while_first_is_open(sessions, accept(first, token), revoke(board, invite_id))

    with pytest.raises(NotFoundError):
        async with sessions.begin() as session:
            await accept(second, token)(session)
    assert await uses_and_joined(sessions, board, invite_id, newcomers) == (1, 1)


async def test_expiry_is_judged_after_waiting_for_the_lock(
    sessions: Sessions, board: Board, newcomers: list[uuid.UUID]
) -> None:
    invite_id, token = await committed_invite(sessions, board)
    async with sessions.begin() as session:
        invite = await session.get_one(ProjectInvite, invite_id)
        # Still valid when the accept starts, expired by the time it gets the project.
        invite.expires_at = datetime.now(UTC) + timedelta(seconds=0.3)

    async def hold_project(session: AsyncSession) -> object:
        return await lock_project_for_joiner(session, board.project_id)

    with pytest.raises(NotFoundError):
        await run_second_while_first_is_open(sessions, hold_project, accept(newcomers[0], token))

    assert await uses_and_joined(sessions, board, invite_id, newcomers) == (0, 0)


async def test_an_owner_demoted_while_their_create_waits_gets_no_link(
    sessions: Sessions, board: Board
) -> None:
    async def demote(session: AsyncSession) -> None:
        await lock_project_for_joiner(session, board.project_id)
        # Somebody else takes over, so the board keeps an owner.
        for old_role, new_role in (
            (MemberRole.EDITOR, MemberRole.OWNER),
            (MemberRole.OWNER, MemberRole.VIEWER),
        ):
            key = (board.project_id, board.users[old_role])
            (await session.get_one(ProjectMember, key)).role = new_role
        await session.flush()

    async def create(session: AsyncSession) -> object:
        return await create_invite(
            session,
            user_id=board.owner,
            project_id=board.project_id,
            data=InviteCreate(role=MemberRole.EDITOR),
        )

    with pytest.raises(ForbiddenError):
        await run_second_while_first_is_open(sessions, demote, create)

    query = select(func.count()).where(ProjectInvite.project_id == board.project_id)
    async with sessions() as session:
        assert await session.scalar(query) == 0
