"""Card writes: create, update (edit and move) and complete.

Shared by REST and, later, MCP and GitHub sync. Every function flushes but never commits:
the caller owns the transaction and must roll it back if an error is raised.
"""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ConflictError, InvalidError, NotFoundError
from app.models.board_column import BoardColumn
from app.models.card import Card
from app.models.enums import ColumnCategory, EventKind, EventOrigin, MemberRole
from app.permissions import Action, get_role, move_action, require
from app.schemas.cards import CardCreate, CardUpdate
from app.services.card_order import end_position, renumber_if_crowded
from app.services.events import record_card_event
from app.services.locks import lock_project
from app.services.today_marks import clear_done_marks

MOVE_FIELDS = ("column_id", "position")


async def create_card(
    session: AsyncSession,
    *,
    user_id: UUID,
    origin: EventOrigin,
    project_id: UUID,
    data: CardCreate,
) -> Card:
    """Add a card, by default at the end of the project's first column.

    With `data.id`, repeating a create returns the card the first one made, unchanged.
    """
    role = await lock_project(session, project_id, user_id)
    require(role, Action.CREATE_CARD, resource="project")

    if data.id is not None:
        existing = await session.get(Card, data.id, populate_existing=True)
        if existing is not None:
            if (existing.project_id, existing.created_by) != (project_id, user_id):
                raise _id_unavailable()
            return existing

    if data.column_id is None:
        column = await _first_column(session, project_id)
        if column is None:
            raise ConflictError("this project has no columns", code="no_columns")
    else:
        column = await _require_column(session, project_id, data.column_id)
    if data.assignee_id is not None:
        await _require_assignable(session, project_id, data.assignee_id)

    fields = data.model_dump(exclude_unset=True, exclude={"id"})
    fields["column_id"] = column.id
    if data.position is None:
        fields["position"] = await end_position(session, column.id)
    if column.category == ColumnCategory.DONE:
        fields["completed_at"] = datetime.now(UTC)

    card = Card(project_id=project_id, created_by=user_id, **fields)
    if data.id is not None:
        card.id = data.id
    session.add(card)
    try:
        await session.flush()
    except IntegrityError as error:
        # The same id went into another project meanwhile: its lock is not ours, so only the
        # primary key sees it.
        cause = error.orig.__cause__ if error.orig is not None else None
        if getattr(cause, "constraint_name", None) != "cards_pkey":
            raise
        raise _id_unavailable() from error
    record_card_event(
        session,
        card_id=card.id,
        project_id=project_id,
        actor_id=user_id,
        origin=origin,
        kind=EventKind.CREATED,
        changes={name: (None, value) for name, value in fields.items()},
    )
    await renumber_if_crowded(session, card)
    await session.flush()
    await session.refresh(card)
    return card


async def update_card(
    session: AsyncSession,
    *,
    user_id: UUID,
    origin: EventOrigin,
    card_id: UUID,
    data: CardUpdate,
) -> Card:
    """Edit and/or move a card; only fields set on `data` can change."""
    card, role = await lock_card(session, card_id, user_id)
    require(role, Action.EDIT_CARD, Action.MOVE_CARD, Action.MOVE_OUT_OF_APPROVAL, resource="card")

    source = await _current_column(session, card)
    requested = data.model_dump(exclude_unset=True, exclude={"version"})
    changes = {name: value for name, value in requested.items() if getattr(card, name) != value}

    # None when the requested column is not one of this project's.
    target: BoardColumn | None = source
    if "column_id" in changes:
        target = await _find_column(session, card.project_id, changes["column_id"])

    # Permissions come before the version and validity checks, so they reveal nothing.
    if any(name not in MOVE_FIELDS for name in changes):
        require(role, Action.EDIT_CARD, resource="card")
    if any(name in MOVE_FIELDS for name in changes):
        require(role, move_action(source.category, target and target.category), resource="card")
    _require_version(card, data.version)
    if target is None:
        raise _invalid_column()
    if changes.get("assignee_id") is not None:
        await _require_assignable(session, card.project_id, changes["assignee_id"])

    if not changes:
        return card
    if "column_id" in changes and "position" not in requested:
        changes["position"] = await end_position(session, target.id)
    return await _apply(
        session,
        card,
        source=source,
        target=target,
        changes=changes,
        user_id=user_id,
        origin=origin,
    )


async def complete_card(
    session: AsyncSession, *, user_id: UUID, origin: EventOrigin, card_id: UUID, version: int
) -> Card:
    """Move a card to the end of the first done column; a completed card is left as it is."""
    card, role = await lock_card(session, card_id, user_id)
    source = await _current_column(session, card)
    if source.category == ColumnCategory.DONE:
        # Whatever the version: repeating a completion (e.g. a retry) must succeed.
        require(role, Action.MOVE_CARD, Action.MOVE_OUT_OF_APPROVAL, resource="card")
        return card

    require(role, move_action(source.category, ColumnCategory.DONE), resource="card")
    _require_version(card, version)
    target = await _first_column(session, card.project_id, ColumnCategory.DONE)
    if target is None:
        raise ConflictError("this project has no done column", code="no_done_column")
    changes = {"column_id": target.id, "position": await end_position(session, target.id)}
    return await _apply(
        session,
        card,
        source=source,
        target=target,
        changes=changes,
        user_id=user_id,
        origin=origin,
    )


