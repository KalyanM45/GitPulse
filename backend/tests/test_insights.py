"""Dashboard trends (/api/insights): worked out from stored data, honest about days
nothing was recorded, and never counting the first sync's followers as new."""

from datetime import date, datetime, timedelta

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import insights_service as ins

TODAY = date(2026, 12, 3)


@pytest.fixture
def db(monkeypatch):
    database._client = mongomock.MongoClient()
    monkeypatch.setattr(ins, "_today", lambda: TODAY)
    t = tenant.Tenant(ObjectId(), 1, "alice", "tok")
    with tenant.use(t):
        yield tenant.tenant_db(), t
    database._client = None


def at(day: str, hour: int = 12) -> datetime:
    return datetime.fromisoformat(f"{day}T{hour:02d}:00:00")


def test_traffic_marks_days_no_sync_recorded_and_compares_periods(db):
    d, _ = db
    d["repo_snapshots"].insert_one({"name": "r", "stars": 3})
    # Syncs on Nov 19 and Dec 3: each recorded the 14 days before it.
    for s in ("2026-11-19", "2026-12-03"):
        d["star_snapshots"].insert_one({"repo": "r", "stars": 3, "captured_at": at(s)})
    for day in range(6, 32):
        dd = date(2026, 11, day) if day <= 30 else date(2026, 12, day - 30)
        d["traffic_daily"].insert_one({"repo": "r", "date": dd.isoformat(), "views": 10, "views_uniques": 2,
                                       "clones": 1, "clones_uniques": 1})
    d["traffic_daily"].insert_one({"repo": "r", "date": "2026-12-03", "views": 40, "clones": 0})

    out = ins.get_insights(7)
    days = out["traffic"]["days"]
    assert [p["date"] for p in days][0] == "2026-11-27" and len(days) == 7
    assert days[-1]["views"] == 40
    assert out["traffic"]["views"] == 10 * 5 + 40  # Nov 27 - Dec 2 has rows Nov 27..Dec 1
    # The 7 days before (Nov 20-26) are all within Dec 3's window: comparable.
    assert out["traffic"]["previous_views"] == 70
    assert out["traffic"]["views_change"] == round((90 - 70) / 70, 4)

    # Over 30 days: nothing is known before the first stored day (Nov 6), so
    # Nov 4-5 are not recorded, not zero.
    out = ins.get_insights(30)
    by = {p["date"]: p["views"] for p in out["traffic"]["days"]}
    assert by["2026-11-04"] is None and by["2026-11-05"] is None
    assert by["2026-11-06"] == 10


def test_a_day_with_stored_traffic_is_recorded_even_outside_sync_windows(db):
    d, _ = db
    d["repo_snapshots"].insert_one({"name": "r", "stars": 1})
    d["star_snapshots"].insert_one({"repo": "r", "stars": 1, "captured_at": at("2026-12-03")})
    d["traffic_daily"].insert_one({"repo": "r", "date": "2026-11-10", "views": 7, "clones": 0})
    by = {p["date"]: p["views"] for p in ins.get_insights(30)["traffic"]["days"]}
    assert by["2026-11-10"] == 7
    assert by["2026-11-11"] is None


def test_star_totals_carry_forward_between_syncs_and_ignore_deleted_repos(db):
    d, _ = db
    d["repo_snapshots"].insert_many([{"name": "a", "stars": 12}, {"name": "b", "stars": 5}])
    for repo, stars, day in [("a", 8, "2026-11-20"), ("b", 5, "2026-11-20"), ("gone", 100, "2026-11-20"),
                             ("a", 10, "2026-11-30"), ("a", 11, "2026-11-30"), ("a", 12, "2026-12-02")]:
        d["star_snapshots"].insert_one({"repo": repo, "stars": stars, "captured_at": at(day, 10 if stars != 11 else 20)})

    out = ins.get_insights(7)  # Nov 27 - Dec 3
    by = {p["date"]: p["stars"] for p in out["stars"]["series"]}
    assert by["2026-11-27"] == 13  # baseline from before the range: 8 + 5
    assert by["2026-11-30"] == 16  # the last snapshot of the day wins
    assert by["2026-12-01"] == 16  # carried forward
    assert by["2026-12-03"] == 17
    assert out["stars"]["gained"] == 4
    assert {t["name"]: t["stars_gained"] for t in out["trending"]} == {"a": 4}


