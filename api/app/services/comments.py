"""Notes on cards: add and edit.

Every function flushes but never commits: the caller owns the transaction.
"""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ForbiddenError, NotFoundError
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
    """Add a note to a card."""
    card, role = await lock_card(session, card_id, user_id)
    require(role, Action.COMMENT, resource="card")

    author_type = CommentAuthor.CLAUDE if origin == EventOrigin.CLAUDE else CommentAuthor.USER
    comment = Comment(
        project_id=card.project_id,
        card_id=card.id,
        author_type=author_type,
        author_id=user_id,
        kind=CommentKind.NOTE,
        body=data.body,
    )
    session.add(comment)
    await session.flush()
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
