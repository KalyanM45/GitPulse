"""Issues and pull requests waiting for a reply, star history from stargazer dates,
repository upkeep, and follower relationships (follow-back, back-and-forth)."""

from datetime import date, datetime, timedelta, timezone

import mongomock
import pytest
from bson import ObjectId

from app import database, tenant
from app.services import follower_service, repo_health_service, repo_service, star_service
from app.tenant import Tenant

NOW = datetime(2026, 12, 5, 12, tzinfo=timezone.utc)


@pytest.fixture
def account(monkeypatch):
    monkeypatch.setattr(database, "_client", mongomock.MongoClient(), raising=False)
    monkeypatch.setattr(database, "get_db", lambda: database._client["test"])
    t = Tenant(user_id=ObjectId(), github_id=1, github_login="alice", github_token="tok")
    with tenant.use(t):
        yield t


def user(login, bot=False):
    return {"__typename": "Bot" if bot else "User", "login": login}


def comments(*authors_at):
    return {"totalCount": len(authors_at),
            "nodes": [{"author": a, "createdAt": at} for a, at in authors_at[-1:]]}


def test_waiting_items_and_figures():
    raw = {
        "licenseInfo": {"spdxId": "MIT"},
        "openIssues": {"totalCount": 4},
        "openPrs": {"totalCount": 3},
        "issueList": {"nodes": [
            # someone asked, nobody answered: waiting
            {"number": 1, "title": "Bug", "url": "u1", "createdAt": "2026-11-01T00:00:00Z",
             "author": user("bob"), "comments": comments()},
            # alice answered last: not waiting
            {"number": 2, "title": "Q", "url": "u2", "createdAt": "2026-11-01T00:00:00Z",
             "author": user("carol"), "comments": comments((user("alice"), "2026-11-02T00:00:00Z"))},
            # alice's own issue: not waiting
            {"number": 3, "title": "Todo", "url": "u3", "createdAt": "2026-11-01T00:00:00Z",
             "author": user("alice"), "comments": comments()},
            # the reporter replied after alice: waiting again, since their reply
            {"number": 4, "title": "Still broken", "url": "u4", "createdAt": "2026-10-01T00:00:00Z",
             "author": user("dan"), "comments": comments((user("dan"), "2026-11-20T00:00:00Z"))},
        ]},
        "prList": {"nodes": [
            {"number": 5, "title": "Fix", "url": "u5", "createdAt": "2026-11-10T00:00:00Z", "isDraft": False,
             "author": user("erin"), "comments": comments(), "reviews": {"nodes": []}},
            {"number": 6, "title": "Bump lodash", "url": "u6", "createdAt": "2026-11-10T00:00:00Z",
             "isDraft": False, "author": user("dependabot", bot=True), "comments": comments(),
             "reviews": {"nodes": []}},
            {"number": 7, "title": "WIP", "url": "u7", "createdAt": "2026-11-10T00:00:00Z", "isDraft": True,
             "author": user("erin"), "comments": comments(), "reviews": {"nodes": []}},
        ]},
        "closedIssues": {"nodes": [
            {"createdAt": "2026-11-01T00:00:00Z", "closedAt": "2026-11-01T10:00:00Z", "author": user("bob")},
            {"createdAt": "2026-11-01T00:00:00Z", "closedAt": "2026-11-02T00:00:00Z", "author": user("bob")},
            {"createdAt": "2026-11-01T00:00:00Z", "closedAt": "2026-11-11T00:00:00Z", "author": user("dan")},
            # alice closing her own note in a minute says nothing about her response time
            {"createdAt": "2026-11-01T00:00:00Z", "closedAt": "2026-11-01T00:01:00Z", "author": user("alice")},
        ]},
        "mergedPrs": {"nodes": [
            {"createdAt": "2026-11-01T00:00:00Z", "mergedAt": "2026-11-01T02:00:00Z", "author": user("erin"),
             "mergedBy": {"login": "alice"}},
            # a collaborator merging their own pull request a minute later isn't a wait
            {"createdAt": "2026-11-01T00:00:00Z", "mergedAt": "2026-11-01T00:01:00Z", "author": user("frank"),
             "mergedBy": {"login": "Frank"}},
            {"createdAt": "2026-11-01T00:00:00Z", "mergedAt": "2026-11-01T00:00:10Z", "author": user("alice")},
            {"createdAt": "2026-11-01T00:00:00Z", "mergedAt": "2026-11-01T00:00:20Z",
             "author": user("dependabot", bot=True)},
        ]},
        "releases": {"totalCount": 2, "nodes": [
            {"tagName": "v2-rc", "isPrerelease": True, "releaseAssets": {"nodes": [{"downloadCount": 5}]}},
            {"tagName": "v1", "isPrerelease": False, "publishedAt": "2026-10-01T00:00:00Z",
             "releaseAssets": {"nodes": [{"downloadCount": 40}, {"downloadCount": 2}]}},
        ]},
    }
    figures, waiting = repo_health_service.summarize(raw, "alice", NOW)

    assert sorted(w["number"] for w in waiting) == [1, 4, 5]
    four = next(w for w in waiting if w["number"] == 4)
    assert four["waiting_since"] == datetime(2026, 11, 20, tzinfo=timezone.utc)
    assert figures["open_issues_only"] == 4 and figures["open_prs"] == 3
    assert figures["bot_prs_open"] == 1
    assert figures["median_issue_close_hours"] == 24.0
    assert figures["median_pr_merge_hours"] == 2.0
    assert figures["pr_merge_spans"] == [2.0]
    assert len(figures["issue_close_spans"]) == 3
    assert figures["release_downloads"] == 47
    assert figures["latest_release"]["tag"] == "v1"  # the pre-release isn't "latest"
    assert figures["license"] == "MIT"


