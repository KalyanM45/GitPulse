"""The shared list of developers that ranks and leaderboards are read from.

One list for everyone, not one per account: every GitHub account with
MIN_FOLLOWERS+ followers, with how many they gained lately and the country and state
their profile's location means (places.py). A leaderboard is the top of this list,
the same for everyone; a person's rank is how many developers in it are ahead of
them, plus one.

Refreshed once a day with its own GitHub key (_tenant): about 250 requests. A run
works until its time is up, or GitHub asks for a pause, and the next one carries on
from there (`refresh`). Figures change in place while it runs; nobody leaves the
list until the end. Stars and commits aren't here on purpose: gathering them for
everyone takes many times as long. A repository's own rank needs no list (rank_service).

Collection `developers`: {_id: GitHub id, login, name, followers, base, mark,
gained, cc, state, run}. Growth covers the last GROWTH to twice GROWTH: every GROWTH
the followers noted then (`mark`) become the ones it's counted from (`base`), and
today's are noted. Progress is in github_meta "developers".

A country or state with fewer than BOARD_SIZE people in the list has its leaderboard
filled up from GitHub's location search, by the first sync of someone there after
each refresh (`fill`): collection `developer_places`, {_id: "IN|02", at, rows,
down_to}; nobody with more than `down_to` followers is missing. They count only for
that place's followers board and ranks.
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
from .places import place, search_names

log = logging.getLogger(__name__)

MIN_FOLLOWERS = 500
BOARD_SIZE = 100

EVERY = timedelta(days=1)
GROWTH = timedelta(days=7)
_LOCK = timedelta(minutes=16)  # just over Lambda's 15: a run that died frees it
_SEARCH_MAX = 1000             # a search serves at most this many results
_BAND = 900
_PARALLEL = 2                  # searches at once: at 4, GitHub asks for pauses
_COOL_OFF = 300                # seconds to stay away when GitHub says "too much", at least
_LOG_SIZE = 40
_LONGEST_WAIT = 600  # seconds a run sits out a pause; longer ones are left for the next start
_NAMES = 6  # locations in one search
_ASK_AGAIN = timedelta(hours=1)  # between a finished update and one an admin asks for
_AFTER_ERROR = timedelta(minutes=30)  # any other failure: not again on the next 5-minute tick

# What can be ranked: followers, and followers gained.
METRICS = ("followers", "gained")


def _col():
    return database.get_db()["developers"]


def _places():
    return database.get_db()["developer_places"]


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
    growth once it goes back GROWTH."""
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
    found = _col().find(_scope(metric, cc, st), {"login": 1, "name": 1, metric: 1}).sort(
        [(metric, -1), ("_id", 1)]).limit(BOARD_SIZE)
    found = list(found)
    if metric == "followers" and cc and len(found) < BOARD_SIZE:
        listed = {d["_id"] for d in found}
        found = (found + [d for d in _filled(cc, st).get("rows") or [] if d["_id"] not in listed])[:BOARD_SIZE]
    for i, d in enumerate(found):
        value = d[metric]
        rows.append({
            "rank": rows[-1]["rank"] if rows and rows[-1]["value"] == value else i + 1,
            "login": d["login"], "name": d.get("name"), "value": value,
            "avatar_url": f"https://avatars.githubusercontent.com/u/{d['_id']}?v=4",
        })
    if len(rows) < BOARD_SIZE:  # quick to read, and may be filled any moment
        return rows
    if len(_boards) > 500:
        _boards.clear()
    _boards[key] = (time.monotonic(), rows)
    return rows


def progress(now: datetime | None = None) -> dict:
    """Where the daily refresh is, for the admin console's Live page."""
    now, s = now or _now(), state()
    busy, lock, pause = bool(s.get("busy")), _utc(s.get("lock_until")), _utc(s.get("paused_until"))
    status = ("idle" if not busy else "paused" if pause and pause > now
              else "running" if lock and lock > now else "waiting")
    read = (s.get("read") or 0) + (s.get("reading") or 0)
    within = min(read / s["expected"], 1) if s.get("expected") else 0
    done = _utc(s.get("finished_at"))

    def iso(dt):
        return dt.isoformat() if dt else None

    return {
        "status": status, "progress": min(within, 0.99) if busy else 1 if s.get("finished_at") else 0,
        "read": min(read, s.get("expected") or 0), "expected": s.get("expected"), "count": s.get("count"), "key": s.get("key"),
        "started_at": iso(_utc(s.get("started_at"))), "finished_at": iso(done),
        "next_at": iso(done + EVERY if done and not busy else None),
        "ask_from": iso(_ask_from(s)),
        "paused_until": iso(pause) if status == "paused" else None,
        "log": [{"at": iso(_utc(r["at"])), "text": r["text"]} for r in s.get("log") or []],
    }


