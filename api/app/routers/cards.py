"""Card write endpoints. Each handler owns the transaction and commits before responding."""

from uuid import UUID

from fastapi import APIRouter, status

from app.models.enums import EventOrigin
from app.routers.common import ERROR_RESPONSES, Session, User
from app.schemas.cards import CardComplete, CardCreate, CardOut, CardUpdate
from app.services import cards

router = APIRouter(prefix="/api", tags=["cards"], responses=ERROR_RESPONSES)

# The commit happens here, not in get_session: code after a dependency's `yield` runs after
# the response has been sent.


@router.post(
    "/projects/{project_id}/cards",
    response_model=CardOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_card(project_id: UUID, body: CardCreate, user: User, session: Session) -> CardOut:
    """Create a card in a project."""
    async with session.begin():
        card = await cards.create_card(
            session, user_id=user.id, origin=EventOrigin.USER, project_id=project_id, data=body
        )
    return CardOut.model_validate(card)


@router.patch("/cards/{card_id}", response_model=CardOut)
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
