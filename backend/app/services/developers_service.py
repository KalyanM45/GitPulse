"""The shared list of developers that ranks and leaderboards are read from.

One list for everyone, not one per account: every GitHub account with
MIN_FOLLOWERS+ followers, plus the owners of every repository with MIN_REPO_STARS+
stars. Each developer is stored once with their followers, how many they gained
since the refresh before, their most starred repository, and the country and state
their profile's location means (places.py). A leaderboard is the top of this list,
the same for everyone; a person's rank is how many developers in it are ahead of
them, plus one.

Refreshed once a week with its own GitHub key (_tenant), about 1,000 searches. A run
works until its time is up, or GitHub asks for a pause, and the next one carries on
from there (`refresh`). Figures change in place while it runs; nobody leaves the
list until the end. Total stars and commits aren't here on purpose: GitHub needs
about 0.4 s of work a person for them, hours for the whole list.

Collection `developers`: {_id: GitHub id, login, name, followers, base, gained,
top, top_repo, top_run, cc, state, run}; `base` is their followers at the refresh
before. Progress is in github_meta "developers".
"""

import contextvars
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Callable

import requests
from bson import ObjectId
from pymongo import UpdateOne

from .. import database
from ..config import RANKS_GITHUB_KEYS
from ..tenant import Tenant, use
from . import github_service as gh
from .places import place

log = logging.getLogger(__name__)

MIN_FOLLOWERS = 500
MIN_REPO_STARS = 1000
BOARD_SIZE = 100

EVERY = timedelta(days=7)
_LOCK = timedelta(minutes=16)  # just over Lambda's 15: a run that died frees it
_SEARCH_MAX = 1000             # a search serves at most this many results
_BAND = 900
_PARALLEL = 2                  # searches at once: at 4, GitHub asks for pauses
_COOL_OFF = 300                # seconds to stay away when GitHub says "too much", at least
_LOG_SIZE = 40
_LONGEST_WAIT = 600  # seconds a run sits out a pause; longer ones are left for the next start
_ASK_AGAIN = timedelta(days=1)  # between a finished update and one an admin asks for
_AFTER_ERROR = timedelta(minutes=30)  # any other failure: not again on the next 5-minute tick
_STEPS = ("followers", "owners")

# What can be ranked: followers, stars of the most starred repository, followers gained.
METRICS = ("followers", "top", "gained")


def _col():
    return database.get_db()["developers"]


def _meta():
    return database.get_db()["github_meta"]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _utc(dt):
    return dt.replace(tzinfo=timezone.utc) if isinstance(dt, datetime) and dt.tzinfo is None else dt


def state() -> dict:
    return _meta().find_one({"_id": "developers"}) or {}


# ── Reading ─────────────────────────────────────────────────────────────────

def ready(s: dict | None = None) -> list[str]:
    """The rankings the list can answer: none before it was finished once, and
    growth from the second time on."""
    s = state() if s is None else s
    if not s.get("finished_at"):
        return []
    return [m for m in METRICS if m != "gained" or s.get("growth_days")]


def one(github_id: int | None) -> dict:
    return (_col().find_one({"_id": github_id}) if github_id else None) or {}


def _scope(metric: str, cc: str | None, st: str | None) -> dict:
    flt: dict = {metric: {"$gt": 0}}
    if cc:
        flt["cc"] = cc
    if st:
        flt["state"] = st
    return flt


def ahead(metric: str, value: int, me: int | None, cc: str | None = None, st: str | None = None) -> int:
    """How many developers in the list have more than `value`, `me` left out."""
    flt = _scope(metric, cc, st)
    flt[metric] = {"$gt": value}
    if me:
        flt["_id"] = {"$ne": me}
    return _col().count_documents(flt)


def total(metric: str, cc: str | None = None, st: str | None = None) -> int:
    return _col().count_documents(_scope(metric, cc, st))


_boards: dict[tuple, tuple[float, list[dict]]] = {}
_BOARD_TTL = 600


