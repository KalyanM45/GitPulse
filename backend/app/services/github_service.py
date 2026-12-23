import contextvars
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextvars import ContextVar
from datetime import date, datetime, timedelta, timezone
from typing import Callable

import logging

import requests
from requests.adapters import HTTPAdapter

from ..tenant import current

log = logging.getLogger(__name__)

# One pooled session for every GitHub call: syncs fetch up to 8 repos at once
# (repo_service._PARALLEL_REPOS), and a fresh connection per request costs a TLS
# handshake each time. The pool is a little larger so no thread waits on it.
_session = requests.Session()
_session.mount("https://", HTTPAdapter(pool_connections=4, pool_maxsize=16))

_MAX_RATE_WAIT = 60  # seconds: wait out a short secondary limit, give up on a long one


def _rate_limit_wait(resp: requests.Response) -> float | None:
    """Seconds to wait before retrying a 403/429 that GitHub sent because of a rate
    limit, or None when it isn't one (a real 403) or the wait is too long."""
    if resp.status_code not in (403, 429):
        return None
    retry_after = resp.headers.get("Retry-After")
    if retry_after and retry_after.isdigit():
        wait = float(retry_after)
    elif resp.headers.get("X-RateLimit-Remaining") == "0":
        reset = resp.headers.get("X-RateLimit-Reset", "")
        wait = max(0.0, float(reset) - time.time()) + 1 if reset.isdigit() else _MAX_RATE_WAIT + 1
    elif resp.status_code == 429:
        wait = 5.0
    else:
        return None
    return wait if wait <= _MAX_RATE_WAIT else None


def _request(method: str, url: str, retries: int = 2, **kw) -> requests.Response:
    """Send one GitHub request, waiting out short rate limits (up to `retries` times)."""
    for attempt in range(retries + 1):
        resp = _session.request(method, url, **kw)
        wait = _rate_limit_wait(resp) if attempt < retries else None
        if wait is None:
            return resp
        log.warning("GitHub rate limit on %s; retrying in %.0fs", url.split("?")[0], wait)
        time.sleep(wait)
    return resp


def _get(url: str, **kw) -> requests.Response:
    return _request("GET", url, **kw)


def _post(url: str, **kw) -> requests.Response:
    return _request("POST", url, **kw)

# Called before every GitHub request while a sync job runs (sync_runner), so the
# job can show it is still making progress. None outside a job.
on_request: ContextVar[Callable[[], None] | None] = ContextVar("gitpulse_on_github_request", default=None)


def _headers(token: str | None = None) -> dict:
    """Headers for the current user's GitHub token (or an explicit one). Every
    GitHub request builds these, so this is also where progress is reported."""
    hook = on_request.get()
    if hook:
        hook()
    return {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token or current().github_token}",
        "X-GitHub-Api-Version": "2022-11-28",
    }


def fetch_viewer(token: str) -> tuple[dict, set[str]]:
    """Who a token belongs to, and the scopes it was granted. Raises on a bad token."""
    resp = _get("https://api.github.com/user", headers=_headers(token), timeout=15)
    resp.raise_for_status()
    scopes = {x.strip() for x in resp.headers.get("X-OAuth-Scopes", "").split(",") if x.strip()}
    return resp.json(), scopes


def fetch_verified_emails(token: str) -> list[str]:
    """The email addresses GitHub has verified for a token's account, lowercased,
    primary first. Needs the `user:email` scope; without it, an empty list."""
    resp = _get("https://api.github.com/user/emails", headers=_headers(token), timeout=15)
    if resp.status_code in (403, 404):
        return []
    resp.raise_for_status()
    rows = [r for r in resp.json() if isinstance(r, dict) and r.get("verified") and r.get("email")]
    rows.sort(key=lambda r: not r.get("primary"))
    return [str(r["email"]).strip().lower() for r in rows]


def token_rejected(token: str) -> bool | None:
    """Ask GitHub directly whether a token still works, after some request got a 401.

    True: GitHub refuses it (revoked, expired, or replaced by newer tokens).
    False: it works, so that 401 was a one-off. None: GitHub couldn't be asked.
    """
    try:
        resp = _get("https://api.github.com/user", headers=_headers(token), timeout=15)
    except requests.RequestException:
        return None
    if resp.status_code == 401:
        return True
    return False if resp.ok else None