def test_health_sync_writes_figures_and_replaces_items(monkeypatch, account):
    db = tenant.tenant_db()
    db["repo_snapshots"].insert_one({"name": "app", "full_name": "alice/app", "is_fork": False})
    db["repo_snapshots"].insert_one({"name": "fork", "full_name": "alice/fork", "is_fork": True})
    db["attention_items"].insert_one({"repo": "app", "number": 99, "waiting_since": NOW})
    asked = []

    def fake(names):
        asked.extend(names)
        return {"alice/app": {"nameWithOwner": "alice/app", "openIssues": {"totalCount": 1},
                              "issueList": {"nodes": [{"number": 1, "title": "Help",
                                                       "createdAt": datetime.now(timezone.utc).isoformat(),
                                                       "author": user("bob"), "comments": comments()}]}}}

    monkeypatch.setattr(repo_health_service, "fetch_repos_health", fake)
    result = repo_health_service.sync_health()

    assert asked == ["alice/app"]  # forks aren't checked
    assert result == {"repos_checked": 1, "waiting": 1}
    att = repo_health_service.get_attention()
    assert [i["number"] for i in att["items"]] == [1]  # the old item is gone
    assert att["totals"]["open_issues"] == 1 and att["totals"]["waiting"] == 1


def test_star_history_is_backfilled_once(monkeypatch, account):
    db = tenant.tenant_db()
    first_sync = datetime(2026, 11, 1, 6, tzinfo=timezone.utc)
    db["repo_snapshots"].insert_one({"name": "app", "full_name": "alice/app", "stars": 9000})
    db["star_snapshots"].insert_one({"repo": "app", "stars": 9000, "captured_at": first_sync})
    monkeypatch.setattr(star_service, "fetch_newest_stars", lambda names: {})
    calls = []

    def fake(full_name):
        calls.append(full_name)
        return {date(2026, 1, 10): 2, date(2026, 6, 1): 1, date(2026, 11, 2): 1}

    monkeypatch.setattr(star_service, "fetch_star_history", fake)
    assert star_service.backfill_star_history()["star_history_filled"] == 1
    assert star_service.backfill_star_history()["star_history_filled"] == 0  # not fetched again
    assert calls == ["alice/app"]

    history = repo_service.get_star_history("app")
    assert [h["stars"] for h in history] == [0, 2, 3, 9000]  # zero, Jan 10, Jun 1, then the real snapshot
    assert history[0]["captured_at"].startswith("2026-01-09")


@pytest.mark.parametrize("stars,source", [(40, "batch"), (300, "list"), (501, "history")])
def test_star_history_uses_the_cheapest_source(monkeypatch, account, stars, source):
    at = int(datetime(2026, 1, 10, tzinfo=timezone.utc).timestamp())
    people = {i: (at, f"u{i}") for i in range(stars)}
    used = []
    monkeypatch.setattr(star_service, "fetch_newest_stars",
                        lambda names: {n: (stars, dict(list(people.items())[:50]), stars > 50) for n in names})
    monkeypatch.setattr(star_service, "fetch_stargazers", lambda n: used.append("list") or people)
    monkeypatch.setattr(star_service, "fetch_star_history",
                        lambda n: used.append("history") or {date(2026, 1, 10): stars})
    db = tenant.tenant_db()
    db["repo_snapshots"].insert_one({"name": "app", "full_name": "alice/app", "stars": stars})
    db["star_snapshots"].insert_one({"repo": "app", "stars": stars, "captured_at": NOW + timedelta(days=30)})
    star_service.backfill_star_history()
    assert (used or ["batch"]) == [source]
    assert [h["stars"] for h in repo_service.get_star_history("app")] == [0, stars, stars]


