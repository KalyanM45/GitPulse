import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Callable
from pymongo.collection import Collection
from ..tenant import tenant_db as get_db
from ..models.follower import make_follower_snapshot, make_follower_event
from . import sync_state
from .github_service import fetch_all_followers, fetch_user_by_login, fetch_user_cards, fetch_user_profiles

log = logging.getLogger(__name__)

# GitHub avatar URLs embed the immutable numeric user id:
#   https://avatars.githubusercontent.com/u/12345?v=4
_AVATAR_ID_RE = re.compile(r"avatars\.githubusercontent\.com/u/(\d+)")


def _snapshots_col() -> Collection:
    return get_db()["follower_snapshots"]


def _events_col() -> Collection:
    return get_db()["follower_events"]


def _id_from_avatar(avatar_url: str) -> int | None:
    m = _AVATAR_ID_RE.search(avatar_url or "")
    return int(m.group(1)) if m else None


def resolve_github_id(login: str, avatar_url: str = "", by_login: dict = None) -> int | None:
    """Best-effort resolution of a legacy record to its immutable numeric id.

    Order matters: the live follower list is authoritative, the stored avatar URL
    works even for someone who has since renamed, and the API lookup is the last
    resort (it 404s for renamed logins, which is exactly the case we care about).
    """
    if by_login and login in by_login:
        return by_login[login]["id"]
    gid = _id_from_avatar(avatar_url)
    if gid:
        return gid
    user = fetch_user_by_login(login)
    return user["id"] if user else None


def _backfill_snapshot_ids(docs: list[dict], by_login: dict) -> None:
    col = _snapshots_col()
    for doc in docs:
        if doc.get("github_id"):
            continue
        gid = resolve_github_id(doc.get("login", ""), doc.get("avatar_url", ""), by_login)
        if gid:
            doc["github_id"] = gid
            col.update_one({"login": doc["login"]}, {"$set": {"github_id": gid}})


def _follow_history(gids) -> tuple[datetime | None, dict]:
    """The start of tracking (the first sync's events) and, for each of these people
    whose last recorded change is a follow, when that follow was recorded."""
    first = _events_col().find_one({}, {"event_at": 1}, sort=[("event_at", 1)])
    if not first or not gids:
        return None, {}
    latest: dict = {}
    for ev in _events_col().find(
        {"github_id": {"$in": list(gids)}}, {"github_id": 1, "event_type": 1, "event_at": 1}
    ).sort("event_at", 1):
        latest[ev["github_id"]] = ev
    return first["event_at"], {g: e["event_at"] for g, e in latest.items() if e["event_type"] == "followed"}


def _repair_follow_dates() -> int:
    """After the list was rebuilt over existing history: followers marked "already
    following when tracking began" whose follow was recorded later get that date, and
    the rest are dated when tracking began, so the newest follows still sort first."""
    flagged = {d["github_id"]: d["captured_at"] for d in _snapshots_col().find(
        {"is_initial": True}, {"github_id": 1, "captured_at": 1}) if d.get("github_id")}
    start, followed = _follow_history(flagged)
    fixed = 0
    for gid, at in followed.items():
        if flagged[gid] != at:
            _snapshots_col().update_one({"github_id": gid}, {"$set": {"captured_at": at, "is_initial": at <= start}})
            fixed += 1
    return fixed


