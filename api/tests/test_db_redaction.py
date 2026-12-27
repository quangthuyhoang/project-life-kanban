"""Database errors must not carry values into tracebacks (and so into the logs)."""

import traceback

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection

pytestmark = pytest.mark.db

SECRET = "private card body"


@pytest.mark.parametrize(
    "statement",
    [
        # DETAIL: "Failing row contains (...)".
        "insert into redaction_check (body) values (:value)",
        # DETAIL: "Key (body)=(...) already exists."
        "insert into redaction_key (body) values (:value), (:value)",
        # The server's message quotes the value.
        "select (cast(:value as text))::int",
        # The driver rejects the argument before sending it, and quotes it.
        "select cast(:value as integer)",
        # Nothing quotes it but SQLAlchemy's parameter list.
        "select 1 / 0 where cast(:value as text) <> ''",
    ],
)
async def test_error_text_does_not_contain_the_value(
    db_connection: AsyncConnection, statement: str
) -> None:
    await db_connection.execute(
        text("create temp table redaction_check (body text check (body = ''))")
    )
    await db_connection.execute(text("create temp table redaction_key (body text unique)"))

    with pytest.raises(DBAPIError) as error:
        await db_connection.execute(text(statement), {"value": SECRET})

    assert SECRET not in str(error.value)
    assert SECRET not in "".join(traceback.format_exception(error.value))


async def test_error_still_names_the_violated_constraint(db_connection: AsyncConnection) -> None:
    await db_connection.execute(
        text("create temp table redaction_check (body text check (body = ''))")
    )

    with pytest.raises(DBAPIError, match="redaction_check_body_check"):
        await db_connection.execute(
            text("insert into redaction_check (body) values (:value)"), {"value": SECRET}
        )
