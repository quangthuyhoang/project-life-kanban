"""The one place where errors become HTTP responses."""

import math

from fastapi import FastAPI, Request, status
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.errors import ConflictError, DomainError, ForbiddenError, InvalidError, NotFoundError
from app.schemas.errors import ErrorDetail, ErrorResponse

STATUS_BY_ERROR: dict[type[DomainError], int] = {
    NotFoundError: status.HTTP_404_NOT_FOUND,
    ForbiddenError: status.HTTP_403_FORBIDDEN,
    ConflictError: status.HTTP_409_CONFLICT,
    InvalidError: status.HTTP_422_UNPROCESSABLE_CONTENT,
}


async def handle_domain_error(_request: Request, error: DomainError) -> JSONResponse:
    """Render a service's error as `{"detail": {"code", "message", ...}}`."""
    detail = ErrorDetail(
        code=error.code, message=error.message, current_version=error.current_version
    )
    body = ErrorResponse(detail=detail).model_dump(exclude_none=True)
    return JSONResponse(body, status_code=STATUS_BY_ERROR[type(error)])


def _json_safe(value: object) -> object:
    """Replace what the request parser accepts but a JSON response cannot carry."""
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, str):
        return value.encode("utf-8", "replace").decode("utf-8")
    if isinstance(value, dict):
        return {_json_safe(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [_json_safe(item) for item in value]
    return value


async def handle_validation_error(request: Request, error: RequestValidationError) -> JSONResponse:
    """FastAPI's usual 422 body, which would otherwise crash when it echoes NaN or Infinity."""
    safe = RequestValidationError([_json_safe(item) for item in error.errors()])
    return await request_validation_exception_handler(request, safe)


def register_error_handlers(app: FastAPI) -> None:
    """Wire the handlers into the app."""
    for error_type in STATUS_BY_ERROR:
        app.exception_handler(error_type)(handle_domain_error)
    app.exception_handler(RequestValidationError)(handle_validation_error)