def sync_followers() -> dict:
    now = datetime.now(timezone.utc)

    raw = fetch_all_followers()
    current_map = {u["id"]: u for u in raw}
    current_ids = set(current_map)
    by_login = {u["login"]: u for u in raw}

    stored_docs = list(_snapshots_col().find({}, {"_id": 0, "owner_id": 0}))

    if not current_ids and stored_docs:
        raise RuntimeError(
            f"GitHub returned 0 followers but {len(stored_docs)} are stored — "
            "aborting to protect existing data"
        )

    _backfill_snapshot_ids(stored_docs, by_login)

    stored = {d["github_id"]: d for d in stored_docs if d.get("github_id")}
    unresolved = [d for d in stored_docs if not d.get("github_id")]
    stored_ids = set(stored)

    new_ids = current_ids - stored_ids
    lost_ids = stored_ids - current_ids
    is_first_sync = len(stored_docs) == 0
    # GitHub's follower list has no follow date, so a change is only known to have
    # happened since the previous check. The previous sync finished after its own
    # follower step, so the window always contains the real moment. (If that sync
    # failed later on, last_sync_at is older still: a wider window, never a wrong one.)
    since = None if is_first_sync else sync_state.last_synced_at()
    if since and since >= now:
        since = None
    # A list rebuilt over existing history (the account was connected again, or the
    # data was restored): people whose follow is already recorded keep its date and
    # get no second "followed" event.
    start, known = _follow_history(new_ids) if is_first_sync else (None, {})
    baseline = is_first_sync and start is None  # truly the first sync: no history at all

    # Display names: resolve for people we haven't named yet — new followers, plus
    # anyone stored before the `name` field existed. One batched GraphQL call per
    # 100 users, so a steady-state sync costs nothing and the first one is cheap.
    needs_name = [
        current_map[gid]["login"]
        for gid in current_ids
        if gid in new_ids or not stored.get(gid, {}).get("name")
    ]
    names: dict[str, str] = {}
    if needs_name:
        try:
            names = fetch_user_profiles(needs_name)
        except Exception:
            log.warning("Could not resolve display names; falling back to logins.", exc_info=True)

    events = []
    renamed = 0

    for gid in new_ids:
        user = current_map[gid]
        followed_at = known.get(gid)
        if followed_at:
            _snapshots_col().update_one(
                {"github_id": gid},
                {"$set": {
                    **make_follower_snapshot(
                        gid, user["login"], user["avatar_url"], user["html_url"], followed_at,
                        name=names.get(user["login"], ""),
                    ),
                    "is_initial": followed_at <= start,
                }},
                upsert=True,
            )
            continue
        events.append(make_follower_event(
            github_id=gid,
            login=user["login"],
            name=names.get(user["login"], ""),
            avatar_url=user["avatar_url"],
            html_url=user["html_url"],
            event_type="followed",
            event_at=now,
            since_at=since,
        ))
        _snapshots_col().update_one(
            {"github_id": gid},
            {"$set": {
                **make_follower_snapshot(
                    gid,
                    user["login"],
                    user["avatar_url"],
                    user["html_url"],
                    now,
                    name=names.get(user["login"], ""),
                    since_at=since,
                ),
                "is_initial": baseline,
            }},
            upsert=True,
        )

    # Backfill names onto existing followers without touching their captured_at.
    for gid in current_ids & stored_ids:
        login = current_map[gid]["login"]
        if login in names:
            _snapshots_col().update_one(
                {"github_id": gid}, {"$set": {"name": names[login]}}
            )

    # Same person, new username — refresh the record, emit no follow/unfollow event.
    for gid in current_ids & stored_ids:
        user = current_map[gid]
        old_login = stored[gid].get("login")
        if old_login == user["login"]:
            continue
        renamed += 1
        _snapshots_col().update_one(
            {"github_id": gid},
            {
                "$set": {
                    "login": user["login"],
                    "avatar_url": user["avatar_url"],
                    "html_url": user["html_url"],
                },
                "$addToSet": {"previous_logins": old_login},
            },
        )

    for gid in lost_ids:
        stored_user = stored[gid]
        events.append(make_follower_event(
            github_id=gid,
            login=stored_user.get("login", ""),
            name=stored_user.get("name", ""),
            avatar_url=stored_user.get("avatar_url", ""),
            html_url=stored_user.get("html_url", ""),
            event_type="unfollowed",
            event_at=now,
            since_at=since,
        ))
        _snapshots_col().delete_one({"github_id": gid})

    # Records we could not map to an id (deleted accounts / gravatar-era avatars).
    # They are not in the live follower list, so they are genuinely gone.
    for doc in unresolved:
        events.append(make_follower_event(
            github_id=None,
            login=doc.get("login", ""),
            avatar_url=doc.get("avatar_url", ""),
            html_url=doc.get("html_url", ""),
            event_type="unfollowed",
            event_at=now,
            since_at=since,
        ))
        _snapshots_col().delete_one({"login": doc["login"]})

    if events:
        _events_col().insert_many(events)
    _repair_follow_dates()

    return {
        "synced_at": now.isoformat(),
        "total_followers": len(current_ids),
        "new_followers": len(new_ids),
        "lost_followers": len(lost_ids) + len(unresolved),
        "renamed": renamed,
    }


