"""The body of every domain error response."""

from pydantic import BaseModel
from pydantic.json_schema import SkipJsonSchema


class ErrorDetail(BaseModel):
    """What went wrong, safe to show to the user."""

    code: str
    message: str
    # Present only on version_conflict.
    current_version: int | SkipJsonSchema[None] = None


class ErrorResponse(BaseModel):
    """`{"detail": {...}}`, matching the shape FastAPI uses for its own errors."""

    detail: ErrorDetail
