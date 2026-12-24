"""Rank cards: where any GitHub account stands by followers, for anyone who types
a username (/rank). No sign-in, and public data only.

A card is one or two GraphQL requests: the public profile, then how many accounts
have as many followers, everywhere and in the country the profile names. Nothing
is synced. Cards (`rank_cards`) and counts (`rank_counts`: the same for everyone
with that many followers) are kept for a day, then delete themselves.

"Top X%" is the share of all accounts with at least as many followers, rounded up,
so it never says more than is true. Someone without followers gets no percentage:
most accounts have none. Counts come from GraphQL: the REST search gives up part-way
through all accounts and answers with a smaller number. The country's place is the one the Ranks page shows
(rank_service), so the two agree.

GitHub's limits are per key and shared with the daily list (developers_service), so
new cards are capped per visitor and in all; past that, or when GitHub asks for a
pause, the answer is "busy" and the page tries again.
"""

import logging
import math
import re
import time
from datetime import datetime, timedelta, timezone

import requests

from .. import database
from ..access import allow
from ..config import RANKS_GITHUB_KEYS
from . import developers_service as devs
from . import github_service as gh
from .places import place

log = logging.getLogger(__name__)

LOGIN = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}\Z")
KEEP = timedelta(days=1)
KEEP_MISSING = timedelta(minutes=10)
PER_VISITOR = 10     # new cards a minute for one visitor
PER_MINUTE = 35      # and for everyone: up to 4,200 requests an hour of GitHub's 5,000
_PAUSE = 60          # seconds to leave GitHub alone when it doesn't say how long
_TIMEOUT = 12
MIN_COUNTRY = 1000   # accounts a country needs before a percentage of it means much

_PROFILE = """query($login: String!) { user(login: $login) {
  databaseId login location createdAt followers { totalCount }
  contributionsCollection { contributionCalendar { totalContributions } }
  repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC,
               orderBy: {field: STARGAZERS, direction: DESC}) { totalCount nodes { stargazerCount } } } }"""


class NotFound(Exception):
    """No person on GitHub has this username."""


class Busy(Exception):
    """Not now; `wait` = seconds until it's worth asking again."""

    def __init__(self, wait: int = 10, mine: bool = False):
        self.wait, self.mine = max(1, int(wait)), mine


def _cards():
    return database.get_db()["rank_cards"]


def _counts():
    return database.get_db()["rank_counts"]


def _meta():
    return database.get_db()["github_meta"]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _utc(dt):
    return dt.replace(tzinfo=timezone.utc) if isinstance(dt, datetime) and dt.tzinfo is None else dt


# ── GitHub ──────────────────────────────────────────────────────────────────

def _keys() -> list[str]:
    if RANKS_GITHUB_KEYS:
        return RANKS_GITHUB_KEYS
    from ..tracked import admin_tenants

    admin = next(admin_tenants(), None)
    return [admin.github_token] if admin else []


def _pause(seconds: int) -> Busy:
    _meta().update_one({"_id": "rank_cards"}, {"$set": {"paused_until": _now() + timedelta(seconds=seconds)}}, upsert=True)
    log.warning("Rank cards: GitHub asked for a pause of %ds.", seconds)
    return Busy(seconds)


def _check_pause() -> None:
    until = _utc((_meta().find_one({"_id": "rank_cards"}) or {}).get("paused_until"))
    if until and until > _now():
        raise Busy(math.ceil((until - _now()).total_seconds()))


def _asked_wait(resp: requests.Response) -> int:
    after, reset = resp.headers.get("Retry-After") or "", resp.headers.get("X-RateLimit-Reset") or ""
    if after.isdigit():
        return max(1, int(after))
    if resp.headers.get("X-RateLimit-Remaining") == "0" and reset.isdigit():
        return max(1, min(3600, int(reset) - int(time.time()) + 1))
    return _PAUSE


def _ask(query: str, variables: dict | None = None) -> dict:
    """One GraphQL query. Never waits: someone is looking at the page."""
    for key in _keys():
        try:
            resp = gh._post("https://api.github.com/graphql", headers=gh._headers(key), retries=0,
                            json={"query": query, "variables": variables or {}}, timeout=_TIMEOUT)
        except requests.RequestException:
            log.warning("Rank cards: GitHub didn't answer.", exc_info=True)
            raise Busy(15)
        if resp.status_code == 401:
            continue  # this key no longer works: the next one
        if resp.status_code in (403, 429):
            raise _pause(_asked_wait(resp))
        if not resp.ok:
            log.warning("Rank cards: GitHub answered %d.", resp.status_code)
            raise Busy(15)
        try:
            body = resp.json()
        except ValueError:
            raise Busy(15)
        kinds = {e.get("type") for e in body.get("errors") or []}
        if "RATE_LIMITED" in kinds:
            raise _pause(_asked_wait(resp))
        if "NOT_FOUND" in kinds:
            raise NotFound
        if body.get("data") is None or kinds:
            log.warning("Rank cards: GitHub answered with errors: %s", str(body.get("errors"))[:300])
            raise Busy(15)
        return body["data"]
    log.error("Rank cards: no working GitHub key.")
    raise Busy(60)


