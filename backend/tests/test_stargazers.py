"""Who took their star back, found by comparing one sync's list with the next."""

from datetime import datetime, timedelta, timezone

import mongomock
import pytest
import requests
from bson import ObjectId

from app import database, tenant
from app.services import github_service, stargazer_service as sg
from app.tenant import Tenant

T0 = 1_760_000_000  # any moment; stars are given as offsets from it


@pytest.fixture
def account(monkeypatch):
    monkeypatch.setattr(database, "_client", mongomock.MongoClient(), raising=False)
    monkeypatch.setattr(database, "get_db", lambda: database._client["test"])
    t = Tenant(user_id=ObjectId(), github_id=1, github_login="alice", github_token="tok")
    with tenant.use(t):
        yield t


class GitHub:
    """Repositories with stargazers, answering as GitHub does and counting full reads."""

    def __init__(self, monkeypatch):
        self.stars: dict[str, dict] = {}
        self.deleted: set[int] = set()
        self.full_reads = 0
        self.glitches: list[set[int]] = []  # ids to leave out of the next full reads
        monkeypatch.setattr(sg, "fetch_newest_stars", self.newest)
        monkeypatch.setattr(sg, "fetch_stargazers", self.all)
        monkeypatch.setattr(sg, "fetch_user_by_id",
                            lambda gid: None if gid in self.deleted else {"id": gid, "login": f"user{gid}"})

    def repo(self, name, ids, **extra):
        self.stars[f"alice/{name}"] = {i: (T0 + i, f"user{i}") for i in ids}
        tenant.tenant_db()["repo_snapshots"].update_one({"name": name}, {"$set": {
            "name": name, "full_name": f"alice/{name}", "stars": len(ids), "is_private": False, **extra}}, upsert=True)

    def newest(self, names):
        out = {}
        for n in names:
            rows = sorted(self.stars[n].items(), key=lambda s: -s[1][0])
            out[n] = (len(rows), dict(rows[:50]), len(rows) > 50)
        return out

    def all(self, name):
        self.full_reads += 1
        skip = self.glitches.pop(0) if self.glitches else set()
        return {i: s for i, s in self.stars[name].items() if i not in skip}


@pytest.fixture
def github(monkeypatch, account):
    return GitHub(monkeypatch)


def names(repo=None):
    return [r["login"] for r in sg.get_unstarred(repo=repo)["data"]]


def test_the_first_sync_only_notes_who_is_there(github):
    github.repo("app", range(1, 6))
    assert sg.get_stargazers("app")["tracking"] == "waiting"
    assert sg.sync_stargazers() == {"stars_lost": 0}
    out = sg.get_stargazers("app")
    assert (out["tracking"], out["total"], out["lost_30d"]) == ("on", 5, 0)
    assert [r["login"] for r in out["recent"]] == ["user5", "user4", "user3", "user2", "user1"]
    assert names() == []


def test_someone_who_unstars_is_found_with_when_they_had_starred(github):
    github.repo("app", range(1, 6))
    sg.sync_stargazers()
    first = sg.get_stargazers("app")["checked_at"]
    github.repo("app", [1, 2, 4, 5])
    assert sg.sync_stargazers() == {"stars_lost": 1}
    row = sg.get_unstarred()["data"][0]
    assert row["login"] == "user3" and row["repo"] == "app" and row["account_gone"] is False
    assert row["since_at"] == first  # it happened between the two syncs
    assert datetime.fromisoformat(row["starred_at"]).timestamp() == T0 + 3
    sg.sync_stargazers()
    assert names() == ["user3"]  # once


def test_a_swap_that_leaves_the_count_unchanged_is_still_noticed(github):
    github.repo("app", range(1, 6))
    sg.sync_stargazers()
    github.repo("app", [1, 2, 3, 4, 9])
    sg.sync_stargazers()
    assert names() == ["user5"]


def test_new_stars_alone_need_no_full_read(github):
    github.repo("app", range(1, 101))
    sg.sync_stargazers()
    github.full_reads = 0
    github.repo("app", range(1, 111))
    sg.sync_stargazers()
    assert github.full_reads == 0
    github.repo("app", [i for i in range(1, 111) if i != 105])  # a star the quick check added
    sg.sync_stargazers()
    assert names() == ["user105"]


