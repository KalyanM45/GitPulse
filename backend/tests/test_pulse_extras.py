"""Year in Pulse extras: ranks, commit hours and the account's place, gathered with
GitHub search during a sync, stored per year, and read by the recap."""

from datetime import date

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import github_service as gh
from app.services import insights_service as ins
from app.services import profile_service
from app.services import pulse_extras_service as px
from app.services import pulse_service as pulse

from test_pulse import contributions

TODAY = date(2026, 3, 15)


class Resp:
    def __init__(self, body, status=200):
        self.status_code, self._body, self.headers, self.ok = status, body, {}, status < 400

    def json(self):
        return self._body

    def raise_for_status(self):
        if not self.ok:
            raise RuntimeError(self.status_code)


@pytest.fixture
def db(monkeypatch):
    database._client = mongomock.MongoClient()
    monkeypatch.setattr(ins, "_today", lambda: TODAY)
    monkeypatch.setattr(gh, "SEARCH_GAP", 0)
    t = tenant.Tenant(ObjectId(), 1, "alice", "tok")
    with tenant.use(t):
        yield tenant.tenant_db()
    database._client = None


@pytest.fixture
def github(monkeypatch):
    """Fake GitHub: counts per query, commits per month, repos per year."""
    calls = {"search": [], "commits": []}
    counts = {
        "type:user": 1000,
        "type:user followers:>50": 9,
        'type:user followers:>50 location:"India"': 2,
        'type:user followers:>50 location:"Pune"': 0,
        "stars:>120": 400,
        'language:"Python" stars:>120': 30,
    }

    def count(kind, q):
        calls["search"].append(q)
        return counts[q]

    def commits(login, start, end, max_pages):
        calls["commits"].append(start[:7])
        # Two commits in each month at 23:00 local time; one repeats (a fork).
        c = {"sha": start, "at": f"{start}T23:10:00+05:30", "repo": "alice/a"}
        return [c, {**c, "sha": start + "b", "at": f"{start}T09:00:00-07:00"}], False

    monkeypatch.setattr(gh, "search_count", count)
    monkeypatch.setattr(gh, "search_commits", commits)
    monkeypatch.setattr(gh, "fetch_year_commit_repos", lambda login, y: [
        {"name": "secret", "owner": "alice", "private": True, "commits": 90},
        {"name": "lib", "owner": "acme", "private": False, "commits": 40},
    ])
    monkeypatch.setattr(gh, "fetch_newest_user_id", lambda hint=0: 5000)
    monkeypatch.setattr(profile_service, "get_profile", lambda: {
        "id": 1234, "created_at": "2020-05-01T10:00:00Z", "followers": 50, "location": "Pune, Maharashtra, India"})
    return calls


def test_places_from_free_text_locations():
    assert px._places("Pune, Maharashtra, India") == ("India", "Pune")
    assert px._places("Germany") == ("Germany", None)
    assert px._places("  ") == (None, None)
    assert px._places('Berlin, "DE"') == ("DE", "Berlin")


def test_a_sync_stores_ranks_hours_and_the_busiest_public_repo(db, github):
    db["repo_snapshots"].insert_many([
        {"name": "top", "stars": 120, "language": "Python"},
        {"name": "fork", "stars": 900, "is_fork": True},
        {"name": "hidden", "stars": 800, "is_private": True},
    ])
    contributions(db, 2026, {"2026-01-05": 3})
    assert px.sync_pulse_extras() == {"pulse_extras": [2026]}

    out = px.get_extras(2026)
    assert out["account"] == {"id": 1234, "created_at": "2020-05-01T10:00:00Z", "newest_id": 5000}
    f = out["ranks"]["followers"]
    assert (f["world"], f["users"], f["count"]) == (10, 1000, 50)
    assert f["country"] == {"name": "India", "rank": 3} and f["region"] == {"name": "Pune", "rank": 1}
    assert out["ranks"]["repo"] == {"name": "top", "world": 401, "language": {"name": "Python", "rank": 31}}
    # Hours on the author's own clock: 23:00 and 09:00, three months so far.
    assert out["hours"][23] == 3 and out["hours"][9] == 3 and sum(out["hours"]) == 6
    # Private repositories never name the busiest repo.
    assert out["busiest_repo"] == {"name": "acme/lib", "commits": 40}
    # Last year had no activity stored, so it was skipped.
    assert db["pulse_extras"].count_documents({}) == 1


def test_finished_months_are_not_searched_again_and_a_fresh_doc_waits_a_day(db, github, monkeypatch):
    contributions(db, 2026, {"2026-01-05": 3})
    px.sync_pulse_extras()
    assert github["commits"] == ["2026-01", "2026-02", "2026-03"]
    assert px.sync_pulse_extras() == {}  # fetched under a day ago

    db["pulse_extras"].update_one({"year": 2026}, {"$set": {"fetched_at": None}})
    github["commits"].clear()
    px.sync_pulse_extras()
    assert github["commits"] == ["2026-03"]  # only the month still running