def _search_filter(search: str) -> dict:
    if not search or not search.strip():
        return {}
    # Escaped: an unescaped search box is a regex injection — a stray "(" is a
    # 500, and ".*" scans the collection.
    return {"login": {"$regex": re.escape(search.strip()), "$options": "i"}}


def mark_relation(docs: list[dict], col: str, key: str) -> None:
    """Set `key` on each row: whether that person is also in `col` (followers or
    following). By id; by login only for old rows without one, since a username can
    pass to someone else. Only this page's people are looked up."""
    ids = [d["github_id"] for d in docs if d.get("github_id")]
    logins = [d["login"] for d in docs if d.get("login") and not d.get("github_id")]
    if not docs:
        return
    found = list(get_db()[col].find(
        {"$or": [{"github_id": {"$in": ids}}, {"login": {"$in": logins}}]},
        {"_id": 0, "github_id": 1, "login": 1},
    ))
    found_ids = {f.get("github_id") for f in found if f.get("github_id")}
    found_logins = {(f.get("login") or "").lower() for f in found}
    for d in docs:
        d[key] = (d["github_id"] in found_ids if d.get("github_id")
                  else (d.get("login") or "").lower() in found_logins)


def get_current_followers(page: int = 1, per_page: int = 30, search: str = "") -> dict:
    col = _snapshots_col()
    query = _search_filter(search)
    total = col.count_documents(query)
    docs = list(col.find(query, {"_id": 0, "owner_id": 0}).sort(
        [("captured_at", -1), ("login", 1)]
    ).skip((page - 1) * per_page).limit(per_page))
    for d in docs:
        for key in ("captured_at", "since_at"):
            if isinstance(d.get(key), datetime):
                d[key] = d[key].isoformat()
    mark_relation(docs, "following_snapshots", "you_follow")
    return {"total": total, "page": page, "per_page": per_page, "data": docs}


def _unfollowed_candidates(search: str = "") -> list[dict]:
    """Latest unfollow event per person, newest first — before re-followers are removed.

    This is the expensive half of "who unfollowed me", so it is computed once and
    handed to both the listing and the count.
    """
    match: dict = {"event_type": "unfollowed"}
    if search.strip():
        match["login"] = {"$regex": re.escape(search.strip()), "$options": "i"}

    return list(_events_col().aggregate([
        {"$match": match},
        # sort before grouping so $first picks the most recent event
        {"$sort": {"event_at": -1, "login": 1}},
        # group on the identity key, falling back to login for un-backfilled events
        {"$group": {
            "_id": {"$ifNull": ["$github_id", "$login"]},
            "github_id": {"$first": "$github_id"},
            "login":      {"$first": "$login"},
            "name":       {"$first": "$name"},
            "avatar_url": {"$first": "$avatar_url"},
            "html_url":   {"$first": "$html_url"},
            "event_at":   {"$first": "$event_at"},
            "since_at":   {"$first": "$since_at"},
            "event_type": {"$first": "$event_type"},
        }},
        {"$sort": {"event_at": -1, "login": 1}},
        {"$project": {"_id": 0}},
    ]))


