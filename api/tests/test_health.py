"""Tests for /health, docs gating and CORS behaviour."""

import asyncio
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from app import __version__
from app.config import get_settings
from app.db import get_session
from app.main import create_app

ALLOWED = "http://localhost:5173"


class FakeSession:
    """Stands in for AsyncSession; `error` makes execute fail."""

    def __init__(self, error: Exception | None = None) -> None:
        self.error = error

    async def execute(self, _statement: object) -> None:
        if self.error:
            raise self.error


def client_for(
    env: str, monkeypatch: pytest.MonkeyPatch, session: FakeSession | None = None
) -> AsyncClient:
    monkeypatch.setenv("APP_ENV", env)
    monkeypatch.setenv("CORS_ORIGINS", ALLOWED)
    get_settings.cache_clear()
    app = create_app()
    fake = session or FakeSession()

    async def fake_session() -> AsyncIterator[FakeSession]:
        yield fake

    app.dependency_overrides[get_session] = fake_session
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def test_health_returns_status_db_env_version(monkeypatch: pytest.MonkeyPatch) -> None:
    async with client_for("home", monkeypatch) as client:
        response = await client.get("/health")
    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "db": "ok",
        "env": "home",
        "version": __version__,
    }


async def test_health_returns_503_without_leaking_when_db_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = FakeSession(ConnectionRefusedError("secret-host:5432"))
    async with client_for("home", monkeypatch, session) as client:
        response = await client.get("/health")
    assert response.status_code == 503
    assert response.json() == {
        "status": "degraded",
        "db": "error",
        "env": "home",
        "version": __version__,
    }
    assert "secret-host" not in response.text


async def test_health_returns_503_when_db_hangs(monkeypatch: pytest.MonkeyPatch) -> None:
    class HangingSession(FakeSession):
        async def execute(self, _statement: object) -> None:
            await asyncio.sleep(60)

    monkeypatch.setattr("app.services.health.DB_CHECK_TIMEOUT_SECONDS", 0.05)
    async with client_for("home", monkeypatch, HangingSession()) as client:
        response = await client.get("/health")
    assert response.status_code == 503
    assert response.json()["db"] == "error"


async def test_docs_hidden_outside_local(monkeypatch: pytest.MonkeyPatch) -> None:
    async with client_for("home", monkeypatch) as client:
        assert (await client.get("/docs")).status_code == 404


async def test_docs_served_when_local(monkeypatch: pytest.MonkeyPatch) -> None:
    async with client_for("local", monkeypatch) as client:
        assert (await client.get("/docs")).status_code == 200


async def test_cors_preflight_origin_handling(monkeypatch: pytest.MonkeyPatch) -> None:
    headers = {"Access-Control-Request-Method": "GET"}
    async with client_for("local", monkeypatch) as client:
        allowed = await client.options("/health", headers={**headers, "Origin": ALLOWED})
        denied = await client.options("/health", headers={**headers, "Origin": "http://evil.test"})
    assert allowed.headers["access-control-allow-origin"] == ALLOWED
    assert "access-control-allow-origin" not in denied.headers


async def test_default_cors_allows_127_0_0_1_dev_origin_with_authorization_header(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # An empty cwd has no .env, so the code defaults are what is under test.
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    get_settings.cache_clear()
    app = create_app()
    origin = "http://127.0.0.1:5173"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.options(
            "/api/me",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization",
            },
        )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin
