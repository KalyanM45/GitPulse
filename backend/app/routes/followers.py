import logging

from fastapi import APIRouter, Depends, Query, HTTPException
from ..services import follower_service, following_service
from ..services import sync_runner
from ..services import profile_service, sync_state
from ..services.profile_views_service import read_again_today
from .. import access, database
from ..auth.deps import require_user
from ..billing import plans
from ..tenant import current

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["analytics"])


@router.get("/profile")
def get_profile(refresh: bool = Query(False)):
    """Served from MongoDB, not from GitHub — see profile_service.

    The Topbar renders on every page, so this endpoint is on the critical path of
    every single page load; it must not wait on a third-party API. `?refresh=1`
    forces a live fetch for the rare case where the profile has just changed.
    """
    # A live fetch costs a GitHub call: a few an hour, then the stored profile.
    if refresh and not access.allow(f"profile-refresh:{current().user_id}", 10, 3600):
        refresh = False
    try:
        return profile_service.get_profile(force=refresh)
    except Exception:
        log.exception("Couldn't load the profile")
        raise HTTPException(status_code=500, detail="Couldn't load your profile. Please try again.")


@router.get("/sync-status")
def sync_status():
    """Last time a sync completed, and the account's sync job (running, or how the
    last one ended), so every open tab can show a sync in progress, including a
    scheduled one. Polled by open tabs: keep it small."""
    t = current()
    # The public demo shows no job: its errors are nobody else's business.
    job = sync_runner.job_status(t.user_id) if t.public_repos is None else None
    return {**sync_state.status(), "job": job}


@router.post("/sync")
def trigger_sync(user: dict = Depends(require_user)):
    """Sync in this request. Local use and scripts; the app itself starts a
    background job (POST /api/github/sync), which also works on Lambda.

    The limit is the caller's plan: not the plan of whoever's GitHub token the
    account syncs with (people sharing a GitHub account don't share a plan)."""
    blocked = plans.sync_now_blocked(user)
    if blocked:
        raise HTTPException(429, blocked)
    if not plans.count_manual_sync(user):
        raise HTTPException(429, plans.sync_now_blocked(database.get_db()["users"].find_one({"_id": user["_id"]})
                                                        or user) or {"code": "sync_limit", "message": "No on-demand syncs left."})
    try:
        # `synced_at` lets the browser recognise this sync when it next polls
        # /api/sync-status and skip a redundant refresh.
        with read_again_today():
            return sync_runner.run_full_sync()
    except Exception as e:
        if sync_runner.is_unauthorized(e):
            # run_full_sync has flagged the connection; the app sends them to reconnect.
            raise HTTPException(409, {
                "code": "github_reconnect_required",
                "message": "GitHub no longer accepts GitPulse's access. Reconnect your GitHub account.",
            })
        log.exception("Manual sync failed")
        raise HTTPException(status_code=500, detail="Sync failed. Please try again.")


# ── Followers ──────────────────────────────────────────────────────────────

@router.get("/followers")
def list_followers(page: int = Query(1, ge=1), per_page: int = Query(30, ge=1, le=100), search: str = Query("")):
    return follower_service.get_current_followers(page=page, per_page=per_page, search=search)


@router.get("/followers/stats")
def stats():
    return follower_service.get_stats()


@router.get("/followers/unfollowed")
def unfollowed(page: int = Query(1, ge=1), per_page: int = Query(30, ge=1, le=100), search: str = Query("")):
    return follower_service.get_current_unfollowed(page=page, per_page=per_page, search=search)


@router.get("/followers/relationships/{kind}")
def relationships(kind: str, page: int = Query(1, ge=1), per_page: int = Query(30, ge=1, le=100),
                  search: str = Query("")):
    """not_following_back, fans or mutual."""
    if kind not in follower_service.RELATIONSHIPS:
        raise HTTPException(status_code=404, detail="Unknown relationship")
    return follower_service.get_relationship(kind, page=page, per_page=per_page, search=search)


@router.get("/followers/repeat")
def repeat(page: int = Query(1, ge=1), per_page: int = Query(30, ge=1, le=100), search: str = Query("")):
    """People who unfollowed and followed again, most back-and-forth first."""
    return follower_service.get_repeat(page=page, per_page=per_page, search=search)


@router.get("/followers/notable")
def notable(limit: int = Query(8, ge=1, le=50), by: str = Query("followers", pattern="^(followers|commits)$")):
    return follower_service.get_notable(limit, by)


@router.get("/followers/{login}/history")
def follower_history(login: str):
    return follower_service.get_follower_history(login)


# ── Following ──────────────────────────────────────────────────────────────

@router.get("/following")
def list_following(page: int = Query(1, ge=1), per_page: int = Query(30, ge=1, le=100), search: str = Query("")):
    return following_service.get_following(page=page, per_page=per_page, search=search)
