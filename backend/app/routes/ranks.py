from fastapi import APIRouter, Response

from ..services import rank_service

router = APIRouter(prefix="/api", tags=["ranks"])


@router.get("/ranks")
def ranks(response: Response):
    """Where the account stands on GitHub: places by followers (world, country,
    city), its top repositories' places by stars, and a year of daily history.
    Gathered by the sync once a day; read from storage here."""
    response.headers["Cache-Control"] = "private, max-age=300"
    return rank_service.get_ranks()
