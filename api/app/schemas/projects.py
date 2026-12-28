"""Project request and response bodies; the service takes the request models too."""

from datetime import datetime
from enum import StrEnum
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

from app.models.enums import ProjectKind
from app.schemas.common import omit_default, reject_null, storable_text

NAME_MAX_LENGTH = 80
ICON_MAX_LENGTH = 32


Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=NAME_MAX_LENGTH),
    AfterValidator(storable_text),
]
Color = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]
Icon = Annotated[str, StringConstraints(max_length=ICON_MAX_LENGTH), AfterValidator(storable_text)]


class ProjectTemplate(StrEnum):
    """The column templates a new project can start from (create_default_columns)."""

    BUSINESS = "business"
    FAMILY = "family"


class ProjectCreate(BaseModel):
    """Body of POST /api/projects."""

    model_config = ConfigDict(extra="forbid")

    # Chosen by the client, so that a create it repeats makes one project.
    id: UUID | None = None
    name: Name
    template: ProjectTemplate
    # Null or absent: the database's default colour, and no icon.
    color: Color | None = None
    icon: Icon | None = None


class ProjectUpdate(BaseModel):
    """Body of PATCH /api/projects/{project_id}: only the fields present are changed.

    Read the changes with `model_dump(exclude_unset=True)`; null clears the icon.
    """

    model_config = ConfigDict(extra="forbid")

    name: Name | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)
    color: Color | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)
    icon: Icon | None = None
    archived: bool | SkipJsonSchema[None] = Field(default=None, json_schema_extra=omit_default)

    _reject_null = field_validator("name", "color", "archived", mode="before")(reject_null)


class ProjectOut(BaseModel):
    """A full project."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    kind: ProjectKind
    color: str
    icon: str | None
    is_private_inbox: bool
    archived_at: datetime | None
    created_by: UUID | None
    created_at: datetime
    updated_at: datetime
