"""Tests for /health, docs gating and CORS behaviour."""

from collections.abc import Iterator

import pytest
from httpx import ASGITransport, AsyncClient

from app import __version__
from app.config import get_settings
from app.main import create_app

ALLOWED = "http://localhost:5173"


@pytest.fixture(autouse=True)
def clear_settings_cache() -> Iterator[None]:
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def client_for(env: str, monkeypatch: pytest.MonkeyPatch) -> AsyncClient:
    monkeypatch.setenv("APP_ENV", env)
    monkeypatch.setenv("CORS_ORIGINS", ALLOWED)
    get_settings.cache_clear()
    return AsyncClient(transport=ASGITransport(app=create_app()), base_url="http://test")


async def test_health_returns_status_env_version(monkeypatch: pytest.MonkeyPatch) -> None:
    async with client_for("home", monkeypatch) as client:
        response = await client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "env": "home", "version": __version__}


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
