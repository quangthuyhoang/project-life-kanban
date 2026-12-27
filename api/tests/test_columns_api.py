"""Column endpoints over HTTP: slugs, ordering, the done boundary and permissions."""

import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.board_column import BoardColumn
from app.models.card import Card
from app.models.enums import ColumnCategory, EventKind, EventOrigin, MemberRole
from app.services import cards
from tests.conftest import TokenMinter, auth
from tests.factories import Board, card_events, make_board, make_card

pytestmark = pytest.mark.db


async def slugs_in_order(db_session: AsyncSession, board: Board) -> list[str]:
    query = (
        select(BoardColumn.slug)
        .where(BoardColumn.project_id == board.project_id)
        .order_by(BoardColumn.position, BoardColumn.id)
    )
    return list(await db_session.scalars(query))


async def add_column(
    client: AsyncClient, board: Board, headers: dict[str, str], **body: object
) -> dict[str, object]:
    response = await client.post(
        f"/api/projects/{board.project_id}/columns",
        json={"name": "Extra", "category": "todo", **body},
        headers=headers,
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.parametrize(
    ("role", "status"),
    [
        (MemberRole.OWNER, None),
        (MemberRole.EDITOR, 403),
        (MemberRole.APPROVER, 403),
        (MemberRole.VIEWER, 403),
        (None, 404),
    ],
)
async def test_only_the_owner_manages_columns(
    client: AsyncClient,
    board: Board,
    mint_token: TokenMinter,
    role: MemberRole | None,
    status: int | None,
) -> None:
    headers = auth(mint_token, board.outsider if role is None else board.users[role])

    created = await client.post(
        f"/api/projects/{board.project_id}/columns",
        json={"name": "Extra", "category": "todo"},
        headers=headers,
    )
    updated = await client.patch(
        f"/api/columns/{board.columns['to-do']}", json={"name": "Next"}, headers=headers
    )

    assert (created.status_code, updated.status_code) == (
        (201, 200) if status is None else (status, status)
    )


async def test_missing_column_and_project_look_like_ones_the_caller_cannot_see(
    client: AsyncClient, board: Board, mint_token: TokenMinter
) -> None:
    owner = auth(mint_token, board.owner)
    outsider = auth(mint_token, board.outsider)

    missing = await client.patch(f"/api/columns/{uuid.uuid4()}", json={}, headers=owner)
    hidden = await client.patch(f"/api/columns/{board.columns['to-do']}", json={}, headers=outsider)
    no_project = await client.post(
        f"/api/projects/{uuid.uuid4()}/columns",
        json={"name": "x", "category": "todo"},
        headers=owner,
    )

    assert (missing.status_code, missing.json()) == (hidden.status_code, hidden.json())
    assert (missing.status_code, no_project.status_code) == (404, 404)


@pytest.mark.parametrize(
    ("name", "slug"),
    [
        ("  QA / Review!  ", "qa-review"),
        ("Café Ünïcode", "cafe-unicode"),
        ("日本 plan", "plan"),
        ("🎉🎉", "column"),
        ("Готово", "column"),
        ("Đang làm", "dang-lam"),
        ("Đã xong", "da-xong"),
        ("Smørrebrød", "smorrebrod"),
        ("Łódź", "lodz"),
        ("Æ œ Þ ð ı ħ ŧ ŋ ĸ", "ae-oe-th-d-i-h-t-ng-k"),
        ("Done", "done-2"),
        # Every user's Life Inbox has this slug; only the project's own columns count.
        ("Waiting", "waiting"),
    ],
)
async def test_create_derives_the_slug_from_the_name(
    client: AsyncClient, board: Board, mint_token: TokenMinter, name: str, slug: str
) -> None:
    column = await add_column(client, board, auth(mint_token, board.owner), name=name)

    assert (column["slug"], column["name"]) == (slug, name.strip())


async def test_repeated_names_get_numbered_slugs(
    client: AsyncClient, board: Board, mint_token: TokenMinter
) -> None:
    owner = auth(mint_token, board.owner)

    slugs = [(await add_column(client, board, owner, name="🎉"))["slug"] for _ in range(3)]

    assert slugs == ["column", "column-2", "column-3"]


async def test_new_columns_go_last_unless_positioned(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    owner = auth(mint_token, board.owner)

    await add_column(client, board, owner, name="Last")
    await add_column(client, board, owner, name="Second", position=1500)

    slugs = await slugs_in_order(db_session, board)
    assert (slugs[1], slugs[-1]) == ("second", "last")


async def test_the_end_of_the_board_ignores_other_projects_columns(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    elsewhere = await make_board(db_session)
    far = await db_session.get_one(BoardColumn, elsewhere.columns["done"])
    far.position = 90_000
    await db_session.commit()

    column = await add_column(client, board, auth(mint_token, board.owner))

    assert column["position"] == 6000


@pytest.mark.parametrize("via", ["create", "update"])
async def test_crowded_columns_are_respaced_in_order(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    via: str,
) -> None:
    owner = auth(mint_token, board.owner)
    # Exactly on "to-do": the placed column goes before it.
    if via == "create":
        await add_column(client, board, owner, name="Wedge", position=2000)
        moved = "wedge"
    else:
        await client.patch(
            f"/api/columns/{board.columns['done']}", json={"position": 2000}, headers=owner
        )
        moved = "done"

    expected = ["backlog", "to-do", "in-progress", "pending-approval", "done"]
    if moved in expected:
        expected.remove(moved)
    expected.insert(1, moved)
    assert await slugs_in_order(db_session, board) == expected
    query = (
        select(BoardColumn.position)
        .where(BoardColumn.project_id == board.project_id)
        .order_by(BoardColumn.position)
    )
    positions = list(await db_session.scalars(query))
    assert positions == [1000.0 * index for index in range(1, len(expected) + 1)]


async def test_update_keeps_the_slug_and_sets_and_clears_the_wip_limit(
    client: AsyncClient, board: Board, mint_token: TokenMinter
) -> None:
    url = f"/api/columns/{board.columns['to-do']}"
    owner = auth(mint_token, board.owner)

    limited = await client.patch(url, json={"name": "Next up", "wip_limit": 3}, headers=owner)
    untouched = await client.patch(url, json={"name": "Soon"}, headers=owner)
    cleared = await client.patch(url, json={"wip_limit": None}, headers=owner)

    assert (limited.json()["slug"], limited.json()["wip_limit"]) == ("to-do", 3)
    assert untouched.json()["wip_limit"] == 3
    assert (cleared.json()["name"], cleared.json()["wip_limit"]) == ("Soon", None)


async def test_update_that_changes_nothing_writes_nothing(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    row_version = text("select xmin::text from public.board_columns where id = :id")
    params = {"id": board.columns["done"]}
    before = await db_session.scalar(row_version, params)

    response = await client.patch(
        f"/api/columns/{board.columns['done']}",
        json={"name": "Done", "category": "done"},
        headers=auth(mint_token, board.owner),
    )

    assert response.status_code == 200
    assert await db_session.scalar(row_version, params) == before


@pytest.mark.parametrize(
    "body",
    [
        {"name": None},
        {"category": None},
        {"position": None},
        {"name": "  "},
        {"name": "x" * 41},
        {"category": "finished"},
        {"wip_limit": 0},
        {"wip_limit": 2**31},
        {"slug": "other"},
    ],
)
async def test_update_rejects_bad_input(
    client: AsyncClient, board: Board, mint_token: TokenMinter, body: dict[str, object]
) -> None:
    response = await client.patch(
        f"/api/columns/{board.columns['to-do']}", json=body, headers=auth(mint_token, board.owner)
    )

    assert response.status_code == 422


@pytest.mark.parametrize(
    "body", [{"category": "todo"}, {"name": "x"}, {"name": "x" * 41, "category": "todo"}]
)
async def test_create_rejects_bad_input(
    client: AsyncClient, board: Board, mint_token: TokenMinter, body: dict[str, object]
) -> None:
    response = await client.post(
        f"/api/projects/{board.project_id}/columns",
        json=body,
        headers=auth(mint_token, board.owner),
    )

    assert response.status_code == 422


async def test_crossing_done_completes_and_reopens_the_columns_cards(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    first = await make_card(db_session, board, "to-do")
    second = await make_card(db_session, board, "to-do")
    elsewhere = await make_card(db_session, board, "backlog")
    await db_session.commit()
    url = f"/api/columns/{board.columns['to-do']}"
    owner = auth(mint_token, board.owner)

    done = await client.patch(url, json={"category": "done"}, headers=owner)
    for card in (first, second, elsewhere):
        await db_session.refresh(card)
    assert done.status_code == 200
    assert first.completed_at is not None and second.completed_at is not None
    assert (first.version, elsewhere.completed_at, elsewhere.version) == (2, None, 1)

    reopened = await client.patch(url, json={"category": "in_progress"}, headers=owner)

    assert reopened.status_code == 200
    for card in (first, second):
        await db_session.refresh(card)
        assert card.completed_at is None
        events = await card_events(db_session, card.id)
        assert [event.kind for event in events] == [
            EventKind.CREATED,
            EventKind.COMPLETED,
            EventKind.REOPENED,
        ]
        assert (events[1].actor_id, events[1].origin) == (board.owner, EventOrigin.USER)
        assert events[1].diff["completed_at"]["from"] is None  # pyright: ignore[reportIndexIssue]
    assert len(await card_events(db_session, elsewhere.id)) == 1


async def test_a_category_change_within_open_categories_leaves_cards_alone(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    card = await make_card(db_session, board, "to-do")
    await db_session.commit()

    await client.patch(
        f"/api/columns/{board.columns['to-do']}",
        json={"category": "blocked"},
        headers=auth(mint_token, board.owner),
    )

    await db_session.refresh(card)
    assert (card.completed_at, card.version) == (None, 1)
    assert len(await card_events(db_session, card.id)) == 1


async def test_category_change_is_all_or_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    card = await make_card(db_session, board, "to-do")
    await db_session.commit()

    def fail(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("event write failed")

    monkeypatch.setattr(cards, "record_card_event", fail)

    with pytest.raises(RuntimeError, match="event write failed"):
        await client.patch(
            f"/api/columns/{board.columns['to-do']}",
            json={"category": "done"},
            headers=auth(mint_token, board.owner),
        )

    column = await db_session.get_one(BoardColumn, board.columns["to-do"], populate_existing=True)
    saved = await db_session.get_one(Card, card.id, populate_existing=True)
    assert (column.category, saved.completed_at) == (ColumnCategory.TODO, None)


async def test_a_project_keeps_a_done_column_and_an_open_one(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    owner = auth(mint_token, board.owner)

    last_done = await client.patch(
        f"/api/columns/{board.columns['done']}", json={"category": "todo"}, headers=owner
    )
    for slug in ("backlog", "to-do", "in-progress"):
        response = await client.patch(
            f"/api/columns/{board.columns[slug]}", json={"category": "done"}, headers=owner
        )
        assert response.status_code == 200
    last_open = await client.patch(
        f"/api/columns/{board.columns['pending-approval']}",
        json={"category": "done"},
        headers=owner,
    )

    assert (last_done.status_code, last_done.json()["detail"]["code"]) == (409, "needs_done_column")
    assert (last_open.status_code, last_open.json()["detail"]["code"]) == (409, "needs_open_column")
    query = select(BoardColumn.category).where(BoardColumn.project_id == board.project_id)
    assert sorted(await db_session.scalars(query)).count(ColumnCategory.PENDING_APPROVAL) == 1


async def test_repeating_a_column_create_returns_the_first_one_unchanged(
    client: AsyncClient, board: Board, db_session: AsyncSession, mint_token: TokenMinter
) -> None:
    headers = auth(mint_token, board.owner)
    column_id = str(uuid.uuid4())
    first = await add_column(client, board, headers, id=column_id)
    slugs = await slugs_in_order(db_session, board)

    again = await add_column(client, board, headers, id=column_id, name="Other", category="done")

    assert first["id"] == column_id
    assert again == first
    assert await slugs_in_order(db_session, board) == slugs


async def test_a_column_id_from_another_project_is_unavailable_and_says_nothing(
    client: AsyncClient, board: Board, db_session: AsyncSession, mint_token: TokenMinter
) -> None:
    other = await make_board(db_session)
    await db_session.commit()

    response = await client.post(
        f"/api/projects/{board.project_id}/columns",
        json={"id": str(other.columns["to-do"]), "name": "Mine", "category": "todo"},
        headers=auth(mint_token, board.owner),
    )

    assert response.status_code == 409
    assert response.json() == {
        "detail": {"code": "id_unavailable", "message": "that id is not available"}
    }


@pytest.mark.parametrize(
    ("role", "status"), [(MemberRole.EDITOR, 403), (MemberRole.VIEWER, 403), (None, 404)]
)
async def test_only_an_owner_gets_a_column_back_by_repeating_its_create(
    client: AsyncClient,
    board: Board,
    mint_token: TokenMinter,
    role: MemberRole | None,
    status: int,
) -> None:
    response = await client.post(
        f"/api/projects/{board.project_id}/columns",
        json={"id": str(board.columns["to-do"]), "name": "To do", "category": "todo"},
        headers=auth(mint_token, board.outsider if role is None else board.users[role]),
    )

    assert response.status_code == status
