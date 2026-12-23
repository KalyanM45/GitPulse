"""Public, read-only demo of one account's dashboard (DEMO_GITHUB_LOGIN).

Anyone, without signing in, can browse a real dashboard before requesting
access. It reuses the dashboard's own read endpoints, mounted a
second time under /demo (see main.py), with a guard that:
  - needs no sign-in,
  - allows GET only: no syncs, no changes,
  - scopes every query to the demo account (tenant.py), never the visitor's,
  - hides private repositories unless DEMO_HIDE_PRIVATE_REPOS is off.
"""

import re
import time
from dataclasses import replace

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool

from . import database
from .config import DEMO_GITHUB_LOGIN, DEMO_HIDE_PRIVATE_REPOS
from .github_account import tenant_for
from .tenant import Tenant, set_current

# The demo account barely changes; resolving it once a minute instead of on every
# request saves a few database round trips per page view.
_CACHE_SECONDS = 60
# None = not loaded yet. (Not a 0.0 timestamp: monotonic time starts near zero on
# a freshly booted machine, such as a new Lambda instance, which would make an
# empty cache look fresh for its first minute.)
_cache: tuple[float, Tenant | None, dict | None] | None = None


def _load() -> tuple[Tenant | None, dict | None]:
    if not DEMO_GITHUB_LOGIN:
        return None, None
    db = database.get_db()
    # The username picks the account once; from then on it is that account's id, so
    # the demo survives a rename and never passes to whoever takes the name next.
    # Setting another username picks again.
    wanted = DEMO_GITHUB_LOGIN.lower()
    pinned = db["meta"].find_one({"_id": "demo_account"}) or {}
    if pinned.get("setting") == wanted:
        user = db["users"].find_one({"github.id": pinned["github_id"]})
    else:
        user = db["users"].find_one(
            {"github.login": {"$regex": f"^{re.escape(DEMO_GITHUB_LOGIN)}$", "$options": "i"}})
        if user and user["github"].get("id"):
            db["meta"].update_one({"_id": "demo_account"}, {"$set": {
                "setting": wanted, "github_id": user["github"]["id"]}}, upsert=True)
    tenant = tenant_for(user) if user else None
    if tenant is None:
        return None, None

    hidden = 0
    if DEMO_HIDE_PRIVATE_REPOS:
        repos = db["repo_snapshots"].find({"owner_id": tenant.user_id}, {"name": 1, "is_private": 1})
        public, hidden = set(), 0
        for r in repos:
            if r.get("is_private"):
                hidden += 1
            else:
                public.add(r["name"])
        tenant = replace(tenant, public_repos=frozenset(public))

    gh = user.get("github") or {}
    info = {
        "available": True,
        "login": gh.get("login"),
        "name": gh.get("name") or gh.get("login"),
        "avatar_url": gh.get("avatar_url"),
        "private_repos_hidden": hidden,
    }
    return tenant, info


def _resolve() -> tuple[Tenant | None, dict | None]:
    global _cache
    if _cache is None or time.monotonic() - _cache[0] > _CACHE_SECONDS:
        tenant, info = _load()
        _cache = (time.monotonic(), tenant, info)
    return _cache[1], _cache[2]


def demo_info() -> dict:
    """For the demo banner. Never exposes anything beyond the public profile."""
    _, info = _resolve()
    return info or {"available": False}


async def require_demo_tenant(request: Request) -> Tenant:
    """Guard for /demo/api/*: public, read-only, scoped to the demo account."""
    if request.method != "GET":
        raise HTTPException(403, {"code": "demo_read_only", "message": "The demo is read-only."})
    tenant, _ = await run_in_threadpool(_resolve)
    if tenant is None:
        raise HTTPException(404, {"code": "demo_unavailable", "message": "The demo isn't available right now."})
    set_current(tenant)
    return tenant
