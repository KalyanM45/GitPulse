"""Issues and pull requests waiting for a reply, star history from stargazer dates,
repository upkeep, and follower relationships (follow-back, back-and-forth)."""

from datetime import datetime, timedelta, timezone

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
            {"createdAt": "2026-11-01T00:00:00Z", "mergedAt": "2026-11-01T02:00:00Z", "author": user("erin")},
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
    db["repo_snapshots"].insert_one({"name": "app", "full_name": "alice/app", "stars": 3})
    db["star_snapshots"].insert_one({"repo": "app", "stars": 3, "captured_at": first_sync})
    calls = []

    def fake(full_name, max_pages):
        calls.append(full_name)
        return ["2026-01-10T00:00:00Z", "2026-01-10T05:00:00Z", "2026-06-01T00:00:00Z", "2026-11-02T00:00:00Z"]

    monkeypatch.setattr(star_service, "fetch_stargazer_dates", fake)
    assert star_service.backfill_star_history()["star_history_filled"] == 1
    assert star_service.backfill_star_history()["star_history_filled"] == 0  # not fetched again
    assert calls == ["alice/app"]

    history = repo_service.get_star_history("app")
    assert [h["stars"] for h in history] == [0, 2, 3, 3]  # zero, Jan 10, Jun 1, then the real snapshot
    assert history[0]["captured_at"].startswith("2026-01-09")


def test_star_backfill_skips_repos_tracked_from_zero(monkeypatch, account):
    db = tenant.tenant_db()
    db["repo_snapshots"].insert_one({"name": "new", "full_name": "alice/new", "stars": 2})
    db["star_snapshots"].insert_one({"repo": "new", "stars": 0, "captured_at": NOW - timedelta(days=9)})
    monkeypatch.setattr(star_service, "fetch_stargazer_dates", lambda *a, **k: pytest.fail("no fetch needed"))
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

    rows = follower_service.get_repeat()["data"]
    assert [(r["login"], r["changes"], r["following_now"]) for r in rows] == [
        ("fan", 4, True), ("new-name", 2, True)]
    assert follower_service.get_repeat(search="NEW")["total"] == 1
