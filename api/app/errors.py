"""Domain errors raised by services; app.routers.errors maps them to HTTP responses."""


class DomainError(Exception):
    """A rejected request. `code` and `message` are shown to clients, so keep them safe."""

    default_code = "error"

    def __init__(
        self, message: str, *, code: str | None = None, current_version: int | None = None
    ) -> None:
        super().__init__(message)
        self.message = message
        self.code = code or self.default_code
        # Only set for version conflicts, so the client knows what it is behind.
        self.current_version = current_version


class NotFoundError(DomainError):
    """Missing, or hidden from a caller who is not a member."""

    default_code = "not_found"


class ForbiddenError(DomainError):
    """A member whose role does not allow the action."""

    default_code = "forbidden"


class ConflictError(DomainError):
    """The current state of the data does not allow the change."""

    default_code = "conflict"


class InvalidError(DomainError):
    """A well-formed request that refers to something it may not."""

    default_code = "invalid"