def board(metric: str, cc: str | None = None, st: str | None = None) -> list[dict]:
    """The top BOARD_SIZE developers: the same for everyone, so kept in memory a
    few minutes. Equal figures share a place."""
    key = (database.get_db().name, metric, cc, st)
    hit = _boards.get(key)
    if hit and time.monotonic() - hit[0] < _BOARD_TTL:
        return hit[1]
    rows: list[dict] = []
    found = _col().find(_scope(metric, cc, st), {"login": 1, "name": 1, "top_repo": 1, metric: 1}).sort(
        [(metric, -1), ("_id", 1)]).limit(BOARD_SIZE)
    for i, d in enumerate(found):
        value = d[metric]
        rows.append({
            "rank": rows[-1]["rank"] if rows and rows[-1]["value"] == value else i + 1,
            "login": d["login"], "name": d.get("name"), "value": value,
            **({"repo": d.get("top_repo")} if metric == "top" else {}),
            "avatar_url": f"https://avatars.githubusercontent.com/u/{d['_id']}?v=4",
        })
    if len(_boards) > 500:
        _boards.clear()
    _boards[key] = (time.monotonic(), rows)
    return rows


def progress(now: datetime | None = None) -> dict:
    """Where the weekly refresh is, for the admin console's Live page."""
    now, s = now or _now(), state()
    step, lock, pause = s.get("step"), _utc(s.get("lock_until")), _utc(s.get("paused_until"))
    status = ("idle" if not step else "paused" if pause and pause > now
              else "running" if lock and lock > now else "waiting")
    # The owners step reads about three times as much as the followers one.
    read = (s.get("read") or 0) + (s.get("reading") or 0)
    within = min(read / s["expected"], 1) if s.get("expected") else 0
    share = {"followers": 0.25 * within, "owners": 0.25 + 0.75 * within}.get(step, 1 if s.get("finished_at") else 0)
    done = _utc(s.get("finished_at"))

    def iso(dt):
        return dt.isoformat() if dt else None

    return {
        "status": status, "step": step, "progress": min(share, 0.99) if step else share,
        "read": min(read, s.get("expected") or 0), "expected": s.get("expected"), "count": s.get("count"), "key": s.get("key"),
        "started_at": iso(_utc(s.get("started_at"))), "finished_at": iso(done),
        "next_at": iso(done + EVERY if done and not step else None),
        "ask_from": iso(_ask_from(s)),
        "paused_until": iso(pause) if status == "paused" else None,
        "log": [{"at": iso(_utc(r["at"])), "text": r["text"]} for r in s.get("log") or []],
    }


# ── GitHub ──────────────────────────────────────────────────────────────────

_USER = "databaseId login name location followers { totalCount }"
_FIND_USERS = f"""query($q: String!, $after: String) {{ search(query: $q, type: USER, first: 100, after: $after) {{
  userCount pageInfo {{ hasNextPage endCursor }} nodes {{ ... on User {{ {_USER} }} }} }} }}"""
_FIND_OWNERS = f"""query($q: String!, $after: String) {{ search(query: $q, type: REPOSITORY, first: 100, after: $after) {{
  repositoryCount pageInfo {{ hasNextPage endCursor }}
  nodes {{ ... on Repository {{ name stargazerCount owner {{ __typename ... on User {{ {_USER} }} }} }} }} }} }}"""


def _ask(query: str, variables: dict | None = None) -> dict:
    """One GraphQL query, tried again when GitHub times out (it does, under load)."""
    for attempt in range(4):
        try:
            data = gh._graphql(query, variables, timeout=60)
            if data:
                return data
        except (requests.Timeout, requests.ConnectionError, ValueError):
            if attempt == 3:
                raise
        except requests.HTTPError as e:
            if attempt == 3 or e.response is None or e.response.status_code < 500:
                raise
        time.sleep(2 * (attempt + 1))
    raise ValueError("GitHub sent no data.")


def _parallel(fn: Callable, items: list) -> list:
    """fn over searches, _PARALLEL at once, each with this run's GitHub token."""
    with ThreadPoolExecutor(_PARALLEL, thread_name_prefix="developers") as pool:
        futures = [pool.submit(contextvars.copy_context().run, fn, x) for x in items]
        return [f.result() for f in futures]


