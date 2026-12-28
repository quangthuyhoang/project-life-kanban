"""The ARCHITECTURE §7 role table, checked row by row."""

import pytest

from app.errors import ForbiddenError, NotFoundError
from app.models.enums import ColumnCategory, MemberRole
from app.permissions import Action, move_action, require

VIEWER, APPROVER = MemberRole.VIEWER, MemberRole.APPROVER
EDITOR, OWNER = MemberRole.EDITOR, MemberRole.OWNER

ALLOWED = {
    Action.VIEW: {VIEWER, APPROVER, EDITOR, OWNER},
    Action.COMMENT: {VIEWER, APPROVER, EDITOR, OWNER},
    Action.CREATE_CARD: {EDITOR, OWNER},
    Action.EDIT_CARD: {EDITOR, OWNER},
    Action.MOVE_CARD: {EDITOR, OWNER},
    Action.MOVE_OUT_OF_APPROVAL: {APPROVER, OWNER},
    Action.MANAGE_PROJECT: {OWNER},
    Action.MANAGE_COLUMNS: {OWNER},
    Action.MANAGE_MEMBERS: {OWNER},
}


@pytest.mark.parametrize("action", list(Action))
@pytest.mark.parametrize("role", list(MemberRole))
def test_role_table(role: MemberRole, action: Action) -> None:
    if role in ALLOWED[action]:
        assert require(role, action, resource="card") == role
    else:
        with pytest.raises(ForbiddenError):
            require(role, action, resource="card")


@pytest.mark.parametrize("action", list(Action))
def test_non_member_is_told_not_found(action: Action) -> None:
    with pytest.raises(NotFoundError, match="card not found"):
        require(None, action, resource="card")


@pytest.mark.parametrize(
    ("source", "target", "expected"),
    [
        (ColumnCategory.PENDING_APPROVAL, ColumnCategory.DONE, Action.MOVE_OUT_OF_APPROVAL),
        (ColumnCategory.PENDING_APPROVAL, ColumnCategory.TODO, Action.MOVE_OUT_OF_APPROVAL),
        (ColumnCategory.PENDING_APPROVAL, None, Action.MOVE_OUT_OF_APPROVAL),
        (ColumnCategory.PENDING_APPROVAL, ColumnCategory.PENDING_APPROVAL, Action.MOVE_CARD),
        (ColumnCategory.TODO, ColumnCategory.PENDING_APPROVAL, Action.MOVE_CARD),
        (ColumnCategory.TODO, ColumnCategory.DONE, Action.MOVE_CARD),
    ],
)
def test_move_action(
    source: ColumnCategory, target: ColumnCategory | None, expected: Action
) -> None:
    assert move_action(source, target) == expected
