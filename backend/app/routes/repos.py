import logging

from fastapi import APIRouter, Query, HTTPException
from ..services import insights_service, repo_analytics_service, repo_health_service, repo_service, stargazer_service

router = APIRouter(prefix="/api", tags=["repos"])
log = logging.getLogger(__name__)

# No per-part sync here: syncing is POST /api/github/sync (or /api/sync), where
# the plan's limits apply.


@router.get("/repos/overview")
def repos_overview():
    try:
        return repo_service.get_overview()
    except Exception:
        log.exception("Repository request failed")
        raise HTTPException(status_code=500, detail="Something went wrong. Please try again.")


@router.get("/repos/attention")
def repos_attention():
    """Issues and pull requests waiting for the owner, with open-work totals."""
    return repo_health_service.get_attention()


@router.get("/repos/unstarred")
def unstarred(
    page: int = Query(1, ge=1),
    per_page: int = Query(10, ge=1, le=100),
    repo: str | None = Query(None),
):
    """People who took their star back, across all repositories or for one."""
    return stargazer_service.get_unstarred(page, per_page, repo)


@router.get("/repos")
def list_repos(
    page: int = Query(1, ge=1),
    per_page: int = Query(30, ge=1, le=100),
    search: str = Query(""),
    sort: str = Query("pushed_at"),
    order: str = Query("desc", pattern="^(asc|desc)$"),
    visibility: str = Query("all", pattern="^(all|public|private)$"),
):
    return repo_service.get_repos(
        page=page,
        per_page=per_page,
        search=search,
        sort=sort,
        order=order,
        visibility=visibility,
    )


@router.get("/repos/{name}/traffic")
def repo_traffic(name: str):
    """Day-wise traffic history — everything we have accumulated, not just 14 days."""
    return repo_service.get_traffic_series(name)


@router.get("/repos/{name}/analytics")
def repo_analytics(name: str, days: int = Query(0)):
    """The repository page: traffic, stars and activity over a range (7/30/90 days,
    or 0 for everything recorded)."""
    if days not in insights_service.RANGES:
        raise HTTPException(status_code=422, detail=f"days must be one of {insights_service.RANGES}")
    out = repo_analytics_service.get_repo_analytics(name, days)
    if out is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    return out


@router.get("/repos/{name}/stargazers")
def stargazers(name: str):
    """Who stars a repository: the newest, and how they relate to the account."""
    if not repo_service.get_repo(name):
        raise HTTPException(status_code=404, detail="Repository not found")
    return stargazer_service.get_stargazers(name)


@router.get("/repos/{name}/star-history")
def star_history(name: str):
    return repo_service.get_star_history(name)


@router.get("/repos/{name}")
def get_repo(name: str):
    repo = repo_service.get_repo(name)
    if not repo:
        raise HTTPException(status_code=404, detail="Repository not found")
    return repo