def _how_many(queries: list[str]) -> dict[str, int]:
    """How many accounts each user search finds. Counted once a day; what's missing
    is asked for in one request."""
    queries = list(dict.fromkeys(queries))
    now = _now()
    out = {d["_id"]: d["n"] for d in _counts().find({"_id": {"$in": queries}, "expires_at": {"$gt": now}})}
    missing = [q for q in queries if q not in out]
    if missing:
        names = ", ".join(f"$q{i}: String!" for i in range(len(missing)))
        parts = " ".join(f"c{i}: search(query: $q{i}, type: USER, first: 1) {{ userCount }}" for i in range(len(missing)))
        data = _ask(f"query({names}) {{ {parts} }}", {f"q{i}": q for i, q in enumerate(missing)})
        for i, q in enumerate(missing):
            n = int((data.get(f"c{i}") or {}).get("userCount") or 0)
            out[q] = n
            if n:  # a zero is more often a search that timed out: don't keep it
                _counts().update_one({"_id": q}, {"$set": {"n": n, "expires_at": now + KEEP}}, upsert=True)
    return out


# ── The card ────────────────────────────────────────────────────────────────

_STEPS = (0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1)  # below 1%; whole numbers from there


def top(part: int, whole: int) -> float | None:
    """The "top X%" for `part` of `whole`, rounded up to the next step. Coarse on
    purpose: GitHub's own counts of its accounts differ by more than a decimal."""
    if part <= 0 or whole <= 0 or part > whole:
        return None
    pct = round(100 * part / whole, 6)
    return next((s for s in _STEPS if pct <= s), None) or math.ceil(pct)


def _places(followers: int, github_id: int, location: str | None) -> tuple[dict | None, dict | None]:
    """The world's and the country's {rank, top}, by followers."""
    if followers < 1:
        return None, None
    p = place(location)
    everyone, at_least, more = "type:user", f"type:user followers:>={followers}", f"type:user followers:>{followers}"
    ask, here = [everyone, at_least, more], ""
    listed, between = None, None
    if p.country_name:
        here = f' location:"{p.country_name}"'
        ask += [everyone + here, at_least + here]
        if not devs.ready():
            ask.append(between := more + here)
        elif followers >= devs.MIN_FOLLOWERS:
            listed = devs.ahead("followers", followers, github_id, p.country) + 1
        else:
            listed = devs.place_in_board(followers, github_id, p.country)
            if listed is None:
                listed = devs.ahead("followers", devs.MIN_FOLLOWERS - 1, github_id, p.country) + 1
                if followers < devs.MIN_FOLLOWERS - 1:
                    ask.append(between := f"type:user followers:{followers + 1}..{devs.MIN_FOLLOWERS - 1}{here}")
    n = _how_many(ask)
    if not n[everyone] or not n[at_least]:
        raise Busy(15)  # GitHub's search gave up; never show a rank from that
    world = {"rank": n[more] + 1, "top": top(n[at_least], n[everyone])}
    if not p.country_name:
        return world, None
    country = {"name": p.country_name, "code": p.country, "rank": (listed or 1) + (n[between] if between else 0),
               "top": top(n[at_least + here], n[everyone + here]) if n[everyone + here] >= MIN_COUNTRY else None}
    return world, country


def _build(login: str) -> dict:
    user = _ask(_PROFILE, {"login": login}).get("user")
    if not user:
        raise NotFound
    followers, repos = user["followers"]["totalCount"], user["repositories"]
    stars = [r["stargazerCount"] for r in repos["nodes"] if r]
    year = user["contributionsCollection"]["contributionCalendar"]
    world, country = _places(followers, user["databaseId"], user.get("location"))
    return {
        "login": user["login"],
        "avatar_url": f"https://avatars.githubusercontent.com/u/{user['databaseId']}?v=4",
        "followers": followers,
        "stars": sum(stars),
        # More than 100 repositories, and the ones not read have stars too.
        "stars_more": repos["totalCount"] > len(stars) and bool(stars) and stars[-1] > 0,
        "contributions": year["totalContributions"],
        # A day each, oldest first: the card draws them.
        "since": int(user["createdAt"][:4]),
        "world": world,
        "country": country,
    }


def get(login: str, visitor: str | None) -> dict:
    """The card for a username; `visitor` is whose limit a new one counts against."""
    if not LOGIN.match(login):
        raise NotFound
    key, now = login.lower(), _now()
    kept = _cards().find_one({"_id": key, "expires_at": {"$gt": now}})
    if kept:
        if kept.get("card") is None:
            raise NotFound
        return kept["card"]
    _check_pause()
    if visitor and not allow(f"rank-card:{visitor}", PER_VISITOR, 60):
        raise Busy(60 - int(now.timestamp()) % 60, mine=True)
    if not allow("rank-card:everyone", PER_MINUTE, 60):
        raise Busy(60 - int(now.timestamp()) % 60)
    try:
        card, keep = _build(login), KEEP
    except NotFound:
        card, keep = None, KEEP_MISSING
    _cards().update_one({"_id": key}, {"$set": {"card": card, "expires_at": now + keep}}, upsert=True)
    if card is None:
        raise NotFound
    return card
