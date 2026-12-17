from fastapi import APIRouter, Response

from ..services import rank_service

router = APIRouter(prefix="/api", tags=["ranks"])


@router.get("/ranks")
def ranks(response: Response):
    """Where the account stands on GitHub: places by followers (world, country,
    city), its top repositories' places by stars, and a year of daily history.
    Gathered by the sync once a day; read from storage here."""
    # No browser cache: the page refetches after each sync, and a cached
    # "nothing yet" from before the first sync would hide the new ranks.
    response.headers["Cache-Control"] = "no-store"
    return rank_service.get_ranks()
