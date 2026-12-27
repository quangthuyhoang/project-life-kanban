"""Project write endpoints. Each handler owns the transaction and commits before responding."""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import CurrentUser, get_current_user
from app.db import get_session
from app.models.enums import EventOrigin
from app.schemas.errors import ErrorResponse
from app.schemas.projects import ProjectCreate, ProjectOut, ProjectUpdate
from app.services import projects

# What board writes can answer besides success; shared with the columns router.
# `Any` is the value type FastAPI declares for `responses`.
ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    status.HTTP_401_UNAUTHORIZED: {"description": "Missing or invalid access token"},
    status.HTTP_503_SERVICE_UNAVAILABLE: {
        "description": "Token signing keys unreachable; retry, do not sign out"
    },
    status.HTTP_403_FORBIDDEN: {"model": ErrorResponse, "description": "Role not allowed"},
    status.HTTP_404_NOT_FOUND: {
        "model": ErrorResponse,
        "description": "No such resource, or the caller is not a member",
    },
    status.HTTP_409_CONFLICT: {"model": ErrorResponse, "description": "Conflict"},
}

router = APIRouter(prefix="/api", tags=["projects"], responses=ERROR_RESPONSES)

User = Annotated[CurrentUser, Depends(get_current_user)]
Session = Annotated[AsyncSession, Depends(get_session)]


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
