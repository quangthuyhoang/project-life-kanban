"""The caller's Today list. Each handler owns the transaction and commits before responding."""

from uuid import UUID

from fastapi import APIRouter, status

from app.models.card import Card
from app.models.enums import EventOrigin
from app.models.today_item import TodayItem
from app.routers.common import ERROR_RESPONSES, Session, User
from app.schemas.cards import CardOut
from app.schemas.today import Day, TodayCardOut, TodayDone, TodayItemOut, TodayPin, TodayTomorrow
from app.services import today

router = APIRouter(prefix="/api/today/items", tags=["today"], responses=ERROR_RESPONSES)


def _with_card(item: TodayItem, card: Card) -> TodayCardOut:
    return TodayCardOut(item=TodayItemOut.model_validate(item), card=CardOut.model_validate(card))


@router.post("", response_model=TodayItemOut)
async def pin_card(body: TodayPin, user: User, session: Session) -> TodayItemOut:
    """Pin a card to a day, or re-rank it."""
    async with session.begin():
        item = await today.pin_card(
            session, user_id=user.id, card_id=body.card_id, day=body.day, rank=body.rank
        )
    return TodayItemOut.model_validate(item)


@router.delete("/{day}/{card_id}", status_code=status.HTTP_204_NO_CONTENT)
async def unpin_card(day: Day, card_id: UUID, user: User, session: Session) -> None:
    """Take a card off a day."""
    async with session.begin():
        await today.unpin_card(session, user_id=user.id, card_id=card_id, day=day)


@router.post("/{day}/{card_id}/done", response_model=TodayCardOut)
async def finish_card(
    day: Day, card_id: UUID, body: TodayDone, user: User, session: Session
) -> TodayCardOut:
    """Complete the card and check it off."""
    async with session.begin():
        item, card = await today.finish_card(
            session,
            user_id=user.id,
            origin=EventOrigin.USER,
            card_id=card_id,
            day=day,
            version=body.version,
            rank=body.rank,
        )
    return _with_card(item, card)


@router.post("/{day}/{card_id}/tomorrow", response_model=TodayCardOut)
async def move_to_tomorrow(
    day: Day, card_id: UUID, body: TodayTomorrow, user: User, session: Session
) -> TodayCardOut:
    """Move the card to the next day; the returned pin is the next day's."""
    async with session.begin():
        item, card = await today.move_to_tomorrow(
            session,
            user_id=user.id,
            origin=EventOrigin.USER,
            card_id=card_id,
            day=day,
            version=body.version,
        )
    return _with_card(item, card)
