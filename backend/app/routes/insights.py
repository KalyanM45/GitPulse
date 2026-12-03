from fastapi import APIRouter, HTTPException, Query

from ..services import insights_service

router = APIRouter(prefix="/api", tags=["insights"])


@router.get("/insights")
def insights(days: int = Query(30)):
    """Trends for the dashboard over the last `days` days (7, 30 or 90; 0 = all recorded)."""
    if days not in insights_service.RANGES:
        raise HTTPException(422, f"days must be one of {insights_service.RANGES}")
    return insights_service.get_insights(days)