def test_country_ranks_only_for_the_top_tenth(db, github, monkeypatch):
    monkeypatch.setattr(profile_service, "get_profile", lambda: {
        "id": 1, "created_at": "2020-01-01T00:00:00Z", "followers": 50, "location": "India"})
    counts = {"type:user": 50, "type:user followers:>50": 9}
    monkeypatch.setattr(gh, "search_count", lambda kind, q: counts[q])
    f = px._follower_ranks(profile_service.get_profile())
    assert f["world"] == 10 and f["country"] is None


def test_a_failing_part_keeps_what_was_stored(db, github, monkeypatch):
    contributions(db, 2026, {"2026-01-05": 3})
    px.sync_pulse_extras()

    def boom(*a, **k):
        raise RuntimeError("search down")
    monkeypatch.setattr(gh, "search_count", boom)
    db["pulse_extras"].update_one({"year": 2026}, {"$set": {"fetched_at": None}})
    px.sync_pulse_extras()
    assert px.get_extras(2026)["ranks"]["followers"]["world"] == 10


def test_the_newest_account_id_is_shared_and_cached(db, github, monkeypatch):
    asked = []
    monkeypatch.setattr(gh, "fetch_newest_user_id", lambda hint=0: asked.append(hint) or 7000)
    assert px.newest_user_id() == 7000 and px.newest_user_id() == 7000
    assert asked == [0]


def test_the_recap_carries_habits_hours_ranks_and_place(db, github):
    # Weekends: Jan 3 and 4 2026 are a Saturday and Sunday.
    contributions(db, 2026, {"2026-01-03": 3, "2026-01-04": 1, "2026-01-05": 4, "2026-02-20": 2})
    px.sync_pulse_extras()
    out = pulse.get_pulse(2026)
    assert out["habits"]["weekend_share"] == 40
    assert out["habits"]["longest_break"] == {"days": 45, "from": "2026-01-06", "to": "2026-02-19"}
    assert out["habits"]["busiest_repo"]["name"] == "acme/lib"
    assert out["contributions"]["hours"][23] == 3
    assert "weekend_share" not in out["contributions"]
    assert out["account"]["id"] == 1234 and out["ranks"]["followers"]["world"] == 10


def test_a_recap_without_extras_leaves_them_out(db):
    contributions(db, 2026, {"2026-01-05": 4})
    out = pulse.get_pulse(2026)
    assert out["account"] is None and out["ranks"] is None
    assert out["contributions"]["hours"] is None
    assert out["habits"] == {"weekend_share": 0, "longest_break": None, "busiest_repo": None}


def test_search_commits_drops_copies_from_forks(monkeypatch):
    t = tenant.Tenant(ObjectId(), 1, "alice", "tok")
    monkeypatch.setattr(gh, "SEARCH_GAP", 0)
    item = lambda sha, repo: {"sha": sha, "commit": {"author": {"date": "2026-01-01T10:00:00+01:00"}},
                              "repository": {"full_name": repo}}
    body = {"total_count": 3, "items": [item("x", "alice/a"), item("x", "bob/a-fork"), item("y", "alice/a")]}
    monkeypatch.setattr(gh._session, "request", lambda *a, **k: Resp(body))
    with tenant.use(t):
        rows, more = gh.search_commits("alice", "2026-01-01", "2026-01-31")
    assert sorted(r["sha"] for r in rows) == ["x", "y"] and more is False


def test_newest_user_id_by_binary_search(monkeypatch):
    t = tenant.Tenant(ObjectId(), 1, "alice", "tok")
    newest = 3_456_789
    asked = []

    def fake(method, url, params=None, **kw):
        asked.append(params["since"])
        return Resp([{"id": params["since"] + 1}] if params["since"] < newest else [])
    monkeypatch.setattr(gh._session, "request", fake)
    with tenant.use(t):
        assert gh.fetch_newest_user_id() == newest
        asked.clear()
        assert gh.fetch_newest_user_id(newest - 1000) == newest
    assert len(asked) < 30


def test_a_long_backfill_spreads_over_syncs_and_hours_wait_for_every_month(db, github, monkeypatch):
    monkeypatch.setattr(ins, "_today", lambda: date(2026, 12, 8))
    contributions(db, 2026, {"2026-01-05": 3})
    px.sync_pulse_extras()
    assert github["commits"] == [f"2026-{m:02d}" for m in range(1, 7)]
    assert px.get_extras(2026)["hours"] is None  # half a year is not shown

    db["pulse_extras"].update_one({"year": 2026}, {"$set": {"fetched_at": None}})
    px.sync_pulse_extras()
    assert sum(px.get_extras(2026)["hours"]) == 24


def test_a_refused_search_keeps_the_months_already_fetched(db, github, monkeypatch):
    contributions(db, 2026, {"2026-01-05": 3})
    real = gh.search_commits

    def flaky(login, start, end, max_pages):
        if start.startswith("2026-02"):
            raise RuntimeError("secondary rate limit")
        return real(login, start, end, max_pages)
    monkeypatch.setattr(gh, "search_commits", flaky)
    px.sync_pulse_extras()
    months = db["pulse_extras"].find_one({"year": 2026})["months"]
    assert list(months) == ["01"]
