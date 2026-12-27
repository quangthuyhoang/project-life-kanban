"""GET /api/me: the signed-in user's profile."""

from fastapi import APIRouter, HTTPException, status

from app.routers.common import Session, User
from app.schemas.me import MeOut
from app.services.profiles import get_profile

router = APIRouter(prefix="/api", tags=["me"])


@router.get(
    "/me",
    response_model=MeOut,
    responses={
        status.HTTP_401_UNAUTHORIZED: {"description": "Missing or invalid access token"},
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "Token signing keys unreachable; retry, do not sign out"
        },
        status.HTTP_404_NOT_FOUND: {"description": "Authenticated user has no profile"},
    },
)
async def read_me(user: User, session: Session) -> MeOut:
    """Return the caller's profile plus the email from their token."""
    profile = await get_profile(session, user.id)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="profile not found")
    return MeOut(
        id=profile.id,
        email=user.email,
        display_name=profile.display_name,
        avatar_url=profile.avatar_url,
        timezone=profile.timezone,
    )
