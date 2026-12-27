"""What the routers share: dependencies and the error responses of signed-in writes."""

from typing import Annotated, Any

from fastapi import Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import CurrentUser, get_current_user
from app.db import get_session
from app.schemas.errors import ErrorResponse

# Any, because that is the type FastAPI declares for `responses`.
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

User = Annotated[CurrentUser, Depends(get_current_user)]
Session = Annotated[AsyncSession, Depends(get_session)]
