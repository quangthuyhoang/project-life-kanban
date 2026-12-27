"""Card write endpoints. Each handler owns the transaction and commits before responding."""

from typing import Any
from uuid import UUID

from fastapi import APIRouter, status

from app.models.enums import EventOrigin
from app.routers.common import ERROR_RESPONSES, Session, User
from app.schemas.cards import CardComplete, CardCreate, CardOut, CardUpdate
from app.services import cards

router = APIRouter(prefix="/api", tags=["cards"], responses=ERROR_RESPONSES)

# Routes that can answer 422 two ways: a domain error (invalid_assignee, invalid_column) or
# FastAPI's own list of request-shape errors. FastAPI declares only the latter by itself, and
# provides no model for it to reference, hence the raw schema.
DOMAIN_OR_VALIDATION_422: dict[int | str, dict[str, Any]] = {
    status.HTTP_422_UNPROCESSABLE_CONTENT: {
        "description": "Invalid reference, or a badly shaped request",
        "content": {
            "application/json": {
                "schema": {
                    "anyOf": [
                        {"$ref": f"#/components/schemas/{name}"}
                        for name in ("ErrorResponse", "HTTPValidationError")
                    ]
                }
            }
        },
    }
}

# The commit happens here, not in get_session: code after a dependency's `yield` runs after
# the response has been sent.


@router.post(
    "/projects/{project_id}/cards",
    response_model=CardOut,
    status_code=status.HTTP_201_CREATED,
    responses=DOMAIN_OR_VALIDATION_422,
)
async def create_card(project_id: UUID, body: CardCreate, user: User, session: Session) -> CardOut:
    """Create a card in a project."""
    async with session.begin():
        card = await cards.create_card(
            session, user_id=user.id, origin=EventOrigin.USER, project_id=project_id, data=body
        )
    return CardOut.model_validate(card)


@router.patch("/cards/{card_id}", response_model=CardOut, responses=DOMAIN_OR_VALIDATION_422)
async def update_card(card_id: UUID, body: CardUpdate, user: User, session: Session) -> CardOut:
    """Edit or move a card."""
    async with session.begin():
        card = await cards.update_card(
            session, user_id=user.id, origin=EventOrigin.USER, card_id=card_id, data=body
        )
    return CardOut.model_validate(card)


@router.post("/cards/{card_id}/complete", response_model=CardOut)
async def complete_card(card_id: UUID, body: CardComplete, user: User, session: Session) -> CardOut:
    """Move a card to the project's first done column."""
    async with session.begin():
        card = await cards.complete_card(
            session,
            user_id=user.id,
            origin=EventOrigin.USER,
            card_id=card_id,
            version=body.version,
        )
    return CardOut.model_validate(card)
