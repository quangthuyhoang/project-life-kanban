"""Column write endpoints. Each handler owns the transaction and commits before responding."""

from uuid import UUID

from fastapi import APIRouter, status

from app.models.enums import EventOrigin
from app.routers.projects import ERROR_RESPONSES, Session, User
from app.schemas.columns import ColumnCreate, ColumnOut, ColumnUpdate
from app.services import columns

router = APIRouter(prefix="/api", tags=["columns"], responses=ERROR_RESPONSES)


@router.post(
    "/projects/{project_id}/columns",
    response_model=ColumnOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_column(
    project_id: UUID, body: ColumnCreate, user: User, session: Session
) -> ColumnOut:
    """Add a column to a project."""
    async with session.begin():
        column = await columns.create_column(
            session, user_id=user.id, origin=EventOrigin.USER, project_id=project_id, data=body
        )
    return ColumnOut.model_validate(column)


@router.patch("/columns/{column_id}", response_model=ColumnOut)
async def update_column(
    column_id: UUID, body: ColumnUpdate, user: User, session: Session
) -> ColumnOut:
    """Rename, recategorise, move or limit a column."""
    async with session.begin():
        column = await columns.update_column(
            session, user_id=user.id, origin=EventOrigin.USER, column_id=column_id, data=body
        )
    return ColumnOut.model_validate(column)
