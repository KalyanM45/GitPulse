"""Trends for the dashboard, worked out from what syncs already store: traffic over
time, star growth, follower growth, contribution streaks and where visitors come
from. Read-only: no GitHub calls, so it costs nothing at sync time.

Three things in the stored data shape the answers:

- GitHub only keeps 14 days of traffic, so a day no sync came near was never
  recorded. Those days are returned as null ("not recorded"), not as 0 views.
- The first sync recorded every existing follower as a follow. That day is the
  baseline: it isn't counted as new followers.
- Stars are snapshotted at each sync, so a day's total is the latest snapshot of
  each repository so far (carried forward between syncs).
"""

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

from ..tenant import tenant_db as get_db
from .follower_service import mark_relation

RANGES = (7, 30, 90, 0)  # days; 0 = everything recorded
_TRAFFIC_WINDOW = 14  # days of traffic GitHub returns on each sync
_REPORT_LAG = 2  # days GitHub can take to report a day's traffic
_CHECK_GAP = 2  # days a follower change can wait for the next check on Free (30th -> 2nd)
_MIN_COVERAGE = 0.8  # share of a period that must be recorded to compare it


def _today() -> date:
    return datetime.now(timezone.utc).date()


def _span(start: date, end: date) -> list[date]:
    return [start + timedelta(days=i) for i in range((end - start).days + 1)]


def _bucket_days(span_len: int) -> int:
    """Days per bar: daily up to a month, weekly up to a year, then fortnightly,
    so a long range is ~13-52 readable bars rather than hundreds of spikes."""
    return 1 if span_len <= 31 else 7 if span_len <= 366 else 14


def _chunks(days: list[date], size: int) -> list[list[date]]:
    """`days` in groups of `size`, counted back from the last day: the newest
    group is always whole (a part-week at the end would look like a drop), and
    any short group is the oldest one."""
    if size <= 1:
        return [[d] for d in days]
    out = []
    end = len(days)
    while end > 0:
        out.append(days[max(0, end - size):end])
        end -= size
    return list(reversed(out))


def _traffic_buckets(series: list[dict], size: int) -> list[dict]:
    """Daily traffic summed per bucket. Days with no record are left out of the
    sums; a bucket with none recorded is None. Uniques are the daily uniques
    added up (GitHub doesn't give unique visitors over a stored week)."""
    out = []
    by_day = {p["date"]: p for p in series}
    days = [date.fromisoformat(p["date"]) for p in series]
    for chunk in _chunks(days, size):
        pts = [by_day[d.isoformat()] for d in chunk]
        rec = [p for p in pts if p["views"] is not None]
        row = {"start": chunk[0].isoformat(), "end": chunk[-1].isoformat(),
               "days": len(chunk), "recorded_days": len(rec)}
        for k in ("views", "views_uniques", "clones", "clones_uniques"):
            row[k] = sum(p[k] or 0 for p in rec) if rec else None
        out.append(row)
    return out


def _as_date(v) -> date | None:
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, str):
        try:
            return date.fromisoformat(v[:10])
        except ValueError:
            return None
    return v


def _sync_days(db, public: bool = False) -> list[date]:
    """Days on which a sync stored repository data, traffic included. Each sync
    notes its day in sync_days; star history from before that (one row per
    repository per sync) is read too, so older accounts keep every day they had.

    `public`: also days with only a public-only sync (a tracked profile, before
    its owner connected), which read followers and stars but no traffic. Those
    count as checks for followers, never as days traffic was recorded."""
    flt = {} if public else {"public_only": {"$ne": True}}
    days = {_as_date(r["day"]) for r in db["sync_days"].find(flt, {"_id": 0, "day": 1})}
    for r in db["star_snapshots"].aggregate([
        # Backfilled history (from stargazer dates) isn't a sync.
        {"$match": {"backfilled": {"$ne": True}, **flt}},
        {"$group": {"_id": {"$dateToString": {"format": "%Y-%m-%d", "date": "$captured_at"}}}},
    ]):
        days.add(_as_date(r["_id"]))
    return sorted(d for d in days if d)


