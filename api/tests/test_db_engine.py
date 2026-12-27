"""Unit tests for create_engine's pooler-specific connect args (no connection is made)."""

import pytest

from app import db
from app.config import Settings


def captured_connect_args(monkeypatch: pytest.MonkeyPatch, url: str) -> dict[str, object]:
    captured: dict[str, object] = {}

    def fake_create_async_engine(_url: object, **kwargs: object) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(db, "create_async_engine", fake_create_async_engine)
    monkeypatch.setattr(db, "redact_errors", lambda _engine: None)
    db.create_engine(Settings(supabase_db_url=url))
    connect_args = captured["connect_args"]
    assert isinstance(connect_args, dict)
    return connect_args


def test_transaction_pooler_port_disables_statement_caches_and_uniquifies_names(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    args = captured_connect_args(monkeypatch, "postgresql+asyncpg://u:p@pooler.test:6543/postgres")
    assert args["statement_cache_size"] == 0
    assert args["prepared_statement_cache_size"] == 0
    name_func = args["prepared_statement_name_func"]
    assert callable(name_func)
    assert name_func() != name_func()


@pytest.mark.parametrize("port", [5432, 54322])
def test_other_ports_use_default_connect_args(monkeypatch: pytest.MonkeyPatch, port: int) -> None:
    args = captured_connect_args(monkeypatch, f"postgresql+asyncpg://u:p@db.test:{port}/postgres")
    assert args == {}