def _count(count: str, q: str) -> int:
    """How many results a search has, without fetching any: 10 times as quick."""
    kind = "USER" if count == "userCount" else "REPOSITORY"
    return _ask(f"query($q: String!) {{ search(query: $q, type: {kind}, first: 1) {{ {count} }} }}",
                {"q": q})["search"][count]


def _bands(count: str, field: str, low: int, hi: int | None) -> list[tuple[int, int | None]]:
    """Split field:low..hi into ranges a search can serve whole, highest first."""
    todo, out = [(low, hi)], []
    while todo:
        counts = _parallel(lambda b: _count(count, _range(field, *b)), todo)
        nxt = []
        for (lo, top), n in zip(todo, counts):
            if n > _BAND and lo != top:
                mid = int(lo * 1.6) if top is None else (lo + top) // 2
                nxt += [(lo, mid), (mid + 1, top)]
            elif n:
                if n > _SEARCH_MAX:
                    log.warning("Developers: %s has %d results, more than a search serves.", _range(field, lo, top), n)
                out.append((lo, top))
        todo = nxt
    return sorted(out, reverse=True)


def _range(field: str, lo: int, hi: int | None) -> str:
    base = "type:user " if field == "followers" else ""
    return f"{base}{field}:>={lo}" if hi is None else f"{base}{field}:{lo}..{hi}"


def _pages(query: str, q: str) -> list[dict]:
    """Everything a search finds. Each page moves the progress on (`reading`), so it
    is seen moving between saves."""
    nodes, after = [], None
    while True:
        s = _ask(query, {"q": q, "after": after})["search"]
        nodes += [n for n in s["nodes"] if n]
        _meta().update_one({"_id": "developers"}, {"$inc": {"reading": len(s["nodes"])}})
        if not s["pageInfo"]["hasNextPage"]:
            return nodes
        after = s["pageInfo"]["endCursor"]


def _store(users: list[dict], run: int) -> None:
    """Store people a search found. The same person can come up many times in a run
    (each popular repository of theirs): `base` stays what it was before the run, and
    through a run that started early."""
    found = {u["databaseId"]: u for u in users if u.get("databaseId")}
    if not found:
        return
    old = {d["_id"]: d for d in _col().find({"_id": {"$in": list(found)}}, {"followers": 1, "base": 1, "run": 1})}
    early = bool(state().get("early"))
    ops = []
    for gid, u in found.items():
        p, was, now = place(u.get("location")), old.get(gid), u["followers"]["totalCount"]
        base = None if was is None else was.get("base") if early or was.get("run") == run else was.get("followers")
        ops.append(UpdateOne({"_id": gid}, {"$set": {
            "login": u["login"], "name": u.get("name") or None, "followers": now, "base": base,
            "gained": None if base is None else now - base, "cc": p.country, "state": p.state, "run": run}}, upsert=True))
    _col().bulk_write(ops, ordered=False)


def _store_owners(nodes: list[dict], run: int) -> None:
    """Store repositories' owners. Searches go from the most starred down, so the
    first repository of someone's to come up in a run is their most starred."""
    best: dict[int, dict] = {}
    for n in nodes:
        owner = n.get("owner") or {}
        if owner.get("__typename") == "User" and owner.get("databaseId"):
            if n["stargazerCount"] > best.get(owner["databaseId"], {}).get("stargazerCount", -1):
                best[owner["databaseId"]] = n
    if not best:
        return
    _store([n["owner"] for n in best.values()], run)
    _col().bulk_write([UpdateOne({"_id": gid, "top_run": {"$ne": run}}, {"$set": {
        "top": n["stargazerCount"], "top_repo": n["name"], "top_run": run}}) for gid, n in best.items()], ordered=False)


# ── Refreshing ──────────────────────────────────────────────────────────────

def due(now: datetime | None = None) -> bool:
    now, s = now or _now(), state()
    if s.get("lock_until") and _utc(s["lock_until"]) > now:
        return False
    if s.get("step"):  # started and not finished: carry on
        return True
    return bool(s.get("asked")) or not s.get("finished_at") or now - _utc(s["finished_at"]) >= EVERY


