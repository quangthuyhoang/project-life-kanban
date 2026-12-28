"""Shared fixtures: a DB-free app client and local-Supabase fixtures that skip when it is down."""

import json
import socket
import subprocess
import time
import uuid
from collections.abc import AsyncIterator, Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import NoReturn

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession

from app.config import get_settings
from app.db import create_engine, get_session
from app.main import create_app
from app.models.profile import Profile
from tests.factories import Board, make_board

DB_HOST = "127.0.0.1"
DB_PORT = 54322

LOCAL_API_URL = "http://127.0.0.1:54321"
# Arbitrary HS256 secret for unit tests; unrelated to any Supabase stack.
TEST_HS256_SECRET = "unit-test-only-hs256-secret-0123456789abcdef"

TEST_ISSUER = f"{LOCAL_API_URL}/auth/v1"
TEST_KEY_ID = "test-key"


def is_local_db_reachable() -> bool:
    """Return True when something accepts TCP connections on the local Supabase DB port."""
    try:
        with socket.create_connection((DB_HOST, DB_PORT), timeout=0.5):
            return True
    except OSError:
        return False


def is_settings_db_local() -> bool:
    """Return True only when the configured DB URL is the local Supabase DB.

    Guards against db tests writing to a home or cloud database named in api/.env.
    """
    url = make_url(get_settings().supabase_db_url)
    return url.host in (DB_HOST, "localhost") and url.port == DB_PORT


def pytest_addoption(parser: pytest.Parser) -> None:
    """Add `--require-db`: db tests fail instead of skipping (used by CI so none go silent)."""
    parser.addoption(
        "--require-db",
        action="store_true",
        default=False,
        help="fail, rather than skip, db tests when local Supabase is unavailable",
    )


def skip_or_fail(config: pytest.Config, reason: str) -> NoReturn:
    """Skip the current test, or fail it when `--require-db` is set."""
    if config.getoption("--require-db"):
        pytest.fail(reason, pytrace=False)
    pytest.skip(reason)


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    """Skip tests marked `db` unless local Supabase is running and is the configured DB.

    With `--require-db` an unavailable database is a usage error instead of a skip.
    """
    if is_local_db_reachable() and is_settings_db_local():
        return
    reason = f"local Supabase not reachable on {DB_HOST}:{DB_PORT} or not the configured DB"
    db_items = [item for item in items if "db" in item.keywords]
    if db_items and config.getoption("--require-db"):
        raise pytest.UsageError(f"--require-db: {reason}")
    skip = pytest.mark.skip(reason=reason)
    for item in db_items:
        item.add_marker(skip)


@pytest.fixture(autouse=True)
def clear_settings_cache() -> Iterator[None]:
    """Rebuild settings per test so monkeypatched env vars take effect."""
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


@pytest.fixture
async def db_engine() -> AsyncIterator[AsyncEngine]:
    """Engine for the local Supabase database from the default settings."""
    engine = create_engine(get_settings())
    yield engine
    await engine.dispose()


@pytest.fixture
async def db_connection(db_engine: AsyncEngine) -> AsyncIterator[AsyncConnection]:
    """A connection inside a transaction that is always rolled back."""
    async with db_engine.connect() as connection:
        transaction = await connection.begin()
        yield connection
        await transaction.rollback()


def savepoint_session(connection: AsyncConnection) -> AsyncSession:
    """A session whose commits only release savepoints inside the connection's transaction."""
    return AsyncSession(
        bind=connection, expire_on_commit=False, join_transaction_mode="create_savepoint"
    )


@pytest.fixture
async def db_session(db_connection: AsyncConnection) -> AsyncIterator[AsyncSession]:
    """A session on the rolled-back connection, so tests leave no rows behind."""
    async with savepoint_session(db_connection) as session:
        yield session


@pytest.fixture
async def live_client() -> AsyncIterator[AsyncClient]:
    """Client against the real app with its lifespan running (real engine, no overrides)."""
    app = create_app()
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        yield client


@pytest.fixture
async def board(db_session: AsyncSession) -> Board:
    """A board that HTTP requests on the `client` fixture can see."""
    board = await make_board(db_session)
    await db_session.commit()  # releases the savepoint so requests can see the rows
    return board


@pytest.fixture
async def client(
    db_connection: AsyncConnection, jwk_client: "FakeJwkClient"
) -> AsyncIterator[AsyncClient]:
    """The app with its sessions on the rolled-back connection."""
    app = create_app()
    app.state.jwk_client = jwk_client

    async def rolled_back_session() -> AsyncIterator[AsyncSession]:
        async with savepoint_session(db_connection) as session:
            yield session

    app.dependency_overrides[get_session] = rolled_back_session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client


