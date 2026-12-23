"""All-time usage figures for the admin console's Metrics tab.

How many people have accounts, how many have used GitPulse, and how many
sessions and hours they have spent in it, in total and per person. The totals
come from `usage_totals` (see auth/sessions.py), which is kept forever; the
month-by-month chart comes from `activity`, also kept for good, and runs from
the first month with any use (at least the last 12).
"""

from collections import defaultdict
from datetime import datetime, timedelta, timezone

from pymongo.errors import DuplicateKeyError

from . import access, database
from .auth.sessions import SLOT, SLOT_MINUTES, aware
from .billing import plans

_BACKFILL_ID = "usage_totals_backfill"
MONTHS = 12


def _iso(dt) -> str | None:
    dt = aware(dt)
    return dt.isoformat() if dt else None


def _day_start(day: str) -> datetime:
    return datetime.fromisoformat(day).replace(tzinfo=timezone.utc)


def backfill_once() -> bool:
    """Fill `usage_totals` from what's still stored, the first time it's needed.

    Counting started when usage_totals was added; before that, sessions older
    than 90 days and activity older than 400 are already gone, so totals from
    before then are as complete as what was left. Sets (not adds) every figure:
    anything counted since is in the stored data too.
    """
    db = database.get_db()
    try:
        db["meta"].insert_one({"_id": _BACKFILL_ID, "at": datetime.now(timezone.utc)})
    except DuplicateKeyError:
        return False

    people: dict[str, dict] = defaultdict(lambda: {"minutes": 0, "active_days": 0, "sessions": 0,
                                                   "first_at": None, "last_at": None, "email": ""})

    def seen(p: dict, first, last) -> None:
        first, last = aware(first), aware(last)
        if first and (p["first_at"] is None or first < p["first_at"]):
            p["first_at"] = first
        if last and (p["last_at"] is None or last > p["last_at"]):
            p["last_at"] = last

    for a in db["activity"].find({}, {"uid": 1, "email": 1, "day": 1, "slots": 1, "last_at": 1}):
        if not a.get("uid"):
            continue
        p = people[a["uid"]]
        p["minutes"] += len(set(a.get("slots") or [])) * SLOT_MINUTES
        p["active_days"] += 1
        p["email"] = p["email"] or a.get("email", "")
        seen(p, _day_start(a["day"]) if a.get("day") else None, a.get("last_at"))

    for s in db["sessions"].find({}, {"uid": 1, "email": 1, "ended_by": 1, "first_seen_at": 1, "last_seen_at": 1}):
        if not s.get("uid"):
            continue
        p = people[s["uid"]]
        if s.get("ended_by") != "replaced":
            p["sessions"] += 1
        p["email"] = p["email"] or s.get("email", "")
        seen(p, s.get("first_seen_at"), s.get("last_seen_at"))

    for uid, p in people.items():
        db["usage_totals"].update_one({"_id": uid}, {"$set": p}, upsert=True)
    return True


def _month(dt: datetime) -> str:
    return dt.strftime("%Y-%m")


def _months_back(now: datetime, n: int) -> list[str]:
    y, m = now.year, now.month
    out = []
    for _ in range(n):
        out.append(f"{y:04d}-{m:02d}")
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return list(reversed(out))


def _add(a: dict, b: dict) -> dict:
    """Two sign-ins' totals as one person's."""
    out = {**a, **{k: int(a.get(k) or 0) + int(b.get(k) or 0) for k in ("sessions", "minutes", "active_days")}}
    for k, pick in (("first_at", min), ("last_at", max)):
        out[k] = pick((aware(x[k]) for x in (a, b) if x.get(k)), default=None)
    return out


def compute(include_admins: bool, tz_minutes: int = 0) -> dict:
    """Months are the viewer's own (`tz_minutes` east of UTC)."""
    backfill_once()
    tz = timedelta(minutes=tz_minutes)
    db = database.get_db()
    now = datetime.now(timezone.utc)

    admins = access.admin_emails()

    def counted(email: str) -> bool:
        return include_admins or (email or "") not in admins

    users = [u for u in db["users"].find({}) if counted(u.get("email", ""))]
    # Someone who signed up again under the same email has a new Firebase id: the
    # time spent under the old one is still theirs.
    now_uid = {u["email"]: u.get("firebase_uid") for u in users if u.get("email")}
    uids = set(now_uid.values())
    totals: dict = {}
    for t in db["usage_totals"].find({}):
        if counted(t.get("email", "")):
            uid = t["_id"] if t["_id"] in uids else now_uid.get(t.get("email")) or t["_id"]
            totals[uid] = _add(totals[uid], t) if uid in totals else t

    # ── One row per person: everyone with an account, plus anyone who used it
    # under an account that's gone since.
    rows = []
    by_plan = {plans.FREE: 0, plans.PRO: 0, plans.PRO_MAX: 0}
    seen_uids = set()
    for u in users:
        plan = plans.plan_of({**u, "role": "admin" if u.get("email") in admins else "member"})
        by_plan[plan] = by_plan.get(plan, 0) + 1
        uid = u.get("firebase_uid")
        seen_uids.add(uid)
        t = totals.get(uid) or {}
        rows.append(_row(u.get("email", ""), plan, u, t, admins))
    for uid, t in totals.items():
        if uid not in seen_uids:
            rows.append(_row(t.get("email", ""), None, None, t, admins))
    rows.sort(key=lambda r: (r["minutes"], r["sessions"]), reverse=True)

    used = [r for r in rows if r["minutes"] or r["sessions"]]
    minutes = sum(r["minutes"] for r in rows)
    sessions_total = sum(r["sessions"] for r in rows)
    days_total = sum(r["active_days"] for r in rows)

    def active_within(days: int) -> int:
        since = now - timedelta(days=days)
        return sum(1 for r in used if r["last_at"] and datetime.fromisoformat(r["last_at"]) >= since)

    first = min((aware(t.get("first_at")) for t in totals.values() if t.get("first_at")), default=None)

    # ── Month by month, from day-by-day activity.
    oldest_day = db["activity"].find_one({}, {"day": 1}, sort=[("day", 1)])
    span = MONTHS
    if oldest_day:
        y, m = int(oldest_day["day"][:4]), int(oldest_day["day"][5:7])
        span = max(MONTHS, (now.year - y) * 12 + now.month - m + 1)
    months = _months_back(now + tz, span)
    # A day early: it can belong to the next one where the viewer is.
    oldest = (_day_start(months[0] + "-01") - timedelta(days=1)).date().isoformat()
    per_month = {m: {"month": m, "people": set(), "minutes": 0, "days": set(), "new_accounts": 0}
                 for m in months}
    for a in db["activity"].find({"day": {"$gte": oldest}}, {"uid": 1, "email": 1, "day": 1, "slots": 1}):
        if not counted(a.get("email", "")):
            continue
        who, start = a.get("email") or a.get("uid"), _day_start(a["day"]) + tz
        for slot in set(a.get("slots") or []):
            at = start + slot * SLOT
            b = per_month.get(_month(at))
            if b is None:
                continue
            b["people"].add(who)
            b["days"].add((who, at.date()))
            b["minutes"] += SLOT_MINUTES
    for u in users:
        created = aware(u.get("created_at"))
        if created and _month(created + tz) in per_month:
            per_month[_month(created + tz)]["new_accounts"] += 1
    monthly = [{"month": b["month"], "people": len(b["people"]), "minutes": b["minutes"], "person_days": len(b["days"]),
                "new_accounts": b["new_accounts"]} for b in per_month.values()]

    return {
        "generated_at": now.isoformat(),
        "include_admins": include_admins,
        "counting_since": _iso(first),
        "accounts": {
            "total": len(users),
            "github_connected": sum(1 for u in users if (u.get("github") or {}).get("token_enc")),
            "by_plan": by_plan,
            "new_30d": sum(1 for u in users if aware(u.get("created_at")) and aware(u["created_at"]) >= now - timedelta(days=30)),
        },
        "usage": {
            "people_used": len(used),
            "never_used": len(rows) - len(used),
            "minutes": minutes,
            "sessions": sessions_total,
            "active_days": days_total,
            "avg_minutes_per_person": round(minutes / len(used), 1) if used else 0,
            "avg_sessions_per_person": round(sessions_total / len(used), 1) if used else 0,
            "avg_session_minutes": round(minutes / sessions_total, 1) if sessions_total else 0,
            "active_7d": active_within(7),
            "active_30d": active_within(30),
        },
        "monthly": monthly,
        "people": rows,
    }


def _row(email: str, plan: str | None, user: dict | None, t: dict, admins: set[str]) -> dict:
    gh = (user or {}).get("github") or {}
    return {
        "email": email,
        "admin": email in admins,
        "plan": plan,
        "has_account": user is not None,
        "github_login": gh.get("login"),
        "joined_at": _iso((user or {}).get("created_at")),
        "sessions": int(t.get("sessions") or 0),
        "minutes": int(t.get("minutes") or 0),
        "active_days": int(t.get("active_days") or 0),
        "first_at": _iso(t.get("first_at")),
        "last_at": _iso(t.get("last_at")),
    }
