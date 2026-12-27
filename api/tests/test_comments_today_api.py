"""Comment and Today endpoints over HTTP: responses, validation, commits and atomicity."""

import uuid
from datetime import UTC, date, datetime

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.card import Card
from app.models.comment import Comment
from app.models.enums import CardSource, ColumnCategory, MemberRole
from app.services import cards, today
from tests.conftest import TokenMinter, auth
from tests.factories import (
    Board,
    card_events,
    make_card,
    make_inbox_card,
    today_pins,
    today_titles,
)

pytestmark = pytest.mark.db

DAY = date(2027, 1, 10)
NEXT_DAY = date(2027, 1, 11)
NOON_ON_DAY = "2027-01-10T18:00:00+00:00"


async def saved_card(db_session: AsyncSession, board: Board, **fields: object) -> Card:
    card = await make_card(db_session, board, "to-do", **fields)
    await db_session.commit()
    return card


# --- comments ------------------------------------------------------------------


async def test_add_and_edit_a_note(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await saved_card(db_session, board)
    headers = auth(mint_token, board.users[MemberRole.VIEWER])

    created = await client.post(
        f"/api/cards/{card.id}/comments", json={"body": " hi "}, headers=headers
    )
    assert created.status_code == 201
    assert (created.json()["body"], created.json()["author_type"]) == ("hi", "user")
    comment_id = created.json()["id"]
    edited = await client.patch(
        f"/api/comments/{comment_id}", json={"body": "x" * 4000}, headers=headers
    )

    assert (edited.status_code, edited.json()["body"]) == (200, "x" * 4000)
    stored = await db_session.get_one(Comment, uuid.UUID(comment_id), populate_existing=True)
    assert stored.body == "x" * 4000


@pytest.mark.parametrize(
    "body",
    [{"body": "   "}, {"body": "x" * 4001}, {"body": "a\x00b"}, {"body": "a", "kind": "question"}],
)
async def test_comment_bodies_are_validated(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    body: dict[str, str],
) -> None:
    card = await saved_card(db_session, board)
    headers = auth(mint_token, board.owner)
    url = f"/api/cards/{card.id}/comments"
    created = await client.post(url, json={"body": "ok"}, headers=headers)

    added = await client.post(url, json=body, headers=headers)
    edited = await client.patch(f"/api/comments/{created.json()['id']}", json=body, headers=headers)

    assert (added.status_code, edited.status_code) == (422, 422)


async def test_comment_error_statuses(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await saved_card(db_session, board)
    url = f"/api/cards/{card.id}/comments"
    created = await client.post(url, json={"body": "ok"}, headers=auth(mint_token, board.owner))
    comment_url = f"/api/comments/{created.json()['id']}"

    hidden = await client.post(url, json={"body": "no"}, headers=auth(mint_token, board.outsider))
    forbidden = await client.patch(
        comment_url,
        json={"body": "no"},
        headers=auth(mint_token, board.users[MemberRole.EDITOR]),
    )
    missing = await client.patch(
        f"/api/comments/{uuid.uuid4()}",
        json={"body": "no"},
        headers=auth(mint_token, board.owner),
    )

    assert (hidden.status_code, hidden.json()["detail"]["code"]) == (404, "not_found")
    assert (forbidden.status_code, forbidden.json()["detail"]["code"]) == (403, "forbidden")
    assert (missing.status_code, missing.json()["detail"]["code"]) == (404, "not_found")


# --- today ---------------------------------------------------------------------


async def test_pin_re_rank_and_unpin(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await saved_card(db_session, board)
    headers = auth(mint_token, board.owner)
    pin = {"card_id": str(card.id), "day": "2027-01-10"}

    created = await client.post("/api/today/items", json=pin, headers=headers)
    assert (created.status_code, created.json()) == (
        200,
        {"card_id": str(card.id), "day": "2027-01-10", "rank": 1000.0, "done_at": None},
    )
    ranked = await client.post("/api/today/items", json=pin | {"rank": 4}, headers=headers)
    assert ranked.json()["rank"] == 4
    assert [item.rank for item in await today_pins(db_session, board.owner)] == [4]

    for _ in range(2):
        removed = await client.delete(f"/api/today/items/2027-01-10/{card.id}", headers=headers)
        assert removed.status_code == 204

    assert await today_pins(db_session, board.owner) == []


async def test_today_requests_are_validated(
    client: AsyncClient, board: Board, mint_token: TokenMinter
) -> None:
    headers = auth(mint_token, board.owner) | {"Content-Type": "application/json"}
    card_id = str(uuid.uuid4())
    bad_bodies = [
        f'{{"card_id": "{card_id}", "day": "9999-12-31"}}',
        f'{{"card_id": "{card_id}", "day": "1969-12-31"}}',
        f'{{"card_id": "{card_id}", "day": "soon"}}',
        f'{{"card_id": "{card_id}", "day": "2027-01-10", "rank": NaN}}',
        f'{{"card_id": "{card_id}", "day": "2027-01-10", "user_id": "{card_id}"}}',
    ]

    for body in bad_bodies:
        response = await client.post("/api/today/items", content=body, headers=headers)
        assert response.status_code == 422, body
    bad_day = f"/api/today/items/9999-12-31/{card_id}"
    assert (await client.delete(bad_day, headers=headers)).status_code == 422
    for action in ("done", "tomorrow"):
        url = f"{bad_day}/{action}"
        assert (await client.post(url, json={"version": 1}, headers=headers)).status_code == 422
    for action, body in (
        ("done", '{"version": 1, "rank": Infinity}'),
        ("done", '{"version": 1, "extra": 1}'),
        ("tomorrow", '{"version": 1, "extra": 1}'),
    ):
        url = f"/api/today/items/{DAY}/{card_id}/{action}"
        assert (await client.post(url, content=body, headers=headers)).status_code == 422, body


async def test_done_returns_the_pin_and_the_card(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await saved_card(db_session, board)

    response = await client.post(
        f"/api/today/items/{DAY}/{card.id}/done",
        json={"version": 1},
        headers=auth(mint_token, board.owner),
    )

    assert response.status_code == 200
    body = response.json()
    assert body["item"]["done_at"] is not None
    assert (body["card"]["version"], body["card"]["column_id"]) == (2, str(board.columns["done"]))
    [item] = await today_pins(db_session, board.owner)
    assert item.done_at is not None


async def test_today_error_statuses(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await saved_card(db_session, board, due_at=NOON_ON_DAY)
    url = f"/api/today/items/{DAY}/{card.id}"

    hidden = await client.post(
        "/api/today/items",
        json={"card_id": str(card.id), "day": str(DAY)},
        headers=auth(mint_token, board.outsider),
    )
    forbidden = await client.post(
        f"{url}/done",
        json={"version": 1},
        headers=auth(mint_token, board.users[MemberRole.VIEWER]),
    )
    stale = await client.post(
        f"{url}/tomorrow", json={"version": 9}, headers=auth(mint_token, board.owner)
    )

    assert (hidden.status_code, forbidden.status_code) == (404, 403)
    assert (stale.status_code, stale.json()["detail"]["current_version"]) == (409, 1)


@pytest.mark.parametrize("failing", ["pin", "card"])
async def test_done_changes_both_or_neither(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
    failing: str,
) -> None:
    card = await saved_card(db_session, board)

    def fail(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("write failed")

    if failing == "pin":
        # Runs after the pin row is written, so the rollback has to remove it too.
        monkeypatch.setattr(today, "_renumber_if_crowded", fail)
    else:
        monkeypatch.setattr(cards, "record_card_event", fail)

    with pytest.raises(RuntimeError, match="write failed"):
        await client.post(
            f"/api/today/items/{DAY}/{card.id}/done",
            json={"version": 1},
            headers=auth(mint_token, board.owner),
        )

    await db_session.refresh(card)
    assert (card.completed_at, card.version) == (None, 1)
    assert await today_pins(db_session, board.owner) == []


async def test_tomorrow_changes_both_or_neither(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    card = await saved_card(db_session, board, due_at=NOON_ON_DAY)
    headers = auth(mint_token, board.owner)
    await client.post(
        "/api/today/items", json={"card_id": str(card.id), "day": str(DAY)}, headers=headers
    )

    def fail(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("write failed")

    monkeypatch.setattr(today, "_renumber_if_crowded", fail)

    with pytest.raises(RuntimeError, match="write failed"):
        await client.post(
            f"/api/today/items/{DAY}/{card.id}/tomorrow", json={"version": 1}, headers=headers
        )

    await db_session.refresh(card)
    assert (card.version, card.due_at) == (1, datetime(2027, 1, 10, 18, tzinfo=UTC))
    assert [item.day for item in await today_pins(db_session, board.owner)] == [DAY]


@pytest.mark.parametrize("kind", ["due", "overdue", "in_progress", "critical", "calendar"])
async def test_after_tomorrow_the_card_is_on_the_next_days_list_only(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    kind: str,
) -> None:
    owner = board.owner
    match kind:
        case "due" | "overdue":
            due = NOON_ON_DAY if kind == "due" else "2027-01-01T18:00:00+00:00"
            card = await make_card(db_session, board, due_at=due, assignee_id=owner)
        case "in_progress":
            card = await make_card(db_session, board, "in-progress", assignee_id=owner)
        case "critical":
            card = await make_inbox_card(db_session, owner, ColumnCategory.INBOX, critical=True)
        case _:
            card = await make_inbox_card(
                db_session, owner, ColumnCategory.TODO, start_at=NOON_ON_DAY
            )
            card.source = CardSource.GCAL
    await db_session.commit()
    await db_session.refresh(card)  # a direct update leaves trigger-set fields unloaded
    title = card.title
    assert title in await today_titles(db_session, owner, DAY)

    response = await client.post(
        f"/api/today/items/{DAY}/{card.id}/tomorrow",
        json={"version": card.version},
        headers=auth(mint_token, owner),
    )

    assert response.status_code == 200
    assert response.json()["item"]["day"] == str(NEXT_DAY)
    assert title not in await today_titles(db_session, owner, DAY)
    assert title in await today_titles(db_session, owner, NEXT_DAY)


# --- reopening through a column, and archived projects ---------------------------


async def test_a_column_that_stops_being_done_unchecks_its_cards_for_everyone(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    owner, editor = board.owner, board.users[MemberRole.EDITOR]
    first, second, kept = [await make_card(db_session, board) for _ in range(3)]
    await db_session.commit()
    headers = auth(mint_token, owner)
    other_done = await client.post(
        f"/api/projects/{board.project_id}/columns",
        json={"name": "Shipped", "category": "done"},
        headers=headers,
    )
    for user_id, card, day in (
        (owner, first, DAY),
        (owner, second, DAY),
        (editor, first, NEXT_DAY),
        (editor, second, DAY),
        (owner, kept, DAY),
    ):
        response = await client.post(
            f"/api/today/items/{day}/{card.id}/done",
            json={"version": 1},
            headers=auth(mint_token, user_id),
        )
        assert response.status_code == 200
    moved = await client.patch(
        f"/api/cards/{kept.id}",
        json={"version": 2, "column_id": other_done.json()["id"]},
        headers=headers,
    )
    assert moved.status_code == 200

    changed = await client.patch(
        f"/api/columns/{board.columns['done']}", json={"category": "todo"}, headers=headers
    )

    assert changed.status_code == 200
    checked = [
        item.card_id
        for user_id in (owner, editor)
        for item in await today_pins(db_session, user_id)
        if item.done_at is not None
    ]
    assert checked == [kept.id]


async def archive(client: AsyncClient, board: Board, headers: dict[str, str]) -> None:
    response = await client.patch(
        f"/api/projects/{board.project_id}", json={"archived": True}, headers=headers
    )
    assert response.status_code == 200


async def test_an_archived_project_refuses_card_writes_and_saves_nothing(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await saved_card(db_session, board, due_at=NOON_ON_DAY)
    headers = auth(mint_token, board.owner)
    comments_url = f"/api/cards/{card.id}/comments"
    note = (await client.post(comments_url, json={"body": "before"}, headers=headers)).json()
    pin = {"card_id": str(card.id), "day": str(DAY)}
    await client.post("/api/today/items", json=pin, headers=headers)
    events = len(await card_events(db_session, card.id))
    await archive(client, board, headers)
    url = f"/api/today/items/{DAY}/{card.id}"

    refused = [
        await client.post(comments_url, json={"body": "after"}, headers=headers),
        await client.patch(f"/api/comments/{note['id']}", json={"body": "no"}, headers=headers),
        await client.post(f"{url}/done", json={"version": 1}, headers=headers),
        await client.post(f"{url}/tomorrow", json={"version": 1}, headers=headers),
    ]

    assert [(r.status_code, r.json()["detail"]["code"]) for r in refused] == [
        (409, "project_archived")
    ] * 4
    bodies = await db_session.scalars(select(Comment.body).where(Comment.card_id == card.id))
    assert list(bodies) == ["before"]
    await db_session.refresh(card)
    assert (card.version, card.completed_at) == (1, None)
    assert card.due_at == datetime(2027, 1, 10, 18, tzinfo=UTC)
    assert [(item.day, item.done_at) for item in await today_pins(db_session, board.owner)] == [
        (DAY, None)
    ]
    assert len(await card_events(db_session, card.id)) == events


async def test_pins_still_work_in_an_archived_project(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await saved_card(db_session, board)
    headers = auth(mint_token, board.owner)
    await archive(client, board, headers)
    url = f"/api/today/items/{DAY}/{card.id}"

    pinned = await client.post(
        "/api/today/items", json={"card_id": str(card.id), "day": str(DAY)}, headers=headers
    )
    moved = await client.post(f"{url}/tomorrow", json={"version": 1}, headers=headers)
    removed = await client.delete(f"/api/today/items/{NEXT_DAY}/{card.id}", headers=headers)

    assert (pinned.status_code, moved.status_code, removed.status_code) == (200, 200, 204)