def test_a_repo_first_seen_mid_range_does_not_jump_the_total(db):
    d, _ = db
    d["repo_snapshots"].insert_many([{"name": "small", "stars": 6}, {"name": "big", "stars": 5001}])
    # "small" has history from before the range; "big" was first snapshotted on Nov 30
    # (too many stars to backfill), already at 5,000.
    d["star_snapshots"].insert_one({"repo": "small", "stars": 4, "captured_at": at("2026-11-20")})
    d["star_snapshots"].insert_one({"repo": "big", "stars": 5000, "captured_at": at("2026-11-30")})
    d["star_snapshots"].insert_one({"repo": "small", "stars": 6, "captured_at": at("2026-12-02")})
    d["star_snapshots"].insert_one({"repo": "big", "stars": 5001, "captured_at": at("2026-12-02")})

    out = ins.get_insights(7)  # Nov 27 - Dec 3
    by = {p["date"]: p["stars"] for p in out["stars"]["series"]}
    assert by["2026-11-27"] == 5004  # big counted at its first value from the start
    assert by["2026-12-03"] == 5007
    assert out["stars"]["gained"] == 3
    assert {t["name"]: t["stars_gained"] for t in out["trending"]} == {"small": 2, "big": 1}


def test_first_syncs_followers_are_the_baseline_not_new_followers(db):
    d, _ = db
    for i in range(50):  # the first sync: everyone already following
        d["follower_events"].insert_one({"login": f"old{i}", "event_type": "followed", "event_at": at("2026-11-28", 9)})
    d["follower_events"].insert_one({"login": "old7", "event_type": "unfollowed", "event_at": at("2026-11-28", 10)})
    d["follower_events"].insert_one({"login": "old7", "event_type": "followed", "event_at": at("2026-11-28", 11)})
    d["follower_events"].insert_one({"login": "new1", "event_type": "followed", "event_at": at("2026-12-01")})
    d["follower_events"].insert_one({"login": "new2", "event_type": "followed", "event_at": at("2026-12-02")})
    d["follower_events"].insert_one({"login": "old3", "event_type": "unfollowed", "event_at": at("2026-12-02")})
    d["follower_events"].insert_one({"login": "new1", "event_type": "unfollowed", "event_at": at("2026-12-03")})
    d["follower_snapshots"].insert_many([{"login": f"old{i}"} for i in range(50) if i != 3] + [{"login": "new2"}])

    a = ins.get_insights(7)["audience"]
    # old7 left and came back later on the first day: real changes, so counted
    assert a["gained"] == 3 and a["lost"] == 3 and a["net"] == 0
    assert a["tracking_since"] == "2026-11-28"
    by = {p["date"]: p["followers"] for p in a["series"]}
    assert by["2026-11-27"] is None  # before tracking began
    assert by["2026-11-28"] == 50 and by["2026-12-01"] == 51 and by["2026-12-02"] == 51
    assert by["2026-12-03"] == 50 == a["total"]
    assert [(r["login"], r["still_following"]) for r in a["recent"]] == [("new2", True), ("new1", False), ("old7", True)]
    assert a["previous_net"] is None  # tracking hadn't started