def _change(current: int, previous: int | None) -> float | None:
    if previous is None or previous <= 0:
        return None
    return round((current - previous) / previous, 4)


# ── Traffic ────────────────────────────────────────────────────────────────

def _traffic(db, days: list[date], prev: list[date], sync_days: list[date],
             repo: str | None = None, floor: date | None = None) -> tuple[dict, dict]:
    """Daily views and clones across every repository (or only `repo`), plus each
    repository's views in the range. Returns (traffic section, per-repo views by day).
    `floor`: no day before it counts as recorded (a repository's creation day)."""
    first_needed = (prev or days)[0].isoformat()
    by_day: dict[str, dict] = defaultdict(lambda: {"views": 0, "views_uniques": 0, "clones": 0, "clones_uniques": 0})
    repo_views: dict[str, dict[str, int]] = defaultdict(dict)
    repo_clones: dict[str, int] = defaultdict(int)
    earliest = db["traffic_daily"].find_one({}, {"date": 1}, sort=[("date", 1)])
    for r in db["traffic_daily"].find(
        {"date": {"$gte": first_needed}, **({"repo": repo} if repo else {})},
        {"_id": 0, "repo": 1, "date": 1, "views": 1, "views_uniques": 1, "clones": 1, "clones_uniques": 1},
    ):
        d = by_day[r["date"]]
        for k in d:
            d[k] += r.get(k) or 0
        if r["date"] >= days[0].isoformat():
            repo_views[r["repo"]][r["date"]] = r.get("views") or 0
            repo_clones[r["repo"]] += r.get("clones") or 0

    # A day is recorded if we hold traffic for it, or a sync ran within GitHub's
    # window after it (GitHub leaves out days with no views, so a missing row
    # there means 0). The window is the sync's own day plus the 14 before it.
    # Tracking began with the account's first stored traffic, whichever repository.
    start = _as_date(earliest["date"]) if earliest else None
    if start and floor:
        start = max(start, floor)
    covered: set[date] = {d for d in (_as_date(k) for k in by_day) if d}
    if start:
        for s in sync_days:
            covered.update(d for d in _span(s - timedelta(days=_TRAFFIC_WINDOW), s) if d >= start)
    # GitHub reports traffic late (a day or more), and meanwhile returns the
    # newest days as zeros. So the days at the end after the last day with any
    # traffic, near the latest sync, aren't known yet: pending, not 0. The next
    # syncs fill them in. Further back, a quiet day really is 0.
    if sync_days:
        busy = db["traffic_daily"].find_one({"$or": [{"views": {"$gt": 0}}, {"clones": {"$gt": 0}}]},
                                            {"date": 1}, sort=[("date", -1)])
        last_busy = _as_date(busy["date"]) if busy else None
        horizon = sync_days[-1] - timedelta(days=_REPORT_LAG)
        covered = {d for d in covered if not (d >= horizon and (last_busy is None or d > last_busy))}

    def series(span):
        return [
            {"date": d.isoformat(), **by_day[d.isoformat()]} if d in covered
            else {"date": d.isoformat(), "views": None, "views_uniques": None, "clones": None, "clones_uniques": None}
            for d in span
        ]

    def total(span, key):
        return sum(by_day[d.isoformat()][key] for d in span if d in covered)

    cur_cov = sum(d in covered for d in days)
    prev_cov = sum(d in covered for d in prev)
    comparable = bool(prev) and cur_cov >= _MIN_COVERAGE * len(days) and prev_cov >= _MIN_COVERAGE * len(prev)

    section = {
        "days": series(days),
        "recorded_days": cur_cov,
        # The first day GitPulse holds traffic for: when tracking began.
        "tracking_since": start.isoformat() if start else None,
        "views": total(days, "views"),
        "clones": total(days, "clones"),
        "previous_views": total(prev, "views") if comparable else None,
        "previous_clones": total(prev, "clones") if comparable else None,
    }
    section["views_change"] = _change(section["views"], section["previous_views"])
    section["clones_change"] = _change(section["clones"], section["previous_clones"])
    return section, {"views": repo_views, "clones": repo_clones}


