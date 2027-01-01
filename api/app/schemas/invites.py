"""Invite request and response bodies; the service takes the create model too."""

from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from app.models.enums import MemberRole
from app.schemas.common import omit_default

EMAIL_MAX_LENGTH = 254
MAX_USES_LIMIT = 50
EXPIRES_DEFAULT_DAYS = 7
EXPIRES_MAX_DAYS = 30


def _normalize_email(value: str) -> str:
    """Trim and lower-case an address, rejecting what the database or the match could not take."""
    value = value.strip()
    # ASCII only: the table requires locked_email = lower(locked_email) as Postgres lowers it,
    # which can disagree with Python on other letters. Checked before lower(), which turns some
    # non-ASCII letters into ASCII ones. isprintable() keeps out NUL and other control characters.
    if not (value.isascii() and value.isprintable()) or " " in value:
        raise ValueError("must be an email address in plain ASCII, without spaces")
    local, _, domain = value.partition("@")
    if len(value) > EMAIL_MAX_LENGTH or not local or not domain or "@" in domain:
        raise ValueError("must be an email address")
    return value.lower()


LockedEmail = Annotated[str, AfterValidator(_normalize_email)]
InvitableRole = Literal[MemberRole.EDITOR, MemberRole.APPROVER, MemberRole.VIEWER]


class InviteCreate(BaseModel):
    """Body of POST /api/projects/{project_id}/invites."""

    model_config = ConfigDict(extra="forbid")

    role: InvitableRole
    # Null or absent: anyone with the link may join.
    locked_email: LockedEmail | None = None
    max_uses: int = Field(default=1, ge=1, le=MAX_USES_LIMIT, json_schema_extra=omit_default)
    expires_in_days: int = Field(
        default=EXPIRES_DEFAULT_DAYS, ge=1, le=EXPIRES_MAX_DAYS, json_schema_extra=omit_default
    )

    @model_validator(mode="after")
    def _one_use_when_locked(self) -> Self:
        if self.locked_email is not None and self.max_uses > 1:
            raise ValueError("an invite locked to an email can only be used once")
        return self


class InviteToken(BaseModel):
    """Body of the preview and accept endpoints. The token travels only here, never in a path."""

    model_config = ConfigDict(extra="forbid")

    # Deliberately unconstrained: a malformed token gets the same answer as a dead one, not a 422.
    token: str


class InviteOut(BaseModel):
    """An invite, without its token or the token's hash."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    project_id: UUID
    role: MemberRole
    locked_email: str | None
    max_uses: int
    uses: int
    expires_at: datetime
    revoked_at: datetime | None
    created_by: UUID
    created_at: datetime


class InviteCreatedOut(InviteOut):
    """A new invite with its raw token, which is never shown again."""

    token: str


class InvitePreviewOut(BaseModel):
    """What the holder of a link sees before joining."""

    project_name: str
    project_icon: str | None
    project_color: str
    inviter_name: str
    # A member's own role; otherwise the role the invite gives.
    role: MemberRole
    already_member: bool
    # Only members learn the id.
    project_id: UUID | None


class InviteAcceptOut(BaseModel):
    """The caller's membership after accepting."""

    project_id: UUID
    role: MemberRole
    already_member: bool