def test_star_backfill_skips_repos_tracked_from_zero(monkeypatch, account):
    db = tenant.tenant_db()
    monkeypatch.setattr(star_service, "fetch_newest_stars", lambda names: {})
    db["repo_snapshots"].insert_one({"name": "new", "full_name": "alice/new", "stars": 2})
    db["star_snapshots"].insert_one({"repo": "new", "stars": 0, "captured_at": NOW - timedelta(days=9)})
    monkeypatch.setattr(star_service, "fetch_star_history", lambda *a, **k: pytest.fail("no fetch needed"))
    assert star_service.backfill_star_history()["star_history_filled"] == 0


def test_repo_hygiene():
    old = (NOW - timedelta(days=500)).isoformat()
    fresh = (NOW - timedelta(days=5)).isoformat()
    rows = [
        {"name": "a", "pushed_at": old, "description": "", "topics": [], "license": "", "is_private": False},
        {"name": "b", "pushed_at": fresh, "description": "ok", "topics": ["x"], "license": "MIT"},
        {"name": "c", "pushed_at": old, "description": "", "is_private": True},
        {"name": "d", "pushed_at": old, "is_archived": True},
    ]
    h = repo_service.repo_hygiene(rows, now=NOW)
    assert [r["name"] for r in h["stale"]] == ["a", "c"]  # archived ones are done, not stale
    assert [r["name"] for r in h["no_description"]] == ["a", "c"]
    assert [r["name"] for r in h["no_license"]] == ["a"]  # private repos don't need one
    assert h["archived"] == 1


def test_follow_back_and_back_and_forth(account):
    db = tenant.tenant_db()
    for gid, login in [(1, "mutual"), (2, "fan")]:
        db["follower_snapshots"].insert_one({"github_id": gid, "login": login, "captured_at": NOW})
    for gid, login, pos in [(1, "mutual", 0), (3, "idol", 1)]:
        db["following_snapshots"].insert_one({"github_id": gid, "login": login, "position": pos})

    def ev(gid, login, kind, days_ago):
        db["follower_events"].insert_one({"github_id": gid, "login": login, "event_type": kind,
                                          "event_at": NOW - timedelta(days=days_ago)})

    # flip: followed, left, came back, left again, came back (4 changes, following now)
    for kind, d in [("followed", 50), ("unfollowed", 40), ("followed", 30), ("unfollowed", 20), ("followed", 10)]:
        ev(2, "fan", kind, d)
    # left once and stayed away: a lost follower, not back-and-forth
    ev(4, "gone", "followed", 50)
    ev(4, "gone", "unfollowed", 5)
    # came back once (2 changes, following now) under a new name
    for kind, d in [("followed", 60), ("unfollowed", 30)]:
        ev(5, "old-name", kind, d)
    ev(5, "new-name", "followed", 3)

    stats = follower_service.get_stats()
    assert (stats["mutual"], stats["not_following_back"], stats["fans"]) == (1, 1, 1)
    assert stats["repeat"] == 2 and stats["repeat_following_now"] == 2

    assert [r["login"] for r in follower_service.get_relationship("not_following_back")["data"]] == ["idol"]
    assert [r["login"] for r in follower_service.get_relationship("fans")["data"]] == ["fan"]
    assert [r["login"] for r in follower_service.get_relationship("mutual")["data"]] == ["mutual"]

    # Each list row says whether the follow goes both ways ("Follows you" / "You follow").
    marks = {r["login"]: r["you_follow"] for r in follower_service.get_current_followers()["data"]}
    assert marks == {"mutual": True, "fan": False}
    from app.services import following_service
    marks = {r["login"]: r["follows_you"] for r in following_service.get_following()["data"]}
    assert marks == {"mutual": True, "idol": False}

    rows = follower_service.get_repeat()["data"]
    assert [(r["login"], r["changes"], r["following_now"]) for r in rows] == [
        ("fan", 4, True), ("new-name", 2, True)]
    assert follower_service.get_repeat(search="NEW")["total"] == 1