def _still_following(candidates: list[dict]) -> tuple[set, set]:
    """Which of `candidates` are in the current follower list — by id and by login.

    The exclusion used to work the other way round: pull *every* follower snapshot
    (1,400+ documents here) across the wire, build two big arrays out of them, and
    ship those back into the aggregation as `$nin` operands. That moved the largest
    payload in the app on every dashboard load and could not use an index — `$nin`
    against an array that size is a linear scan per document.

    Asking the opposite question is bounded by the number of people who have ever
    unfollowed, which is far smaller, and `$in` on `github_id` and `login` is
    served by the indexes that already exist.
    """
    ids = [c["github_id"] for c in candidates if c.get("github_id")]
    logins = [c["login"] for c in candidates if c.get("login") and not c.get("github_id")]
    if not ids and not logins:
        return set(), set()

    clauses = []
    if ids:
        clauses.append({"github_id": {"$in": ids}})
    if logins:
        clauses.append({"login": {"$in": logins}})

    docs = _snapshots_col().find({"$or": clauses}, {"github_id": 1, "login": 1, "_id": 0})
    found_ids, found_logins = set(), set()
    for d in docs:
        if d.get("github_id"):
            found_ids.add(d["github_id"])
        if d.get("login"):
            found_logins.add(d["login"])
    return found_ids, found_logins


def _unfollowed_rows(search: str = "") -> list[dict]:
    """Everyone who unfollowed and has NOT re-followed, newest unfollow first."""
    candidates = _unfollowed_candidates(search)
    if not candidates:
        return []

    # Matched by id, and by login only for old events without one, so neither a
    # rename nor a reused username can hide or strand anyone here.
    following_ids, following_logins = _still_following(candidates)
    return [
        c for c in candidates
        if (c["github_id"] not in following_ids if c.get("github_id")
            else c.get("login") not in following_logins)
    ]


def get_current_unfollowed(page: int = 1, per_page: int = 30, search: str = "") -> dict:
    """
    Users who unfollowed and have NOT re-followed.
    Deduplicates by github_id — shows only the most recent unfollow event per user.
    """
    rows = _unfollowed_rows(search)

    # Sliced here rather than with $skip/$limit because the re-follower exclusion
    # decides what is on a page, and that is resolved above. It also means the count
    # and the page come from one pass instead of the two full runs this used to do.
    start = (page - 1) * per_page
    docs = [dict(d) for d in rows[start:start + per_page]]
    for d in docs:
        for key in ("event_at", "since_at"):
            if isinstance(d.get(key), datetime):
                d[key] = d[key].isoformat()
    mark_relation(docs, "following_snapshots", "you_follow")

    return {"total": len(rows), "page": page, "per_page": per_page, "data": docs}


def get_follower_history(login: str) -> list[dict]:
    """History follows the person, not the name — spans username changes."""
    col = _events_col()

    snap = _snapshots_col().find_one(
        {"$or": [{"login": login}, {"previous_logins": login}]},
        {"github_id": 1, "avatar_url": 1, "_id": 0},
    )
    gid = (snap or {}).get("github_id")
    if not gid:
        ev = col.find_one({"login": login}, {"github_id": 1, "_id": 0})
        gid = (ev or {}).get("github_id")

    # Old events may have no id; any other person's with this username are left out.
    query = {"$or": [{"github_id": gid}, {"login": login, "github_id": None}]} if gid else {"login": login}
    docs = list(col.find(query, {"_id": 0, "owner_id": 0}).sort("event_at", 1))
    for d in docs:
        for key in ("event_at", "created_at", "since_at"):
            if isinstance(d.get(key), datetime):
                d[key] = d[key].isoformat()
    return docs


# ── Relationships: who follows back ───────────────────────────────────────
#
# Followers and following are both stored by GitHub id, so comparing the two sets
# answers "who doesn't follow me back" and "who do I not follow back" without any
# GitHub call.

