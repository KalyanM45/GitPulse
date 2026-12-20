"""Year in Pulse: a person's GitHub year, told as a short story they can share.

Most "GitHub Wrapped" tools read public activity only (commits, languages, top
repositories). GitPulse also holds what GitHub throws away after 14 days: views,
clones, follower changes and profile views. So the recap is built from stored
data, with no GitHub calls, and reuses the dashboard's own calculations
(insights_service) so its figures always match the dashboard.

Honesty rules, the same as the dashboard's:
- Traffic, followers and profile views are only known from when tracking began.
  Each section says when that was, so "since you joined" is never shown as a year.
- Nothing is invented: a section with no data is left out, not shown as zero.
"""

from collections import defaultdict
from datetime import date, datetime, timedelta

from ..tenant import current
from ..tenant import tenant_db as get_db
from . import insights_service as ins
from . import pulse_extras_service

MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
WEEKDAYS = ("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")


# Year in Pulse starts with 2026: each year gets its own film, and earlier years
# had no traffic or follower history to tell.
FIRST_YEAR = 2026


def available_years() -> list[int]:
    """Years with contribution data from FIRST_YEAR on, newest first, always including this year."""
    years = {d["year"] for d in get_db()["contributions"].find({"year": {"$gte": FIRST_YEAR}}, {"year": 1})}
    years.add(ins._today().year)
    return sorted((y for y in years if y >= FIRST_YEAR), reverse=True)


# ── Contributions ──────────────────────────────────────────────────────────

def _contributions(db, year: int, end: date) -> dict | None:
    doc = db["contributions"].find_one({"year": year})
    if not doc:
        return None
    counts: dict[date, int] = {}
    for w in doc.get("weeks") or []:
        for day in w.get("contributionDays") or []:
            d = ins._as_date(day.get("date"))
            if d and d.year == year and d <= end:
                counts[d] = day.get("contributionCount") or 0
    days = ins._span(date(year, 1, 1), end)

    longest, run, best_run, run_start = 0, 0, (None, None), None
    for d in days:
        if counts.get(d, 0) > 0:
            run_start = d if run == 0 else run_start
            run += 1
            if run > longest:
                longest, best_run = run, (run_start, d)
        else:
            run = 0

    monthly = [0] * 12
    weekday_sum, weekday_n = [0] * 7, [0] * 7
    for d in days:
        c = counts.get(d, 0)
        monthly[d.month - 1] += c
        wd = (d.weekday() + 1) % 7  # 0 = Sunday, as GitHub's calendar
        weekday_sum[wd] += c
        weekday_n[wd] += 1
    weekday_avg = [round(s / n, 2) if n else 0 for s, n in zip(weekday_sum, weekday_n)]
    top_day = max(days, key=lambda d: counts.get(d, 0), default=None)
    active = sum(counts.get(d, 0) > 0 for d in days)

    # Calendar levels 0-4 from quartiles of the active days, like GitHub's own.
    nonzero = sorted(c for c in counts.values() if c > 0)

    def level(c: int) -> int:
        if c <= 0 or not nonzero:
            return 0
        q = [nonzero[min(len(nonzero) - 1, int(len(nonzero) * f))] for f in (0.25, 0.5, 0.75)]
        return 1 + sum(c > x for x in q)

    first = date(year, 1, 1)
    offset = (first.weekday() + 1) % 7  # empty cells before Jan 1 in the first column
    calendar = [level(counts.get(d, 0)) for d in ins._span(first, date(year, 12, 31))]

    # The longest quiet spell between two active days.
    gap, best_gap, last_active = 0, None, None
    for d in days:
        if counts.get(d, 0) > 0:
            if last_active and (d - last_active).days - 1 > gap:
                gap = (d - last_active).days - 1
                best_gap = (last_active + timedelta(days=1), d - timedelta(days=1))
            last_active = d
    counted = sum(counts.get(d, 0) for d in days)
    weekend = sum(counts.get(d, 0) for d in days if d.weekday() >= 5)

    total = doc.get("total_contributions") or sum(counts.values())
    return {
        "total": total,
        "commits": doc.get("total_commits") or 0,
        "prs": doc.get("total_prs") or 0,
        "issues": doc.get("total_issues") or 0,
        "reviews": doc.get("total_reviews") or 0,
        "private": doc.get("restricted") or 0,
        "active_days": active,
        "days": len(days),
        "longest_streak": longest,
        "longest_start": best_run[0].isoformat() if best_run[0] else None,
        "longest_end": best_run[1].isoformat() if best_run[1] else None,
        "monthly": monthly,
        "best_month": max(range(12), key=lambda i: monthly[i]) if any(monthly) else None,
        "weekday_avg": weekday_avg,
        "busiest_weekday": max(range(7), key=lambda i: weekday_avg[i]) if any(weekday_avg) else None,
        "best_day": ({"date": top_day.isoformat(), "count": counts[top_day]}
                     if top_day and counts.get(top_day) else None),
        "calendar": {"offset": offset, "levels": calendar},
        "weekend_share": round(weekend / counted * 100) if counted else None,
        "longest_break": ({"days": gap, "from": best_gap[0].isoformat(), "to": best_gap[1].isoformat()}
                          if best_gap else None),
    }