# ── Stars ──────────────────────────────────────────────────────────────────

def _stars(db, days: list[date], repos: dict[str, dict]) -> tuple[list[dict], dict[str, int]]:
    """Total stars per day (as of the latest sync so far) and stars gained per
    repository in the range. Only repositories that still exist are counted."""
    start_dt = datetime.combine(days[0], datetime.min.time())
    baseline = {
        r["_id"]: r["stars"]
        for r in db["star_snapshots"].aggregate([
            {"$match": {"captured_at": {"$lt": start_dt}}},
            {"$sort": {"captured_at": 1}},
            {"$group": {"_id": "$repo", "stars": {"$last": "$stars"}}},
        ])
    }
    per_day: dict[str, dict[str, int]] = defaultdict(dict)
    for r in db["star_snapshots"].aggregate([
        {"$match": {"captured_at": {"$gte": start_dt}}},
        {"$sort": {"captured_at": 1}},
        {"$group": {
            "_id": {"repo": "$repo", "day": {"$dateToString": {"format": "%Y-%m-%d", "date": "$captured_at"}}},
            "stars": {"$last": "$stars"},
        }},
    ]):
        per_day[r["_id"]["day"]][r["_id"]["repo"]] = r["stars"]

    # A repository first snapshotted inside the range (no history from before it:
    # too many stars to backfill, or added later) counts at that first value from
    # the start, rather than dropping its whole total into the day it appeared.
    first_in_range: dict[str, int] = {}
    for day in sorted(per_day):
        for name, stars in per_day[day].items():
            first_in_range.setdefault(name, stars)
    first_seen = {name: baseline.get(name, first_in_range.get(name)) for name in repos}
    first_seen = {name: v for name, v in first_seen.items() if v is not None}
    known = dict(first_seen)
    series = []
    for d in days:
        for name, stars in per_day.get(d.isoformat(), {}).items():
            if name in repos:
                known[name] = stars
        series.append({"date": d.isoformat(), "stars": sum(known.values()) if known else None})

    gained = {
        name: (r.get("stars") or 0) - first_seen[name]
        for name, r in repos.items() if name in first_seen
    }
    return series, gained


# ── Followers ──────────────────────────────────────────────────────────────