def _paginate(url: str, extra_params: dict = None) -> list[dict]:
    results, page = [], 1
    while True:
        params = {"per_page": 100, "page": page}
        if extra_params:
            params.update(extra_params)
        resp = _get(url, headers=_headers(), params=params, timeout=15)
        resp.raise_for_status()
        data = resp.json()
        results.extend(data or [])
        if len(data or []) < params["per_page"]:
            break  # a short page is the last one: no need to ask for an empty one
        page += 1
    return results


def fetch_all_followers() -> list[dict]:
    return _paginate(f"https://api.github.com/users/{current().github_login}/followers")


def fetch_all_following() -> list[dict]:
    if current().public_only:
        return _paginate(f"https://api.github.com/users/{current().github_login}/following")
    return _paginate("https://api.github.com/user/following")


def fetch_user_by_login(login: str) -> dict | None:
    """Returns None if the login no longer resolves (renamed or deleted account)."""
    resp = _get(f"https://api.github.com/users/{login}", headers=_headers(), timeout=15)
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    return resp.json()


def fetch_user_by_id(user_id: int) -> dict | None:
    """Resolve a user by immutable numeric id — survives username changes."""
    resp = _get(f"https://api.github.com/user/{user_id}", headers=_headers(), timeout=15)
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    return resp.json()


def fetch_my_profile() -> dict:
    # A tracked profile is read by login: /user would be the token owner's own.
    url = (f"https://api.github.com/users/{current().github_login}" if current().public_only
           else "https://api.github.com/user")
    resp = _get(url, headers=_headers(), timeout=15)
    resp.raise_for_status()
    p = resp.json()

    blog = (p.get("blog") or "").strip()
    if blog and not blog.startswith(("http://", "https://")):
        blog = f"https://{blog}"

    return {
        "id": p.get("id"),
        "login": p.get("login"),
        "name": p.get("name") or p.get("login"),
        "avatar_url": p.get("avatar_url"),
        "html_url": p.get("html_url"),
        "bio": p.get("bio"),
        "public_repos": p.get("public_repos", 0),
        "followers": p.get("followers", 0),
        "following": p.get("following", 0),
        # Everything below is optional on a GitHub profile — "" when unset, so the
        # UI can skip the row rather than render an empty slot.
        "company": p.get("company") or "",
        "location": p.get("location") or "",
        "blog": blog,
        "email": p.get("email") or "",
        "twitter_username": p.get("twitter_username") or "",
        "created_at": p.get("created_at"),
        "public_gists": p.get("public_gists", 0),
    }


def fetch_all_repos() -> list[dict]:
    if current().public_only:  # public repositories only, by login
        return _paginate(
            f"https://api.github.com/users/{current().github_login}/repos",
            {"type": "owner", "sort": "updated", "direction": "desc"},
        )
    return _paginate(
        "https://api.github.com/user/repos",
        {"type": "owner", "sort": "updated", "direction": "desc"},
    )


