"""Year in Pulse (/api/pulse): the year's recap from stored data. Figures match the
dashboard's, sections without data are left out, and tracked figures say when
tracking began instead of passing for a whole year."""

from datetime import date, datetime, timedelta

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import insights_service as ins
from app.services import pulse_service as pulse

TODAY = date(2026, 12, 8)


@pytest.fixture
def db(monkeypatch):
    database._client = mongomock.MongoClient()
    monkeypatch.setattr(ins, "_today", lambda: TODAY)
    t = tenant.Tenant(ObjectId(), 1, "alice", "tok")
    with tenant.use(t):
        yield tenant.tenant_db()
    database._client = None


def at(day: str, hour: int = 12) -> datetime:
    return datetime.fromisoformat(f"{day}T{hour:02d}:00:00")


def contributions(d, year: int, counts: dict[str, int], **totals):
    """A year's calendar in GitHub's shape, from {date: count}."""
    days = [date(year, 1, 1) + timedelta(days=i) for i in range(366 if year % 4 == 0 else 365)]
    weeks = [{"contributionDays": [{"date": x.isoformat(), "contributionCount": counts.get(x.isoformat(), 0)}
                                   for x in days[i:i + 7]]} for i in range(0, len(days), 7)]
    d["contributions"].insert_one({"year": year, "weeks": weeks,
                                   "total_contributions": sum(counts.values()), **totals})


def test_an_empty_account_gets_a_recap_without_sections(db):
    out = pulse.get_pulse(2026)
    assert out["year"] == 2026 and out["years"] == [2026]
    assert out["contributions"] is None and out["reach"] is None
    assert out["stars"] is None and out["audience"] is None
    assert out["archetype"]["key"] == "spark"
    assert out["complete"] is False and out["through"] == "2026-12-08"


def test_contributions_streak_months_weekdays_and_calendar(db):
    counts = {f"2026-03-{d:02d}": 2 for d in range(1, 11)}  # a 10-day streak in March
    counts["2026-07-04"] = 9  # a Saturday, the best day
    counts["2026-12-20"] = 5  # after today: not counted yet
    contributions(db, 2026, counts, total_commits=20, total_prs=3, total_reviews=1, total_issues=2)

    c = pulse.get_pulse(2026)["contributions"]
    assert c["longest_streak"] == 10
    assert (c["longest_start"], c["longest_end"]) == ("2026-03-01", "2026-03-10")
    assert c["active_days"] == 11
    assert c["monthly"][2] == 20 and c["monthly"][6] == 9 and c["monthly"][11] == 0
    assert c["best_month"] == 2
    assert c["best_day"] == {"date": "2026-07-04", "count": 9}
    assert c["commits"] == 20 and c["prs"] == 3
    # Jan 1 2026 is a Thursday: four empty cells before it, then every day of the year.
    assert c["calendar"]["offset"] == 4 and len(c["calendar"]["levels"]) == 365
    levels = c["calendar"]["levels"]
    assert levels[date(2026, 7, 4).timetuple().tm_yday - 1] == 4
    assert levels[date(2026, 3, 1).timetuple().tm_yday - 1] >= 1
    assert levels[date(2026, 1, 1).timetuple().tm_yday - 1] == 0


def test_reach_counts_only_the_year_and_says_when_tracking_began(db):
    db["repo_snapshots"].insert_many([{"name": "a", "stars": 1, "language": "Python"},
                                      {"name": "b", "stars": 1}])
    db["sync_days"].insert_one({"day": "2026-12-08"})
    db["traffic_daily"].insert_many([
        {"repo": "a", "date": "2025-12-30", "views": 999, "clones": 9},  # last year
        {"repo": "a", "date": "2026-11-25", "views": 40, "views_uniques": 10, "clones": 3},
        {"repo": "a", "date": "2026-12-01", "views": 60, "views_uniques": 20, "clones": 1},
        {"repo": "b", "date": "2026-12-02", "views": 5, "views_uniques": 1, "clones": 0},
    ])
    r = pulse.get_pulse(2026)["reach"]
    assert r["views"] == 105 and r["clones"] == 4 and r["visitors"] == 31
    assert r["tracking_since"] == "2026-11-24"  # the first sync's 14-day window
    assert r["monthly"][:10] == [None] * 10 and r["monthly"][10] == 40 and r["monthly"][11] == 65
    assert r["peak_day"] == {"date": "2026-12-01", "views": 60}
    assert [x["name"] for x in r["top_repos"]] == ["a", "b"]
    assert r["top_repos"][0]["language"] == "Python"