def _audience(db, days: list[date], prev: list[date], bucket: int, sync_days: list[date]) -> dict:
    events = db["follower_events"]
    first = events.find_one({}, {"event_at": 1}, sort=[("event_at", 1)])
    baseline = _as_date(first["event_at"]) if first else None
    total = db["follower_snapshots"].count_documents({})

    since = datetime.combine((prev or days)[0], datetime.min.time())
    net_by_day: dict[date, int] = defaultdict(int)
    gained_by_day: dict[date, int] = defaultdict(int)
    lost_by_day: dict[date, int] = defaultdict(int)
    first_at = first["event_at"] if first else None  # every first-sync event shares this time
    for e in events.find({"event_at": {"$gte": since}}, {"event_at": 1, "event_type": 1}):
        d = e["event_at"].date()
        step = 1 if e["event_type"] == "followed" else -1
        net_by_day[d] += step
        if e["event_at"] != first_at:  # the first sync's "everyone already following"
            (gained_by_day if step > 0 else lost_by_day)[d] += 1

    # Followers at the end of each day: today's count, less what changed after it.
    after = 0
    count_on: dict[date, int] = {}
    for d in reversed(_span(days[0], days[-1])):
        count_on[d] = total - after
        after += net_by_day.get(d, 0)

    # Follow/unfollow is noticed by the next check, so a stretch with no check
    # says nothing (its changes land on the next check's day). A day is recorded
    # if a check ran on it or within the following _CHECK_GAP days (Free's
    # longest wait between syncs), or it is no more than that since the last check.
    checks = set(sync_days) | set(net_by_day)
    last_check = max(checks) if checks else None

    def recorded(d: date) -> bool:
        if last_check is None or (baseline and d < baseline):
            return False
        if d > last_check:
            return (d - last_check).days <= _CHECK_GAP
        return any(d + timedelta(days=k) in checks for k in range(_CHECK_GAP + 1))

    # A day nobody checked has no count: carrying the last one across would draw a
    # flat line where followers were in fact changing (the chart shows a gap).
    series = [
        {"date": d.isoformat(), "followers": count_on[d] if baseline and d >= baseline and recorded(d) else None}
        for d in days
    ]

    buckets = []
    for chunk in _chunks(days, bucket):
        seen = any(recorded(d) for d in chunk)
        buckets.append({
            "start": chunk[0].isoformat(), "end": chunk[-1].isoformat(),
            "gained": sum(gained_by_day[d] for d in chunk) if seen else None,
            "lost": sum(lost_by_day[d] for d in chunk) if seen else None,
        })

    gained = sum(gained_by_day[d] for d in days)
    lost = sum(lost_by_day[d] for d in days)
    # Changes are noticed by syncs, so a period without one says nothing: no comparison.
    prev_ok = (bool(prev) and baseline is not None and prev[0] > baseline
               and any(prev[0] <= d <= prev[-1] for d in sync_days))
    prev_net = sum(gained_by_day[d] - lost_by_day[d] for d in prev) if prev_ok else None

    # Newest followers since the baseline, and whether they still follow.
    recent = list(events.find(
        {"event_type": "followed", "event_at": {"$gt": first_at}}
        if baseline else {"_id": None},
        {"_id": 0, "github_id": 1, "login": 1, "avatar_url": 1, "html_url": 1, "event_at": 1, "since_at": 1},
    ).sort("event_at", -1).limit(6))
    mark_relation(recent, "follower_snapshots", "still_following")
    for r in recent:
        r["event_at"] = r["event_at"].isoformat()
        r["since_at"] = r["since_at"].isoformat() if isinstance(r.get("since_at"), datetime) else None
        r.pop("github_id", None)

    return {
        "series": series,
        "buckets": buckets,
        "bucket_days": bucket,
        "total": total,
        "gained": gained,
        "lost": lost,
        "net": gained - lost,
        "previous_net": prev_net,
        "tracking_since": baseline.isoformat() if baseline else None,
        "recent": recent,
    }


# ── Contribution rhythm ────────────────────────────────────────────────────

