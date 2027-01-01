"""Invite endpoints over HTTP: permissions, what each answer reveals, and accepting."""

import hashlib
import json
import logging
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.card import CardEvent
from app.models.enums import MemberRole
from app.models.profile import Profile
from app.models.project import Project, ProjectMember
from app.models.project_invite import ProjectInvite
from app.services import invites
from tests.conftest import TokenMinter, auth
from tests.factories import Board, make_board, make_invite, make_user

pytestmark = pytest.mark.db

ENDPOINTS = ["preview", "accept"]
# Ways a link can stop admitting newcomers.
DEAD_STATES = ["expired", "revoked", "used up", "archived project", "life inbox"]


async def send_token(
    client: AsyncClient, endpoint: str, token: str, headers: dict[str, str]
) -> Response:
    # json.dumps escapes unpaired surrogates, which httpx's own `json=` cannot encode.
    return await client.post(
        f"/api/invites/{endpoint}",
        content=json.dumps({"token": token}),
        headers={**headers, "Content-Type": "application/json"},
    )


async def inbox_id(session: AsyncSession, user_id: uuid.UUID) -> uuid.UUID:
    query = select(Project.id).where(Project.created_by == user_id, Project.is_private_inbox)
    return (await session.scalars(query)).one()


async def kill(session: AsyncSession, board: Board, invite: ProjectInvite, state: str) -> None:
    """Put the link (or its project) into one of DEAD_STATES and commit."""
    past = datetime.now(UTC) - timedelta(seconds=1)
    if state == "expired":
        invite.expires_at = past
    elif state == "revoked":
        invite.revoked_at = past
    elif state == "used up":
        invite.uses = invite.max_uses
    elif state == "archived project":
        project = await session.get_one(Project, board.project_id)
        project.archived_at = past
    else:
        # The API refuses to make one, so move an ordinary invite there.
        invite.project_id = await inbox_id(session, board.owner)
    await session.commit()


async def membership(
    session: AsyncSession, project_id: uuid.UUID, user_id: uuid.UUID
) -> ProjectMember | None:
    return await session.get(ProjectMember, (project_id, user_id), populate_existing=True)


async def uses_of(session: AsyncSession, invite_id: uuid.UUID) -> int:
    return (await session.get_one(ProjectInvite, invite_id, populate_existing=True)).uses


async def invite_count(session: AsyncSession, project_id: uuid.UUID) -> int:
    query = select(func.count()).where(ProjectInvite.project_id == project_id)
    return (await session.scalars(query)).one()


# The status that turns each caller away; None for the one who may.
ROLE_REFUSALS = [
    (MemberRole.OWNER, None),
    (MemberRole.EDITOR, 403),
    (MemberRole.APPROVER, 403),
    (MemberRole.VIEWER, 403),
    (None, 404),
]


@pytest.mark.parametrize(("role", "refusal"), ROLE_REFUSALS)
async def test_only_the_owner_creates_an_invite(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    role: MemberRole | None,
    refusal: int | None,
) -> None:
    user = board.outsider if role is None else board.users[role]

    response = await client.post(
        f"/api/projects/{board.project_id}/invites",
        json={"role": "viewer"},
        headers=auth(mint_token, user),
    )

    assert response.status_code == (refusal or 201)
    assert await invite_count(db_session, board.project_id) == (1 if refusal is None else 0)


@pytest.mark.parametrize(("role", "refusal"), ROLE_REFUSALS)
async def test_only_the_owner_revokes_an_invite(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    role: MemberRole | None,
    refusal: int | None,
) -> None:
    invite, _ = await make_invite(db_session, board)
    await db_session.commit()
    user = board.outsider if role is None else board.users[role]

    response = await client.delete(f"/api/invites/{invite.id}", headers=auth(mint_token, user))

    assert response.status_code == (refusal or 204)
    await db_session.refresh(invite)
    assert (invite.revoked_at is not None) == (refusal is None)