async def apply_done_change(
    session: AsyncSession,
    *,
    column_id: UUID,
    was_done: bool,
    is_done: bool,
    user_id: UUID,
    origin: EventOrigin,
) -> None:
    """Complete or reopen a column's cards when the column itself becomes, or stops being, done.

    The caller must hold the project lock and have authorised the column change.
    """
    if was_done == is_done:
        return
    query = (
        select(Card)
        .where(Card.column_id == column_id)
        .order_by(Card.position, Card.id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    cards = list(await session.scalars(query))
    completion = await _cross_done_boundary(
        session, [card.id for card in cards], was_done=was_done, is_done=is_done
    )
    if completion is None:
        return
    kind, completed_at = completion
    for card in cards:
        record_card_event(
            session,
            card_id=card.id,
            project_id=card.project_id,
            actor_id=user_id,
            origin=origin,
            kind=kind,
            changes={"completed_at": (card.completed_at, completed_at)},
        )
        card.completed_at = completed_at
    await session.flush()


async def _cross_done_boundary(
    session: AsyncSession, card_ids: list[UUID], *, was_done: bool, is_done: bool
) -> tuple[EventKind, datetime | None] | None:
    """What cards crossing the done boundary get: the event and completed_at; None if they don't.

    Every completion and reopening comes through here, so reopened cards are always unchecked
    on Today lists. The caller holds the cards' locks.
    """
    if was_done == is_done:
        return None
    if is_done:
        return EventKind.COMPLETED, datetime.now(UTC)
    await clear_done_marks(session, card_ids)
    return EventKind.REOPENED, None


async def _apply(
    session: AsyncSession,
    card: Card,
    *,
    source: BoardColumn,
    target: BoardColumn,
    changes: dict[str, object],
    user_id: UUID,
    origin: EventOrigin,
) -> Card:
    """Write already-authorised changes to a locked card, with their events."""
    was_done = source.category == ColumnCategory.DONE
    is_done = target.category == ColumnCategory.DONE
    move_kind = EventKind.MOVED
    completion = await _cross_done_boundary(session, [card.id], was_done=was_done, is_done=is_done)
    if completion is not None:
        move_kind, changes["completed_at"] = completion

    diff = {name: (getattr(card, name), value) for name, value in changes.items()}
    edits = {n: d for n, d in diff.items() if n not in (*MOVE_FIELDS, "completed_at")}
    moves = {n: d for n, d in diff.items() if n not in edits}

    for name, value in changes.items():
        setattr(card, name, value)
    await session.flush()
    for kind, event_changes in ((EventKind.UPDATED, edits), (move_kind, moves)):
        if event_changes:
            record_card_event(
                session,
                card_id=card.id,
                project_id=card.project_id,
                actor_id=user_id,
                origin=origin,
                kind=kind,
                changes=event_changes,
            )
    if moves:
        await renumber_if_crowded(session, card)
    await session.flush()
    # The database triggers set version and updated_at.
    await session.refresh(card)
    return card


async def lock_card(session: AsyncSession, card_id: UUID, user_id: UUID) -> tuple[Card, MemberRole]:
    """Lock the card's project and then the card; NotFoundError for non-members."""
    not_found = NotFoundError("card not found")
    project_id = await session.scalar(select(Card.project_id).where(Card.id == card_id))
    if project_id is None:
        raise not_found
    role = await lock_project(session, project_id, user_id)
    if role is None:
        raise not_found
    # FOR NO KEY UPDATE: a new Today pin of this card must not wait for this write.
    card = await session.get(
        Card, card_id, with_for_update={"key_share": True}, populate_existing=True
    )
    if card is None:
        raise not_found
    return card, role


def _require_version(card: Card, version: int) -> None:
    if card.version != version:
        raise ConflictError(
            "the card has changed since you loaded it",
            code="version_conflict",
            current_version=card.version,
        )


async def _require_assignable(session: AsyncSession, project_id: UUID, user_id: UUID) -> None:
    if await get_role(session, project_id, user_id) is None:
        raise InvalidError("the assignee is not a member of this project", code="invalid_assignee")


async def _current_column(session: AsyncSession, card: Card) -> BoardColumn:
    """The column the card is in (a foreign key guarantees it exists)."""
    return await session.get_one(BoardColumn, card.column_id, populate_existing=True)


async def _find_column(
    session: AsyncSession, project_id: UUID, column_id: object
) -> BoardColumn | None:
    query = select(BoardColumn).where(
        BoardColumn.id == column_id, BoardColumn.project_id == project_id
    )
    return await session.scalar(query.execution_options(populate_existing=True))


async def _require_column(session: AsyncSession, project_id: UUID, column_id: UUID) -> BoardColumn:
    column = await _find_column(session, project_id, column_id)
    if column is None:
        raise _invalid_column()
    return column


async def _first_column(
    session: AsyncSession, project_id: UUID, category: ColumnCategory | None = None
) -> BoardColumn | None:
    query = select(BoardColumn).where(BoardColumn.project_id == project_id)
    if category is not None:
        query = query.where(BoardColumn.category == category)
    query = query.order_by(BoardColumn.position, BoardColumn.id).limit(1)
    return await session.scalar(query.execution_options(populate_existing=True))


def _id_unavailable() -> ConflictError:
    """Says nothing about the card that has the id: it may be one the caller cannot see."""
    return ConflictError("this card id cannot be used", code="id_unavailable")


def _invalid_column() -> InvalidError:
    return InvalidError("the column does not belong to this project", code="invalid_column")