RELATIONSHIPS = ("not_following_back", "fans", "mutual")
_PERSON = {"_id": 0, "github_id": 1, "login": 1, "name": 1, "avatar_url": 1, "html_url": 1,
           "captured_at": 1, "since_at": 1, "previous_logins": 1}


def _ids(col: str) -> set:
    return {d["github_id"] for d in get_db()[col].find({}, {"_id": 0, "github_id": 1}) if d.get("github_id")}


def _matches(row: dict, search: str) -> bool:
    q = search.strip().lower()
    return not q or q in (row.get("login") or "").lower() or q in (row.get("name") or "").lower()


def get_relationship(kind: str, page: int = 1, per_page: int = 30, search: str = "") -> dict:
    """not_following_back: you follow them, they don't follow you.
    fans: they follow you, you don't follow them. mutual: both."""
    db = get_db()
    if kind == "fans":
        following = _ids("following_snapshots")
        rows = [r for r in db["follower_snapshots"].find({}, _PERSON).sort([("captured_at", -1), ("login", 1)])
                if r.get("github_id") not in following]
    else:
        followers = _ids("follower_snapshots")
        want = kind == "mutual"
        rows = [r for r in db["following_snapshots"].find({}, _PERSON).sort([("position", 1), ("login", 1)])
                if (r.get("github_id") in followers) == want]
    rows = [r for r in rows if _matches(r, search)]
    start = (page - 1) * per_page
    data = rows[start:start + per_page]
    for d in data:
        for key in ("captured_at", "since_at"):
            if isinstance(d.get(key), datetime):
                d[key] = d[key].isoformat()
    return {"total": len(rows), "page": page, "per_page": per_page, "data": data}


# ── People who followed, unfollowed and came back ──────────────────────────

def _repeat_rows() -> list[dict]:
    """Everyone who unfollowed and followed again at least once (or unfollowed
    twice), most back-and-forth first. Every person's first sighting is a
    "followed" event, so two of those means they came back."""
    rows = list(_events_col().aggregate([
        {"$sort": {"event_at": 1}},
        {"$group": {
            "_id": {"$ifNull": ["$github_id", "$login"]},
            "github_id": {"$last": "$github_id"},
            "login": {"$last": "$login"},
            "name": {"$last": "$name"},
            "avatar_url": {"$last": "$avatar_url"},
            "html_url": {"$last": "$html_url"},
            "follows": {"$sum": {"$cond": [{"$eq": ["$event_type", "followed"]}, 1, 0]}},
            "unfollows": {"$sum": {"$cond": [{"$eq": ["$event_type", "unfollowed"]}, 1, 0]}},
            "first_at": {"$first": "$event_at"},
            "last_at": {"$last": "$event_at"},
            "last_type": {"$last": "$event_type"},
        }},
        {"$match": {"$or": [
            {"unfollows": {"$gte": 2}},
            {"unfollows": {"$gte": 1}, "follows": {"$gte": 2}},
        ]}},
        {"$project": {"_id": 0}},
    ]))
    for r in rows:
        r["changes"] = r["follows"] + r["unfollows"] - 1  # the first follow isn't a change
        r["following_now"] = r["last_type"] == "followed"
    rows.sort(key=lambda r: (-r["changes"], -(r["last_at"].timestamp() if isinstance(r["last_at"], datetime) else 0)))
    return rows


def get_repeat(page: int = 1, per_page: int = 30, search: str = "") -> dict:
    rows = [r for r in _repeat_rows() if _matches(r, search)]
    start = (page - 1) * per_page
    data = [dict(r) for r in rows[start:start + per_page]]
    for d in data:
        for k in ("first_at", "last_at"):
            if isinstance(d.get(k), datetime):
                d[k] = d[k].isoformat()
    return {"total": len(rows), "page": page, "per_page": per_page, "data": data}


