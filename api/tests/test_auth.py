"""Tests for the Supabase JWT dependency, exercised through GET /api/me."""

import base64
import hashlib
import hmac
import json
import logging
import time
import uuid

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from httpx import ASGITransport, AsyncClient

from app.config import get_settings
from app.db import get_session
from app.main import create_app
from tests.conftest import (
    TEST_HS256_SECRET,
    FakeJwkClient,
    FakeProfileSession,
    TokenMinter,
    make_profile,
)


def make_client(
    jwk_client: FakeJwkClient, monkeypatch: pytest.MonkeyPatch, secret: str | None = None
) -> AsyncClient:
    if secret:
        monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    get_settings.cache_clear()
    app = create_app()
    app.state.jwk_client = jwk_client

    async def fake_session() -> FakeProfileSession:
        return FakeProfileSession(make_profile())

    app.dependency_overrides[get_session] = fake_session
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def call_me(client: AsyncClient, token: str | None) -> int:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    async with client:
        response = await client.get("/api/me", headers=headers)
    if response.status_code == 401:
        assert response.headers["www-authenticate"] == "Bearer"
        assert response.json() == {"detail": "invalid or missing credentials"}
    return response.status_code


async def test_valid_es256_token_is_accepted(
    jwk_client: FakeJwkClient, mint_token: TokenMinter, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert await call_me(make_client(jwk_client, monkeypatch), mint_token()) == 200
    assert jwk_client.calls == 1


@pytest.mark.parametrize(
    "overrides",
    [
        {"exp": int(time.time()) - 60},
        {"aud": "someone-else"},
        {"iss": "https://evil.test/auth/v1"},
        {"role": "anon"},
        {"role": None},
        {"sub": "not-a-uuid"},
        {"sub": None},
        {"exp": None},
        {"aud": None},
        {"iss": None},
    ],
    ids=str,
)
async def test_bad_claims_are_rejected(
    overrides: dict[str, object],
    jwk_client: FakeJwkClient,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = make_client(jwk_client, monkeypatch)
    assert await call_me(client, mint_token(**overrides)) == 401


@pytest.mark.parametrize(
    "authorization",
    [None, "", "Bearer", "Bearer ", "Basic abc", "Token abc", "garbage"],
)
async def test_missing_or_malformed_header_is_rejected(
    authorization: str | None, jwk_client: FakeJwkClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = {"Authorization": authorization} if authorization is not None else {}
    async with make_client(jwk_client, monkeypatch) as client:
        response = await client.get("/api/me", headers=headers)
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"


async def test_garbage_token_is_rejected(
    jwk_client: FakeJwkClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert await call_me(make_client(jwk_client, monkeypatch), "not.a.jwt") == 401


async def test_token_signed_by_another_key_is_rejected(
    jwk_client: FakeJwkClient, mint_token: TokenMinter, monkeypatch: pytest.MonkeyPatch
) -> None:
    other_key = ec.generate_private_key(ec.SECP256R1())
    token = mint_token(key=other_key)
    assert await call_me(make_client(jwk_client, monkeypatch), token) == 401


def capture_logs(caplog: pytest.LogCaptureFixture) -> None:
    """Attach caplog despite create_app() resetting root logging (force=True)."""
    logging.getLogger().addHandler(caplog.handler)
    caplog.set_level(logging.DEBUG)


@pytest.mark.parametrize(
    "error",
    [
        jwt.PyJWKClientConnectionError("jwks down at secret-host"),
        jwt.PyJWKClientError("The JWKS endpoint did not return a JSON object"),
        jwt.PyJWKSetError("JWK Set did not contain any keys"),
    ],
    ids=lambda error: type(error).__name__,
)
async def test_jwks_fetch_failure_is_503_and_logged_without_token(
    error: Exception,
    jwk_client: FakeJwkClient,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    token = mint_token()
    client = make_client(FakeJwkClient(jwk_client.public_key, error), monkeypatch)
    capture_logs(caplog)
    async with client:
        response = await client.get("/api/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 503
    assert response.json() == {"detail": "authentication temporarily unavailable"}
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING and r.name == "app.auth"]
    assert len(warnings) == 1
    message = warnings[0].getMessage()
    assert type(error).__name__ in message
    assert "/auth/v1/.well-known/jwks.json" in message
    assert token not in caplog.text
    assert token.split(".")[1] not in caplog.text
    assert "secret-host" not in caplog.text


async def test_unknown_kid_with_reachable_jwks_is_401(
    jwk_client: FakeJwkClient, mint_token: TokenMinter, monkeypatch: pytest.MonkeyPatch
) -> None:
    error = jwt.PyJWKClientError('Unable to find a signing key that matches: "other"')
    failing = FakeJwkClient(jwk_client.public_key, error)
    assert await call_me(make_client(failing, monkeypatch), mint_token()) == 401


async def test_issuer_mismatch_is_401_with_warning_naming_expected_issuer(
    jwk_client: FakeJwkClient,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    token = mint_token(iss="https://other-project.supabase.test/auth/v1")
    client = make_client(jwk_client, monkeypatch)
    capture_logs(caplog)
    assert await call_me(client, token) == 401
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING and r.name == "app.auth"]
    assert len(warnings) == 1
    assert "http://127.0.0.1:54321/auth/v1" in warnings[0].getMessage()
    assert "other-project" not in caplog.text
    assert token not in caplog.text
    assert token.split(".")[1] not in caplog.text


async def test_hs256_is_rejected_when_no_secret_is_configured(
    jwk_client: FakeJwkClient, mint_token: TokenMinter, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = mint_token(key=TEST_HS256_SECRET, algorithm="HS256")
    # Empty env var wins over any secret in api/.env, so the secret is truly unset.
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "")
    assert await call_me(make_client(jwk_client, monkeypatch), token) == 401


async def test_hs256_is_accepted_when_secret_is_configured(
    jwk_client: FakeJwkClient, mint_token: TokenMinter, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = mint_token(key=TEST_HS256_SECRET, algorithm="HS256")
    client = make_client(jwk_client, monkeypatch, secret=TEST_HS256_SECRET)
    assert await call_me(client, token) == 200
    assert jwk_client.calls == 0


async def test_hs256_with_wrong_secret_is_rejected(
    jwk_client: FakeJwkClient, mint_token: TokenMinter, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = mint_token(key="x" * 40, algorithm="HS256")
    client = make_client(jwk_client, monkeypatch, secret=TEST_HS256_SECRET)
    assert await call_me(client, token) == 401


async def test_alg_none_is_rejected(
    jwk_client: FakeJwkClient, mint_token: TokenMinter, monkeypatch: pytest.MonkeyPatch
) -> None:
    claims = {
        "sub": str(uuid.uuid4()),
        "role": "authenticated",
        "aud": "authenticated",
        "iss": "http://127.0.0.1:54321/auth/v1",
        "exp": int(time.time()) + 300,
    }
    token = jwt.encode(claims, "", algorithm="none")
    client = make_client(jwk_client, monkeypatch, secret=TEST_HS256_SECRET)
    assert await call_me(client, token) == 401


async def test_hs256_signed_with_public_key_is_rejected(
    ec_private_key: ec.EllipticCurvePrivateKey,
    jwk_client: FakeJwkClient,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Algorithm confusion: attacker signs HS256 using the published public key as secret."""
    public_pem = ec_private_key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    # PyJWT itself refuses to HMAC-sign with PEM keys, so build the token by hand.
    token = _forge_hs256(public_pem, mint_token)
    client = make_client(jwk_client, monkeypatch, secret=TEST_HS256_SECRET)
    assert await call_me(client, token) == 401
    assert await call_me(make_client(jwk_client, monkeypatch), token) == 401


async def test_rejection_logs_reason_but_never_the_token(
    jwk_client: FakeJwkClient,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    token = mint_token(aud="someone-else")
    client = make_client(jwk_client, monkeypatch)
    # create_app() resets root logging (force=True), which drops caplog's handler.
    logging.getLogger().addHandler(caplog.handler)
    caplog.set_level(logging.DEBUG, logger="app.auth")
    assert await call_me(client, token) == 401
    assert "auth rejected" in caplog.text
    assert token not in caplog.text
    assert token.split(".")[1] not in caplog.text


def _forge_hs256(public_pem: bytes, mint_token: TokenMinter) -> str:
    """Sign an HS256 token with the PEM bytes as the HMAC secret, bypassing PyJWT's guard."""

    def b64(data: bytes) -> bytes:
        return base64.urlsafe_b64encode(data).rstrip(b"=")

    claims = jwt.decode(mint_token(), options={"verify_signature": False})
    signing_input = (
        b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
        + b"."
        + b64(json.dumps(claims).encode())
    )
    signature = hmac.new(public_pem, signing_input, hashlib.sha256).digest()
    return (signing_input + b"." + b64(signature)).decode()


@pytest.mark.parametrize(("offset", "expected"), [(5, 200), (120, 401)])
async def test_iat_in_the_future_is_tolerated_only_within_leeway(
    offset: int,
    expected: int,
    jwk_client: FakeJwkClient,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    token = mint_token(iat=int(time.time()) + offset)
    assert await call_me(make_client(jwk_client, monkeypatch), token) == expected


async def test_supabase_url_trailing_slash_is_stripped(
    jwk_client: FakeJwkClient, mint_token: TokenMinter, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SUPABASE_URL", "http://127.0.0.1:54321/")
    assert get_settings().supabase_url == "http://127.0.0.1:54321"
    assert await call_me(make_client(jwk_client, monkeypatch), mint_token()) == 200