def _rhythm(db, today: date, start: date | None) -> dict:
    """Streaks and working days within the range (from `start`; None = every
    recorded year). The current streak is the live one, whatever the range."""
    counts: dict[date, int] = {}
    for doc in db["contributions"].find({}, {"weeks": 1}):
        for w in doc.get("weeks") or []:
            for day in w.get("contributionDays") or []:
                d = _as_date(day.get("date"))
                if d and d <= today:
                    counts[d] = day.get("contributionCount") or 0
    empty = {"current_streak": 0, "longest_streak": 0, "longest_start": None, "longest_end": None,
             "active_days": 0, "days": 0, "contributions": 0, "weekday_avg": [0] * 7, "best_day": None,
             "busiest_weekday": None, "trend": []}
    if not counts:
        return empty

    ordered = sorted(counts)
    run_start = None

    # A streak is still alive if today has nothing yet but yesterday did.
    current = 0
    d = today if counts.get(today, 0) > 0 else today - timedelta(days=1)
    while counts.get(d, 0) > 0:
        current += 1
        d -= timedelta(days=1)

    window = [d for d in ordered if start is None or d >= start]
    longest, best, run = 0, (None, None), 0
    for d in window:
        if counts[d] > 0:
            run_start = d if run == 0 else run_start
            run += 1
            if run > longest:
                longest, best = run, (run_start, d)
        else:
            run = 0

    sums, n = [0] * 7, [0] * 7
    for d in window:
        wd = (d.weekday() + 1) % 7  # 0 = Sunday, as GitHub's calendar
        sums[wd] += counts[d]
        n[wd] += 1
    weekday_avg = [round(s / c, 2) if c else 0 for s, c in zip(sums, n)]
    top = max(window, key=lambda d: counts[d], default=None)

    # Contributions per day, week or month (by the range's length), counted back
    # from the newest day so the last point is a whole one: the headline's trend.
    step = 1 if len(window) <= 31 else 7 if len(window) <= 400 else 30
    trend = [sum(counts[d] for d in window[max(0, i - step):i])
             for i in range(len(window), 0, -step)][::-1]
    return {
        "current_streak": current,
        "longest_streak": longest,
        "longest_start": best[0].isoformat() if best[0] else None,
        "longest_end": best[1].isoformat() if best[1] else None,
        "active_days": sum(counts[d] > 0 for d in window),
        "days": len(window),
        "contributions": sum(counts[d] for d in window),
        "weekday_avg": weekday_avg,
        "busiest_weekday": max(range(7), key=lambda i: weekday_avg[i]) if any(weekday_avg) else None,
        "best_day": {"date": top.isoformat(), "count": counts[top]} if top and counts[top] else None,
        "trend": trend,
    }


# ── Profile views ──────────────────────────────────────────────────────────

def _profile_views(db, days: list[date], prev: list[date], bucket: int) -> dict:
    """Views of the GitHub profile page, from the profile README's view counter
    (read by the sync; see profile_views_service). A day's figure is what the
    counter gained since the day before's last read; days without a read are null."""
    from .profile_views_service import counter_status

    status = counter_status()
    rows = {r["date"]: r for r in db["profile_views"].find({}, {"_id": 0, "date": 1, "count": 1, "gained": 1})}
    if not rows:
        return {"enabled": status["enabled"], "source": status.get("source"), "total": None,
                "gained": 0, "previous_gained": None, "series": [], "buckets": [], "tracking_since": None}
    first = min(rows)
    latest = rows[max(rows)]

    def gained_on(d: date):
        r = rows.get(d.isoformat())
        return r.get("gained") if r else None

    def count_on(d: date):
        r = rows.get(d.isoformat())
        return r.get("count") if r else None

    # views: what the counter gained that day; count: the counter after that
    # day's read (the running total, like the follower count).
    series = [{"date": d.isoformat(), "views": gained_on(d), "count": count_on(d)} for d in days]
    buckets = []
    for chunk in _chunks(days, bucket):
        vals = [v for v in (gained_on(d) for d in chunk) if v is not None]
        buckets.append({"start": chunk[0].isoformat(), "end": chunk[-1].isoformat(),
                        "views": sum(vals) if vals else None})
    prev_vals = [gained_on(d) for d in prev]
    prev_ok = bool(prev) and sum(v is not None for v in prev_vals) >= _MIN_COVERAGE * len(prev)
    return {
        "enabled": status["enabled"],
        "source": status.get("source"),
        "total": latest["count"],
        "gained": sum(p["views"] or 0 for p in series),
        "previous_gained": sum(v or 0 for v in prev_vals) if prev_ok else None,
        "series": series,
        "buckets": buckets,
        "tracking_since": first,
    }


# ── Where visitors come from ───────────────────────────────────────────────

