"""Python mirrors of the Postgres enums (a db test compares each with pg_enum)."""

from enum import StrEnum

from sqlalchemy.dialects.postgresql import ENUM


class ProjectKind(StrEnum):
    """public.project_kind"""

    BUSINESS = "business"
    PERSONAL = "personal"


class MemberRole(StrEnum):
    """public.member_role"""

    OWNER = "owner"
    EDITOR = "editor"
    APPROVER = "approver"
    VIEWER = "viewer"


class ColumnCategory(StrEnum):
    """public.column_category"""

    INBOX = "inbox"
    BACKLOG = "backlog"
    TODO = "todo"
    IN_PROGRESS = "in_progress"
    BLOCKED = "blocked"
    PENDING_APPROVAL = "pending_approval"
    DONE = "done"


class CardSource(StrEnum):
    """public.card_source"""

    MANUAL = "manual"
    GITHUB_ISSUE = "github_issue"
    GMAIL = "gmail"
    GCAL = "gcal"
    CLAUDE = "claude"


class EventOrigin(StrEnum):
    """public.event_origin: which channel made a change."""

    USER = "user"
    CLAUDE = "claude"
    GITHUB = "github"
    SYSTEM = "system"


class SyncState(StrEnum):
    """public.sync_state"""

    NONE = "none"
    PENDING = "pending"
    DONE = "done"
    FAILED = "failed"


class CommentAuthor(StrEnum):
    """public.comment_author"""

    USER = "user"
    CLAUDE = "claude"


class CommentKind(StrEnum):
    """public.comment_kind"""

    NOTE = "note"
    QUESTION = "question"
    ANSWER = "answer"


class IntegrationProvider(StrEnum):
    """public.integration_provider"""

    GITHUB = "github"


class EventKind(StrEnum):
    """card_events.kind: a check constraint in the database rather than an enum type."""

    CREATED = "created"
    UPDATED = "updated"
    MOVED = "moved"
    COMPLETED = "completed"
    REOPENED = "reopened"
    COMMENTED = "commented"
    DELETED = "deleted"


# Every Postgres enum type in the public schema, by type name.
PG_ENUMS: dict[str, type[StrEnum]] = {
    "project_kind": ProjectKind,
    "member_role": MemberRole,
    "column_category": ColumnCategory,
    "card_source": CardSource,
    "event_origin": EventOrigin,
    "sync_state": SyncState,
    "comment_author": CommentAuthor,
    "comment_kind": CommentKind,
    "integration_provider": IntegrationProvider,
}


def pg_enum(name: str) -> ENUM:
    """Column type for an existing Postgres enum; values (not member names) are stored."""
    return ENUM(
        PG_ENUMS[name],
        name=name,
        schema="public",
        create_type=False,
        values_callable=lambda enum: [member.value for member in enum],
    )