def test_stars_gained_in_the_year_from_snapshots(db):
    db["repo_snapshots"].insert_many([{"name": "a", "stars": 30}, {"name": "b", "stars": 4}])
    for repo, stars, day in [("a", 10, "2025-12-20"), ("b", 4, "2025-12-20"),
                             ("a", 18, "2026-06-01"), ("a", 30, "2026-12-01")]:
        db["star_snapshots"].insert_one({"repo": repo, "stars": stars, "captured_at": at(day)})
    s = pulse.get_pulse(2026)["stars"]
    assert s["gained"] == 20 and s["total"] == 34
    assert s["top_repos"] == [{"name": "a", "gained": 20, "stars": 30}]
    assert s["by_month"][0] == 14 and s["by_month"][5] == 22 and s["by_month"][11] == 34


def test_followers_from_the_first_sync_are_not_new(db):
    first = at("2026-10-01")
    for login in ("x", "y", "z"):
        db["follower_events"].insert_one({"login": login, "event_type": "followed", "event_at": first})
        db["follower_snapshots"].insert_one({"login": login})
    db["follower_events"].insert_one({"login": "n", "event_type": "followed", "event_at": at("2026-11-02")})
    db["follower_snapshots"].insert_one({"login": "n"})
    db["follower_events"].insert_one({"login": "z", "event_type": "unfollowed", "event_at": at("2026-11-05")})
    db["follower_snapshots"].delete_one({"login": "z"})

    a = pulse.get_pulse(2026)["audience"]
    assert (a["gained"], a["lost"], a["net"], a["followers"]) == (1, 1, 0, 3)
    assert a["tracking_since"] == "2026-10-01"
    # A year that ended before tracking began has no followers slide at all.
    contributions(db, 2025, {"2025-05-05": 3})
    assert pulse.get_pulse(2025)["audience"] is None


def test_languages_and_new_repositories_skip_forks_and_old_work(db):
    db["repo_snapshots"].insert_many([
        {"name": "new", "created_at": "2026-02-01T00:00:00Z", "pushed_at": "2026-11-01T00:00:00Z",
         "languages": {"TypeScript": 300, "CSS": 100}},
        {"name": "old", "created_at": "2020-01-01T00:00:00Z", "pushed_at": "2026-05-01T00:00:00Z",
         "languages": {"Python": 600}},
        {"name": "stale", "created_at": "2019-01-01T00:00:00Z", "pushed_at": "2023-01-01T00:00:00Z",
         "languages": {"Java": 9000}},
        {"name": "fork", "is_fork": True, "created_at": "2026-03-01T00:00:00Z",
         "pushed_at": "2026-03-01T00:00:00Z", "languages": {"C": 9000}},
    ])
    r = pulse.get_pulse(2026)["repositories"]
    assert r["created"] == 1
    assert [x["name"] for x in r["languages"]] == ["Python", "TypeScript", "CSS"]
    assert r["languages"][0]["share"] == 0.6


def test_archetype_picks_the_strongest_signal(db):
    counts = {(date(2026, 1, 1) + timedelta(days=i)).isoformat(): 1 for i in range(90)}
    contributions(db, 2026, counts, total_commits=90)
    out = pulse.get_pulse(2026)
    assert out["archetype"]["key"] == "marathoner"
    assert "90-day streak" in out["archetype"]["reason"]


def test_years_before_2026_are_not_listed(db):
    contributions(db, 2025, {"2025-05-05": 3})
    assert pulse.available_years() == [2026]


def test_a_past_year_is_complete_and_listed(db, monkeypatch):
    monkeypatch.setattr(ins, "_today", lambda: date(2027, 2, 1))
    contributions(db, 2026, {"2026-05-05": 3})
    out = pulse.get_pulse(2026)
    assert out["complete"] is True and out["through"] == "2026-12-31"
    assert out["years"] == [2027, 2026]
    assert out["contributions"]["total"] == 3


def test_the_demo_never_shows_private_repositories(db):
    t = tenant.current()
    db["repo_snapshots"].insert_many([{"name": "pub", "stars": 5, "is_private": False},
                                      {"name": "secret", "stars": 50, "is_private": True}])
    db["sync_days"].insert_one({"day": "2026-12-08"})
    db["traffic_daily"].insert_many([{"repo": "pub", "date": "2026-12-01", "views": 3, "clones": 0},
                                     {"repo": "secret", "date": "2026-12-01", "views": 300, "clones": 9}])
    from dataclasses import replace
    with tenant.use(replace(t, public_repos=frozenset({"pub"}))):
        r = pulse.get_pulse(2026)["reach"]
    assert r["views"] == 3 and [x["name"] for x in r["top_repos"]] == ["pub"]
