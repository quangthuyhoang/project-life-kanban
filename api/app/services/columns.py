"""Column writes: add a column, and rename, recategorise, move or limit one.

Every function flushes but never commits: the caller owns the transaction and must roll it back
if an error is raised.
"""

import re
import unicodedata
from uuid import UUID

from sqlalchemy import exists, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ConflictError, NotFoundError
from app.models.board_column import BoardColumn
from app.models.enums import ColumnCategory, EventOrigin
from app.permissions import Action, require
from app.schemas.columns import ColumnCreate, ColumnUpdate
from app.services.card_order import end_column_position, renumber_columns_if_crowded
from app.services.cards import apply_done_change
from app.services.locks import lock_project

FALLBACK_SLUG = "column"
# Latin letters that NFKD leaves whole, so they would otherwise be dropped from slugs.
ASCII_LETTERS = str.maketrans(
    {
        "æ": "ae",
        "œ": "oe",
        "þ": "th",
        "ŋ": "ng",
        "đ": "d",
        "ð": "d",
        "ħ": "h",
        "ı": "i",
        "ĸ": "k",
        "ł": "l",
        "ø": "o",
        "ŧ": "t",
    }
)


async def create_column(
    session: AsyncSession,
    *,
    user_id: UUID,
    origin: EventOrigin,
    project_id: UUID,
    data: ColumnCreate,
) -> BoardColumn:
    """Add a column, by default after the last one, with a slug derived from its name.

    With `data.id`, repeating a create returns the column the first one made, unchanged.
    """
    role = await lock_project(session, project_id, user_id)
    require(role, Action.MANAGE_COLUMNS, resource="project")

    if data.id is not None:
        existing = await session.get(BoardColumn, data.id, populate_existing=True)
        if existing is not None:
            if existing.project_id != project_id:
                raise _id_unavailable()
            return existing

    position = data.position
    if position is None:
        position = await end_column_position(session, project_id)
    values: dict[str, object] = {
        "project_id": project_id,
        "name": data.name,
        "slug": await _free_slug(session, project_id, data.name),
        "category": data.category,
        "position": position,
    }
    if data.id is not None:
        values["id"] = data.id
    # The same id may be going into another project: its lock is not ours, so only the primary
    # key sees it, and nothing is inserted here.
    new_id = await session.scalar(
        insert(BoardColumn)
        .values(values)
        .on_conflict_do_nothing(index_elements=[BoardColumn.id])
        .returning(BoardColumn.id)
    )
    if new_id is None:
        raise _id_unavailable()
    column = await session.get_one(BoardColumn, new_id)
    await renumber_columns_if_crowded(session, column)
    await session.refresh(column)
    return column


def _id_unavailable() -> ConflictError:
    """Says only that the id can't be used, never what holds it."""
    return ConflictError("that id is not available", code="id_unavailable")


async def update_column(
    session: AsyncSession,
    *,
    user_id: UUID,
    origin: EventOrigin,
    column_id: UUID,
    data: ColumnUpdate,
) -> BoardColumn:
    """Change the fields set on `data`; the slug never changes."""
    not_found = NotFoundError("column not found")
    project_id = await session.scalar(
        select(BoardColumn.project_id).where(BoardColumn.id == column_id)
    )
    if project_id is None:
        raise not_found
    role = await lock_project(session, project_id, user_id)
    require(role, Action.MANAGE_COLUMNS, resource="column")
    column = await session.get(BoardColumn, column_id, populate_existing=True)
    if column is None:
        raise not_found

    requested = data.model_dump(exclude_unset=True)
    changes = {name: value for name, value in requested.items() if getattr(column, name) != value}
    if not changes:
        return column

    was_done = column.category == ColumnCategory.DONE
    is_done = changes.get("category", column.category) == ColumnCategory.DONE
    if was_done != is_done:
        await _require_other_column(session, column, done=was_done)
    for name, value in changes.items():
        setattr(column, name, value)
    await session.flush()
    await apply_done_change(
        session,
        column_id=column.id,
        was_done=was_done,
        is_done=is_done,
        user_id=user_id,
        origin=origin,
    )
    if "position" in changes:
        await renumber_columns_if_crowded(session, column)
    # The database trigger sets updated_at.
    await session.refresh(column)
    return column


async def _require_other_column(session: AsyncSession, column: BoardColumn, *, done: bool) -> None:
    """A project keeps at least one done column and one that isn't.

    `done` is the side `column` is leaving, which another column must still be on.
    """
    is_done = BoardColumn.category == ColumnCategory.DONE
    query = select(
        exists().where(
            BoardColumn.project_id == column.project_id,
            BoardColumn.id != column.id,
            is_done if done else ~is_done,
        )
    )
    if await session.scalar(query):
        return
    if done:
        raise ConflictError("a project needs a done column", code="needs_done_column")
    raise ConflictError("a project needs a column that isn't done", code="needs_open_column")


async def _free_slug(session: AsyncSession, project_id: UUID, name: str) -> str:
    """A slug no column of the project uses. The project lock keeps it free until commit."""
    taken = set(
        await session.scalars(select(BoardColumn.slug).where(BoardColumn.project_id == project_id))
    )
    base = _slugify(name)
    slug, suffix = base, 2
    while slug in taken:
        slug, suffix = f"{base}-{suffix}", suffix + 1
    return slug


def _slugify(name: str) -> str:
    """ASCII, lower case and hyphenated, as the board_columns check requires; accents dropped."""
    folded = unicodedata.normalize("NFKD", unicodedata.normalize("NFKD", name).casefold())
    plain = "".join(char for char in folded if not unicodedata.combining(char))
    plain = plain.translate(ASCII_LETTERS)
    return re.sub(r"[^a-z0-9]+", "-", plain).strip("-") or FALLBACK_SLUG