def test_streaks_and_rhythm(db):
    d, _ = db
    days = {"2026-11-20": 3, "2026-11-21": 1, "2026-11-22": 2, "2026-11-23": 0,
            "2026-12-01": 1, "2026-12-02": 4, "2026-12-03": 0, "2026-12-04": 9}  # Dec 4 is in the future
    d["contributions"].insert_one({"year": 2026, "weeks": [{"contributionDays": [
        {"date": k, "contributionCount": v} for k, v in days.items()]}]})
    r = ins.get_insights(0)["rhythm"]  # every recorded day
    assert r["current_streak"] == 2  # today has nothing yet; Dec 1-2 still count
    assert r["longest_streak"] == 3 and r["longest_start"] == "2026-11-20"
    assert r["contributions"] == 11 and r["active_days"] == 5
    assert r["best_day"] == {"date": "2026-12-02", "count": 4}
    assert r["weekday_avg"][3] == 4.0  # Wednesday (0 = Sunday): only Dec 2
    assert r["trend"] == [3, 1, 2, 0, 1, 4, 0]  # short ranges: one point a day

    # The 7-day range (Nov 27 - Dec 3) counts only its own days.
    r = ins.get_insights(7)["rhythm"]
    assert r["current_streak"] == 2
    assert r["longest_streak"] == 2 and r["longest_start"] == "2026-12-01"
    assert r["contributions"] == 5 and r["active_days"] == 2
    assert r["trend"] == [1, 4, 0]
    assert r["best_day"] == {"date": "2026-12-02", "count": 4}


def test_sources_combine_repositories(db):
    d, _ = db
    d["repo_snapshots"].insert_many([
        {"name": "a", "referrers": [{"referrer": "google.com", "count": 10, "uniques": 4}],
         "popular_paths": [{"path": "/u/a", "title": "a", "count": 30, "uniques": 9}]},
        {"name": "b", "referrers": [{"referrer": "google.com", "count": 5, "uniques": 1},
                                    {"referrer": "github.com", "count": 7, "uniques": 2}]},
    ])
    s = ins.get_insights(30)["sources"]
    assert s["referrers"][0] == {"referrer": "google.com", "count": 15, "uniques": 5, "repos": 2}
    assert s["referral_views"] == 22 and s["paths"][0]["repo"] == "a"


def test_sources_and_gainers_are_not_cut_short(db):
    """The page numbers in the app need the whole list, not the first few."""
    d, _ = db
    d["repo_snapshots"].insert_many([
        {"name": f"r{i:02}", "stars": 5 if i == 39 else 1, "traffic_views_total": 0,
         "referrers": [{"referrer": f"site{i}.com", "count": 1, "uniques": 1}],
         "popular_paths": [{"path": f"/u/r{i}", "title": "", "count": 1, "uniques": 1}]} for i in range(40)])
    for day, stars in (("2026-11-10", 1), ("2026-12-02", 5)):
        d["star_snapshots"].insert_one({"repo": "r39", "stars": stars, "captured_at": at(day)})
    out = ins.get_insights(30)
    assert len(out["sources"]["referrers"]) == 40 and len(out["sources"]["paths"]) == 40
    assert [t["name"] for t in out["trending"] if t["stars_gained"] > 0] == ["r39"]


def test_follower_buckets_with_no_check_are_not_recorded(db):
    d, _ = db
    d["repo_snapshots"].insert_one({"name": "r", "stars": 1})
    for day in ("2026-11-10", "2026-11-26", "2026-12-03"):
        d["star_snapshots"].insert_one({"repo": "r", "stars": 1, "captured_at": at(day)})
    d["follower_events"].insert_one({"login": "base", "event_type": "followed", "event_at": at("2026-11-10")})
    d["follower_events"].insert_one({"login": "new", "event_type": "followed", "event_at": at("2026-11-26")})
    d["follower_snapshots"].insert_many([{"login": "base"}, {"login": "new"}])

    by = {b["start"]: b["gained"] for b in ins.get_insights(30)["audience"]["buckets"]}
    assert by["2026-11-15"] is None   # no check within 2 days: unknown, not 0
    assert by["2026-11-24"] == 0      # the Nov 26 check covers it: nothing changed
    assert by["2026-11-26"] == 1
    assert by["2026-12-03"] == 0

    # The follower line has no count on days nobody checked, rather than a flat
    # line carrying Nov 10's count across a stretch where it was changing.
    line = {p["date"]: p["followers"] for p in ins.get_insights(30)["audience"]["series"]}
    assert line["2026-11-10"] == 1 and line["2026-11-15"] is None
    assert line["2026-11-24"] == 1 and line["2026-11-26"] == 2 and line["2026-12-03"] == 2