# ── Reach: views and clones ────────────────────────────────────────────────

def _reach(db, span: list[date], sync_days: list[date], repos: dict[str, dict]) -> dict | None:
    traffic, per_repo = ins._traffic(db, span, [], sync_days)
    recorded = [p for p in traffic["days"] if p["views"] is not None]
    if not recorded or not (traffic["views"] or traffic["clones"]):
        return None
    monthly = [None] * 12
    for p in recorded:
        m = int(p["date"][5:7]) - 1
        monthly[m] = (monthly[m] or 0) + p["views"]
    peak = max(recorded, key=lambda p: p["views"])
    top = sorted(
        ({"name": n, "views": sum(v.values()), "clones": per_repo["clones"].get(n, 0),
          "language": (repos.get(n) or {}).get("language") or None}
         for n, v in per_repo["views"].items() if sum(v.values()) > 0),
        key=lambda r: (-r["views"], r["name"]),
    )
    return {
        "views": traffic["views"],
        "visitors": sum(p["views_uniques"] or 0 for p in recorded),
        "clones": traffic["clones"],
        "tracking_since": recorded[0]["date"],
        "recorded_days": traffic["recorded_days"],
        "monthly": monthly,
        "peak_day": {"date": peak["date"], "views": peak["views"]},
        "top_repos": top[:3],
    }


# ── Stars ──────────────────────────────────────────────────────────────────

def _stars(db, span: list[date], repos: dict[str, dict]) -> dict | None:
    series, gained = ins._stars(db, span, repos)
    if not series or series[-1]["stars"] is None:
        return None
    start = next((p["stars"] for p in series if p["stars"] is not None), None)
    total = series[-1]["stars"]
    monthly_end = {}
    for p in series:
        if p["stars"] is not None:
            monthly_end[int(p["date"][5:7]) - 1] = p["stars"]
    top = sorted(
        ({"name": n, "gained": g, "stars": (repos.get(n) or {}).get("stars") or 0}
         for n, g in gained.items() if g > 0),
        key=lambda r: (-r["gained"], r["name"]),
    )
    return {
        "gained": total - start if start is not None else 0,
        "total": total,
        "top_repos": top[:3],
        # Running total at each month's end, for a growth line (None before tracking).
        "by_month": [monthly_end.get(i) for i in range(12)],
    }


# ── Audience: followers and profile views ──────────────────────────────────

def _audience(db, span: list[date], sync_days: list[date]) -> dict | None:
    a = ins._audience(db, span, [], 30, sync_days)
    # Tracking began after this year ended: there's nothing recorded for it.
    if not a["tracking_since"] or a["tracking_since"] > span[-1].isoformat():
        return None
    since = max(a["tracking_since"], span[0].isoformat())
    pv = ins._profile_views(db, span, [], 30)
    pv_days = [p for p in pv["series"] if p["views"] is not None]
    return {
        "followers": a["total"],
        "gained": a["gained"],
        "lost": a["lost"],
        "net": a["net"],
        "tracking_since": since,
        "profile_views": pv["gained"] if pv_days else None,
        "profile_views_since": pv_days[0]["date"] if pv_days else None,
    }


# ── Repositories and languages ─────────────────────────────────────────────

