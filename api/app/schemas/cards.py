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
from pydantic.config import JsonDict
from pydantic.json_schema import SkipJsonSchema

from app.models.enums import CardSource

TITLE_MAX_LENGTH = 200


def _storable_text(value: str) -> str:
    """Postgres text cannot hold NUL or unpaired surrogates."""
    if "\x00" in value or any("\ud800" <= char <= "\udfff" for char in value):
        raise ValueError("contains characters that cannot be stored")
    return value


def _to_utc(value: datetime) -> datetime:
    try:
        return value.astimezone(UTC)
    except OverflowError as error:
        raise ValueError("date is out of range") from error


def _omit_default(schema: JsonDict) -> None:
    """Keep defaults out of OpenAPI: the generated TS types would make those fields required."""
    schema.pop("default", None)


Text = Annotated[str, AfterValidator(_storable_text)]
Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=TITLE_MAX_LENGTH),
    AfterValidator(_storable_text),
]
Priority = Annotated[int, Field(ge=0, le=3)]
Position = Annotated[float, Field(allow_inf_nan=False)]
Timestamp = Annotated[AwareDatetime, AfterValidator(_to_utc)]


class CardCreate(BaseModel):
    """Body of POST /api/projects/{project_id}/cards."""

    model_config = ConfigDict(extra="forbid")

    title: Title
    # Null or absent: the project's first column, and the end of the column.
    column_id: UUID | None = None
    position: Position | None = None
    body_md: Text = Field(default="", json_schema_extra=_omit_default)
    due_at: Timestamp | None = None
    start_at: Timestamp | None = None
    priority: Priority = Field(default=0, json_schema_extra=_omit_default)
    assignee_id: UUID | None = None
    critical: bool = Field(default=False, json_schema_extra=_omit_default)
    critical_reason: Text | None = None


class CardUpdate(BaseModel):
    """Body of PATCH /api/cards/{card_id}: only the fields present are changed.

    Read the changes with `model_dump(exclude_unset=True)`; null clears a nullable field.
    """

    model_config = ConfigDict(extra="forbid")

    version: int
    title: Title | SkipJsonSchema[None] = Field(default=None, json_schema_extra=_omit_default)
    body_md: Text | SkipJsonSchema[None] = Field(default=None, json_schema_extra=_omit_default)
    priority: Priority | SkipJsonSchema[None] = Field(default=None, json_schema_extra=_omit_default)
    critical: bool | SkipJsonSchema[None] = Field(default=None, json_schema_extra=_omit_default)
    column_id: UUID | SkipJsonSchema[None] = Field(default=None, json_schema_extra=_omit_default)
    position: Position | SkipJsonSchema[None] = Field(default=None, json_schema_extra=_omit_default)
    due_at: Timestamp | None = None
    start_at: Timestamp | None = None
    assignee_id: UUID | None = None
    critical_reason: Text | None = None

    @field_validator(
        "title", "body_md", "priority", "critical", "column_id", "position", mode="before"
    )
    @classmethod
    def reject_null(cls, value: object) -> object:
        """These columns are not nullable. Does not run for absent fields."""
        if value is None:
            raise ValueError("may be left out but not set to null")
        return value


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