def test_long_ranges_are_grouped_back_from_today():
    from datetime import date, timedelta
    from app.services import insights_service as s
    assert s._bucket_days(30) == 1 and s._bucket_days(90) == 7 and s._bucket_days(500) == 14
    days = [date(2026, 9, 7) + timedelta(days=i) for i in range(90)]
    groups = s._chunks(days, 7)
    assert groups[-1][-1] == days[-1] and len(groups[-1]) == 7  # newest week is whole
    assert len(groups[0]) == 90 % 7 and sum(map(len, groups)) == 90  # the short one is oldest


def test_weekly_traffic_sums_recorded_days_only():
    from app.services import insights_service as s
    series = [{"date": f"2026-11-{d:02d}", "views": None if d < 4 else 2, "views_uniques": None if d < 4 else 1,
               "clones": None if d < 4 else 0, "clones_uniques": None if d < 4 else 0} for d in range(1, 15)]
    first, second = s._traffic_buckets(series, 7)
    assert (first["views"], first["recorded_days"], first["days"]) == (8, 4, 7)
    assert second["views"] == 14 and second["end"] == "2026-11-14"
    assert s._traffic_buckets(series[:3], 7)[0]["views"] is None


def test_contribution_trend_groups_long_ranges_back_from_today(db):
    d, _ = db
    start = date(2026, 1, 1)
    days = [(start + timedelta(days=i)) for i in range((TODAY - start).days + 1)]
    d["contributions"].insert_one({"year": 2026, "weeks": [{"contributionDays": [
        {"date": x.isoformat(), "contributionCount": 1} for x in days]}]})
    trend = ins.get_insights(0)["rhythm"]["trend"]
    assert sum(trend) == len(days) and trend[-1] == 7  # weekly, the newest week whole


def test_sparklines_stop_at_the_latest_recorded_day(db):
    d, _ = db
    d["repo_snapshots"].insert_one({"name": "r", "stars": 1})
    # The last sync was yesterday: today isn't known yet, so it isn't a 0.
    d["star_snapshots"].insert_one({"repo": "r", "stars": 1, "captured_at": at("2026-12-02")})
    for day in range(27, 31):
        d["traffic_daily"].insert_one({"repo": "r", "date": f"2026-11-{day}", "views": 5, "clones": 0})
    d["traffic_daily"].insert_one({"repo": "r", "date": "2026-12-02", "views": 9, "clones": 0})
    out = ins.get_insights(7)
    assert out["traffic"]["days"][-1] == {"date": "2026-12-03", "views": None, "views_uniques": None,
                                          "clones": None, "clones_uniques": None}
    spark = out["trending"][0]["spark"]
    assert len(spark) == 6 and spark[-1] == 9


def test_newest_days_github_returns_as_zeros_are_pending(db):
    d, _ = db
    d["repo_snapshots"].insert_one({"name": "r", "stars": 1})
    d["star_snapshots"].insert_one({"repo": "r", "stars": 1, "captured_at": at("2026-12-03")})
    for day in ("2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01"):
        d["traffic_daily"].insert_one({"repo": "r", "date": day, "views": 5, "clones": 0})
    # GitHub hasn't reported Dec 2-3 yet, but sent them as zero rows.
    for day in ("2026-12-02", "2026-12-03"):
        d["traffic_daily"].insert_one({"repo": "r", "date": day, "views": 0, "clones": 0})
    by = {p["date"]: p["views"] for p in ins.get_insights(7)["traffic"]["days"]}
    assert by["2026-12-01"] == 5 and by["2026-12-02"] is None and by["2026-12-03"] is None
    # Older quiet days stay 0.
    d["traffic_daily"].insert_one({"repo": "r", "date": "2026-11-27", "views": 0, "clones": 0})
    assert {p["date"]: p["views"] for p in ins.get_insights(7)["traffic"]["days"]}["2026-11-27"] == 0
