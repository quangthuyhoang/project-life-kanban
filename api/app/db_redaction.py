"""Keeps row contents out of database exceptions, which end up in the logs on a 500.

`hide_parameters` only hides SQLAlchemy's parameter list. Postgres and asyncpg also quote values
in their own error text: DETAIL ("Failing row contains (…)", "Key (…)=(…)") and data errors.
"""

import asyncpg
from sqlalchemy import event
from sqlalchemy.engine import ExceptionContext
from sqlalchemy.ext.asyncio import AsyncEngine

REDACTED = "[redacted]"
# SQLSTATE class 22, "data exception": the message itself quotes the rejected value.
DATA_EXCEPTION_CLASS = "22"


def _quoting_parts(error: BaseException) -> list[str]:
    """The pieces of a driver error's text that can contain values."""
    if not isinstance(error, asyncpg.PostgresError | asyncpg.InterfaceError):
        return []
    parts = [getattr(error, "detail", None), getattr(error, "hint", None)]
    # asyncpg also raises class 22 itself, before sending, quoting the rejected argument.
    sqlstate = str(getattr(error, "sqlstate", None))
    if isinstance(error, asyncpg.InterfaceError) or sqlstate.startswith(DATA_EXCEPTION_CLASS):
        parts.extend(error.args[:1])
    return [part for part in parts if isinstance(part, str) and part]


def _redact(context: ExceptionContext) -> None:
    """Rewrite the whole exception chain in place: tracebacks print every link."""
    chain: list[BaseException] = []
    link: BaseException | None = context.original_exception
    while link is not None:
        chain.append(link)
        link = link.__cause__
    secrets = [part for error in chain for part in _quoting_parts(error)]
    if not secrets:
        return
    if context.sqlalchemy_exception is not None:
        chain.append(context.sqlalchemy_exception)
    # Longest first, so a part contained in another does not leave the rest of it behind.
    secrets.sort(key=len, reverse=True)
    for error in chain:
        args: list[object] = []
        for arg in error.args:
            if isinstance(arg, str):
                for secret in secrets:
                    arg = arg.replace(secret, REDACTED)
            args.append(arg)
        error.args = tuple(args)
        # asyncpg builds str() from these as well as from args.
        if isinstance(error, asyncpg.PostgresError):
            for name in ("message", "detail", "hint"):
                if getattr(error, name, None) in secrets:
                    setattr(error, name, REDACTED)


def redact_errors(engine: AsyncEngine) -> None:
    """Apply the redaction to every error raised through `engine`."""
    event.listen(engine.sync_engine, "handle_error", _redact)
