"""Notes on cards: add and edit.

Every function flushes but never commits: the caller owns the transaction.
"""

from uuid import UUID

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ConflictError, ForbiddenError, NotFoundError
from app.models.comment import Comment
from app.models.enums import CommentAuthor, CommentKind, EventKind, EventOrigin
from app.permissions import Action, require
from app.schemas.comments import CommentCreate, CommentUpdate
from app.services.cards import lock_card
from app.services.events import record_card_event
from app.services.locks import lock_project


async def create_comment(
    session: AsyncSession,
    *,
    user_id: UUID,
    origin: EventOrigin,
    card_id: UUID,
    data: CommentCreate,
) -> Comment:
    """Add a note to a card.

    With `data.id`, repeating a create returns the note the first one made, unchanged.
    """
    card, role = await lock_card(session, card_id, user_id)
    require(role, Action.COMMENT, resource="card")

    if data.id is not None:
        existing = await session.get(Comment, data.id, populate_existing=True)
        if existing is not None:
            if (existing.card_id, existing.author_id) != (card.id, user_id):
                raise _id_unavailable()
            return existing

    author_type = CommentAuthor.CLAUDE if origin == EventOrigin.CLAUDE else CommentAuthor.USER
    comment = Comment(
        project_id=card.project_id,
        card_id=card.id,
        author_type=author_type,
        author_id=user_id,
        kind=CommentKind.NOTE,
        body=data.body,
    )
    if data.id is not None:
        comment.id = data.id
    session.add(comment)
    try:
        await session.flush()
    except IntegrityError as error:
        # The same id went into another project meanwhile: its lock is not ours, so only the
        # primary key sees it.
        cause = error.orig.__cause__ if error.orig is not None else None
        if getattr(cause, "constraint_name", None) != "comments_pkey":
            raise
        raise _id_unavailable() from error
    record_card_event(
        session,
        card_id=card.id,
        project_id=card.project_id,
        actor_id=user_id,
        origin=origin,
        kind=EventKind.COMMENTED,
        # The id only: the feed must not keep a second copy of what was written.
        changes={"comment_id": (None, comment.id)},
    )
    await session.flush()
    await session.refresh(comment)
    return comment


async def update_comment(
    session: AsyncSession, *, user_id: UUID, comment_id: UUID, data: CommentUpdate
) -> Comment:
    """Change the text of the caller's own note. Edits write no event."""
    not_found = NotFoundError("comment not found")
    existing = await session.get(Comment, comment_id)
    if existing is None:
        raise not_found
    role = await lock_project(session, existing.project_id, user_id)
    require(role, Action.COMMENT, resource="comment")
    comment = await session.get(Comment, comment_id, with_for_update=True, populate_existing=True)
    if comment is None:
        raise not_found
    if comment.author_id != user_id:
        raise ForbiddenError("only the author can edit a comment")
    if comment.kind != CommentKind.NOTE:
        raise ForbiddenError("only notes can be edited")

    comment.body = data.body
    await session.flush()
    # The database trigger sets updated_at.
    await session.refresh(comment)
    return comment


def _id_unavailable() -> ConflictError:
    """Says nothing about what has the id: it may be on a card the caller cannot see."""
    return ConflictError("this comment id cannot be used", code="id_unavailable")
