from fastapi import APIRouter, HTTPException, Query, Response

from ..services import pulse_service

router = APIRouter(prefix="/api", tags=["pulse"])


@router.get("/pulse")
def pulse(response: Response, year: int | None = Query(None)):
    """Year in Pulse: the year's recap, built from stored data (no GitHub calls)."""
    years = pulse_service.available_years()
    year = year or years[0]
    if year not in years:
        raise HTTPException(404, "No data for that year.")
    # Changes only when a sync stores new data: a short private cache is safe.
    response.headers["Cache-Control"] = "private, max-age=300"
    return pulse_service.get_pulse(year)