@dataclass(frozen=True)
class FakeSigningKey:
    """Mimics `jwt.PyJWK`: exposes the verification key."""

    key: object


class FakeJwkClient:
    """Stands in for `jwt.PyJWKClient`; returns one public key or raises `error`."""

    def __init__(self, public_key: object, error: Exception | None = None) -> None:
        self.public_key = public_key
        self.error = error
        self.calls = 0

    def get_signing_key_from_jwt(self, _token: str) -> FakeSigningKey:
        self.calls += 1
        if self.error:
            raise self.error
        return FakeSigningKey(self.public_key)


@pytest.fixture(scope="session")
def ec_private_key() -> ec.EllipticCurvePrivateKey:
    """An EC P-256 keypair standing in for Supabase's signing key."""
    return ec.generate_private_key(ec.SECP256R1())


@pytest.fixture
def jwk_client(ec_private_key: ec.EllipticCurvePrivateKey) -> FakeJwkClient:
    """JWK client that returns the test public key."""
    return FakeJwkClient(ec_private_key.public_key())


type TokenMinter = Callable[..., str]


@pytest.fixture
def mint_token(ec_private_key: ec.EllipticCurvePrivateKey) -> TokenMinter:
    """Mint a token; defaults are valid ES256. Override claims via kwargs, drop with None.

    Pass `key` and `algorithm` to sign differently (e.g. HS256 with a shared secret).
    """

    def mint(
        *,
        key: object = None,
        algorithm: str = "ES256",
        user_id: uuid.UUID | None = None,
        **claim_overrides: object,
    ) -> str:
        now = int(time.time())
        claims: dict[str, object] = {
            "sub": str(user_id or uuid.uuid4()),
            "email": "user@example.test",
            "role": "authenticated",
            "aud": "authenticated",
            "iss": TEST_ISSUER,
            "iat": now,
            "exp": now + 300,
        }
        claims.update(claim_overrides)
        claims = {name: value for name, value in claims.items() if value is not None}
        return jwt.encode(
            claims,
            ec_private_key if key is None else key,  # pyright: ignore[reportArgumentType]
            algorithm=algorithm,
            headers={"kid": TEST_KEY_ID},
        )

    return mint


def auth(mint_token: TokenMinter, user_id: uuid.UUID) -> dict[str, str]:
    """Request headers signed in as `user_id`."""
    return {"Authorization": f"Bearer {mint_token(user_id=user_id)}"}


def make_profile(user_id: uuid.UUID | None = None) -> Profile:
    """A transient Profile with fixed, recognisable fields."""
    now = datetime.now(UTC)
    return Profile(
        id=user_id or uuid.uuid4(),
        display_name="Test User",
        avatar_url="https://example.test/a.png",
        timezone="Europe/London",
        created_at=now,
        updated_at=now,
    )


class FakeProfileSession:
    """Stands in for AsyncSession: `get` returns the given profile (or None)."""

    def __init__(self, profile: Profile | None = None) -> None:
        self.profile = profile

    async def get(self, _model: object, _key: object) -> Profile | None:
        return self.profile


@dataclass(frozen=True)
class LocalSupabaseKeys:
    """Keys of the running local Supabase stack, read from the CLI at test time."""

    publishable_key: str
    secret_key: str
    jwt_secret: str


@pytest.fixture(scope="session")
def local_supabase_keys(request: pytest.FixtureRequest) -> LocalSupabaseKeys:
    """Read keys from `supabase status -o json` so none are committed; skip if unavailable.

    With `--require-db` an unavailable CLI or missing key fails instead.

    Only db-marked tests request this, so unit tests never shell out.
    """
    try:
        result = subprocess.run(
            ["supabase", "status", "-o", "json"],
            capture_output=True,
            text=True,
            timeout=20,
            check=True,
        )
        status = json.loads(result.stdout)
        keys = LocalSupabaseKeys(
            publishable_key=status["PUBLISHABLE_KEY"],
            secret_key=status["SECRET_KEY"],
            jwt_secret=status["JWT_SECRET"],
        )
    except (OSError, subprocess.SubprocessError, ValueError, KeyError) as error:
        skip_or_fail(
            request.config, f"cannot read local Supabase keys from `supabase status`: {error!r}"
        )
    return keys