def test_more_new_stars_than_one_request_shows(github):
    github.repo("app", range(1, 101))
    sg.sync_stargazers()
    github.repo("app", range(2, 200))
    sg.sync_stargazers()
    assert names() == ["user1"] and sg.get_stargazers("app")["total"] == 198


def test_a_short_list_never_needs_a_full_read(github):
    github.repo("app", range(1, 51))
    sg.sync_stargazers()
    github.repo("app", range(2, 51))
    sg.sync_stargazers()
    assert names() == ["user1"] and github.full_reads == 0


def test_the_whole_list_is_read_weekly_regardless(github, account):
    github.repo("app", range(1, 101))
    sg.sync_stargazers()
    tenant.tenant_db()["stargazer_lists"].update_one({"repo": "app"}, {"$set": {
        "full_at": datetime.now(timezone.utc) - timedelta(days=8)}})
    github.full_reads = 0
    sg.sync_stargazers()
    assert github.full_reads == 1


def test_a_name_missed_while_reading_is_not_called_gone(github):
    github.repo("app", range(1, 101))
    sg.sync_stargazers()
    github.repo("app", [i for i in range(1, 101) if i != 5])          # 5 really left
    github.glitches = [{2}]                                           # and the first reading skips 2
    sg.sync_stargazers()
    assert names() == ["user5"]
    github.repo("app", [i for i in range(1, 101) if i not in (2, 5)])  # 2 was kept, so leaving still shows
    sg.sync_stargazers()
    assert set(names()) == {"user2", "user5"}


def test_starring_again_takes_them_off_the_list(github):
    github.repo("app", range(1, 6))
    sg.sync_stargazers()
    github.repo("app", [1, 2, 3, 4])
    sg.sync_stargazers()
    github.stars["alice/app"][5] = (T0 + 500, "user5")
    sg.sync_stargazers()
    assert names() == [] and sg.get_stargazers("app")["lost_30d"] == 0


def test_a_new_username_is_not_a_lost_star(github):
    github.repo("app", range(1, 6))
    sg.sync_stargazers()
    github.stars["alice/app"][3] = (T0 + 3, "renamed")
    tenant.tenant_db()["stargazer_lists"].update_one({"repo": "app"}, {"$unset": {"full_at": ""}})
    assert sg.sync_stargazers() == {"stars_lost": 0}
    assert "renamed" in [r["login"] for r in sg.get_stargazers("app")["recent"]]


def test_a_deleted_account_is_told_apart(github):
    github.repo("app", range(1, 6))
    sg.sync_stargazers()
    github.repo("app", [1, 2, 3, 4])
    github.deleted.add(5)
    sg.sync_stargazers()
    assert sg.get_unstarred()["data"][0]["account_gone"] is True


def test_going_private_is_not_everyone_leaving(github):
    github.repo("app", range(1, 6))
    sg.sync_stargazers()
    github.repo("app", [], is_private=True)
    assert sg.sync_stargazers() == {"stars_lost": 0}
    assert names() == [] and sg.get_stargazers("app")["tracking"] == "waiting"


def test_an_empty_answer_never_wipes_the_list(github, monkeypatch):
    github.repo("app", range(1, 6))
    sg.sync_stargazers()
    monkeypatch.setattr(sg, "fetch_newest_stars", lambda names: {"alice/app": (4, {}, False)})
    monkeypatch.setattr(sg, "fetch_stargazers", lambda name: {})
    assert sg.sync_stargazers() == {"stars_lost": 0}
    assert sg.get_stargazers("app")["total"] == 5


def test_one_repository_failing_leaves_the_others(github, monkeypatch):
    github.repo("bad", range(1, 101))
    github.repo("good", range(1, 101))
    real = github.all

    def flaky(name):
        if name == "alice/bad":
            raise requests.ConnectionError()
        return real(name)

    monkeypatch.setattr(sg, "fetch_stargazers", flaky)
    sg.sync_stargazers()
    assert sg.get_stargazers("bad")["tracking"] == "waiting" and sg.get_stargazers("good")["tracking"] == "on"


def test_very_large_repositories_are_only_counted(github, monkeypatch):
    monkeypatch.setattr(sg, "MAX_STARS", 3)
    github.repo("big", range(1, 6))
    sg.sync_stargazers()
    out = sg.get_stargazers("big")
    assert (out["tracking"], out["total"], github.full_reads) == ("too_many", 5, 0)