async def test_revoking_a_missing_invite_and_another_projects_invite_look_the_same(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    invite, _ = await make_invite(db_session, board)
    await db_session.commit()
    headers = auth(mint_token, board.outsider)

    hidden = await client.delete(f"/api/invites/{invite.id}", headers=headers)
    missing = await client.delete(f"/api/invites/{uuid.uuid4()}", headers=headers)

    assert (hidden.status_code, hidden.content) == (missing.status_code, missing.content)
    assert hidden.status_code == 404


async def test_revoking_again_keeps_the_first_time(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    invite, _ = await make_invite(db_session, board)
    await db_session.commit()
    url, owner = f"/api/invites/{invite.id}", auth(mint_token, board.owner)
    await client.delete(url, headers=owner)
    await db_session.refresh(invite)
    first = invite.revoked_at

    again = await client.delete(url, headers=owner)

    await db_session.refresh(invite)
    assert again.status_code == 204
    assert first is not None and invite.revoked_at == first


async def test_an_owner_can_revoke_a_link_of_an_archived_project(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    invite, _ = await make_invite(db_session, board)
    await kill(db_session, board, invite, "archived project")

    response = await client.delete(
        f"/api/invites/{invite.id}", headers=auth(mint_token, board.owner)
    )

    assert response.status_code == 204


@pytest.mark.parametrize(
    ("method", "url"),
    [
        ("POST", f"/api/projects/{uuid.uuid4()}/invites"),
        ("DELETE", f"/api/invites/{uuid.uuid4()}"),
        ("POST", "/api/invites/preview"),
        ("POST", "/api/invites/accept"),
    ],
)
async def test_every_invite_endpoint_needs_a_token(
    client: AsyncClient, method: str, url: str
) -> None:
    response = await client.request(method, url, json={"role": "viewer", "token": "x"})

    assert response.status_code == 401


async def test_create_returns_the_token_once_and_stores_only_its_hash(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    before = datetime.now(UTC)

    response = await client.post(
        f"/api/projects/{board.project_id}/invites",
        json={"role": "approver"},
        headers=auth(mint_token, board.owner),
    )

    body = response.json()
    token = body.pop("token")
    assert len(token) == 64 and set(token) <= set("0123456789abcdef")
    assert "token_hash" not in body
    assert (body["role"], body["max_uses"], body["uses"]) == ("approver", 1, 0)
    assert (body["locked_email"], body["revoked_at"]) == (None, None)
    assert body["created_by"] == str(board.owner)
    lifetime = datetime.fromisoformat(body["expires_at"]) - before
    assert timedelta(days=7) <= lifetime < timedelta(days=7, minutes=1)
    row = await db_session.scalar(
        text("select to_jsonb(i)::text from public.project_invites i where id = :id"),
        {"id": body["id"]},
    )
    assert row is not None and token not in row
    assert hashlib.sha256(token.encode()).hexdigest() in row


async def test_create_takes_the_limits_and_normalises_the_locked_email(
    client: AsyncClient, board: Board, mint_token: TokenMinter
) -> None:
    url, owner = f"/api/projects/{board.project_id}/invites", auth(mint_token, board.owner)
    longest = "a" * 241 + "@example.test"
    assert len(longest) == 254

    locked = await client.post(
        url,
        json={"role": "editor", "locked_email": " Dana.X@Example.TEST\n", "expires_in_days": 30},
        headers=owner,
    )
    long_locked = await client.post(
        url, json={"role": "editor", "locked_email": longest, "max_uses": 1}, headers=owner
    )
    open_link = await client.post(url, json={"role": "viewer", "max_uses": 50}, headers=owner)

    assert (locked.status_code, locked.json()["locked_email"]) == (201, "dana.x@example.test")
    assert long_locked.status_code == 201
    assert (open_link.status_code, open_link.json()["max_uses"]) == (201, 50)


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"role": "owner"},
        {"role": "admin"},
        {"role": "editor", "max_uses": 0},
        {"role": "editor", "max_uses": 51},
        {"role": "editor", "max_uses": None},
        {"role": "editor", "expires_in_days": 0},
        {"role": "editor", "expires_in_days": 31},
        {"role": "editor", "locked_email": "a@b.test", "max_uses": 2},
        {"role": "editor", "locked_email": ""},
        {"role": "editor", "locked_email": "nobody"},
        {"role": "editor", "locked_email": "@b.test"},
        {"role": "editor", "locked_email": "a@"},
        {"role": "editor", "locked_email": "a@b@c.test"},
        {"role": "editor", "locked_email": "a b@c.test"},
        {"role": "editor", "locked_email": "a\tb@c.test"},
        {"role": "editor", "locked_email": "a\u0000@c.test"},
        {"role": "editor", "locked_email": "josé@c.test"},
        # The Kelvin sign, which lower() would turn into an ASCII k.
        {"role": "editor", "locked_email": "\u212a@c.test"},
        {"role": "editor", "locked_email": "a" * 242 + "@example.test"},
        {"role": "editor", "token": "x"},
    ],
)
async def test_create_rejects_bad_input(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    body: dict[str, object],
) -> None:
    response = await client.post(
        f"/api/projects/{board.project_id}/invites",
        json=body,
        headers=auth(mint_token, board.owner),
    )

    assert response.status_code == 422
    assert await invite_count(db_session, board.project_id) == 0


async def test_the_life_inbox_cannot_be_shared(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    url = f"/api/projects/{await inbox_id(db_session, board.owner)}/invites"

    owner = await client.post(url, json={"role": "viewer"}, headers=auth(mint_token, board.owner))
    other = await client.post(
        url, json={"role": "viewer"}, headers=auth(mint_token, board.outsider)
    )

    assert (owner.status_code, owner.json()["detail"]["code"]) == (409, "inbox_not_shareable")
    assert (other.status_code, other.json()["detail"]["code"]) == (404, "not_found")


@pytest.mark.parametrize(
    ("role", "status", "code"),
    [
        (MemberRole.OWNER, 409, "project_archived"),
        (MemberRole.EDITOR, 403, "forbidden"),
        (MemberRole.VIEWER, 403, "forbidden"),
        (None, 404, "not_found"),
    ],
)
async def test_an_archived_project_takes_no_new_invite(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    role: MemberRole | None,
    status: int,
    code: str,
) -> None:
    project = await db_session.get_one(Project, board.project_id)
    project.archived_at = datetime.now(UTC)
    await db_session.commit()
    user = board.outsider if role is None else board.users[role]

    response = await client.post(
        f"/api/projects/{board.project_id}/invites",
        json={"role": "viewer"},
        headers=auth(mint_token, user),
    )

    assert (response.status_code, response.json()["detail"]["code"]) == (status, code)


async def test_preview_shows_a_newcomer_the_offer_without_the_id_and_changes_nothing(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    project = await db_session.get_one(Project, board.project_id)
    project.icon, project.color = "★", "#123456"
    inviter = await db_session.get_one(Profile, board.owner)
    inviter.display_name = "Quang"
    invite, token = await make_invite(db_session, board, role="approver")
    await db_session.commit()

    response = await send_token(client, "preview", token, auth(mint_token, board.outsider))

    assert response.json() == {
        "project_name": "Test board",
        "project_icon": "★",
        "project_color": "#123456",
        "inviter_name": "Quang",
        "role": "approver",
        "already_member": False,
        "project_id": None,
    }
    assert await uses_of(db_session, invite.id) == 0
    assert await membership(db_session, board.project_id, board.outsider) is None


async def test_a_user_who_just_signed_up_can_accept(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    invite, token = await make_invite(db_session, board, role="viewer")
    user = await make_user(db_session)
    await db_session.commit()

    response = await send_token(client, "accept", token, auth(mint_token, user))

    assert response.status_code == 200
    assert response.json() == {
        "project_id": str(board.project_id),
        "role": "viewer",
        "already_member": False,
    }
    member = await membership(db_session, board.project_id, user)
    assert member is not None
    assert (member.role, member.added_by) == (MemberRole.VIEWER, board.owner)
    assert await uses_of(db_session, invite.id) == 1
    events = select(func.count()).where(CardEvent.project_id == board.project_id)
    assert await db_session.scalar(events) == 0


@pytest.mark.parametrize("state", ["live", *DEAD_STATES[:-1]])
@pytest.mark.parametrize("role", [MemberRole.OWNER, MemberRole.VIEWER])
async def test_a_member_keeps_their_role_and_uses_nothing_whatever_the_link(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    role: MemberRole,
    state: str,
) -> None:
    # Locked to somebody else too: that must not matter to a member either.
    invite, token = await make_invite(db_session, board, locked_email="else@example.test")
    if state != "live":
        await kill(db_session, board, invite, state)
    await db_session.commit()
    uses = await uses_of(db_session, invite.id)
    headers = auth(mint_token, board.users[role])

    preview = await send_token(client, "preview", token, headers)
    accept = await send_token(client, "accept", token, headers)

    assert preview.status_code == accept.status_code == 200
    assert (preview.json()["role"], preview.json()["already_member"]) == (role, True)
    assert preview.json()["project_id"] == str(board.project_id)
    assert accept.json() == {
        "project_id": str(board.project_id),
        "role": role,
        "already_member": True,
    }
    assert await uses_of(db_session, invite.id) == uses
    member = await membership(db_session, board.project_id, board.users[role])
    assert member is not None and member.role == role


@pytest.mark.parametrize("endpoint", ENDPOINTS)
async def test_every_dead_or_malformed_link_gets_the_identical_answer(
    client: AsyncClient,
    db_session: AsyncSession,
    mint_token: TokenMinter,
    endpoint: str,
) -> None:
    tokens: dict[str, str] = {}
    invite_ids: list[uuid.UUID] = []
    for state in DEAD_STATES:
        # A board each, because some states change the project. Locked to another address, so
        # that a dead link is not told apart by who it was for.
        board = await make_board(db_session)
        invite, tokens[state] = await make_invite(
            db_session, board, locked_email="else@example.test"
        )
        await kill(db_session, board, invite, state)
        invite_ids.append(invite.id)
    live_board = await make_board(db_session)
    _, real = await make_invite(db_session, live_board)
    user = await make_user(db_session)
    await db_session.commit()
    tokens |= {
        "unknown": "0" * 64,
        "empty": "",
        "short": real[:-1],
        "long": real + "0",
        "upper case": real.upper(),
        "trailing newline": real + "\n",
        "not hex": "g" * 64,
        "non-ascii digits": "\u0661" * 64,
        "non-ascii": "é" * 64,
        "surrogate": "\ud800" * 64,
        "nul": "\u0000" * 64,
        "huge": "a" * 1_000_000,
    }
    uses = [await uses_of(db_session, invite_id) for invite_id in invite_ids]

    answers = {
        name: await send_token(client, endpoint, token, auth(mint_token, user))
        for name, token in tokens.items()
    }

    expected = (
        404,
        b'{"detail":{"code":"invite_unavailable","message":"this invite link is not available"}}',
    )
    for name, answer in answers.items():
        assert (answer.status_code, answer.content) == expected, name
    assert [await uses_of(db_session, invite_id) for invite_id in invite_ids] == uses
    query = select(func.count()).where(
        ProjectMember.user_id == user, ProjectMember.project_id != await inbox_id(db_session, user)
    )
    assert await db_session.scalar(query) == 0


@pytest.mark.parametrize("email", ["other@example.test", None, "\u212aate@example.test"])
async def test_a_wrong_account_learns_nothing_about_the_project(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    email: str | None,
) -> None:
    invite, token = await make_invite(db_session, board, locked_email="kate@example.test")
    await db_session.commit()
    headers = {"Authorization": f"Bearer {mint_token(user_id=board.outsider, email=email)}"}

    for endpoint in ENDPOINTS:
        response = await send_token(client, endpoint, token, headers)

        assert response.status_code == 403
        assert response.json()["detail"]["code"] == "invite_wrong_account"
        for secret in ("Test board", str(board.project_id), "kate", "example.test"):
            assert secret not in response.text
    assert await uses_of(db_session, invite.id) == 0
    assert await membership(db_session, board.project_id, board.outsider) is None


async def test_the_locked_address_gets_in_whatever_its_letter_case(
    client: AsyncClient, db_session: AsyncSession, board: Board, mint_token: TokenMinter
) -> None:
    _, token = await make_invite(db_session, board, locked_email="Kate@example.test")
    await db_session.commit()
    jwt = mint_token(user_id=board.outsider, email="KATE@Example.Test")
    headers = {"Authorization": f"Bearer {jwt}"}

    preview = await send_token(client, "preview", token, headers)
    accept = await send_token(client, "accept", token, headers)

    assert (preview.status_code, accept.status_code) == (200, 200)
    assert await membership(db_session, board.project_id, board.outsider) is not None


async def test_a_use_is_not_counted_when_adding_the_member_fails(
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    invite, token = await make_invite(db_session, board)
    await db_session.commit()
    # Nobody has this id, so the foreign key refuses the membership row.
    monkeypatch.setattr(invites, "ProjectMember", _member_added_by_nobody)

    with pytest.raises(IntegrityError):
        await send_token(client, "accept", token, auth(mint_token, board.outsider))

    assert await uses_of(db_session, invite.id) == 0
    assert await membership(db_session, board.project_id, board.outsider) is None


def _member_added_by_nobody(**fields: object) -> ProjectMember:
    return ProjectMember(**{**fields, "added_by": uuid.uuid4()})


@pytest.fixture
def sql_logging(caplog: pytest.LogCaptureFixture) -> None:
    """Log statements and result rows. SQLAlchemy decides this when a connection is opened, so
    this must be set up before the fixtures that open one.
    """
    caplog.set_level(logging.DEBUG, logger="sqlalchemy.engine")


async def test_the_token_reaches_no_log_record(
    sql_logging: None,
    client: AsyncClient,
    db_session: AsyncSession,
    board: Board,
    mint_token: TokenMinter,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Set after `client`, whose app configures logging at INFO.
    caplog.set_level(logging.DEBUG)
    owner = auth(mint_token, board.owner)
    url = f"/api/projects/{board.project_id}/invites"
    created = await client.post(url, json={"role": "editor"}, headers=owner)
    locked = await client.post(
        url, json={"role": "editor", "locked_email": "kate@example.test"}, headers=owner
    )
    token, locked_token = created.json()["token"], locked.json()["token"]
    outsider = auth(mint_token, board.outsider)

    for endpoint in ENDPOINTS:
        await send_token(client, endpoint, locked_token, outsider)  # wrong account
        await send_token(client, endpoint, token, outsider)
        await send_token(client, endpoint, token, auth(mint_token, uuid.uuid4()))  # used up
        await send_token(client, endpoint, token, {})  # signed out
    await client.delete(f"/api/invites/{locked.json()['id']}", headers=owner)

    # The capture works, and names the invites by id.
    for message in ("created invite", "accepted invite", "revoked invite"):
        assert message in caplog.text
    sql = [record for record in caplog.records if record.name.startswith("sqlalchemy.")]
    assert any("project_invites" in record.getMessage() for record in sql)
    everything = caplog.text + "".join(record.getMessage() for record in caplog.records)
    for secret in (token, locked_token):
        assert secret not in everything
    # Addresses are row values, which SQL debug logging shows and nothing in the app turns on.
    ours = "".join(caplog.handler.format(record) for record in caplog.records if record not in sql)
    for address in ("kate@example.test", "user@example.test"):
        assert address not in ours
