"""Builds users, projects and cards in the local database for tests.

Only `committed_board` commits, and it removes what it made.
"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.board_column import BoardColumn
from app.models.card import Card, CardEvent
from app.models.enums import EventOrigin, MemberRole, ProjectKind
from app.models.project import Project, ProjectMember
from app.schemas.cards import CardCreate
from app.services.cards import create_card


@dataclass(frozen=True)
class Board:
    """A business project with one user per role, plus a user who is not a member."""

    project_id: uuid.UUID
    users: dict[MemberRole, uuid.UUID]
    outsider: uuid.UUID
    columns: dict[str, uuid.UUID]

    @property
    def owner(self) -> uuid.UUID:
        return self.users[MemberRole.OWNER]

    @property
    def user_ids(self) -> list[uuid.UUID]:
        return [*self.users.values(), self.outsider]


async def make_user(session: AsyncSession) -> uuid.UUID:
    """An auth user; the signup trigger adds the profile and Life Inbox."""
    user_id = uuid.uuid4()
    await session.execute(
        text("insert into auth.users (id, email) values (:id, :email)"),
        {"id": user_id, "email": f"test-{user_id}@example.test"},
    )
    return user_id


async def make_board(session: AsyncSession) -> Board:
    """A project with the business columns (backlog ... pending-approval, done)."""
    users = {role: await make_user(session) for role in MemberRole}
    outsider = await make_user(session)
    project = Project(
        name="Test board", kind=ProjectKind.BUSINESS, created_by=users[MemberRole.OWNER]
    )
    session.add(project)
    await session.flush()
    session.add_all(
        ProjectMember(project_id=project.id, user_id=user_id, role=role)
        for role, user_id in users.items()
    )
    await session.execute(
        text("select public.create_default_columns(:id, 'business')"), {"id": project.id}
    )
    rows = await session.scalars(select(BoardColumn).where(BoardColumn.project_id == project.id))
    return Board(project.id, users, outsider, {column.slug: column.id for column in rows})


@asynccontextmanager
async def committed_board(sessions: async_sessionmaker[AsyncSession]) -> AsyncIterator[Board]:
    """A board other connections can see, removed afterwards even when the test fails."""
    async with sessions.begin() as session:
        board = await make_board(session)
    try:
        yield board
    finally:
        async with sessions.begin() as session:
            # The project goes first: its sole owner cannot be deleted while it has members.
            await session.execute(
                text("delete from public.projects where id = :id"), {"id": board.project_id}
            )
            await session.execute(
                text("delete from auth.users where id = any(:ids)"), {"ids": board.user_ids}
            )


async def make_card(
    session: AsyncSession, board: Board, column: str = "to-do", **fields: object
) -> Card:
    """A card created by the owner through the real service."""
    data = CardCreate.model_validate(
        {"title": "A card", "column_id": board.columns[column], **fields}
    )
    return await create_card(
        session,
        user_id=board.owner,
        origin=EventOrigin.USER,
        project_id=board.project_id,
        data=data,
    )


async def card_events(session: AsyncSession, card_id: uuid.UUID) -> list[CardEvent]:
    """The card's events, oldest first."""
    query = select(CardEvent).where(CardEvent.card_id == card_id).order_by(CardEvent.id)
    return list(await session.scalars(query))


async def titles_in_order(session: AsyncSession, column_id: uuid.UUID) -> list[str]:
    """Card titles in a column, top to bottom."""
    query = select(Card.title).where(Card.column_id == column_id).order_by(Card.position, Card.id)
    return list(await session.scalars(query))
