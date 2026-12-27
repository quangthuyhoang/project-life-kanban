"""Comment write endpoints. Each handler owns the transaction and commits before responding."""

from uuid import UUID

from fastapi import APIRouter, status

from app.models.enums import EventOrigin
from app.routers.common import ERROR_RESPONSES, Session, User
from app.schemas.comments import CommentCreate, CommentOut, CommentUpdate
from app.services import comments

router = APIRouter(prefix="/api", tags=["comments"], responses=ERROR_RESPONSES)


@router.post(
    "/cards/{card_id}/comments",
    response_model=CommentOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_comment(
    card_id: UUID, body: CommentCreate, user: User, session: Session
) -> CommentOut:
    """Add a note to a card."""
    async with session.begin():
        comment = await comments.create_comment(
            session, user_id=user.id, origin=EventOrigin.USER, card_id=card_id, data=body
        )
    return CommentOut.model_validate(comment)


@router.patch("/comments/{comment_id}", response_model=CommentOut)
async def update_comment(
    comment_id: UUID, body: CommentUpdate, user: User, session: Session
) -> CommentOut:
    """Edit your own note."""
    async with session.begin():
        comment = await comments.update_comment(
            session, user_id=user.id, comment_id=comment_id, data=body
        )
    return CommentOut.model_validate(comment)
