from fastapi import APIRouter, HTTPException, Query, Response

from ..services import pulse_extras_service, pulse_service, sync_runner
from ..tenant import current

router = APIRouter(prefix="/api", tags=["pulse"])


def _year(year: int | None) -> int:
    years = pulse_service.available_years()
    year = year or years[0]
    if year not in years:
        raise HTTPException(404, "No data for that year.")
    return year


@router.get("/pulse")
def pulse(response: Response, year: int | None = Query(None)):
    """Year in Pulse: the year's recap, built from stored data (no GitHub calls)."""
    year = _year(year)
    # Changes only when a sync or Generate stores new data: a short private cache is safe.
    response.headers["Cache-Control"] = "private, max-age=300"
    return pulse_service.get_pulse(year)


def _status(year: int) -> dict:
    return {**pulse_extras_service.generate_status(year), "years": pulse_service.available_years()}


@router.get("/pulse/generate")
def generate_status(year: int | None = Query(None)):
    """How the year's Generate job stands (idle, running, done or failed), and
    the years there are. All the page loads before Generate is pressed."""
    return _status(_year(year))


@router.post("/pulse/generate")
def generate(year: int | None = Query(None)):
    """Generate: gather the figures only GitHub search can give (ranks, commit
    hours, busiest repository) in the background. Nothing to gather (done in the
    last day) or a job already running: the status, unchanged. The page polls
    GET /pulse/generate, then reads the recap."""
    year = _year(year)
    if pulse_extras_service.claim(year):
        try:
            sync_runner.start_pulse(current(), year)
        except Exception:
            pulse_extras_service.get_db()["pulse_jobs"].update_one(
                {"year": year}, {"$set": {"status": "failed", "error": "Couldn't start. Please try again."}})
    return _status(year)
