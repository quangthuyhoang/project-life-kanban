"""Project write endpoints. Each handler owns the transaction and commits before responding."""

from uuid import UUID

from fastapi import APIRouter, status

from app.models.enums import EventOrigin
from app.routers.common import ERROR_RESPONSES, Session, User
from app.schemas.projects import ProjectCreate, ProjectOut, ProjectUpdate
from app.services import projects

router = APIRouter(prefix="/api", tags=["projects"], responses=ERROR_RESPONSES)


@router.post("/projects", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
async def create_project(body: ProjectCreate, user: User, session: Session) -> ProjectOut:
    """Create a project from a template and make the caller its owner."""
    async with session.begin():
        project = await projects.create_project(
            session, user_id=user.id, origin=EventOrigin.USER, data=body
        )
    return ProjectOut.model_validate(project)


@router.patch("/projects/{project_id}", response_model=ProjectOut)
async def update_project(
    project_id: UUID, body: ProjectUpdate, user: User, session: Session
) -> ProjectOut:
    """Rename, restyle, archive or unarchive a project."""
    async with session.begin():
        project = await projects.update_project(
            session, user_id=user.id, origin=EventOrigin.USER, project_id=project_id, data=body
        )
    return ProjectOut.model_validate(project)
