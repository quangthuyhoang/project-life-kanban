"""Supabase JWT verification: the `get_current_user` dependency shared by REST and (later) MCP."""

import asyncio
import logging
from dataclasses import dataclass
from typing import Annotated, Protocol
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Request, status

from app.config import Settings, get_settings

log = logging.getLogger(__name__)

ASYMMETRIC_ALGORITHMS = frozenset({"ES256", "RS256"})
HMAC_ALGORITHM = "HS256"
AUTHENTICATED_ROLE = "authenticated"
JWKS_CACHE_SECONDS = 600
JWKS_FETCH_TIMEOUT_SECONDS = 5
# Tolerates small clock differences between GoTrue and this server (iat/nbf/exp).
CLOCK_SKEW_LEEWAY_SECONDS = 30


class SigningKey(Protocol):
    """The part of `jwt.PyJWK` the verifier needs."""

    @property
    def key(self) -> object: ...


class SigningKeyProvider(Protocol):
    """Looks up the verification key for a token (`jwt.PyJWKClient` satisfies this)."""

    def get_signing_key_from_jwt(self, token: str) -> SigningKey: ...


@dataclass(frozen=True)
class CurrentUser:
    """The authenticated caller, taken from verified token claims."""

    id: UUID
    email: str | None


def create_jwk_client(settings: Settings) -> jwt.PyJWKClient:
    """Build the JWKS client once per app (it caches keys and does blocking I/O)."""
    return jwt.PyJWKClient(
        f"{settings.supabase_url}/auth/v1/.well-known/jwks.json",
        cache_keys=True,
        lifespan=JWKS_CACHE_SECONDS,
        timeout=JWKS_FETCH_TIMEOUT_SECONDS,
    )


class AuthError(Exception):
    """A token was rejected; `reason` is safe to log (never contains the token)."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="invalid or missing credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )


def _extract_bearer_token(request: Request) -> str:
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise AuthError("missing or malformed Authorization header")
    return token.strip()


async def _verification_key(
    token: str, algorithm: str, request: Request, settings: Settings
) -> object:
    if algorithm in ASYMMETRIC_ALGORITHMS:
        jwk_client: SigningKeyProvider = request.app.state.jwk_client
        # PyJWKClient fetches over blocking urllib, so keep it off the event loop.
        signing_key = await asyncio.to_thread(jwk_client.get_signing_key_from_jwt, token)
        return signing_key.key
    if algorithm == HMAC_ALGORITHM and settings.supabase_jwt_secret:
        return settings.supabase_jwt_secret
    raise AuthError(f"unsupported or disabled algorithm {algorithm!r}")


async def _verify(request: Request, settings: Settings) -> CurrentUser:
    token = _extract_bearer_token(request)
    algorithm = jwt.get_unverified_header(token).get("alg")
    if not isinstance(algorithm, str):
        raise AuthError("token header has no algorithm")
    key = await _verification_key(token, algorithm, request, settings)
    claims = jwt.decode(
        token,
        key,  # pyright: ignore[reportArgumentType] # PyJWT's key union is private
        algorithms=[algorithm],
        audience=settings.jwt_audience,
        issuer=f"{settings.supabase_url}/auth/v1",
        leeway=CLOCK_SKEW_LEEWAY_SECONDS,
        options={"require": ["exp", "sub", "aud", "iss"]},
    )
    if claims.get("role") != AUTHENTICATED_ROLE:
        raise AuthError("token role is not authenticated")
    email = claims.get("email")
    return CurrentUser(id=UUID(claims["sub"]), email=email if isinstance(email, str) else None)


async def get_current_user(
    request: Request, settings: Annotated[Settings, Depends(get_settings)]
) -> CurrentUser:
    """Verify the bearer token and return the caller; every failure is a plain 401."""
    try:
        return await _verify(request, settings)
    except AuthError as error:
        log.debug("auth rejected: %s", error.reason)
    except (jwt.PyJWTError, ValueError, TypeError) as error:
        # Only the exception class: messages could echo token fragments.
        log.debug("auth rejected: %s", type(error).__name__)
    raise _unauthorized()