# ── GitHub ──────────────────────────────────────────────────────────────────

_USER = "databaseId login name location followers { totalCount }"
_FIND_USERS = f"""query($q: String!, $after: String) {{ search(query: $q, type: USER, first: 100, after: $after) {{
  userCount pageInfo {{ hasNextPage endCursor }} nodes {{ ... on User {{ {_USER} }} }} }} }}"""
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


def _between(lo: int, hi: int | None) -> str:
    return f"type:user followers:>={lo}" if hi is None else f"type:user followers:{lo}..{hi}"


def _count(lo: int, hi: int | None) -> int:
    """How many people have lo..hi followers, without fetching any: 10 times as quick."""
    return _ask("query($q: String!) { search(query: $q, type: USER, first: 1) { userCount } }",
                {"q": _between(lo, hi)})["search"]["userCount"]


def _bands(hi: int | None) -> list[tuple[int, int | None]]:
    """Split MIN_FOLLOWERS..hi into ranges a search can serve whole, highest first."""
    todo, out = [(MIN_FOLLOWERS, hi)], []
    while todo:
        counts = _parallel(lambda b: _count(*b), todo)
        nxt = []
        for (lo, top), n in zip(todo, counts):
            if n > _BAND and lo != top:
                mid = int(lo * 1.6) if top is None else (lo + top) // 2
                nxt += [(lo, mid), (mid + 1, top)]
            elif n:
                if n > _SEARCH_MAX:
                    log.warning("Developers: %s has %d results, more than a search serves.", _between(lo, top), n)
                out.append((lo, top))
        todo = nxt
    return sorted(out, reverse=True)


def _pages(q: str) -> list[dict]:
    """Everything a search finds. Each page moves the progress on (`reading`), so it
    is seen moving between saves."""
    nodes, after = [], None
    while True:
        s = _ask(_FIND_USERS, {"q": q, "after": after})["search"]
        nodes += [n for n in s["nodes"] if n]
        _meta().update_one({"_id": "developers"}, {"$inc": {"reading": len(s["nodes"])}})
        if not s["pageInfo"]["hasNextPage"]:
            return nodes
        after = s["pageInfo"]["endCursor"]


def _store(users: list[dict], run: int) -> None:
    """Store people a search found. The same person can come up again in a run (their
    followers changed meanwhile): what growth is counted from moves only once."""
    found = {u["databaseId"]: u for u in users if u.get("databaseId")}
    if not found:
        return
    old = {d["_id"]: d for d in _col().find({"_id": {"$in": list(found)}}, {"mark": 1, "base": 1, "run": 1})}
    move = bool(state().get("move"))
    ops = []
    for gid, u in found.items():
        p, was, now = place(u.get("location")), old.get(gid, {}), u["followers"]["totalCount"]
        base, mark = was.get("base"), was.get("mark")
        if move and was.get("run") != run:
            base, mark = mark, now
        ops.append(UpdateOne({"_id": gid}, {"$set": {
            "login": u["login"], "name": u.get("name") or None, "followers": now, "base": base, "mark": mark,
            "gained": None if base is None else now - base, "cc": p.country, "state": p.state, "run": run}}, upsert=True))
    _col().bulk_write(ops, ordered=False)


# ── Small places ────────────────────────────────────────────────────────────

def _filled(cc: str, st: str | None) -> dict:
    """`rows`: people there below the list's minimum, most followers first."""
    return _places().find_one({"_id": f"{cc}|{st or ''}"}) or {}


def fill(cc: str, st: str | None = None) -> bool:
    """Find the people below MIN_FOLLOWERS that a small place's top BOARD_SIZE needs:
    a few searches, with the token of whoever's sync is running. Kept until the
    list is next updated. False when there was nothing to do."""
    s = state()
    if not s.get("finished_at") or total("followers", cc, st) >= BOARD_SIZE:
        return False
    key = f"{cc}|{st or ''}"
    had = _places().find_one({"_id": key}, {"at": 1})
    if had and _utc(had["at"]) >= _utc(s["finished_at"]):
        return False
    people, names, down_to = {}, search_names(cc, st), 0
    for i in range(0, len(names), _NAMES):
        # Several locations in one search mean any of them.
        where = " ".join(f'location:"{n}"' for n in names[i:i + _NAMES])
        q = f"type:user followers:1..{MIN_FOLLOWERS - 1} {where} sort:followers-desc"
        nodes = [u for u in _ask(_FIND_USERS, {"q": q, "after": None})["search"]["nodes"] if u]
        if len(nodes) >= 100:  # a full page: more below its last one
            down_to = max(down_to, nodes[-1]["followers"]["totalCount"])
        for u in nodes:
            p = place(u.get("location"))
            if p.country == cc and st in (None, p.state):
                people[u["databaseId"]] = {"_id": u["databaseId"], "login": u["login"], "name": u.get("name") or None,
                                           "followers": u["followers"]["totalCount"]}
    rows = sorted(people.values(), key=lambda d: (-d["followers"], d["_id"]))
    if len(rows) > BOARD_SIZE:
        rows = rows[:BOARD_SIZE]
        down_to = max(down_to, rows[-1]["followers"])
    _places().replace_one({"_id": key}, {"at": _now(), "rows": rows, "down_to": down_to}, upsert=True)
    return True


