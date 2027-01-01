"""Invite links: create, revoke, preview and accept.

The API bypasses row-level security, so the checks here are the only guard. A raw token is never
stored, logged or put in an error. Writing functions flush but never commit: the caller owns the
transaction and must roll it back if an error is raised.
"""

import hashlib
import logging
import re
import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ConflictError, ForbiddenError, NotFoundError
from app.models.enums import MemberRole
from app.models.profile import Profile
from app.models.project import Project, ProjectMember
from app.models.project_invite import ProjectInvite
from app.permissions import Action, get_role, require
from app.schemas.invites import InviteAcceptOut, InviteCreate, InvitePreviewOut
from app.services.locks import lock_project, lock_project_for_joiner

log = logging.getLogger(__name__)

TOKEN_BYTES = 32
TOKEN_PATTERN = re.compile(f"[0-9a-f]{{{TOKEN_BYTES * 2}}}")


async def create_invite(
    session: AsyncSession, *, user_id: UUID, project_id: UUID, data: InviteCreate
) -> tuple[ProjectInvite, str]:
    """A new invite and its raw token, which cannot be recovered later."""
    # The role is checked twice. Before the lock, which refuses archived projects, so that other
    # roles get 403 and not that. After it, because the caller may have been demoted or removed
    # while this waited, and must not come away with a working link.
    require(await get_role(session, project_id, user_id), Action.MANAGE_MEMBERS, resource="project")
    role = await lock_project(session, project_id, user_id)
    require(role, Action.MANAGE_MEMBERS, resource="project")
    project = await session.get_one(Project, project_id, populate_existing=True)
    if project.is_private_inbox:
        raise ConflictError("the Life Inbox cannot be shared", code="inbox_not_shareable")

    token = secrets.token_hex(TOKEN_BYTES)
    invite = ProjectInvite(
        project_id=project_id,
        role=data.role,
        token_hash=_digest(token),
        locked_email=data.locked_email,
        max_uses=data.max_uses,
        expires_at=datetime.now(UTC) + timedelta(days=data.expires_in_days),
        created_by=user_id,
    )
    session.add(invite)
    await session.flush()
    await session.refresh(invite)
    log.info("created invite %s in project %s by user %s", invite.id, project_id, user_id)
    return invite, token


async def revoke_invite(session: AsyncSession, *, user_id: UUID, invite_id: UUID) -> None:
    """Stop a link from admitting anyone else; repeating it keeps the first revocation time."""
    not_found = NotFoundError("invite not found")
    project_id = await session.scalar(
        select(ProjectInvite.project_id).where(ProjectInvite.id == invite_id)
    )
    if project_id is None:
        raise not_found
    # Archived projects too: revoking only takes access away.
    role = await lock_project(session, project_id, user_id, allow_archived=True)
    require(role, Action.MANAGE_MEMBERS, resource="invite")
    invite = await _lock_invite(session, invite_id)
    if invite is None:
        raise not_found
    if invite.revoked_at is not None:
        return
    invite.revoked_at = datetime.now(UTC)
    await session.flush()
    log.info("revoked invite %s in project %s by user %s", invite_id, project_id, user_id)


async def preview_invite(
    session: AsyncSession, *, user_id: UUID, email: str | None, token: str
) -> InvitePreviewOut:
    """What a link offers the caller. Changes nothing."""
    query = (
        select(ProjectInvite, Project, Profile.display_name)
        .join(Project, Project.id == ProjectInvite.project_id)
        .join(Profile, Profile.id == ProjectInvite.created_by)
        .where(ProjectInvite.token_hash == _token_digest(token))
    )
    row = (await session.execute(query)).first()
    if row is None:
        raise _unavailable()
    invite, project, inviter_name = row
    role = await get_role(session, project.id, user_id)
    if role is None:
        _check_usable(invite, project, email)
    return InvitePreviewOut(
        project_name=project.name,
        project_icon=project.icon,
        project_color=project.color,
        inviter_name=inviter_name,
        role=invite.role if role is None else role,
        already_member=role is not None,
        project_id=None if role is None else project.id,
    )


async def accept_invite(
    session: AsyncSession, *, user_id: UUID, email: str | None, token: str
) -> InviteAcceptOut:
    """Join the invite's project, counting one use.

    A member gets success whatever the state of the link, with no use counted and no role change.
    """
    query = select(ProjectInvite.id, ProjectInvite.project_id).where(
        ProjectInvite.token_hash == _token_digest(token)
    )
    found = (await session.execute(query)).first()
    if found is None:
        raise _unavailable()
    # Project, then invite, like every other write. Only what is read from here on is trusted:
    # a revoke or another accept may have committed while this one waited.
    project = await lock_project_for_joiner(session, found.project_id)
    invite = await _lock_invite(session, found.id)
    if project is None or invite is None:
        raise _unavailable()
    role: MemberRole | None = await get_role(session, project.id, user_id)
    if role is not None:
        return InviteAcceptOut(project_id=project.id, role=role, already_member=True)
    _check_usable(invite, project, email)

    session.add(
        ProjectMember(
            project_id=project.id, user_id=user_id, role=invite.role, added_by=invite.created_by
        )
    )
    invite.uses += 1
    await session.flush()
    log.info("user %s accepted invite %s in project %s", user_id, invite.id, project.id)
    return InviteAcceptOut(project_id=project.id, role=invite.role, already_member=False)


async def _lock_invite(session: AsyncSession, invite_id: UUID) -> ProjectInvite | None:
    """The invite as it is now, locked until commit. Lock its project first."""
    return await session.get(ProjectInvite, invite_id, with_for_update=True, populate_existing=True)


def _check_usable(invite: ProjectInvite, project: Project, email: str | None) -> None:
    """Raise unless the link can still admit the holder of `email`, who is not a member.

    The dead-link checks come first, so only a live link ever says it is for someone else.
    """
    if (
        invite.revoked_at is not None
        # The clock now, not the transaction's start: accepting may have waited for its locks.
        or invite.expires_at <= datetime.now(UTC)
        or invite.uses >= invite.max_uses
        or project.archived_at is not None
        or project.is_private_inbox
    ):
        raise _unavailable()
    if invite.locked_email is None:
        return
    # The locked address is ASCII, and lower() turns some other letters into ASCII ones.
    if email is None or not email.isascii() or email.lower() != invite.locked_email:
        raise ForbiddenError("this invite is for a different account", code="invite_wrong_account")


def _token_digest(token: str) -> str:
    """The digest to look up; anything but a well-formed token is as dead as an unknown one."""
    if TOKEN_PATTERN.fullmatch(token) is None:
        raise _unavailable()
    return _digest(token)


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def _unavailable() -> NotFoundError:
    """The one answer for every dead link, so that none can be told apart."""
    return NotFoundError("this invite link is not available", code="invite_unavailable")