def _repositories(db, year: int) -> dict:
    created, languages = 0, defaultdict(int)
    for r in db["repo_snapshots"].find(
        {"is_fork": {"$ne": True}},
        {"_id": 0, "created_at": 1, "pushed_at": 1, "languages": 1, "language": 1},
    ):
        made = ins._as_date(r.get("created_at"))
        pushed = ins._as_date(r.get("pushed_at"))
        if made and made.year == year:
            created += 1
        # Languages of the code worked on this year: repositories pushed to in it.
        if pushed and pushed.year >= year and (made is None or made.year <= year):
            langs = r.get("languages") or ({r["language"]: 1} if r.get("language") else {})
            for name, size in langs.items():
                languages[name] += size or 0
    total = sum(languages.values())
    top = sorted(languages.items(), key=lambda kv: -kv[1])[:5]
    return {
        "created": created,
        "languages": [{"name": n, "share": round(v / total, 4)} for n, v in top] if total else [],
    }


# ── Archetype ──────────────────────────────────────────────────────────────

def _archetype(c: dict | None, reach: dict | None, stars: dict | None,
               audience: dict | None, repos: dict) -> dict:
    """One label for the year, from plain rules over the figures above, with the
    reason shown alongside it. The strongest signal wins."""
    candidates = []
    if c:
        share = c["active_days"] / c["days"] if c["days"] else 0
        wk = c["weekday_avg"]
        weekend, weekday = (wk[0] + wk[6]) / 2, sum(wk[1:6]) / 5
        if c["longest_streak"] >= 30:
            candidates.append((min(1.0, c["longest_streak"] / 60) + 0.3, "marathoner",
                               f"A {c['longest_streak']:,}-day streak. You don't stop."))
        if share >= 0.5:
            candidates.append((share + 0.2, "metronome",
                               f"Active on {round(share * 100)}% of days. Steady as a heartbeat."))
        if c["total"] >= 20 and weekend > weekday * 1.2:
            candidates.append((0.75, "weekend_builder", "Your best work happens on Saturdays and Sundays."))
        if c["total"] >= 20 and c["reviews"] + c["prs"] >= c["commits"] * 0.6:
            candidates.append((0.8, "collaborator", "Pull requests and reviews: you build with people."))
    if stars and stars["gained"] >= 25:
        candidates.append((min(1.0, stars["gained"] / 200) + 0.4, "star_magnet",
                           f"{stars['gained']:,} new stars. People keep coming back for your work."))
    if reach and reach["views"] >= 2000:
        candidates.append((min(1.0, reach["views"] / 20000) + 0.4, "crowd_puller",
                           f"{reach['views']:,} views on your repositories."))
    if audience and audience["gained"] >= 25:
        candidates.append((min(1.0, audience["gained"] / 150) + 0.3, "connector",
                           f"{audience['gained']:,} new followers found you."))
    if repos["created"] >= 5:
        candidates.append((min(1.0, repos["created"] / 15) + 0.2, "builder",
                           f"{repos['created']} new repositories. Always starting something."))
    if not candidates:
        return {"key": "spark", "reason": "Every big year starts with a few commits."}
    _, key, reason = max(candidates, key=lambda x: x[0])
    return {"key": key, "reason": reason}


# ── Everything ─────────────────────────────────────────────────────────────

def get_pulse(year: int) -> dict:
    db = get_db()
    today = ins._today()
    end = min(date(year, 12, 31), today)
    span = ins._span(date(year, 1, 1), end)
    sync_days = ins._sync_days(db)

    repos = {
        r["name"]: r for r in db["repo_snapshots"].find(
            {}, {"_id": 0, "name": 1, "stars": 1, "language": 1})
    }
    contributions = _contributions(db, year, end)
    reach = _reach(db, span, sync_days, repos)
    stars = _stars(db, span, repos)
    audience = _audience(db, span, ins._sync_days(db, public=True))
    repositories = _repositories(db, year)
    extras = pulse_extras_service.get_extras(year)

    # How the year was worked, for the quick facts.
    habits = None
    if contributions:
        share = contributions.pop("weekend_share")
        gap = contributions.pop("longest_break")
        if share is not None:
            habits = {"weekend_share": share, "longest_break": gap, "busiest_repo": extras.get("busiest_repo")}
        contributions["hours"] = extras.get("hours")

    return {
        "year": year,
        "years": available_years(),
        "through": end.isoformat(),
        "complete": end == date(year, 12, 31) and today > end,
        "login": current().github_login,
        "contributions": contributions,
        "reach": reach,
        "stars": stars,
        "audience": audience,
        "repositories": repositories,
        "archetype": _archetype(contributions, reach, stars, audience, repositories),
        "account": extras.get("account"),
        "ranks": extras.get("ranks"),
        "habits": habits,
    }