def _sources(repos: dict[str, dict]) -> dict:
    refs: dict[str, dict] = defaultdict(lambda: {"count": 0, "uniques": 0, "repos": 0})
    paths = []
    for name, r in repos.items():
        for ref in r.get("referrers") or []:
            agg = refs[ref.get("referrer") or "unknown"]
            agg["count"] += ref.get("count") or 0
            agg["uniques"] += ref.get("uniques") or 0
            agg["repos"] += 1
        for p in r.get("popular_paths") or []:
            paths.append({"repo": name, "path": p.get("path"), "title": p.get("title"),
                          "count": p.get("count") or 0, "uniques": p.get("uniques") or 0})
    referrers = sorted(({"referrer": k, **v} for k, v in refs.items()), key=lambda x: -x["count"])
    return {
        "referrers": referrers[:100],
        "paths": sorted(paths, key=lambda x: -x["count"])[:100],
        "referral_views": sum(r["count"] for r in referrers),
    }


# ── Everything ─────────────────────────────────────────────────────────────

def get_insights(days: int = 30) -> dict:
    db = get_db()
    today = _today()
    sync_days = _sync_days(db)

    if days:
        start = today - timedelta(days=days - 1)
        prev = _span(start - timedelta(days=days), start - timedelta(days=1))
    else:
        # Everything recorded: from the oldest traffic, star or follower record.
        firsts = [
            sync_days[0] if sync_days else None,
            _as_date((db["traffic_daily"].find_one({}, {"date": 1}, sort=[("date", 1)]) or {}).get("date")),
            _as_date((db["follower_events"].find_one({}, {"event_at": 1}, sort=[("event_at", 1)]) or {}).get("event_at")),
        ]
        start = min([d for d in firsts if d] or [today])
        prev = []
    span = _span(start, today)
    bucket = _bucket_days(len(span))
    groups = _chunks(span, bucket)

    repos = {
        r["name"]: r for r in db["repo_snapshots"].find(
            {}, {"_id": 0, "name": 1, "stars": 1, "html_url": 1, "language": 1, "is_private": 1,
                 "description": 1, "referrers": 1, "popular_paths": 1})
    }

    traffic, per_repo = _traffic(db, span, prev, sync_days)
    star_series, gained = _stars(db, span, repos)
    # Sparklines stop at the latest recorded traffic: days after it (today, before
    # the day's sync) aren't known yet, and drawing them as 0 would look like a drop.
    last_recorded = next((p["date"] for p in reversed(traffic["days"]) if p["views"] is not None), None)
    spark_groups = [g for g in groups if last_recorded and g[0].isoformat() <= last_recorded]

    trending = []
    for name, r in repos.items():
        views_by_day = per_repo["views"].get(name, {})
        views = sum(views_by_day.values())
        if not views and not gained.get(name):
            continue
        trending.append({
            "name": name, "html_url": r.get("html_url"), "language": r.get("language"),
            "is_private": bool(r.get("is_private")), "stars": r.get("stars") or 0,
            "stars_gained": gained.get(name, 0), "views": views, "clones": per_repo["clones"].get(name, 0),
            "spark": [sum(views_by_day.get(d.isoformat(), 0) for d in g) for g in spark_groups],
        })
    trending.sort(key=lambda t: (-t["views"], -t["stars_gained"], t["name"]))

    stars_now = star_series[-1]["stars"] if star_series else None
    stars_then = next((p["stars"] for p in star_series if p["stars"] is not None), None)

    return {
        "range": {"days": days, "start": start.isoformat(), "end": today.isoformat(),
                  "bucket_days": bucket},
        "traffic": {**traffic, "buckets": _traffic_buckets(traffic["days"], bucket)},
        "stars": {
            "series": star_series,
            "gained": (stars_now - stars_then) if stars_now is not None and stars_then is not None else 0,
            "total": stars_now,
        },
        "audience": _audience(db, span, prev, bucket, _sync_days(db, public=True)),
        # The most viewed, and every one that gained stars, however few its views.
        "trending": trending[:30] + [t for t in trending[30:] if t["stars_gained"] > 0],
        "rhythm": _rhythm(db, today, start if days else None),
        "profile_views": _profile_views(db, span, prev, bucket),
        "sources": _sources(repos),
        "last_sync": sync_days[-1].isoformat() if sync_days else None,
    }
