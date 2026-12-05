import logging

from fastapi import APIRouter, HTTPException, Query
from ..services import contributions_service

router = APIRouter(prefix="/api", tags=["contributions"])
log = logging.getLogger(__name__)


@router.get("/contributions/{year}")
def get_contributions_year(year: int):
    try:
        data = contributions_service.get_contributions_year(year)
        if not data:
            raise HTTPException(status_code=404, detail=f"No data for {year} — sync first")
        return data
    except HTTPException:
        raise
    except Exception:
        log.exception("Contributions request failed")
        raise HTTPException(status_code=500, detail="Something went wrong. Please try again.")


@router.get("/contributions")
def get_contributions_summary(with_latest: bool = Query(False)):
    try:
        return contributions_service.get_contributions_summary(with_latest=with_latest)
    except Exception:
        log.exception("Contributions request failed")
        raise HTTPException(status_code=500, detail="Something went wrong. Please try again.")
