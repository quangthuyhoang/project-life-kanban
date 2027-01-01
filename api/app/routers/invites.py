"""Invite endpoints. Each handler owns the transaction and commits before responding."""

from uuid import UUID

from fastapi import APIRouter, status

from app.routers.common import ERROR_RESPONSES, Session, User
from app.schemas.invites import (
    InviteAcceptOut,
    InviteCreate,
    InviteCreatedOut,
    InviteOut,
    InvitePreviewOut,
    InviteToken,
)
from app.services import invites

router = APIRouter(prefix="/api", tags=["invites"], responses=ERROR_RESPONSES)


@router.post(
    "/projects/{project_id}/invites",
    response_model=InviteCreatedOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_invite(
    project_id: UUID, body: InviteCreate, user: User, session: Session
) -> InviteCreatedOut:
    """Make an invite link. The response is the only time its token is shown."""
    async with session.begin():
        invite, token = await invites.create_invite(
            session, user_id=user.id, project_id=project_id, data=body
        )
    return InviteCreatedOut(**InviteOut.model_validate(invite).model_dump(), token=token)


@router.delete("/invites/{invite_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_invite(invite_id: UUID, user: User, session: Session) -> None:
    """Revoke an invite."""
    async with session.begin():
        await invites.revoke_invite(session, user_id=user.id, invite_id=invite_id)


@router.post("/invites/preview", response_model=InvitePreviewOut)
async def preview_invite(body: InviteToken, user: User, session: Session) -> InvitePreviewOut:
    """Show what a link offers before joining."""
    async with session.begin():
        return await invites.preview_invite(
            session, user_id=user.id, email=user.email, token=body.token
        )


@router.post("/invites/accept", response_model=InviteAcceptOut)
async def accept_invite(body: InviteToken, user: User, session: Session) -> InviteAcceptOut:
    """Join the invite's project."""
    async with session.begin():
        return await invites.accept_invite(
            session, user_id=user.id, email=user.email, token=body.token
        )
