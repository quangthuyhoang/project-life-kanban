"""Card endpoints over HTTP: status codes, error bodies, validation and atomicity."""

import uuid
from collections.abc import AsyncIterator

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.db import get_session
from app.main import create_app
from app.models.card import Card
from app.models.enums import MemberRole
from app.services import cards
from tests.conftest import FakeJwkClient, TokenMinter, savepoint_session
from tests.factories import Board, card_events, make_board, make_card

pytestmark = pytest.mark.db


@pytest.fixture
async def board(db_session: AsyncSession) -> Board:
    board = await make_board(db_session)
    await db_session.commit()  # releases the savepoint so requests can see the rows
    return board


@pytest.fixture
async def client(
    db_connection: AsyncConnection, jwk_client: FakeJwkClient
) -> AsyncIterator[AsyncClient]:
    app = create_app()
    app.state.jwk_client = jwk_client

    async def rolled_back_session() -> AsyncIterator[AsyncSession]:
        async with savepoint_session(db_connection) as session:
            yield session

    app.dependency_overrides[get_session] = rolled_back_session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client


def auth(mint_token: TokenMinter, user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {mint_token(user_id=user_id)}"}


async def saved_card(db_session: AsyncSession, board: Board, column: str = "to-do") -> Card:
    card = await make_card(db_session, board, column)
    await db_session.commit()
    return card


async def test_create_update_and_complete_return_the_full_card(
    client: AsyncClient, board: Board, mint_token: TokenMinter
) -> None:
    headers = auth(mint_token, board.owner)

    created = await client.post(
        f"/api/projects/{board.project_id}/cards", json={"title": "Ship it"}, headers=headers
    )
    assert created.status_code == 201
    card_id = created.json()["id"]
    updated = await client.patch(
        f"/api/cards/{card_id}", json={"version": 1, "body_md": "soon"}, headers=headers
    )
    assert updated.status_code == 200
    completed = await client.post(
        f"/api/cards/{card_id}/complete", json={"version": 2}, headers=headers
    )

    assert completed.status_code == 200
    body = completed.json()
    assert (body["title"], body["body_md"], body["version"]) == ("Ship it", "soon", 3)
    assert body["column_id"] == str(board.columns["done"])
    assert body["completed_at"] is not None


async def test_error_bodies(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await saved_card(db_session, board)
    url = f"/api/cards/{card.id}"
    owner = auth(mint_token, board.owner)

    conflict = await client.patch(url, json={"version": 7}, headers=owner)
    forbidden = await client.patch(
        url,
        json={"version": 1, "title": "x"},
        headers=auth(mint_token, board.users[MemberRole.VIEWER]),
    )
    hidden = await client.patch(url, json={"version": 1}, headers=auth(mint_token, board.outsider))
    missing = await client.patch(f"/api/cards/{uuid.uuid4()}", json={"version": 1}, headers=owner)
    invalid = await client.patch(
        url, json={"version": 1, "column_id": str(uuid.uuid4())}, headers=owner
    )

    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "version_conflict"
    assert conflict.json()["detail"]["current_version"] == 1
    assert (forbidden.status_code, forbidden.json()["detail"]["code"]) == (403, "forbidden")
    assert set(forbidden.json()["detail"]) == {"code", "message"}
    assert (hidden.status_code, hidden.json()) == (missing.status_code, missing.json())
    assert (missing.status_code, missing.json()["detail"]["code"]) == (404, "not_found")
    assert (invalid.status_code, invalid.json()["detail"]["code"]) == (422, "invalid_column")


async def test_update_rejects_an_assignee_who_is_not_a_member(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await saved_card(db_session, board)

    response = await client.patch(
        f"/api/cards/{card.id}",
        json={"version": 1, "assignee_id": str(board.outsider)},
        headers=auth(mint_token, board.owner),
    )

    assert (response.status_code, response.json()["detail"]["code"]) == (422, "invalid_assignee")


async def test_null_clears_a_field_and_absent_leaves_it(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await make_card(db_session, board, critical_reason="why", assignee_id=board.owner)
    await db_session.commit()

    response = await client.patch(
        f"/api/cards/{card.id}",
        json={"version": 1, "assignee_id": None},
        headers=auth(mint_token, board.owner),
    )

    assert response.json()["assignee_id"] is None
    assert response.json()["critical_reason"] == "why"


@pytest.mark.parametrize(
    "body",
    [
        '{"title": "x"}',
        '{"version": 1, "title": null}',
        '{"version": 1, "body_md": null}',
        '{"version": 1, "priority": null}',
        '{"version": 1, "critical": null}',
        '{"version": 1, "column_id": null}',
        '{"version": 1, "position": null}',
        '{"version": 1, "position": NaN}',
        '{"version": 1, "position": Infinity}',
        '{"version": 1, "position": 1e999}',
        '{"version": 1, "title": "   "}',
        '{"version": 1, "title": "a\\u0000b"}',
        '{"version": 1, "title": "\\ud800"}',
        '{"version": 1, "body_md": "\\ud800"}',
        '{"version": 1, "priority": 4}',
        '{"version": 1, "due_at": "2027-01-01T12:00:00"}',
        '{"version": 1, "start_at": "0001-01-01T00:00:00+14:00"}',
        '{"version": 1, "project_id": "00000000-0000-0000-0000-000000000000"}',
    ],
)
async def test_update_rejects_bad_input_with_422(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    body: str,
) -> None:
    card = await saved_card(db_session, board)
    headers = auth(mint_token, board.owner) | {"Content-Type": "application/json"}

    response = await client.patch(f"/api/cards/{card.id}", content=body, headers=headers)

    assert response.status_code == 422
    assert isinstance(response.json()["detail"], list)


@pytest.mark.parametrize("title", ["", "x" * 201])
async def test_create_rejects_bad_title(
    client: AsyncClient, board: Board, mint_token: TokenMinter, title: str
) -> None:
    response = await client.post(
        f"/api/projects/{board.project_id}/cards",
        json={"title": title},
        headers=auth(mint_token, board.owner),
    )

    assert response.status_code == 422


async def test_card_change_is_rolled_back_when_the_event_cannot_be_written(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    card = await saved_card(db_session, board)

    def fail(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("event write failed")

    monkeypatch.setattr(cards, "record_card_event", fail)

    with pytest.raises(RuntimeError, match="event write failed"):
        await client.patch(
            f"/api/cards/{card.id}",
            json={"version": 1, "title": "changed"},
            headers=auth(mint_token, board.owner),
        )

    await db_session.refresh(card)
    assert (card.title, card.version) == ("A card", 1)
    assert [event.kind for event in await card_events(db_session, card.id)] == ["created"]


def test_openapi_declares_the_error_body() -> None:
    spec = create_app().openapi()

    operation = spec["paths"]["/api/cards/{card_id}"]["patch"]
    for status in ("403", "404", "409"):
        schema = operation["responses"][status]["content"]["application/json"]["schema"]
        assert schema["$ref"].endswith("/ErrorResponse")
