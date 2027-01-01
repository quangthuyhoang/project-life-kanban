"""The lock every board write takes first, so board writes cannot deadlock each other."""

from uuid import UUID

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ConflictError
from app.models.enums import MemberRole
from app.models.project import Project, ProjectMember
from app.permissions import get_role


async def lock_project(
    session: AsyncSession, project_id: UUID, user_id: UUID, *, allow_archived: bool = False
) -> MemberRole | None:
    """Lock the project until commit for one of its members, and return their role.

    Lock order is always project, then cards. Serialising writes per project means two moves
    that renumber a column can never wait on each other's rows. Account deletion locks in
    another order (profile, then project) and can still deadlock with a write. Non-members get
    None and lock nothing. The role is read after the lock, so it is current even if this call
    had to wait.

    An archived project is read-only, so for members this raises ConflictError
    `project_archived` unless `allow_archived` is set. Only two writes set it: the project
    PATCH, to unarchive, and revoking an invite, which only takes access away.
    """
    is_member = exists().where(
        ProjectMember.project_id == Project.id, ProjectMember.user_id == user_id
    )
    # FOR NO KEY UPDATE still lets rows that reference the project be inserted.
    query = (
        select(Project.id, Project.archived_at)
        .where(Project.id == project_id, is_member)
        .with_for_update(key_share=True)
    )
    project = (await session.execute(query)).first()
    if project is None:
        return None
    if project.archived_at is not None and not allow_archived:
        raise ConflictError(
            "this project is archived; unarchive it to make changes", code="project_archived"
        )
    return await get_role(session, project_id, user_id)


async def lock_project_for_joiner(session: AsyncSession, project_id: UUID) -> Project | None:
    """`lock_project` for someone who may not be a member yet: accepting an invite.

    The same lock, on the same row, so joining queues behind every other write to the project.
    Only call this for a caller who holds an invite to the project; it checks nothing itself.
    """
    return await session.get(
        Project, project_id, with_for_update={"key_share": True}, populate_existing=True
    )
