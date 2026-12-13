"""Tests for GET /api/me: response shape, 404 and OpenAPI declaration."""

import uuid

import pytest
from httpx import ASGITransport, AsyncClient

from app.config import get_settings
from app.db import get_session
from app.main import create_app
from tests.conftest import FakeJwkClient, FakeProfileSession, TokenMinter, make_profile


def client_with_profile(jwk_client: FakeJwkClient, session: FakeProfileSession) -> AsyncClient:
    get_settings.cache_clear()
    app = create_app()
    app.state.jwk_client = jwk_client

    async def fake_session() -> FakeProfileSession:
        return session

    app.dependency_overrides[get_session] = fake_session
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def test_me_returns_profile_and_token_email(
    jwk_client: FakeJwkClient, mint_token: TokenMinter
) -> None:
    user_id = uuid.uuid4()
    token = mint_token(user_id=user_id, email="me@example.test")
    async with client_with_profile(jwk_client, FakeProfileSession(make_profile(user_id))) as client:
        response = await client.get("/api/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json() == {
        "id": str(user_id),
        "email": "me@example.test",
        "display_name": "Test User",
        "avatar_url": "https://example.test/a.png",
        "timezone": "Europe/London",
    }


async def test_me_returns_null_email_when_token_has_none(
    jwk_client: FakeJwkClient, mint_token: TokenMinter
) -> None:
    user_id = uuid.uuid4()
    token = mint_token(user_id=user_id, email=None)
    async with client_with_profile(jwk_client, FakeProfileSession(make_profile(user_id))) as client:
        response = await client.get("/api/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json()["email"] is None


async def test_me_returns_404_when_profile_missing(
    jwk_client: FakeJwkClient, mint_token: TokenMinter
) -> None:
    token = mint_token()
    async with client_with_profile(jwk_client, FakeProfileSession(None)) as client:
        response = await client.get("/api/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 404
    assert response.json() == {"detail": "profile not found"}


async def test_me_requires_auth(jwk_client: FakeJwkClient) -> None:
    async with client_with_profile(jwk_client, FakeProfileSession(None)) as client:
        response = await client.get("/api/me")
    assert response.status_code == 401


async def test_openapi_declares_me_response_and_errors(
    jwk_client: FakeJwkClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("APP_ENV", "local")
    async with client_with_profile(jwk_client, FakeProfileSession(None)) as client:
        spec = (await client.get("/openapi.json")).json()
    operation = spec["paths"]["/api/me"]["get"]
    assert operation["tags"] == ["me"]
    assert {"200", "401", "404"} <= set(operation["responses"])
    assert "MeOut" in spec["components"]["schemas"]