def _claim(now: datetime) -> dict | None:
    if not due(now):
        return None
    s = state()
    # Asked for before its week is up: growth keeps counting from where it did.
    early = bool(s.get("asked") and s.get("finished_at") and now - _utc(s["finished_at"]) < EVERY)
    fresh = {} if s.get("step") else {
        "asked": False, "early": early,
        "run": int(now.timestamp()), "step": _STEPS[0], "cursor": None, "started_at": now, "log": [],
        "before": s.get("before") if early else s.get("started_at") if s.get("finished_at") else None}
    _meta().update_one({"_id": "developers"}, {"$setOnInsert": {"lock_until": None}}, upsert=True)
    got = _meta().update_one({"_id": "developers", "lock_until": s.get("lock_until")},
                             {"$set": {**fresh, "lock_until": now + _LOCK, "paused_until": None}})
    return state() if got.modified_count else None


def _save(**fields) -> None:
    _meta().update_one({"_id": "developers"}, {"$set": {**fields, "lock_until": _now() + _LOCK}})


def _say(text: str) -> None:
    """A line in the refresh's log (the last _LOG_SIZE are kept)."""
    _meta().update_one({"_id": "developers"}, {"$push": {"log": {
        "$each": [{"at": _now(), "text": text}], "$slice": -_LOG_SIZE}}})


def refresh(seconds_left: Callable[[], float] = lambda: 1e9) -> dict:
    """Work on the list until it's done or time is nearly up; the next call goes
    on from there. Needs a tenant in scope, for its GitHub token."""
    s = _claim(_now())
    if s is None:
        return {"developers": "not due"}
    run, step, cursor = s["run"], s["step"], s.get("cursor")
    until = None
    try:
        while step:
            cursor = _STEP[step](run, cursor, seconds_left)
            if cursor is not None:
                _save(step=step, cursor=cursor)
                _say("Out of time for this run; starting the next one.")
                return {"developers": "paused", "step": step}
            i = _STEPS.index(step) + 1
            step = _STEPS[i] if i < len(_STEPS) else None
            if step:
                _save(step=step, cursor=None)
        gone = _col().delete_many({"run": {"$ne": run}}).deleted_count
        _col().update_many({"top": {"$exists": True}, "top_run": {"$ne": run}},
                           {"$unset": {"top": "", "top_repo": "", "top_run": ""}})
        # Followers gained span the time between the two refreshes' starts.
        before = _utc(s.get("before"))
        days = max(1, round((_utc(s["started_at"]) - before) / timedelta(days=1))) if before else None
        count = _col().count_documents({})
        _save(step=None, cursor=None, finished_at=_now(), count=count, growth_days=days)
        _say(f"Finished: {count:,} developers in the list.")
        _boards.clear()
        log.info("Developers: %d in the list, %d left it.", count, gone)
        return {"developers": "done", "count": count, "gone": gone}
    except Exception as e:
        status = getattr(getattr(e, "response", None), "status_code", None)
        if status not in (403, 429):
            until = _now() + _AFTER_ERROR
            _say("Something went wrong (see the server logs); trying again in 30 minutes.")
            raise
        # GitHub limits heavy queries on top of its hourly quota. Keep what's done
        # and stay away as long as it asks; the schedule carries on after that.
        asked = e.response.headers.get("Retry-After") or ""
        wait = max(int(asked) if asked.isdigit() else 0, _COOL_OFF)
        until = _now() + timedelta(seconds=wait)
        log.warning("Developers: GitHub asked for a pause during %s; carrying on in %ds.", step, wait)
        _say(f"GitHub asked for a pause; carrying on in {round(wait / 60)} minutes.")
        return {"developers": "paused", "step": step, "wait": wait}
    finally:
        _meta().update_one({"_id": "developers"}, {"$set": {"lock_until": until, "paused_until": until}})


def _short(seconds_left) -> bool:
    return seconds_left() < 120


