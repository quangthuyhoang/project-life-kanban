"""Project endpoints over HTTP: creation from a template, edits, archiving and permissions."""

import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.board_column import BoardColumn
from app.models.enums import ColumnCategory, MemberRole, ProjectKind
from app.models.project import Project, ProjectMember
from app.services import projects
from tests.conftest import TokenMinter, auth
from tests.factories import Board, make_card, make_user

pytestmark = pytest.mark.db


async def inbox_of(db_session: AsyncSession, user_id: uuid.UUID) -> Project:
    query = select(Project).where(Project.created_by == user_id, Project.is_private_inbox)
    return (await db_session.scalars(query)).one()


async def set_archived(client: AsyncClient, board: Board, headers: dict[str, str]) -> None:
    response = await client.patch(
        f"/api/projects/{board.project_id}", json={"archived": True}, headers=headers
    )
    assert response.status_code == 200


@pytest.mark.parametrize(
    ("template", "kind", "categories"),
    [
        (
            "business",
            ProjectKind.BUSINESS,
            ["backlog", "todo", "in_progress", "pending_approval", "done"],
        ),
        ("family", ProjectKind.PERSONAL, ["todo", "in_progress", "done"]),
    ],
)
async def test_create_makes_the_caller_owner_of_a_project_with_template_columns(
    client: AsyncClient,
    db_session: AsyncSession,
    mint_token: TokenMinter,
    template: str,
    kind: ProjectKind,
    categories: list[str],
) -> None:
    user = await make_user(db_session)
    await db_session.commit()

    response = await client.post(
        "/api/projects",
        json={"name": "  Ops  ", "template": template, "color": "#A0b1C2", "icon": "🛠"},
        headers=auth(mint_token, user),
    )

    assert response.status_code == 201
    body = response.json()
    assert (body["name"], body["kind"], body["color"], body["icon"]) == (
        "Ops",
        kind,
        "#A0b1C2",
        "🛠",
    )
    assert (body["is_private_inbox"], body["archived_at"]) == (False, None)
    member = await db_session.get_one(ProjectMember, (uuid.UUID(body["id"]), user))
    assert member.role == MemberRole.OWNER
    query = (
        select(BoardColumn.category)
        .where(BoardColumn.project_id == uuid.UUID(body["id"]))
        .order_by(BoardColumn.position)
    )
    assert list(await db_session.scalars(query)) == [ColumnCategory(name) for name in categories]


@pytest.mark.parametrize("role", [*MemberRole, None])
async def test_anyone_signed_in_may_create_a_project(
    client: AsyncClient, board: Board, mint_token: TokenMinter, role: MemberRole | None
) -> None:
    user = board.outsider if role is None else board.users[role]

    response = await client.post(
        "/api/projects", json={"name": "Mine", "template": "family"}, headers=auth(mint_token, user)
    )

    assert response.status_code == 201
    assert response.json()["created_by"] == str(user)
    assert (response.json()["color"], response.json()["icon"]) == ("#6366f1", None)


async def test_create_needs_a_token(client: AsyncClient) -> None:
    response = await client.post("/api/projects", json={"name": "x", "template": "family"})

    assert response.status_code == 401


async def test_create_is_all_or_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = await make_user(db_session)
    await db_session.commit()
    broken = text("select public.create_default_columns(:project_id, :template || '-unknown')")
    monkeypatch.setattr(projects, "CREATE_DEFAULT_COLUMNS", broken)

    with pytest.raises(Exception, match="unknown column template"):
        await client.post(
            "/api/projects",
            json={"name": "Half made", "template": "family"},
            headers=auth(mint_token, user),
        )

    query = select(func.count()).where(Project.created_by == user, ~Project.is_private_inbox)
    assert await db_session.scalar(query) == 0


@pytest.mark.parametrize(
    "body",
    [
        {"template": "family"},
        {"name": "x"},
        {"name": "   ", "template": "family"},
        {"name": "x" * 81, "template": "family"},
        {"name": "a\u0000b", "template": "family"},
        {"name": "x", "template": "life_inbox"},
        {"name": "x", "template": "family", "color": "red"},
        {"name": "x", "template": "family", "color": "#12345"},
        {"name": "x", "template": "family", "icon": "x" * 33},
        {"name": "x", "template": "family", "is_private_inbox": True},
    ],
)
async def test_create_rejects_bad_input(
    client: AsyncClient, board: Board, mint_token: TokenMinter, body: dict[str, object]
) -> None:
    response = await client.post("/api/projects", json=body, headers=auth(mint_token, board.owner))

    assert response.status_code == 422