def place_in_board(value: int, me: int | None, cc: str, st: str | None = None) -> int | None:
    """The place by followers of someone whose figure reaches a filled board; None
    when the place has none or they're below it."""
    if total("followers", cc, st) >= BOARD_SIZE or not (filled := _filled(cc, st)).get("rows"):
        return None
    if value < filled["down_to"]:
        return None
    ids = [d["_id"] for d in filled["rows"] if d["followers"] > value and d["_id"] != me]
    twice = _col().count_documents({**_scope("followers", cc, st), "_id": {"$in": ids}})
    return ahead("followers", max(value, MIN_FOLLOWERS - 1), me, cc, st) + len(ids) - twice + 1


# ── Refreshing ──────────────────────────────────────────────────────────────

def due(now: datetime | None = None) -> bool:
    now, s = now or _now(), state()
    if s.get("lock_until") and _utc(s["lock_until"]) > now:
        return False
    if s.get("busy"):  # started and not finished: carry on
        return True
    return bool(s.get("asked")) or not s.get("finished_at") or now - _utc(s["finished_at"]) >= EVERY


def _claim(now: datetime) -> dict | None:
    if not due(now):
        return None
    s = state()
    fresh = {}
    if not s.get("busy"):
        marked = _utc(s.get("marked"))
        fresh = {"busy": True, "asked": False, "run": int(now.timestamp()), "cursor": None, "started_at": now, "log": [],
                 "move": not marked or now - marked >= GROWTH}
        if fresh["move"]:
            fresh |= {"before": marked, "marked": now}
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
    run = s["run"]
    until = None
    try:
        if not _gather(run, s.get("cursor"), seconds_left):
            _say("Out of time for this run; starting the next one.")
            return {"developers": "paused"}
        gone = _col().delete_many({"run": {"$ne": run}}).deleted_count
        before = _utc(s.get("before"))
        days = max(1, round((_utc(s["started_at"]) - before) / timedelta(days=1))) if before else None
        count = _col().count_documents({})
        _save(busy=False, cursor=None, finished_at=_now(), count=count, growth_days=days)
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
        log.warning("Developers: GitHub asked for a pause; carrying on in %ds.", wait)
        _say(f"GitHub asked for a pause; carrying on in {round(wait / 60)} minutes.")
        return {"developers": "paused", "wait": wait}
    finally:
        _meta().update_one({"_id": "developers"}, {"$set": {"lock_until": until, "paused_until": until}})


def _short(seconds_left) -> bool:
    return seconds_left() < 120


def _gather(run: int, cursor: int | None, seconds_left) -> bool:
    """Read everyone from the most followed down; `cursor` is how far down the run
    before got. False when time ran out first."""
    if cursor is None:  # how many there are to read, for the progress
        expected = _count(MIN_FOLLOWERS, None)
        _save(read=0, expected=expected)
        _say(f"Reading {expected:,} developers.")
    _save(reading=0)
    read, expected = (state().get(k) or 0 for k in ("read", "expected"))
    bands = _bands(cursor)
    for i in range(0, len(bands), _PARALLEL):
        some = bands[i:i + _PARALLEL]
        for nodes in _parallel(lambda b: _pages(_between(*b)), some):
            _store(nodes, run)
            read += len(nodes)
        left = some[-1][0] - 1
        _save(cursor=left, read=read, reading=0)
        _say(f"{min(read, expected):,} of {expected:,} developers read, down to {left + 1:,} followers.")
        if _short(seconds_left) and left >= MIN_FOLLOWERS:
            return False
    return True


def dispatch() -> str:
    """From the 5-minute schedule: start or carry on the daily refresh."""
    from . import sync_runner

    if not due():
        return "not due"
    return sync_runner.start_developers()


def _ask_from(s: dict) -> datetime | None:
    """When an admin may ask for an update; None = any time (one that is only
    waiting for its next run can always be hurried along)."""
    return None if s.get("busy") or not s.get("finished_at") else _utc(s["finished_at"]) + _ASK_AGAIN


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
