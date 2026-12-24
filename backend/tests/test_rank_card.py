"""Rank cards: public, one or two GitHub requests, and never more than is true."""

from datetime import datetime, timedelta, timezone

import mongomock
import pytest
import requests
from fastapi.testclient import TestClient

from app import database
from app.main import app
from app.services import developers_service as devs
from app.services import github_service as gh
from app.services import rank_card_service as cards

NOW = datetime.now(timezone.utc)
WORLD, INDIA = 1_000_000, 10_000


class Reply:
    def __init__(self, body=None, status=200, headers=None):
        self.body, self.status_code, self.headers, self.ok = body, status, headers or {}, status < 400

    def json(self):
        if self.body is None:
            raise ValueError("not json")
        return self.body


class GitHub:
    """Answers profiles, and counts as if N followers or more were held by whole/(N+1) people."""

    def __init__(self):
        self.calls, self.keys, self.next = [], [], []
        self.people = {}

    def person(self, login, followers, location=None, id=7, stars=(5, 3), repos=None):
        self.people[login.lower()] = {
            "databaseId": id, "login": login, "location": location, "createdAt": "2019-03-15T10:30:00Z",
            "followers": {"totalCount": followers},
            "contributionsCollection": {"contributionCalendar": {"totalContributions": 321}},
            "repositories": {"totalCount": repos or len(stars), "nodes": [{"stargazerCount": s} for s in stars]}}

    def count(self, q):
        whole = INDIA if "location:" in q else WORLD
        if ".." in q:
            return 40
        if "followers:>=" in q:
            return whole // (int(q.split(">=")[1].split()[0]) + 1)
        if "followers:>" in q:
            return whole // (int(q.split(":>")[1].split()[0]) + 2)
        return whole

    def __call__(self, url, headers, json, timeout, retries):
        assert retries == 0  # a visitor is waiting: never sit out a rate limit
        self.calls.append(json)
        self.keys.append(headers["Authorization"].split()[1])
        if self.next:
            r = self.next.pop(0)
            if isinstance(r, Exception):
                raise r
            return r
        v = json["variables"]
        if "login" in v:
            u = self.people.get(v["login"].lower())
            return Reply({"data": {"user": u}} if u else {"data": {"user": None}, "errors": [{"type": "NOT_FOUND"}]})
        return Reply({"data": {f"c{k[1:]}": {"userCount": self.count(q)} for k, q in v.items()}})


@pytest.fixture
def github(monkeypatch):
    database._client = mongomock.MongoClient(tz_aware=False)
    devs._boards.clear()
    fake = GitHub()
    monkeypatch.setattr(gh, "_post", fake)
    monkeypatch.setattr(cards, "RANKS_GITHUB_KEYS", ["main", "backup"])
    yield fake
    database._client = None


@pytest.fixture
def web(github):
    return TestClient(app, raise_server_exceptions=False)


def get(web, login="octo", ip="1.1.1.1"):
    return web.get(f"/api/rank-card/{login}", headers={"x-forwarded-for": ip})


