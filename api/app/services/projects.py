"""Project writes: create from a template, rename, restyle, archive and unarchive.

Every function flushes but never commits: the caller owns the transaction and must roll it back
if an error is raised.
"""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.errors import ConflictError
from app.models.enums import EventOrigin, MemberRole, ProjectKind
from app.models.project import Project, ProjectMember
from app.permissions import Action, require
from app.schemas.projects import ProjectCreate, ProjectTemplate, ProjectUpdate
from app.services.locks import lock_project

TEMPLATE_KINDS = {
    ProjectTemplate.BUSINESS: ProjectKind.BUSINESS,
    ProjectTemplate.FAMILY: ProjectKind.PERSONAL,
}
# The column templates live only in SQL, which the sign-up trigger shares.
CREATE_DEFAULT_COLUMNS = text("select public.create_default_columns(:project_id, :template)")


async def create_project(
    session: AsyncSession, *, user_id: UUID, origin: EventOrigin, data: ProjectCreate
) -> Project:
    """A project owned by the caller, with its template's columns. Any user may create one."""
    fields = data.model_dump(exclude={"template"}, exclude_none=True)
    project = Project(kind=TEMPLATE_KINDS[data.template], created_by=user_id, **fields)
    session.add(project)
    await session.flush()
    session.add(
        ProjectMember(
            project_id=project.id, user_id=user_id, role=MemberRole.OWNER, added_by=user_id
        )
    )
    await session.flush()
    await session.execute(
        CREATE_DEFAULT_COLUMNS, {"project_id": project.id, "template": data.template.value}
    )
    await session.refresh(project)
    return project


async def update_project(
    session: AsyncSession,
    *,
    user_id: UUID,
    origin: EventOrigin,
    project_id: UUID,
    data: ProjectUpdate,
) -> Project:
    """Change the fields set on `data`; while archived, only unarchiving is allowed."""
    role = await lock_project(session, project_id, user_id, allow_archived=True)
    require(role, Action.MANAGE_PROJECT, resource="project")
    project = await session.get_one(Project, project_id, populate_existing=True)

    is_archived = project.archived_at is not None
    current = {
        "name": project.name,
        "color": project.color,
        "icon": project.icon,
        "archived": is_archived,
    }
    requested = data.model_dump(exclude_unset=True)
    changes = {name: value for name, value in requested.items() if current[name] != value}
    if not changes:
        return project

    archived = changes.pop("archived", None)
    if is_archived and archived is not False:
        raise ConflictError(
            "this project is archived; unarchive it to make changes", code="project_archived"
        )
    if archived and project.is_private_inbox:
        raise ConflictError("the Life Inbox cannot be archived", code="inbox_not_archivable")
    if archived is not None:
        project.archived_at = datetime.now(UTC) if archived else None
    for name, value in changes.items():
        setattr(project, name, value)
    await session.flush()
    # The database trigger sets updated_at.
    await session.refresh(project)
    return project
