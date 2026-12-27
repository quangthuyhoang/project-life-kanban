"""Who may do what (ARCHITECTURE §7). The API bypasses RLS, so this is the only write guard."""

from collections.abc import Mapping
from enum import StrEnum
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ForbiddenError, NotFoundError
from app.models.enums import ColumnCategory, MemberRole
from app.models.project import ProjectMember


class Action(StrEnum):
    """The rows of the role table."""

    VIEW = "view"
    COMMENT = "comment"
    CREATE_CARD = "create_card"
    EDIT_CARD = "edit_card"
    # Any move (column or position) that does not leave Pending approval.
    MOVE_CARD = "move_card"
    MOVE_OUT_OF_APPROVAL = "move_out_of_approval"
    # Rename, recolour, archive and unarchive.
    MANAGE_PROJECT = "manage_project"
    MANAGE_COLUMNS = "manage_columns"
    MANAGE_MEMBERS = "manage_members"


_EVERYONE = frozenset({Action.VIEW, Action.COMMENT})

ROLE_ACTIONS: Mapping[MemberRole, frozenset[Action]] = {
    MemberRole.VIEWER: _EVERYONE,
    MemberRole.APPROVER: _EVERYONE | {Action.MOVE_OUT_OF_APPROVAL},
    MemberRole.EDITOR: _EVERYONE | {Action.CREATE_CARD, Action.EDIT_CARD, Action.MOVE_CARD},
    MemberRole.OWNER: frozenset(Action),
}


async def get_role(session: AsyncSession, project_id: UUID, user_id: UUID) -> MemberRole | None:
    """The user's role in the project, or None when they are not a member (or it is missing)."""
    query = select(ProjectMember.role).where(
        ProjectMember.project_id == project_id, ProjectMember.user_id == user_id
    )
    return await session.scalar(query)


def require(role: MemberRole | None, *actions: Action, resource: str) -> MemberRole:
    """Return the role if it allows at least one of `actions`.

    Raises NotFoundError for non-members (so ids cannot be probed), ForbiddenError otherwise.
    `resource` names what the caller asked for, e.g. "card".
    """
    if role is None:
        raise NotFoundError(f"{resource} not found")
    if ROLE_ACTIONS[role].isdisjoint(actions):
        raise ForbiddenError("your role in this project does not allow that")
    return role


def move_action(source: ColumnCategory, target: ColumnCategory | None) -> Action:
    """The action needed to move a card from a `source` column to a `target` column."""
    pending = ColumnCategory.PENDING_APPROVAL
    if source == pending and target != pending:
        return Action.MOVE_OUT_OF_APPROVAL
    return Action.MOVE_CARD