def test_a_card_needs_no_sign_in_and_two_requests(web, github):
    github.person("Octo", 9, "Bengaluru, India")
    r = get(web)
    assert r.status_code == 200 and len(github.calls) == 2
    c = r.json()
    assert (c["login"], c["followers"], c["stars"], c["stars_more"], c["contributions"], c["since"]) == ("Octo", 9, 8, False, 321, 2019)
    assert c["world"] == {"rank": WORLD // 11 + 1, "top": 10}
    assert c["country"] == {"name": "India", "code": "IN", "rank": INDIA // 11 + 1, "top": 10}
    assert set(c) == {"login", "avatar_url", "followers", "stars", "stars_more", "contributions", "since", "world", "country"}


def test_the_second_visit_and_any_spelling_ask_github_nothing(web, github):
    github.person("Octo", 9)
    get(web), get(web, "OCTO"), get(web, "octo", "2.2.2.2")
    assert len(github.calls) == 2


def test_counts_are_shared_by_people_with_as_many_followers(web, github):
    for i, n in enumerate(("a1", "a2", "a3")):
        github.person(n, 9, "India", id=i + 1)
        assert get(web, n).status_code == 200
    assert len(github.calls) == 4  # three profiles, one set of counts


def test_an_old_card_is_made_again(web, github):
    github.person("Octo", 9)
    get(web)
    database.get_db()["rank_cards"].update_one({}, {"$set": {"expires_at": NOW - timedelta(minutes=1)}})
    github.person("Octo", 99)
    assert get(web).json()["followers"] == 99


def test_no_followers_gets_no_percentage(web, github):
    github.person("Octo", 0, "India", stars=())
    c = get(web).json()
    assert c["world"] is None and c["country"] is None and c["stars"] == 0 and len(github.calls) == 1


@pytest.mark.parametrize("location", [None, "", "Earth", "Remote", "🚀", "a" * 300, 'x" OR type:org'])
def test_without_a_country_only_the_world(web, github, location):
    github.person("Octo", 9, location)
    c = get(web).json()
    assert c["world"]["top"] == 10 and c["country"] is None


def test_the_place_in_the_country_is_the_ranks_pages(web, github):
    db = database.get_db()
    db["github_meta"].insert_one({"_id": "developers", "finished_at": NOW})
    db["developers"].insert_many([{"_id": i, "login": f"p{i}", "followers": 500 + i, "cc": "IN"} for i in range(1, 201)])
    github.person("Big", 650, "India", id=150)
    github.person("Small", 20, "India", id=9999)
    assert get(web, "Big").json()["country"]["rank"] == 51
    assert get(web, "Small").json()["country"]["rank"] == 200 + 40 + 1


def test_a_small_country_has_a_place_but_no_percentage(web, github, monkeypatch):
    monkeypatch.setattr(cards, "MIN_COUNTRY", INDIA + 1)
    github.person("Octo", 9, "India")
    assert get(web).json()["country"]["top"] is None


@pytest.mark.parametrize("part,whole,want", [
    (2250538, 256833226, 1), (20287316, 256833226, 8), (22, 1000, 3), (1, 100, 1), (101, 10000, 2), (5, 1000, 0.5),
    (51, 100000, 0.1), (3, 1000, 0.5), (1, 10**9, 0.01), (100, 100, 100), (0, 10, None), (5, 0, None), (11, 10, None)])
def test_top_percent_never_says_too_much(part, whole, want):
    got = cards.top(part, whole)
    assert got == want and (got is None or got >= 100 * part / whole)


@pytest.mark.parametrize("login", ["-a", "a b", "a_b", "a" * 40, "ä", "a.b", "%00", "a%22", "$ne", "a%0A"])
def test_what_cannot_be_a_username_never_reaches_github(web, github, login):
    assert get(web, login).status_code == 404 and not github.calls


def test_unknown_people_and_organizations_are_remembered_briefly(web, github):
    r = get(web, "nobody")
    assert r.status_code == 404 and r.json()["detail"]["code"] == "no_such_user"
    get(web, "nobody")
    assert len(github.calls) == 1


def test_one_visitor_cannot_use_it_all_up(web, github):
    for i in range(cards.PER_VISITOR + 1):
        github.person(f"u{i}", 9, id=i + 1)
    codes = [get(web, f"u{i}").status_code for i in range(cards.PER_VISITOR + 1)]
    r = get(web, "new-one")
    assert codes == [200] * cards.PER_VISITOR + [429]
    assert r.json()["detail"]["code"] == "too_many" and 1 <= int(r.headers["retry-after"]) <= 60
    assert get(web, "u0").status_code == 200  # a card already made still opens
    assert get(web, f"u{cards.PER_VISITOR}", "2.2.2.2").status_code == 200


def test_a_crowd_is_put_in_line(web, github, monkeypatch):
    monkeypatch.setattr(cards, "PER_MINUTE", 3)
    for i in range(5):
        github.person(f"u{i}", 9, id=i + 1)
    rs = [get(web, f"u{i}", f"3.3.3.{i}") for i in range(5)]
    assert [r.status_code for r in rs] == [200] * 3 + [429] * 2 and rs[-1].json()["detail"]["code"] == "busy"


@pytest.mark.parametrize("reply,wait", [
    (Reply({}, 403, {"Retry-After": "90"}), 90), (Reply({}, 429), 60), (Reply({}, 403), 60),
    (Reply({"errors": [{"type": "RATE_LIMITED"}]}), 60)])
def test_when_github_asks_for_a_pause_nobody_asks_again(web, github, reply, wait):
    github.person("Octo", 9)
    github.next = [reply]
    r = get(web)
    assert r.status_code == 429 and r.json()["detail"]["wait"] == wait
    assert get(web, "other", "2.2.2.2").status_code == 429 and len(github.calls) == 1
    database.get_db()["github_meta"].update_one({"_id": "rank_cards"}, {"$set": {"paused_until": NOW - timedelta(seconds=1)}})
    assert get(web).status_code == 200


@pytest.mark.parametrize("reply", [
    requests.Timeout(), requests.ConnectionError(), Reply({}, 502), Reply(None), Reply({"data": None, "errors": [{"message": "x"}]}),
    Reply({"data": {"user": {}}, "errors": [{"type": "SOMETHING"}]})])
def test_a_failing_github_is_try_again_and_nothing_is_kept(web, github, reply):
    github.person("Octo", 9)
    github.next = [reply]
    assert get(web).status_code == 429 and database.get_db()["rank_cards"].count_documents({}) == 0
    assert get(web).status_code == 200


def test_a_refused_key_gives_way_to_the_backup(web, github):
    github.person("Octo", 9)
    github.next = [Reply({}, 401)]
    assert get(web).status_code == 200 and github.keys[:2] == ["main", "backup"]


def test_a_search_that_gave_up_is_never_a_rank(web, github, monkeypatch):
    github.person("Octo", 9)
    monkeypatch.setattr(github, "count", lambda q: 0)
    assert get(web).status_code == 429 and database.get_db()["rank_counts"].count_documents({}) == 0


def test_more_than_a_hundred_repositories_says_so(web, github):
    github.person("Octo", 9, stars=(9, 1), repos=140)
    assert get(web).json()["stars_more"] is True


def test_only_reading_is_possible(web):
    assert web.post("/api/rank-card/octo").status_code == 405


def test_everything_stored_deletes_itself(web, github):
    from app.indexes import ensure_indexes

    github.person("Octo", 9, "India")
    get(web)
    ensure_indexes()
    db = database.get_db()
    for name in ("rank_cards", "rank_counts"):
        assert db[name].index_information()["expires_at_1"]["expireAfterSeconds"] == 0
        assert db[name].count_documents({"expires_at": {"$exists": False}}) == 0