def get_stats() -> dict:
    db = get_db()

    # unique users who unfollowed and have NOT re-followed
    unfollowed_count = len(_unfollowed_rows())
    followers = _ids("follower_snapshots")
    following = _ids("following_snapshots")
    repeat = _repeat_rows()

    return {
        "total_followers": db["follower_snapshots"].count_documents({}),
        "total_following": db["following_snapshots"].count_documents({}),
        "total_followed_events": db["follower_events"].count_documents({"event_type": "followed"}),
        "total_unfollowed_events": unfollowed_count,
        "mutual": len(followers & following),
        "not_following_back": len(following - followers),
        "fans": len(followers - following),
        "repeat": len(repeat),
        "repeat_following_now": sum(1 for r in repeat if r["following_now"]),
    }


# ── Notable followers ──────────────────────────────────────────────────────
# The follower list carries only logins, so a follower's own reach (followers,
# company, location) is read separately and kept on their follower record. It
# changes slowly: each record is refreshed at most once every _CARD_MAX_AGE, and a
# sync refreshes at most _CARD_BATCH of them (21 GitHub requests, about 20 s with
# batches asked side by side), newest followers first: they lead the Followers
# list. Both the full sync and the followers check between them do this, so a
# large audience is covered within a day.

_CARD_MAX_AGE = timedelta(days=30)
_CARD_BATCH = 250
# Raised when a card gains fields, so records read before then are read again
# (oldest first, a batch a sync) instead of waiting out the month.
_CARD_VERSION = 2


def refresh_follower_cards(now: datetime | None = None, limit: int = _CARD_BATCH,
                           on_batch: Callable[[int, int, str], None] | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    col = _snapshots_col()
    stale = list(col.find(
        {"$or": [{"card_at": {"$exists": False}}, {"card_at": {"$lt": now - _CARD_MAX_AGE}},
                 {"card_v": {"$ne": _CARD_VERSION}}]},
        {"_id": 0, "login": 1},
    ).sort([("captured_at", -1), ("login", 1)]).limit(limit))
    logins = [d["login"] for d in stale if d.get("login")]
    if not logins:
        return {"follower_cards": 0}
    cards = fetch_user_cards(logins, on_batch=on_batch)
    updates = []
    for login in logins:
        if login.lower() not in cards:
            continue  # GitHub didn't answer for them this time: asked again next sync.
        card = cards[login.lower()]
        # A missing account still gets a date, so it isn't asked about every sync.
        updates.append(({"login": login}, {"$set": {**(card or {"followers_count": None, "commits_year": None}), "card_at": now, "card_v": _CARD_VERSION}}))
    col.bulk_update(updates)
    return {"follower_cards": len(updates)}


NOTABLE_BY = {"followers": "followers_count", "commits": "commits_year"}


def rank_notable(docs: list[dict], limit: int, by: str = "followers") -> list[dict]:
    """The followers with the most followers of their own (or the most public
    commits in the last year), most first."""
    key = NOTABLE_BY[by]
    known = [d for d in docs if isinstance(d.get(key), int) and d[key] > 0]
    known.sort(key=lambda d: (-d[key], (d.get("login") or "").lower()))
    out = []
    for d in known[:limit]:
        row = {k: d.get(k) for k in ("github_id", "login", "name", "avatar_url", "html_url",
                                     "followers_count", "commits_year", "company", "location")}
        row["captured_at"] = d["captured_at"].isoformat() if isinstance(d.get("captured_at"), datetime) else d.get("captured_at")
        out.append(row)
    return out


def get_notable(limit: int = 8, by: str = "followers") -> dict:
    col = _snapshots_col()
    key = NOTABLE_BY[by]
    docs = list(col.find({key: {"$gt": 0}}, {"_id": 0, "owner_id": 0}).sort(key, -1).limit(limit))
    checked = col.count_documents({key: {"$exists": True}})
    return {"data": rank_notable(docs, limit, by), "by": by, "checked": checked, "total": col.count_documents({})}