@pytest.mark.parametrize(
    "body",
    [
        {"name": None},
        {"color": None},
        {"archived": None},
        {"name": " "},
        {"color": "#1234567"},
        {"icon": "x" * 33},
        {"kind": "personal"},
    ],
)
async def test_update_rejects_bad_input(
    client: AsyncClient, board: Board, mint_token: TokenMinter, body: dict[str, object]
) -> None:
    response = await client.patch(
        f"/api/projects/{board.project_id}", json=body, headers=auth(mint_token, board.owner)
    )

    assert response.status_code == 422


@pytest.mark.parametrize(
    ("role", "status"),
    [
        (MemberRole.OWNER, 200),
        (MemberRole.EDITOR, 403),
        (MemberRole.APPROVER, 403),
        (MemberRole.VIEWER, 403),
        (None, 404),
    ],
)
async def test_only_the_owner_updates_a_project(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    role: MemberRole | None,
    status: int,
) -> None:
    user = board.outsider if role is None else board.users[role]

    response = await client.patch(
        f"/api/projects/{board.project_id}", json={"name": "New"}, headers=auth(mint_token, user)
    )

    assert response.status_code == status
    project = await db_session.get_one(Project, board.project_id, populate_existing=True)
    assert project.name == ("New" if status == 200 else "Test board")


async def test_update_changes_only_the_fields_sent_and_null_clears_the_icon(
    client: AsyncClient, board: Board, mint_token: TokenMinter
) -> None:
    url = f"/api/projects/{board.project_id}"
    owner = auth(mint_token, board.owner)
    await client.patch(url, json={"icon": "★", "color": "#000000"}, headers=owner)

    response = await client.patch(url, json={"icon": None}, headers=owner)

    body = response.json()
    assert (body["icon"], body["color"], body["name"]) == (None, "#000000", "Test board")


