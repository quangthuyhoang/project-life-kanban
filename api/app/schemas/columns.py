"""Column request and response bodies; the service takes the request models too."""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
)
from pydantic.json_schema import SkipJsonSchema

from app.models.enums import ColumnCategory
from app.schemas.common import Position, omit_default, reject_null, storable_text

NAME_MAX_LENGTH = 40
# The column is a Postgres integer.
MAX_WIP_LIMIT = 2**31 - 1

Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=NAME_MAX_LENGTH),
    AfterValidator(storable_text),
]
WipLimit = Annotated[int, Field(ge=1, le=MAX_WIP_LIMIT)]


class ColumnCreate(BaseModel):
    """Body of POST /api/projects/{project_id}/columns."""

    model_config = ConfigDict(extra="forbid")

    # Chosen by the client, so that a create it repeats makes one column.
    id: UUID | None = None
    name: Name
    category: ColumnCategory
    # Null or absent: after the last column.
    position: Position | None = None


class ColumnUpdate(BaseModel):
    """Body of PATCH /api/columns/{column_id}: only the fields present are changed.

    Read the changes with `model_dump(exclude_unset=True)`; null removes the WIP limit.
    """

    model_config = ConfigDict(extra="forbid")

    name: Name | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)
    category: ColumnCategory | SkipJsonSchema[None] = Field(
        default=None, json_schema_extra=omit_default
    )
    position: Position | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)
    wip_limit: WipLimit | None = None

    _reject_null = field_validator("name", "category", "position", mode="before")(reject_null)


class ColumnOut(BaseModel):
    """A full column."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    project_id: UUID
    name: str
    slug: str
    category: ColumnCategory
    position: float
    wip_limit: int | None
    created_at: datetime
    updated_at: datetime
