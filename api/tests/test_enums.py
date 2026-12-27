"""The Python enums must match the database."""

import re

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

from app.models.enums import PG_ENUMS, EventKind

pytestmark = pytest.mark.db


async def test_python_enums_match_pg_enum(db_connection: AsyncConnection) -> None:
    rows = await db_connection.execute(
        text(
            "select t.typname, e.enumlabel from pg_enum e "
            "join pg_type t on t.oid = e.enumtypid "
            "join pg_namespace n on n.oid = t.typnamespace "
            "where n.nspname = 'public' order by t.typname, e.enumsortorder"
        )
    )
    in_database: dict[str, list[str]] = {}
    for name, label in rows:
        in_database.setdefault(name, []).append(label)

    assert in_database == {
        name: [member.value for member in enum] for name, enum in PG_ENUMS.items()
    }


async def test_event_kinds_match_the_check_constraint(db_connection: AsyncConnection) -> None:
    definition = await db_connection.scalar(
        text(
            "select pg_get_constraintdef(oid) from pg_constraint "
            "where conname = 'card_events_kind_check'"
        )
    )

    assert set(re.findall(r"'(\w+)'", str(definition))) == {kind.value for kind in EventKind}
