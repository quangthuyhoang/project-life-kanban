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


def jwks_url(settings: Settings) -> str:
    """Where Supabase publishes its token signing keys."""
    return f"{settings.supabase_url}/auth/v1/.well-known/jwks.json"


def create_jwk_client(settings: Settings) -> jwt.PyJWKClient:
    """Build the JWKS client once per app (it caches keys and does blocking I/O)."""
    return jwt.PyJWKClient(
        jwks_url(settings),
        cache_keys=True,
        lifespan=JWKS_CACHE_SECONDS,
        timeout=JWKS_FETCH_TIMEOUT_SECONDS,
    )


class AuthError(Exception):
    """A token was rejected; `reason` is safe to log (never contains the token)."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class AuthUnavailable(Exception):
    """The server cannot verify tokens right now (e.g. JWKS unreachable); not the caller's fault."""


# PyJWKClient raises PyJWKClientError with this text when the JWKS is fine but lacks the kid.
UNKNOWN_KID_MESSAGE_PREFIX = "Unable to find a signing key that matches"


def _is_jwks_fetch_failure(error: jwt.PyJWTError) -> bool:
    """True for JWKS fetch/parse failures; False for an unknown kid (a bad token)."""
    if isinstance(error, jwt.PyJWKClientConnectionError | jwt.PyJWKSetError):
        return True
    return isinstance(error, jwt.PyJWKClientError) and not str(error).startswith(
        UNKNOWN_KID_MESSAGE_PREFIX
    )


def _unavailable() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="authentication temporarily unavailable",
    )


def expected_issuer(settings: Settings) -> str:
    """The `iss` claim every valid token carries."""
    return f"{settings.supabase_url}/auth/v1"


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
        try:
            signing_key = await asyncio.to_thread(jwk_client.get_signing_key_from_jwt, token)
        except (jwt.PyJWKClientError, jwt.PyJWKSetError, ValueError) as error:
            # ValueError: PyJWT's JWKS fetch json.load()s a 200 non-JSON body (proxy or SPA page)
            # outside its own error handling. Token-side parse errors are DecodeError instead.
            if isinstance(error, ValueError) or _is_jwks_fetch_failure(error):
                # Class name only: the message could include URLs or response fragments.
                log.warning(
                    "JWKS unavailable (%s) at %s; rejecting requests with 503",
                    type(error).__name__,
                    jwks_url(settings),
                )
                raise AuthUnavailable from error
            raise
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
        issuer=expected_issuer(settings),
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
    """Verify the bearer token and return the caller.

    Bad or missing tokens are 401; an unreachable JWKS is 503 so clients don't sign out.
    """
    try:
        return await _verify(request, settings)
    except AuthUnavailable:
        raise _unavailable() from None
    except AuthError as error:
        log.debug("auth rejected: %s", error.reason)
    except jwt.InvalidIssuerError:
        # Usually SUPABASE_URL does not match the project that issued the token.
        log.warning(
            "auth rejected: token issuer does not match expected issuer %s; check SUPABASE_URL",
            expected_issuer(settings),
        )
    except (jwt.PyJWTError, ValueError, TypeError) as error:
        # Only the exception class: messages could echo token fragments.
        log.debug("auth rejected: %s", type(error).__name__)
    raise _unauthorized()
