"""Comment request and response bodies; the services take the request models too."""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints

from app.models.enums import CommentAuthor, CommentKind
from app.schemas.common import storable_text

COMMENT_MAX_LENGTH = 4000

CommentBody = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=COMMENT_MAX_LENGTH),
    AfterValidator(storable_text),
]


class CommentCreate(BaseModel):
    """Body of POST /api/cards/{card_id}/comments."""

    model_config = ConfigDict(extra="forbid")

    # Chosen by the client, so that a create it repeats makes one note.
    id: UUID | None = None
    body: CommentBody


class CommentUpdate(BaseModel):
    """Body of PATCH /api/comments/{comment_id}."""

    model_config = ConfigDict(extra="forbid")

    body: CommentBody


class CommentOut(BaseModel):
    """A comment on a card."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    project_id: UUID
    card_id: UUID
    author_type: CommentAuthor
    author_id: UUID | None
    kind: CommentKind
    body: str
    created_at: datetime
    updated_at: datetime