def _gather(query: str, count: str, field: str, low: int, store: Callable, things: str) -> Callable:
    """A step that searches field:low.. from the top down; its cursor is how far
    down it got."""
    def step(run: int, cursor, seconds_left):
        if cursor is None or not state().get("expected"):  # how much there is to read, for the progress
            expected = _count(count, _range(field, low, cursor))
            _save(read=0, expected=expected)
            _say(f"Reading {expected:,} {things}.")
        _save(reading=0)
        read, expected = (state().get(k) or 0 for k in ("read", "expected"))
        _say("Splitting it into small searches.")
        bands = _bands(count, field, low, cursor)
        for i in range(0, len(bands), _PARALLEL):
            some = bands[i:i + _PARALLEL]
            for nodes in _parallel(lambda b: _pages(query, _range(field, *b)), some):
                store(nodes, run)
                read += len(nodes)
            left = some[-1][0] - 1
            _save(cursor=left, read=read, reading=0)
            _say(f"{min(read, expected):,} of {expected:,} {things} read, down to {left + 1:,} {field}.")
            if _short(seconds_left) and left >= low:
                return left
        return None
    return step


_STEP = {
    "followers": _gather(_FIND_USERS, "userCount", "followers", MIN_FOLLOWERS, _store, "developers"),
    "owners": _gather(_FIND_OWNERS, "repositoryCount", "stars", MIN_REPO_STARS, _store_owners,
                      "repositories"),
}


def dispatch() -> str:
    """From the 5-minute schedule: start or carry on the weekly refresh."""
    from . import sync_runner

    if not due():
        return "not due"
    return sync_runner.start_developers()


def _ask_from(s: dict) -> datetime | None:
    """When an admin may ask for an update; None = any time (one that is only
    waiting for its next run can always be hurried along)."""
    return None if s.get("step") or not s.get("finished_at") else _utc(s["finished_at"]) + _ASK_AGAIN


def ask() -> str:
    """An admin wants an update now. "started", or why not: "running", "paused"
    (GitHub asked us to wait), "too_soon" or "no worker"."""
    from . import sync_runner

    now, s = _now(), state()
    if s.get("lock_until") and _utc(s["lock_until"]) > now:
        return "paused" if s.get("paused_until") else "running"
    allowed = _ask_from(s)
    if allowed and allowed > now:
        return "too_soon"
    if allowed:
        _meta().update_one({"_id": "developers"}, {"$set": {"asked": True}})
    return sync_runner.start_developers()


def _tenant():
    """Whose GitHub token the refresh uses: the first of RANKS_GITHUB_KEYS that GitHub
    accepts, or an admin's when none are set. A key that is only asked to slow down
    is still accepted: the refresh waits then, it doesn't move to the next."""
    from ..tracked import admin_tenants

    if not RANKS_GITHUB_KEYS:
        _meta().update_one({"_id": "developers"}, {"$set": {"key": "admin"}}, upsert=True)
        return next(admin_tenants(), None)
    for i, key in enumerate(RANKS_GITHUB_KEYS):
        if not gh.token_rejected(key):
            _meta().update_one({"_id": "developers"}, {"$set": {"key": "backup" if i else "main"}}, upsert=True)
            if i:
                log.warning("Developers: GitHub refused the main key; using the backup.")
            return Tenant(ObjectId(), 0, "", key)
    return None


def run(seconds_left: Callable[[], float] = lambda: 1e9) -> dict:
    """Refresh the list to the end, on the token _tenant picks. A pause GitHub asked
    for is waited out, and when time is up the next run is started from here, so it
    finishes without the schedule too."""
    from . import sync_runner

    tenant = _tenant()
    if tenant is None:
        log.error("Developers: no working GitHub key for the shared list.")
        return {"developers": "no token"}
    with use(tenant):
        while True:
            until = _utc(state().get("paused_until"))
            wait = (until - _now()).total_seconds() + 1 if until else 0
            if wait > _LONGEST_WAIT:
                return {"developers": "paused", "wait": wait}
            if wait > 0:
                if seconds_left() < wait + 180:
                    sync_runner.start_developers()
                    return {"developers": "paused", "wait": wait}
                time.sleep(wait)
            result = refresh(seconds_left)
            if result["developers"] != "paused":
                return result
            if "wait" not in result:  # out of time
                sync_runner.start_developers()
                return result


if __name__ == "__main__":  # python -m app.services.developers_service, from backend/
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    database.get_db()
    from ..indexes import ensure_indexes

    ensure_indexes()
    print(run())