async def test_update_that_changes_nothing_writes_nothing(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    row_version = text("select xmin::text from public.projects where id = :id")
    before = await db_session.scalar(row_version, {"id": board.project_id})

    response = await client.patch(
        f"/api/projects/{board.project_id}",
        json={"name": " Test board ", "archived": False},
        headers=auth(mint_token, board.owner),
    )

    assert response.status_code == 200
    assert await db_session.scalar(row_version, {"id": board.project_id}) == before


async def test_life_inbox_can_be_renamed_and_recoloured_but_not_archived(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    inbox = await inbox_of(db_session, board.owner)
    url = f"/api/projects/{inbox.id}"
    owner = auth(mint_token, board.owner)

    renamed = await client.patch(url, json={"name": "Mail", "color": "#111111"}, headers=owner)
    archived = await client.patch(url, json={"name": "Gone", "archived": True}, headers=owner)

    assert renamed.status_code == 200
    assert (archived.status_code, archived.json()["detail"]["code"]) == (
        409,
        "inbox_not_archivable",
    )
    await db_session.refresh(inbox)
    assert (inbox.name, inbox.archived_at) == ("Mail", None)


async def test_archive_and_unarchive(
    client: AsyncClient, board: Board, mint_token: TokenMinter
) -> None:
    url = f"/api/projects/{board.project_id}"
    owner = auth(mint_token, board.owner)

    archived = await client.patch(url, json={"archived": True}, headers=owner)
    again = await client.patch(url, json={"archived": True}, headers=owner)
    edited = await client.patch(url, json={"name": "x"}, headers=owner)
    edited_archived = await client.patch(url, json={"name": "x", "archived": True}, headers=owner)
    restored = await client.patch(url, json={"name": "Back", "archived": False}, headers=owner)

    assert archived.json()["archived_at"] is not None
    assert (again.status_code, again.json()["archived_at"]) == (200, archived.json()["archived_at"])
    for response in (edited, edited_archived):
        assert (response.status_code, response.json()["detail"]["code"]) == (
            409,
            "project_archived",
        )
    assert (restored.status_code, restored.json()["name"]) == (200, "Back")
    assert restored.json()["archived_at"] is None


@pytest.mark.parametrize("role", [*MemberRole, None])
@pytest.mark.parametrize(
    "endpoint", ["create card", "update card", "complete card", "create column", "update column"]
)
async def test_an_archived_project_rejects_every_board_write(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    endpoint: str,
    role: MemberRole | None,
) -> None:
    card = await make_card(db_session, board)
    await db_session.commit()
    await set_archived(client, board, auth(mint_token, board.owner))
    project = f"/api/projects/{board.project_id}"
    method, url, body = {
        "create card": ("POST", f"{project}/cards", {"title": "x"}),
        "update card": ("PATCH", f"/api/cards/{card.id}", {"version": 1, "title": "x"}),
        "complete card": ("POST", f"/api/cards/{card.id}/complete", {"version": 1}),
        "create column": ("POST", f"{project}/columns", {"name": "x", "category": "todo"}),
        "update column": ("PATCH", f"/api/columns/{board.columns['to-do']}", {"name": "x"}),
    }[endpoint]
    user = board.outsider if role is None else board.users[role]

    response = await client.request(method, url, json=body, headers=auth(mint_token, user))

    expected = (404, "not_found") if role is None else (409, "project_archived")
    assert (response.status_code, response.json()["detail"]["code"]) == expected


@pytest.mark.parametrize("role", [MemberRole.EDITOR, None])
async def test_only_the_owner_unarchives(
    client: AsyncClient, board: Board, mint_token: TokenMinter, role: MemberRole | None
) -> None:
    await set_archived(client, board, auth(mint_token, board.owner))
    user = board.outsider if role is None else board.users[role]

    response = await client.patch(
        f"/api/projects/{board.project_id}",
        json={"archived": False},
        headers=auth(mint_token, user),
    )

    assert response.status_code == (404 if role is None else 403)


async def columns_of(db_session: AsyncSession, project_id: str) -> list[uuid.UUID]:
    query = select(BoardColumn.id).where(BoardColumn.project_id == uuid.UUID(project_id))
    return list(await db_session.scalars(query.order_by(BoardColumn.id)))


async def test_repeating_a_project_create_returns_the_first_one_unchanged(
    client: AsyncClient, db_session: AsyncSession, mint_token: TokenMinter
) -> None:
    user = await make_user(db_session)
    await db_session.commit()
    headers = auth(mint_token, user)
    project_id = str(uuid.uuid4())
    body = {"id": project_id, "name": "Once", "template": "family"}
    first = await client.post("/api/projects", json=body, headers=headers)
    columns = await columns_of(db_session, project_id)

    again = await client.post(
        "/api/projects", json={**body, "name": "Twice", "template": "business"}, headers=headers
    )

    assert (first.status_code, again.status_code) == (201, 201)
    assert first.json()["id"] == project_id
    assert again.json() == first.json()
    assert await columns_of(db_session, project_id) == columns


async def test_a_project_id_held_by_somebody_else_is_unavailable_and_says_nothing(
    client: AsyncClient, board: Board, mint_token: TokenMinter
) -> None:
    body = {"id": str(board.project_id), "name": "Mine", "template": "family"}

    # An editor of the project did not create it, so even a member may not claim the id.
    responses = [
        await client.post("/api/projects", json=body, headers=auth(mint_token, user))
        for user in (board.outsider, board.users[MemberRole.EDITOR])
    ]

    for response in responses:
        assert response.status_code == 409
        assert response.json() == {
            "detail": {"code": "id_unavailable", "message": "that id is not available"}
        }


async def test_a_creator_who_left_cannot_read_the_project_by_repeating_the_create(
    client: AsyncClient, board: Board, db_session: AsyncSession, mint_token: TokenMinter
) -> None:
    project = await db_session.get_one(Project, board.project_id)
    project.created_by = board.users[MemberRole.EDITOR]
    await db_session.commit()
    await db_session.execute(
        delete(ProjectMember).where(ProjectMember.user_id == board.users[MemberRole.EDITOR])
    )
    await db_session.commit()

    response = await client.post(
        "/api/projects",
        json={"id": str(board.project_id), "name": "Back", "template": "family"},
        headers=auth(mint_token, board.users[MemberRole.EDITOR]),
    )

    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "id_unavailable"
