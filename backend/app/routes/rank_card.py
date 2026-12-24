"""GET /api/rank-card/{login}: a GitHub account's rank card, for anyone (/rank)."""

from fastapi import APIRouter, HTTPException, Request, Response

from ..auth import sessions
from ..services import rank_card_service as cards

router = APIRouter(prefix="/api", tags=["rank card"])


@router.get("/rank-card/{login}")
def rank_card(login: str, request: Request, response: Response):
    try:
        card = cards.get(login, sessions.client_ip(request))
    except cards.NotFound:
        raise HTTPException(404, {"code": "no_such_user", "message": "No person on GitHub has this username."})
    except cards.Busy as e:
        code, message = (("too_many", "That's a lot of usernames. Try again in a minute.") if e.mine
                         else ("busy", "Many people are checking their rank right now."))
        raise HTTPException(429, {"code": code, "message": message, "wait": e.wait}, headers={"Retry-After": str(e.wait)})
    response.headers["Cache-Control"] = "public, max-age=300"
    return card
