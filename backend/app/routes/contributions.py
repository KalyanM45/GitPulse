from fastapi import APIRouter, HTTPException, Query
from ..services import contributions_service

router = APIRouter(prefix="/api", tags=["contributions"])


@router.post("/contributions/sync")
def sync_contributions():
    try:
        return contributions_service.sync_contributions()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Declared before /contributions/{year}: FastAPI tries routes in order, and
# "repositories" would otherwise fail the int check there with a 422.
@router.get("/contributions/repositories")
def get_contributions_by_repository():
    return contributions_service.get_contributions_by_repository()


@router.get("/contributions/{year}")
def get_contributions_year(year: int):
    try:
        data = contributions_service.get_contributions_year(year)
        if not data:
            raise HTTPException(status_code=404, detail=f"No data for {year} — sync first")
        return data
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/contributions")
def get_contributions_summary(with_latest: bool = Query(False)):
    try:
        return contributions_service.get_contributions_summary(with_latest=with_latest)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