def fetch_repo_languages(full_name: str) -> dict:
    resp = _get(f"https://api.github.com/repos/{full_name}/languages", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json()


def fetch_repo_traffic_views(full_name: str) -> dict:
    resp = _get(f"https://api.github.com/repos/{full_name}/traffic/views", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json()


def fetch_repo_traffic_clones(full_name: str) -> dict:
    resp = _get(f"https://api.github.com/repos/{full_name}/traffic/clones", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json()


def fetch_repo_subscribers(full_name: str) -> int:
    resp = _get(f"https://api.github.com/repos/{full_name}", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json().get("subscribers_count", 0)


def fetch_repo_referrers(full_name: str) -> list:
    resp = _get(f"https://api.github.com/repos/{full_name}/traffic/popular/referrers", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json() or []


def fetch_repo_popular_paths(full_name: str) -> list:
    resp = _get(f"https://api.github.com/repos/{full_name}/traffic/popular/paths", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json() or []


def fetch_profile_readme(login: str) -> str | None:
    """The profile README (github.com/<login>/<login>), or None without one."""
    resp = _get(f"https://api.github.com/repos/{login}/{login}/readme",
                headers={**_headers(), "Accept": "application/vnd.github.raw+json"}, timeout=15)
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    return resp.text


def fetch_user_created_year() -> int:
    resp = _post(
        "https://api.github.com/graphql",
        headers={**_headers(), "Accept": "application/json"},
        json={"query": "query ($login: String!) { user(login: $login) { createdAt } }",
              "variables": {"login": current().github_login}}
        if current().public_only else {"query": "{ viewer { createdAt } }"},
        timeout=15,
    )
    resp.raise_for_status()
    data = resp.json()["data"]
    created = (data["user"] if current().public_only else data["viewer"])["createdAt"]  # "2019-03-15T10:30:00Z"
    return int(created[:4])


def fetch_contributions_graphql(username: str, year: int = None) -> dict:
    date_args = ""
    if year:
        date_args = f'(from: "{year}-01-01T00:00:00Z", to: "{year}-12-31T23:59:59Z")'

    query = (
        "query ($login: String!) { user(login: $login) {"
        " contributionsCollection" + date_args + " {"
        "  totalCommitContributions totalIssueContributions"
        "  totalPullRequestContributions totalPullRequestReviewContributions"
        "  restrictedContributionsCount"
        "  contributionCalendar { totalContributions weeks {"
        "    contributionDays { contributionCount date weekday } } } } } }"
    )
    resp = _post(
        "https://api.github.com/graphql",
        headers={**_headers(), "Accept": "application/json"},
        json={"query": query, "variables": {"login": username}},
        timeout=30,
    )
    resp.raise_for_status()
    result = resp.json()
    if "errors" in result:
        raise ValueError(result["errors"][0]["message"])
    col = result["data"]["user"]["contributionsCollection"]
    cal = col["contributionCalendar"]
    return {
        "total_contributions": cal["totalContributions"],
        "total_commits": col["totalCommitContributions"],
        "total_issues": col["totalIssueContributions"],
        "total_prs": col["totalPullRequestContributions"],
        "total_reviews": col["totalPullRequestReviewContributions"],
        "restricted": col.get("restrictedContributionsCount", 0),
        "weeks": cal["weeks"],
    }


def fetch_repo_commit_count(full_name: str) -> int:
    """
    Total commits on the default branch — the number GitHub shows on the repo page.

    Asking for one commit per page makes the `last` link's page number the commit
    count, so this is a single request instead of paging through every commit.

    (`stats/commit_activity` cannot answer this: it only covers the last 52 weeks.
    A repo with 111 lifetime commits and none this year reports 0 there.)
    """
    resp = _get(
        f"https://api.github.com/repos/{full_name}/commits",
        headers=_headers(),
        params={"per_page": 1},
        timeout=20,
    )
    # An empty repository has no commits and 409s rather than returning [].
    if resp.status_code == 409:
        return 0
    resp.raise_for_status()

    m = re.search(r'[?&]page=(\d+)>;\s*rel="last"', resp.headers.get("Link", ""))
    if m:
        return int(m.group(1))
    return len(resp.json())


def fetch_repo_branch_count(full_name: str) -> int:
    """Branch count via the pagination header — avoids pulling every branch object."""
    resp = _get(
        f"https://api.github.com/repos/{full_name}/branches",
        headers=_headers(),
        params={"per_page": 1},
        timeout=15,
    )
    resp.raise_for_status()

    # With per_page=1 the `last` link's page number IS the total count.
    link = resp.headers.get("Link", "")
    m = re.search(r'[?&]page=(\d+)>;\s*rel="last"', link)
    if m:
        return int(m.group(1))
    return len(resp.json())


def fetch_user_profiles(logins: list[str]) -> dict[str, str]:
    """
    Display names for many users at once.

    The REST followers/following lists carry only `login` — no name. Fetching
    /users/{login} one at a time would be 1,200+ requests; GraphQL aliases let us
    ask for ~100 users per request instead. Returns {login: name}, skipping any
    user whose name is unset.
    """
    names: dict[str, str] = {}

    for i in range(0, len(logins), 100):
        chunk = logins[i : i + 100]
        # Aliases must be valid GraphQL names; logins can contain '-'.
        fields = " ".join(
            f'u{n}: user(login: "{login}") {{ login name }}' for n, login in enumerate(chunk)
        )
        resp = _post(
            "https://api.github.com/graphql",
            headers={**_headers(), "Accept": "application/json"},
            json={"query": f"{{ {fields} }}"},
            timeout=30,
        )
        resp.raise_for_status()
        payload = resp.json()

        # A deleted/suspended account returns null for its alias plus a top-level
        # error — the other aliases in the batch still resolve, so don't bail out.
        for value in (payload.get("data") or {}).values():
            if value and value.get("name"):
                names[value["login"]] = value["name"]

    return names


def _user_cards_batch(chunk: list[str], token: str | None) -> dict[str, dict | None]:
    fields = " ".join(
        f"u{n}: user(login: {json.dumps(login)}) {{ login company location email followers {{ totalCount }}"
        f" following {{ totalCount }} repositories(ownerAffiliations: OWNER, privacy: PUBLIC) {{ totalCount }}"
        f" contributionsCollection {{ totalCommitContributions }} }}"
        for n, login in enumerate(chunk)
    )
    resp = _post(
        "https://api.github.com/graphql",
        headers={**_headers(token), "Accept": "application/json"},
        json={"query": f"{{ {fields} }}"},
        timeout=60,
    )
    resp.raise_for_status()
    payload = resp.json()
    data = payload.get("data") or {}
    missing = {
        e["path"][0] for e in payload.get("errors") or []
        if e.get("type") == "NOT_FOUND" and e.get("path")
    }
    cards: dict[str, dict | None] = {}
    for n, login in enumerate(chunk):
        v = data.get(f"u{n}")
        if v:
            cards[login.lower()] = {
                "followers_count": ((v.get("followers") or {}).get("totalCount")) or 0,
                "commits_year": ((v.get("contributionsCollection") or {}).get("totalCommitContributions")) or 0,
                "company": (v.get("company") or "").strip(),
                "location": (v.get("location") or "").strip(),
                # Only the email they made public on their profile; empty otherwise.
                "email": (v.get("email") or "").strip(),
                "following_count": ((v.get("following") or {}).get("totalCount")) or 0,
                "public_repos": ((v.get("repositories") or {}).get("totalCount")) or 0,
            }
        elif f"u{n}" in missing:
            cards[login.lower()] = None
    return cards


# Follower-detail batches asked at once: four keep a sync's 21 requests to about
# 20 s, well inside GitHub's limits on concurrent requests.
CARD_PARALLEL = 4


def fetch_user_cards(logins: list[str], token: str | None = None,
                     on_batch: Callable[[int, int, str], None] | None = None) -> dict[str, dict | None]:
    """Public profile figures for many users at once (GraphQL aliases): follower
    and following counts, public repositories, company, location, public email and
    public commits in the last 12 months. Keyed by
    the login asked for, lower-cased; None for an account that no longer exists.
    A user GitHub couldn't answer for this time is left out, to be asked again.

    12 a request: the commit count is costly for GitHub to work out. At 50 it
    refuses part of the query ("Resource limits for this query exceeded"), and 25
    often times out (502 after about 11 s), while 12 answers in about 4 s. A batch
    that still times out is split in half and asked again, and what still fails
    waits for the next sync. Each request costs 1 GraphQL point of 5,000 an hour.

    CARD_PARALLEL batches are asked at once (each thread in a copy of this
    context, so it uses this sync's token). on_batch(done, total, login) reports
    users answered so far, as batches finish."""
    cards: dict[str, dict | None] = {}

    def ask(chunk: list[str]) -> dict[str, dict | None]:
        try:
            return _user_cards_batch(chunk, token)
        except (requests.HTTPError, requests.Timeout, requests.ConnectionError) as e:
            status = getattr(getattr(e, "response", None), "status_code", None)
            if status is not None and status < 500:
                raise  # 401 and the like: the token is the problem, not the load.
            if len(chunk) > 1:
                half = len(chunk) // 2
                return {**ask(chunk[:half]), **ask(chunk[half:])}
            log.warning("GitHub couldn't answer for %d users; asking again next sync.", len(chunk))
            return {}

    chunks = [logins[i : i + 12] for i in range(0, len(logins), 12)]
    done = 0
    with ThreadPoolExecutor(max_workers=CARD_PARALLEL, thread_name_prefix="cards") as pool:
        futures = {pool.submit(contextvars.copy_context().run, ask, c): c for c in chunks}
        for fut in as_completed(futures):
            cards.update(fut.result())
            done += len(futures[fut])
            if on_batch:
                on_batch(done, len(logins), futures[fut][0])
    return cards


def fetch_repo_commit_activity(full_name: str, retries: int = 3) -> list | None:
    """
    Weekly commit activity for the last year.

    GitHub answers 202 with an EMPTY body the first time it's asked — it computes
    the statistics asynchronously and expects you to come back. Returning [] for
    that is a trap: the caller can't tell "no commits" from "not ready yet", and
    writing 0 destroys the real number.

    Returns None when the stats genuinely aren't available, so the caller can keep
    whatever it already had. Only [] means "really no activity".
    """
    for attempt in range(retries):
        resp = _get(
            f"https://api.github.com/repos/{full_name}/stats/commit_activity",
            headers=_headers(),
            timeout=30,
        )
        if resp.status_code == 202:
            # Give GitHub a moment to finish, then ask again.
            time.sleep(2 * (attempt + 1))
            continue
        resp.raise_for_status()
        if resp.status_code == 204 or not resp.content:
            return []  # 204: an empty repository, so genuinely no activity
        return resp.json() or []

    return None


def _graphql(query: str, variables: dict | None = None, timeout: int = 45) -> dict:
    """POST one GraphQL query. Returns `data`; partial errors (one deleted repo in a
    batch) are tolerated as long as some data came back."""
    resp = _post(
        "https://api.github.com/graphql",
        headers={**_headers(), "Accept": "application/json"},
        json={"query": query, "variables": variables or {}},
        timeout=timeout,
    )
    resp.raise_for_status()
    payload = resp.json()
    if payload.get("data") is None and payload.get("errors"):
        raise ValueError(payload["errors"][0].get("message", "GraphQL error"))
    return payload.get("data") or {}


# Per repository: open work (with who spoke last, to tell what is waiting for the
# owner), recent closed issues and merged pull requests (for median times), releases
# with their download counts, and the license. Open lists are capped at 30 each:
# enough to find what needs a reply without making the query expensive.
_HEALTH_FIELDS = """
  nameWithOwner
  licenseInfo { spdxId name }
  openIssues: issues(states: OPEN) { totalCount }
  openPrs: pullRequests(states: OPEN) { totalCount }
  issueList: issues(states: OPEN, first: 30, orderBy: {field: UPDATED_AT, direction: DESC}) {
    nodes { number title url createdAt updatedAt
      author { __typename login }
      comments(last: 1) { totalCount nodes { createdAt author { __typename login } } } }
  }
  prList: pullRequests(states: OPEN, first: 30, orderBy: {field: UPDATED_AT, direction: DESC}) {
    nodes { number title url createdAt updatedAt isDraft
      author { __typename login }
      comments(last: 1) { totalCount nodes { createdAt author { __typename login } } }
      reviews(last: 1) { nodes { createdAt author { __typename login } } } }
  }
  closedIssues: issues(states: CLOSED, first: 30, orderBy: {field: UPDATED_AT, direction: DESC}) {
    nodes { createdAt closedAt author { __typename login } }
  }
  mergedPrs: pullRequests(states: MERGED, first: 30, orderBy: {field: UPDATED_AT, direction: DESC}) {
    nodes { createdAt mergedAt author { __typename login } mergedBy { login } }
  }
  releases(first: 20, orderBy: {field: CREATED_AT, direction: DESC}) {
    totalCount
    nodes { tagName name publishedAt url isPrerelease
      releaseAssets(first: 30) { nodes { downloadCount } } }
  }
  forks(first: 30, orderBy: {field: PUSHED_AT, direction: DESC}) {
    nodes { nameWithOwner url createdAt pushedAt stargazerCount }
  }
"""


def fetch_repos_health(full_names: list[str], batch: int = 8) -> dict[str, dict]:
    """Issues, pull requests, releases and license for many repositories, a few per
    GraphQL request (aliases). Returns {full_name: raw repository data}; a repository
    GitHub can't return (deleted, no access) is simply missing."""
    out: dict[str, dict] = {}
    for i in range(0, len(full_names), batch):
        chunk = full_names[i:i + batch]
        parts, variables, decls = [], {}, []
        for n, full in enumerate(chunk):
            owner, name = full.split("/", 1)
            variables[f"o{n}"], variables[f"n{n}"] = owner, name
            decls.append(f"$o{n}: String!, $n{n}: String!")
            parts.append(f"r{n}: repository(owner: $o{n}, name: $n{n}) {{ {_HEALTH_FIELDS} }}")
        query = f"query ({', '.join(decls)}) {{ {' '.join(parts)} }}"
        data = _graphql(query, variables, timeout=60)
        for value in data.values():
            if value and value.get("nameWithOwner"):
                out[value["nameWithOwner"]] = value
    return out


def fetch_star_history(full_name: str) -> dict[date, int]:
    """Stars per day since the repository was created, days without any left out.
    Counts the people who star it now, whatever their number: one request covers
    30 weeks. Weeks come newest first, each a start time and seven daily counts."""
    per_day: dict[date, int] = {}
    for page in range(1, 101):
        resp = _get(f"https://api.github.com/repos/{full_name}/stargazers/history",
                    headers=_headers(), params={"per_page": 30, "page": page}, timeout=20)
        resp.raise_for_status()
        weeks = resp.json() or []
        for w in weeks:
            # Half a day in, so a week that starts a few hours off midnight UTC
            # still gives the right dates.
            start = datetime.fromtimestamp(w["week"], timezone.utc) + timedelta(hours=12)
            for i, n in enumerate(w["days"]):
                if n:
                    per_day[(start + timedelta(days=i)).date()] = n
        if len(weeks) < 30:
            break
    return per_day


def _unix(ts: str) -> int:
    return int(datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp())


def fetch_newest_stars(full_names: list[str], batch: int = 10) -> dict[str, tuple[int, dict, bool]]:
    """Each repository's star count, its newest 50 stars as {id: (unix time, login)},
    and whether there are more than those. Ten repositories a request; one GitHub
    can't return is missing."""
    out: dict[str, tuple[int, dict, bool]] = {}
    for i in range(0, len(full_names), batch):
        chunk = full_names[i:i + batch]
        parts, variables, decls = [], {}, []
        for n, full in enumerate(chunk):
            variables[f"o{n}"], variables[f"n{n}"] = full.split("/", 1)
            decls.append(f"$o{n}: String!, $n{n}: String!")
            parts.append(f"r{n}: repository(owner: $o{n}, name: $n{n}) {{ stargazers(first: 50, "
                         "orderBy: {field: STARRED_AT, direction: DESC}) { totalCount pageInfo { hasNextPage } "
                         "edges { starredAt node { databaseId login } } } }")
        data = _graphql(f"query ({', '.join(decls)}) {{ {' '.join(parts)} }}", variables, timeout=60)
        for n, full in enumerate(chunk):
            sg = (data.get(f"r{n}") or {}).get("stargazers")
            if sg:
                stars = {e["node"]["databaseId"]: (_unix(e["starredAt"]), e["node"]["login"])
                         for e in sg["edges"] if e and e.get("node") and e["node"].get("databaseId")}
                out[full] = (sg["totalCount"], stars, sg["pageInfo"]["hasNextPage"])
    return out


# Pages of a stargazer list asked for at once.
STAR_PARALLEL = 6


def fetch_stargazers(full_name: str) -> dict[int, tuple[int, str]]:
    """Everyone who stars a repository now: {id: (unix time, login)}. One request
    per 100 stars. The `star+json` media type adds the time."""
    def page(n: int) -> tuple[list[dict], int]:
        resp = _get(f"https://api.github.com/repos/{full_name}/stargazers",
                    headers={**_headers(), "Accept": "application/vnd.github.star+json"},
                    params={"per_page": 100, "page": n}, timeout=20)
        resp.raise_for_status()
        last = re.search(r'[?&]page=(\d+)[^>]*>;\s*rel="last"', resp.headers.get("Link", ""))
        return resp.json() or [], int(last.group(1)) if last else n

    rows, last = page(1)
    if last > 1:
        with ThreadPoolExecutor(max_workers=STAR_PARALLEL, thread_name_prefix="stars") as pool:
            futures = [pool.submit(contextvars.copy_context().run, page, n) for n in range(2, last + 1)]
            for f in futures:
                rows = rows + f.result()[0]
    return {r["user"]["id"]: (_unix(r["starred_at"]), r["user"]["login"])
            for r in rows if r.get("user") and r.get("starred_at")}


def fetch_contributions_by_repository(username: str) -> list[dict]:
    """Where the last 12 months of contributions went, per repository, including
    organization and other people's repositories. Private repositories you have no
    access to come back without a name and are left out."""
    query = """
    query ($login: String!) { user(login: $login) { contributionsCollection {
      commitContributionsByRepository(maxRepositories: 25) {
        repository { nameWithOwner url isPrivate isFork owner { login } }
        contributions { totalCount } }
      pullRequestContributionsByRepository(maxRepositories: 25) {
        repository { nameWithOwner url isPrivate isFork owner { login } }
        contributions { totalCount } }
      issueContributionsByRepository(maxRepositories: 25) {
        repository { nameWithOwner url isPrivate isFork owner { login } }
        contributions { totalCount } }
      pullRequestReviewContributionsByRepository(maxRepositories: 25) {
        repository { nameWithOwner url isPrivate isFork owner { login } }
        contributions { totalCount } }
    } } }
    """
    data = _graphql(query, {"login": username})
    coll = ((data.get("user") or {}).get("contributionsCollection")) or {}
    kinds = {
        "commitContributionsByRepository": "commits",
        "pullRequestContributionsByRepository": "prs",
        "issueContributionsByRepository": "issues",
        "pullRequestReviewContributionsByRepository": "reviews",
    }
    repos: dict[str, dict] = {}
    for key, kind in kinds.items():
        for row in coll.get(key) or []:
            repo = row.get("repository") or {}
            name = repo.get("nameWithOwner")
            if not name:
                continue
            entry = repos.setdefault(name, {
                "name": name,
                "url": repo.get("url", ""),
                "owner": (repo.get("owner") or {}).get("login", ""),
                "is_private": bool(repo.get("isPrivate")),
                "commits": 0, "prs": 0, "issues": 0, "reviews": 0,
            })
            entry[kind] += (row.get("contributions") or {}).get("totalCount", 0)
    for e in repos.values():
        e["total"] = e["commits"] + e["prs"] + e["issues"] + e["reviews"]
    return sorted(repos.values(), key=lambda e: -e["total"])


# ── Search: counts, ranks and commit times (Year in Pulse) ──────────────────
# GitHub's search API allows 30 requests a minute, so searches are spaced out.
# Its counts come from the search index, which misses some accounts, so a rank
# worked out from one is close rather than exact.

SEARCH_GAP = 2.1  # seconds between search requests
_last_search = 0.0
_search_lock = threading.Lock()


def _search(kind: str, q: str, **params) -> dict:
    global _last_search
    with _search_lock:
        wait = _last_search + SEARCH_GAP - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        _last_search = time.monotonic()
    resp = _get(f"https://api.github.com/search/{kind}", headers=_headers(),
                params={"q": q, **params}, timeout=30)
    resp.raise_for_status()
    return resp.json()


def search_count(kind: str, q: str) -> int:
    """How many users or repositories match a search query."""
    return int(_search(kind, q, per_page=1).get("total_count") or 0)


def search_users(q: str, first: int = 100) -> tuple[int, list[dict]]:
    """Accounts matching a user search, with their follower counts (REST search
    leaves those out, so this goes through GraphQL). Paced like the other searches.
    Returns the match count and up to `first` accounts, in search order."""
    global _last_search
    with _search_lock:
        wait = _last_search + SEARCH_GAP - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        _last_search = time.monotonic()
    data = _graphql(
        """query($q: String!, $n: Int!) { search(query: $q, type: USER, first: $n) {
             userCount nodes { ... on User { login name avatarUrl(size: 64) followers { totalCount } } } } }""",
        {"q": q, "n": first},
    )
    found = data.get("search") or {}
    users = [{"login": u["login"], "name": u.get("name") or None, "avatar_url": u.get("avatarUrl"),
              "followers": int((u.get("followers") or {}).get("totalCount") or 0)}
             for u in found.get("nodes") or [] if u and u.get("login")]
    return int(found.get("userCount") or 0), users


def search_commits(login: str, start: str, end: str, max_pages: int = 10) -> tuple[list[dict], bool]:
    """A user's commits authored between two dates (inclusive, YYYY-MM-DD), as
    {sha, at, repo}. `at` keeps the author's own time-zone offset. Search lists a
    commit once per fork or mirror it is in, so results are deduplicated by sha.
    Returns the commits and whether the search had more than it returned."""
    seen: dict[str, dict] = {}
    total = 0
    for page in range(1, max_pages + 1):
        data = _search("commits", f"author:{login} author-date:{start}..{end}",
                       per_page=100, page=page, sort="author-date", order="asc")
        items = data.get("items") or []
        total = int(data.get("total_count") or 0)
        for it in items:
            sha = it.get("sha")
            at = ((it.get("commit") or {}).get("author") or {}).get("date")
            if sha and at and sha not in seen:
                repo = it.get("repository") or {}
                seen[sha] = {"sha": sha, "at": at, "repo": repo.get("full_name") or repo.get("name") or ""}
        # Search serves at most 1,000 results a query.
        if len(items) < 100 or page * 100 >= min(total, 1000):
            return list(seen.values()), False
    return list(seen.values()), page * 100 < min(total, 1000)


def fetch_newest_user_id(hint: int = 0) -> int:
    """The highest account id on GitHub: a binary search over /users?since=N,
    which lists accounts with an id above N. About 30 cheap requests."""
    def any_after(n: int) -> int | None:
        resp = _get("https://api.github.com/users", headers=_headers(),
                    params={"since": n, "per_page": 1}, timeout=15)
        resp.raise_for_status()
        rows = resp.json()
        return rows[0]["id"] if rows else None

    lo = max(0, hint)
    if any_after(lo) is None:
        lo = 0
    # Step up from the last known id until past the newest, doubling the step.
    step = 1 << 20
    hi = lo + step
    while any_after(hi) is not None:
        lo, step = hi, step * 2
        hi = lo + step
    # The newest id is above lo and at most hi.
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if any_after(mid) is None:
            hi = mid
        else:
            lo = mid
    return hi


def fetch_year_commit_repos(login: str, year: int) -> list[dict]:
    """Commits per repository in a calendar year, most first: {name, owner, private, commits}."""
    query = """
    query ($login: String!, $from: DateTime!, $to: DateTime!) { user(login: $login) {
      contributionsCollection(from: $from, to: $to) {
        commitContributionsByRepository(maxRepositories: 10) {
          repository { name isPrivate owner { login } }
          contributions { totalCount } } } } }
    """
    data = _graphql(query, {"login": login, "from": f"{year}-01-01T00:00:00Z", "to": f"{year}-12-31T23:59:59Z"})
    rows = (((data.get("user") or {}).get("contributionsCollection") or {})
            .get("commitContributionsByRepository")) or []
    out = [{
        "name": (r.get("repository") or {}).get("name") or "",
        "owner": ((r.get("repository") or {}).get("owner") or {}).get("login") or "",
        "private": bool((r.get("repository") or {}).get("isPrivate")),
        "commits": (r.get("contributions") or {}).get("totalCount") or 0,
    } for r in rows]
    return sorted([r for r in out if r["name"]], key=lambda r: -r["commits"])
