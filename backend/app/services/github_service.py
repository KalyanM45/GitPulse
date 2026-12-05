import re
import time
from contextvars import ContextVar
from typing import Callable

import requests

from ..tenant import current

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
    resp = requests.get("https://api.github.com/user", headers=_headers(token), timeout=15)
    resp.raise_for_status()
    scopes = {x.strip() for x in resp.headers.get("X-OAuth-Scopes", "").split(",") if x.strip()}
    return resp.json(), scopes


def token_rejected(token: str) -> bool | None:
    """Ask GitHub directly whether a token still works, after some request got a 401.

    True: GitHub refuses it (revoked, expired, or replaced by newer tokens).
    False: it works, so that 401 was a one-off. None: GitHub couldn't be asked.
    """
    try:
        resp = requests.get("https://api.github.com/user", headers=_headers(token), timeout=15)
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
        resp = requests.get(url, headers=_headers(), params=params, timeout=15)
        resp.raise_for_status()
        data = resp.json()
        if not data:
            break
        results.extend(data)
        page += 1
    return results


def fetch_all_followers() -> list[dict]:
    return _paginate(f"https://api.github.com/users/{current().github_login}/followers")


def fetch_all_following() -> list[dict]:
    return _paginate("https://api.github.com/user/following")


def fetch_user_by_login(login: str) -> dict | None:
    """Returns None if the login no longer resolves (renamed or deleted account)."""
    resp = requests.get(f"https://api.github.com/users/{login}", headers=_headers(), timeout=15)
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    return resp.json()


def fetch_user_by_id(user_id: int) -> dict | None:
    """Resolve a user by immutable numeric id — survives username changes."""
    resp = requests.get(f"https://api.github.com/user/{user_id}", headers=_headers(), timeout=15)
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    return resp.json()


def fetch_my_profile() -> dict:
    resp = requests.get("https://api.github.com/user", headers=_headers(), timeout=15)
    resp.raise_for_status()
    p = resp.json()

    blog = (p.get("blog") or "").strip()
    if blog and not blog.startswith(("http://", "https://")):
        blog = f"https://{blog}"

    return {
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
    return _paginate(
        "https://api.github.com/user/repos",
        {"type": "owner", "sort": "updated", "direction": "desc"},
    )


def fetch_repo_languages(full_name: str) -> dict:
    resp = requests.get(f"https://api.github.com/repos/{full_name}/languages", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json()


def fetch_repo_traffic_views(full_name: str) -> dict:
    resp = requests.get(f"https://api.github.com/repos/{full_name}/traffic/views", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json()


def fetch_repo_traffic_clones(full_name: str) -> dict:
    resp = requests.get(f"https://api.github.com/repos/{full_name}/traffic/clones", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json()


def fetch_repo_subscribers(full_name: str) -> int:
    resp = requests.get(f"https://api.github.com/repos/{full_name}", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json().get("subscribers_count", 0)


def fetch_repo_referrers(full_name: str) -> list:
    resp = requests.get(f"https://api.github.com/repos/{full_name}/traffic/popular/referrers", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json() or []


def fetch_repo_popular_paths(full_name: str) -> list:
    resp = requests.get(f"https://api.github.com/repos/{full_name}/traffic/popular/paths", headers=_headers(), timeout=15)
    resp.raise_for_status()
    return resp.json() or []


def fetch_user_created_year() -> int:
    resp = requests.post(
        "https://api.github.com/graphql",
        headers={**_headers(), "Accept": "application/json"},
        json={"query": "{ viewer { createdAt } }"},
        timeout=15,
    )
    resp.raise_for_status()
    created = resp.json()["data"]["viewer"]["createdAt"]  # e.g. "2019-03-15T10:30:00Z"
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
    resp = requests.post(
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
    resp = requests.get(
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
    resp = requests.get(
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
        resp = requests.post(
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
        resp = requests.get(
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
    resp = requests.post(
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
    nodes { createdAt mergedAt author { __typename login } }
  }
  releases(first: 20, orderBy: {field: CREATED_AT, direction: DESC}) {
    totalCount
    nodes { tagName name publishedAt url isPrerelease
      releaseAssets(first: 30) { nodes { downloadCount } } }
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


def fetch_stargazer_dates(full_name: str, max_pages: int = 40) -> list[str] | None:
    """When each current stargazer starred the repository (ISO timestamps, oldest
    first). The `star+json` media type adds `starred_at`, which the plain list lacks.
    None when the repository has more than max_pages × 100 stars (too costly)."""
    dates: list[str] = []
    for page in range(1, max_pages + 1):
        resp = requests.get(
            f"https://api.github.com/repos/{full_name}/stargazers",
            headers={**_headers(), "Accept": "application/vnd.github.star+json"},
            params={"per_page": 100, "page": page},
            timeout=20,
        )
        resp.raise_for_status()
        rows = resp.json() or []
        dates.extend(r["starred_at"] for r in rows if r.get("starred_at"))
        if len(rows) < 100:
            return dates
    return None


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