def test_attention_pools_spans_across_repositories(account):
    db = tenant.tenant_db()
    # A one-pull-request repository must not weigh as much as a busy one.
    db["repo_snapshots"].insert_one({"name": "a", "health_synced_at": NOW, "is_fork": False,
                                     "median_pr_merge_hours": 0.0, "pr_merge_spans": [0.0]})
    db["repo_snapshots"].insert_one({"name": "b", "health_synced_at": NOW, "is_fork": False,
                                     "median_pr_merge_hours": 10.0, "pr_merge_spans": [8.0, 10.0, 12.0]})
    # Synced before spans were kept: only its median, used when nothing else has spans.
    db["repo_snapshots"].insert_one({"name": "c", "health_synced_at": NOW, "is_fork": False,
                                     "median_issue_close_hours": 5.0})
    totals = repo_health_service.get_attention()["totals"]
    assert totals["median_pr_merge_hours"] == 9.0 and totals["pr_merge_count"] == 4
    assert totals["median_issue_close_hours"] == 5.0 and totals["issue_close_count"] is None


def test_notable_followers_refresh_in_batches_and_rank_by_reach(monkeypatch, account):
    db = tenant.tenant_db()
    for gid, login in [(1, "Big"), (2, "small"), (3, "gone"), (4, "fresh"), (5, "busy")]:
        db["follower_snapshots"].insert_one({"github_id": gid, "login": login, "captured_at": NOW})
    # Read 3 days ago: not due again for a month.
    db["follower_snapshots"].update_one({"login": "fresh"}, {"$set": {"followers_count": 9, "card_at": NOW - timedelta(days=3), "card_v": follower_service._CARD_VERSION}})
    asked = []

    def fake(logins, on_batch=None):
        asked.extend(logins)
        # "busy" got no answer this time (GitHub's resource limit): asked again later.
        return {"big": {"followers_count": 5000, "commits_year": 40, "company": "@acme", "location": "Pune"},
                "small": {"followers_count": 3, "commits_year": 900, "company": "", "location": ""},
                "gone": None}

    monkeypatch.setattr(follower_service, "fetch_user_cards", fake)
    assert follower_service.refresh_follower_cards(NOW) == {"follower_cards": 3}
    assert sorted(asked) == ["Big", "busy", "gone", "small"]
    assert "card_at" not in db["follower_snapshots"].find_one({"login": "busy"})
    assert db["follower_snapshots"].find_one({"login": "Big"})["card_v"] == follower_service._CARD_VERSION
    # A deleted account is dated too, so it isn't asked about on every sync.
    assert db["follower_snapshots"].find_one({"login": "gone"})["card_at"] is not None

    asked.clear()
    follower_service.refresh_follower_cards(NOW + timedelta(days=1))
    assert asked == ["busy"]

    notable = follower_service.get_notable(2)
    assert [(r["login"], r["followers_count"]) for r in notable["data"]] == [("Big", 5000), ("fresh", 9)]
    assert notable["data"][0]["company"] == "@acme"
    assert notable["checked"] == 4 and notable["total"] == 5
    by_commits = follower_service.get_notable(8, "commits")["data"]
    assert [(r["login"], r["commits_year"]) for r in by_commits] == [("small", 900), ("Big", 40)]
    # One account's figures never show under another's.
    with tenant.use(Tenant(user_id=ObjectId(), github_id=2, github_login="bob", github_token="t")):
        assert follower_service.get_notable()["data"] == []


def test_user_cards_split_a_batch_github_times_out_on(monkeypatch, account):
    from app.services import github_service as gs
    import requests as rq

    calls = []

    def fake(chunk, token):
        calls.append(len(chunk))
        if len(chunk) > 10 or "slow" in chunk:
            resp = rq.Response(); resp.status_code = 504
            raise rq.HTTPError(response=resp)
        return {l.lower(): {"followers_count": 1, "commits_year": 2, "company": "", "location": ""} for l in chunk}

    monkeypatch.setattr(gs, "_user_cards_batch", fake)
    logins = [f"u{i}" for i in range(24)] + ["slow"]
    cards = gs.fetch_user_cards(logins)
    # Everyone but the user GitHub keeps timing out on is answered.
    assert len(cards) == 24 and "slow" not in cards

    def refused(chunk, token):
        resp = rq.Response(); resp.status_code = 401
        raise rq.HTTPError(response=resp)

    monkeypatch.setattr(gs, "_user_cards_batch", refused)
    with pytest.raises(rq.HTTPError):
        gs.fetch_user_cards(["a"])
