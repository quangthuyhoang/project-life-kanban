"""Card request and response bodies; the services take the request models too."""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
)
from pydantic.json_schema import SkipJsonSchema

from app.models.enums import CardSource
from app.schemas.common import Position, Text, omit_default, reject_null, storable_text

TITLE_MAX_LENGTH = 200


def _to_utc(value: datetime) -> datetime:
    try:
        return value.astimezone(UTC)
    except OverflowError as error:
        raise ValueError("date is out of range") from error


Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=TITLE_MAX_LENGTH),
    AfterValidator(storable_text),
]
Priority = Annotated[int, Field(ge=0, le=3)]
Timestamp = Annotated[AwareDatetime, AfterValidator(_to_utc)]


class CardCreate(BaseModel):
    """Body of POST /api/projects/{project_id}/cards."""

    model_config = ConfigDict(extra="forbid")

    # Chosen by the client so that a create whose answer was lost can be sent again safely.
    id: UUID | None = None
    title: Title
    # Null or absent: the project's first column, and the end of the column.
    column_id: UUID | None = None
    position: Position | None = None
    body_md: Text = Field(default="", json_schema_extra=omit_default)
    due_at: Timestamp | None = None
    start_at: Timestamp | None = None
    priority: Priority = Field(default=0, json_schema_extra=omit_default)
    assignee_id: UUID | None = None
    critical: bool = Field(default=False, json_schema_extra=omit_default)
    critical_reason: Text | None = None


class CardUpdate(BaseModel):
    """Body of PATCH /api/cards/{card_id}: only the fields present are changed.

    Read the changes with `model_dump(exclude_unset=True)`; null clears a nullable field.
    """

    model_config = ConfigDict(extra="forbid")

    version: int
    title: Title | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)
    body_md: Text | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)
    priority: Priority | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)
    critical: bool | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)
    column_id: UUID | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)
    position: Position | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)
    due_at: Timestamp | None = None
    start_at: Timestamp | None = None
    assignee_id: UUID | None = None
    critical_reason: Text | None = None

    # These columns are not nullable. Does not run for absent fields.
    _reject_null = field_validator(
        "title", "body_md", "priority", "critical", "column_id", "position", mode="before"
    )(reject_null)


class CardComplete(BaseModel):
    """Body of POST /api/cards/{card_id}/complete."""

    model_config = ConfigDict(extra="forbid")

    version: int


class CardOut(BaseModel):
    """A full card."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    project_id: UUID
    column_id: UUID
    title: str
    body_md: str
    position: float
    priority: int
    due_at: datetime | None
    start_at: datetime | None
    assignee_id: UUID | None
    critical: bool
    critical_reason: str | None
    source: CardSource
    external_ref: str | None
    external_url: str | None
    version: int
    created_by: UUID | None
    completed_at: datetime | None
    created_at: datetime
    updated_at: datetime
