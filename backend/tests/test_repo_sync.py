"""The repository sync fetches several repositories at once: each thread must use
the syncing account's token, and the results must be stored as they were before."""

import threading
import time

import mongomock
import pytest

from app import database, tenant
from app.services import github_service, repo_service
from app.tenant import Tenant
from bson import ObjectId


@pytest.fixture
def account(monkeypatch):
    monkeypatch.setattr(database, "_client", mongomock.MongoClient(), raising=False)
    monkeypatch.setattr(database, "get_db", lambda: database._client["test"])
    return Tenant(user_id=ObjectId(), github_id=1, github_login="alice", github_token="tok-alice")


def test_repositories_are_fetched_in_parallel_with_the_right_token(monkeypatch, account):
    names = [f"r{i}" for i in range(20)]
    monkeypatch.setattr(repo_service, "fetch_all_repos", lambda: [
        {"name": n, "full_name": f"alice/{n}", "html_url": "", "stargazers_count": i, "forks_count": 0}
        for i, n in enumerate(names)])

    seen_tokens, threads, in_flight, peak = set(), set(), [0], [0]
    lock = threading.Lock()

    def github(result):
        def fn(full_name):
            # What every real GitHub call does: read the token of the account in scope.
            seen_tokens.add(github_service._headers()["Authorization"])
            threads.add(threading.get_ident())
            with lock:
                in_flight[0] += 1
                peak[0] = max(peak[0], in_flight[0])
            time.sleep(0.01)
            with lock:
                in_flight[0] -= 1
            if full_name == "alice/r3" and result == "branches":
                raise RuntimeError("GitHub hiccup")
            return {"views": {"count": 5, "uniques": 2, "views": []},
                    "clones": {"count": 1, "uniques": 1, "clones": []},
                    "activity": [{"total": 2}], "commits": 7, "branches": 2, "watchers": 1,
                    "languages": {"Python": 10}, "referrers": [], "paths": []}[result]
        return fn

    for attr, key in [("fetch_repo_languages", "languages"), ("fetch_repo_traffic_views", "views"),
                      ("fetch_repo_traffic_clones", "clones"), ("fetch_repo_commit_activity", "activity"),
                      ("fetch_repo_commit_count", "commits"), ("fetch_repo_branch_count", "branches"),
                      ("fetch_repo_subscribers", "watchers"), ("fetch_repo_referrers", "referrers"),
                      ("fetch_repo_popular_paths", "paths")]:
        monkeypatch.setattr(repo_service, attr, github(key))

    progress = []
    with tenant.use(account):
        # r3 had 9 branches before: a failed call keeps it rather than writing 0.
        repo_service.get_db()["repo_snapshots"].insert_one({"name": "r3", "branches": 9, "stars": 3})
        out = repo_service.sync_repos(on_repo=lambda done, total, name: progress.append((done, total)))
        stored = {d["name"]: d for d in repo_service.get_db()["repo_snapshots"].find()}

    assert seen_tokens == {"Bearer tok-alice"}
    assert len(threads) > 1 and peak[0] > 1  # really ran side by side
    assert peak[0] <= repo_service._PARALLEL_REPOS * 9
    assert out["total_repos"] == 20 and out["traffic_ok"] == 20
    assert set(stored) == set(names)
    assert stored["r5"]["commits_total"] == 7 and stored["r5"]["traffic_views_total"] == 5
    assert stored["r5"]["commits_last_year"] == 2 and stored["r5"]["stars"] == 5
    assert stored["r3"]["branches"] == 9
    assert progress[0] == (0, 20) and progress[-1] == (20, 20)
    assert [d for d, _ in progress] == list(range(21))
