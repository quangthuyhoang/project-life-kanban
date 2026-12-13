"""Real sign-in flows against local Supabase GoTrue (skipped when it is not running)."""

import time
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass

import jwt
import pytest
from httpx import AsyncClient

from app.config import get_settings
from tests.conftest import LOCAL_API_URL, TEST_ISSUER, LocalSupabaseKeys

pytestmark = pytest.mark.db

PASSWORD = "correct-horse-battery-staple"


@dataclass(frozen=True)
class LocalUser:
    """A throwaway user created through the local GoTrue admin API."""

    id: uuid.UUID
    email: str


@pytest.fixture
async def local_user(local_supabase_keys: LocalSupabaseKeys) -> AsyncIterator[LocalUser]:
    """Create a confirmed user via the admin API and always delete it afterwards."""
    email = f"auth-test-{uuid.uuid4()}@example.test"
    secret_key = local_supabase_keys.secret_key
    headers = {"apikey": secret_key, "Authorization": f"Bearer {secret_key}"}
    async with AsyncClient(base_url=LOCAL_API_URL, headers=headers) as admin:
        created = await admin.post(
            "/auth/v1/admin/users",
            json={"email": email, "password": PASSWORD, "email_confirm": True},
        )
        created.raise_for_status()
        user_id = uuid.UUID(created.json()["id"])
        try:
            yield LocalUser(id=user_id, email=email)
        finally:
            # Deleting the auth user cascades to its profile and Life Inbox.
            (await admin.delete(f"/auth/v1/admin/users/{user_id}")).raise_for_status()


async def test_me_with_real_local_sign_in_token_via_jwks(
    live_client: AsyncClient,
    local_user: LocalUser,
    local_supabase_keys: LocalSupabaseKeys,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A real GoTrue access token (ES256) verifies through JWKS with no secret configured."""
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "")
    get_settings.cache_clear()  # live_client's create_app() already cached the old settings
    async with AsyncClient(base_url=LOCAL_API_URL) as gotrue:
        signed_in = await gotrue.post(
            "/auth/v1/token",
            params={"grant_type": "password"},
            headers={"apikey": local_supabase_keys.publishable_key},
            json={"email": local_user.email, "password": PASSWORD},
        )
    signed_in.raise_for_status()
    token = signed_in.json()["access_token"]
    assert get_settings().supabase_jwt_secret in (None, "")

    response = await live_client.get("/api/me", headers={"Authorization": f"Bearer {token}"})

    assert response.status_code == 200
    body = response.json()
    assert body["id"] == str(local_user.id)
    assert body["email"] == local_user.email
    assert body["display_name"]
    assert body["timezone"]


async def test_me_with_locally_minted_hs256_token(
    live_client: AsyncClient,
    local_user: LocalUser,
    local_supabase_keys: LocalSupabaseKeys,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SUPABASE_JWT_SECRET", local_supabase_keys.jwt_secret)
    get_settings.cache_clear()
    now = int(time.time())
    token = jwt.encode(
        {
            "sub": str(local_user.id),
            "email": local_user.email,
            "role": "authenticated",
            "aud": "authenticated",
            "iss": TEST_ISSUER,
            "iat": now,
            "exp": now + 300,
        },
        local_supabase_keys.jwt_secret,
        algorithm="HS256",
    )

    response = await live_client.get("/api/me", headers={"Authorization": f"Bearer {token}"})

    assert response.status_code == 200
    assert response.json()["id"] == str(local_user.id)