def test_how_stargazers_relate_to_the_account(github):
    github.repo("app", [1, 2, 3])
    github.repo("tool", [3, 4])
    tenant.tenant_db()["follower_snapshots"].insert_one({"github_id": 2, "login": "oldname"})
    sg.sync_stargazers()
    app = sg.get_stargazers("app")
    assert (app["followers"], app["star_others"]) == (1, 1)
    assert [r["login"] for r in app["recent"] if r["follows_you"]] == ["user2"]  # by id, whatever the name
    assert app["best_day"]["stars"] == 3


def test_filter_by_repository_and_pages(github):
    github.repo("app", range(1, 30))
    github.repo("tool", [1, 2])
    sg.sync_stargazers()
    github.repo("app", range(13, 30))
    github.repo("tool", [1])
    sg.sync_stargazers()
    assert sg.get_unstarred()["total"] == 13 and names("tool") == ["user2"]
    page2 = sg.get_unstarred(page=2, per_page=10)
    assert len(page2["data"]) == 3


def test_days_kept_count_from_tracking_then_from_the_last_loss(github):
    assert sg.get_unstarred()["kept_since"] is None
    github.repo("app", range(1, 6))
    github.repo("tool", [1, 2])
    sg.sync_stargazers()
    out = sg.get_unstarred()
    assert out["kept_since"] == out["tracked_since"] and out["stars"] == 7
    # Ten days later, so the two syncs never share a timestamp.
    tenant.tenant_db()["stargazer_lists"].update_many({}, {"$set": {"tracked_since": datetime.now(timezone.utc) - timedelta(days=10)}})
    github.repo("app", range(2, 6))
    sg.sync_stargazers()
    out = sg.get_unstarred()
    assert out["kept_since"] == out["data"][0]["event_at"] > out["tracked_since"] and out["stars"] == 6
    assert sg.get_unstarred(repo="tool")["kept_since"] == sg.get_unstarred(repo="tool")["tracked_since"]


def test_the_demo_and_shared_pages_never_name_anyone(github, account):
    github.repo("app", range(1, 6))
    sg.sync_stargazers()
    github.repo("app", [1, 2, 3, 4])
    sg.sync_stargazers()
    public = Tenant(user_id=account.user_id, github_id=1, github_login="alice", github_token="",
                    public_repos=frozenset({"app"}))
    with tenant.use(public):
        assert sg.get_unstarred()["data"] == [] and sg.get_unstarred()["total"] == 0
        out = sg.get_stargazers("app")
    assert out["recent"] == [] and out["names_hidden"] and out["lost_30d"] == 1


def test_profiles_tracked_for_someone_else_are_skipped(github, account):
    github.repo("app", range(1, 6))
    with tenant.use(Tenant(user_id=account.user_id, github_id=1, github_login="alice", github_token="t",
                           public_only=True)):
        assert sg.sync_stargazers() == {}


class _Resp:
    status_code, ok, content = 200, True, b"x"

    def __init__(self, body, link=""):
        self._b, self.headers = body, {"Link": link}

    def json(self):
        return self._b

    def raise_for_status(self):
        pass


def test_star_history_reads_weeks_into_days(account, monkeypatch):
    pages = [[{"week": 1797724800, "total": 3, "days": [1, 0, 2, 0, 0, 0, 0]}] * 30,
             [{"week": 1797120000, "total": 1, "days": [0, 0, 0, 0, 0, 0, 1]}]]
    monkeypatch.setattr(github_service, "_get", lambda url, params, **k: _Resp(pages[params["page"] - 1]))
    got = github_service.fetch_star_history("alice/app")
    assert {d.isoformat(): n for d, n in got.items()} == {"2026-12-20": 1, "2026-12-22": 2, "2026-12-19": 1}


def test_every_page_of_a_long_list_is_read(account, monkeypatch):
    def get(url, params, **k):
        n = params["page"]
        link = f'<{url}?per_page=100&page=3>; rel="last"' if n < 3 else ""
        return _Resp([{"starred_at": "2026-01-01T00:00:00Z", "user": {"id": n, "login": f"u{n}"}}], link)

    monkeypatch.setattr(github_service, "_get", get)
    assert set(github_service.fetch_stargazers("alice/app")) == {1, 2, 3}
