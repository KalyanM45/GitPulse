"""Index definitions for every collection, created once at startup.

Every GitHub-data collection is per user (`owner_id`, see tenant.py), so each index
leads with owner_id: it both serves the always-present owner filter and makes
uniqueness per user. Two users can each have a repo called "portfolio" or share a
follower; the old global unique indexes would have rejected the second one, so they
are dropped here.
"""

import logging

from .database import get_db

log = logging.getLogger(__name__)

# Fields the repositories table can sort on. Each needs its own index: a sort that
# cannot use one forces MongoDB to load the whole collection and sort in memory,
# which it will refuse outright past 32MB.
_REPO_SORT_FIELDS = [
    "stars", "pushed_at", "updated_at", "forks", "watchers",
    "branches", "commits_total", "commits_last_year",
    "views_all_time", "traffic_views_total",
]

# Single-user-era unique indexes, by key. Any of these left in place would stop a
# second user from storing a row the first user already has.
_LEGACY_UNIQUE_KEYS = {
    "follower_snapshots": [[("github_id", 1)], [("login", 1)]],
    "following_snapshots": [[("github_id", 1)]],
    "repo_snapshots": [[("name", 1)]],
    "traffic_daily": [[("repo", 1), ("date", 1)]],
    "contributions": [[("year", 1)]],
}


def _drop_legacy_unique_indexes(db) -> None:
    for col_name, keys in _LEGACY_UNIQUE_KEYS.items():
        col = db[col_name]
        for name, spec in col.index_information().items():
            if spec.get("unique") and spec.get("key") in keys:
                col.drop_index(name)
                log.info("Dropped legacy unique index %s on %s.", name, col_name)


# Per-user collections whose every query carries owner_id (tenant.py), so an index
# that doesn't lead with it is never the right one: it only takes space, and on the
# free database tier, space is the limit. These are left from the single-user days.
_SCOPED = ("follower_snapshots", "follower_events", "following_snapshots", "repo_snapshots",
           "star_snapshots", "traffic_daily")


def _drop_unscoped_indexes(db) -> None:
    for col_name in _SCOPED:
        col = db[col_name]
        for name, spec in col.index_information().items():
            if name != "_id_" and spec["key"][0][0] != "owner_id" and "expireAfterSeconds" not in spec:
                col.drop_index(name)
                log.info("Dropped unscoped index %s on %s.", name, col_name)


def ensure_indexes() -> None:
    db = get_db()
    _drop_legacy_unique_indexes(db)
    _drop_unscoped_indexes(db)

    O = ("owner_id", 1)
    # Unique only among documents that have the field (not sparse: with owner_id
    # always present a sparse compound index would still index missing github_ids).
    has_gid = {"github_id": {"$exists": True}}

    followers = db["follower_snapshots"]
    followers.create_index([O, ("github_id", 1)], unique=True, partialFilterExpression=has_gid)
    followers.create_index([O, ("login", 1)])
    followers.create_index([O, ("captured_at", -1), ("login", 1)])
    # Notable followers (most followers first), and the oldest profile reads first.
    followers.create_index([O, ("followers_count", -1)], partialFilterExpression={"followers_count": {"$gt": 0}})
    followers.create_index([O, ("card_at", 1)])
    followers.create_index([O, ("commits_year", -1)], partialFilterExpression={"commits_year": {"$gt": 0}})

    events = db["follower_events"]
    events.create_index([O, ("event_type", 1), ("event_at", -1), ("github_id", 1)])
    events.create_index([O, ("github_id", 1), ("event_at", -1)])
    events.create_index([O, ("login", 1), ("event_at", -1)])

    following = db["following_snapshots"]
    following.create_index([O, ("github_id", 1)], unique=True)
    following.create_index([O, ("login", 1)])
    # The Following tab is ordered by GitHub's most-recently-followed-first order.
    following.create_index([O, ("position", 1), ("login", 1)])

    repos = db["repo_snapshots"]
    repos.create_index([O, ("name", 1)], unique=True)
    for field in _REPO_SORT_FIELDS:
        repos.create_index([O, (field, -1), ("name", 1)])

    db["star_snapshots"].create_index([O, ("repo", 1), ("captured_at", 1)])
    db["stargazer_lists"].create_index([O, ("repo", 1)], unique=True)
    db["star_events"].create_index([O, ("repo", 1), ("event_at", -1)])
    db["sync_days"].create_index([O, ("day", 1)], unique=True)

    tp = db["tracked_profiles"]
    tp.create_index("github_id", unique=True)
    tp.create_index("share_token", unique=True)
    tp.create_index("data_id")
    tp.create_index("next_sync_at")

    db["traffic_daily"].create_index([O, ("repo", 1), ("date", 1)], unique=True)
    db["traffic_daily"].create_index([O, ("date", -1)])

    db["contributions"].create_index([O, ("year", 1)], unique=True)
    db["contribution_repos"].create_index([O, ("kind", 1)], unique=True)
    db["pulse_extras"].create_index([O, ("year", 1)], unique=True)
    db["pulse_jobs"].create_index([O, ("year", 1)], unique=True)
    db["ranks"].create_index([O, ("kind", 1)], unique=True)
    db["rank_history"].create_index([O, ("day", 1)], unique=True)
    # The shared list behind ranks and leaderboards (developers_service): not per user.
    devs = db["developers"]
    for metric in ("followers", "gained"):
        devs.create_index([(metric, -1)])
        devs.create_index([("cc", 1), (metric, -1)])
    # Public rank cards (rank_card_service): gone after a day.
    db["rank_cards"].create_index("expires_at", expireAfterSeconds=0)
    db["rank_counts"].create_index("expires_at", expireAfterSeconds=0)
    db["profile_views"].create_index([O, ("date", 1)], unique=True)
    db["attention_items"].create_index([O, ("waiting_since", 1)])

    # ── Users and jobs ──
    ensure_user_indexes()
    db["sync_jobs"].create_index("status")
    # The line of syncs waiting for a free slot, oldest first.
    db["sync_jobs"].create_index([("status", 1), ("queued_at", 1)])
    # The schedule: each run reads only what's due; places are counted per plan.
    db["sync_schedule"].create_index("next_at")
    db["sync_schedule"].create_index("retry_at", sparse=True)
    db["sync_schedule"].create_index([("plan", 1), ("offset", 1)])
    db["sync_schedule"].create_index("a_next_at", sparse=True)
    db["sync_schedule"].create_index([("plan", 1), ("a_offset", 1)], sparse=True)
    # Activity log: newest first per account, deleted after 90 days.
    db["sync_runs"].create_index([("account", 1), ("started_at", -1)])
    db["sync_runs"].create_index("expires_at", expireAfterSeconds=0)

    # ── Admin console: problems people ran into and what admins did
    # (both kept) ──
    ev = db["error_events"]
    ev.create_index([("at", -1)])
    ev.create_index([("fp", 1), ("at", -1)])
    ev.create_index([("email", 1), ("at", -1)])
    db["admin_actions"].create_index([("at", -1)])
    db["admin_actions"].create_index([("target", 1), ("at", -1)])

    # Emails sent from the console, newest first; one person's go with their account.
    db["email_log"].create_index([("at", -1)])
    db["email_log"].create_index("email")
    # People invited before they had an account.
    contacts = db["email_contacts"]
    # Someone can be invited by email alone, so the GitHub id is no longer the key.
    if (contacts.index_information().get("github_id_1") or {}).get("unique"):
        contacts.drop_index("github_id_1")
    contacts.create_index("github_id")
    contacts.create_index("email", unique=True, partialFilterExpression={"email": {"$type": "string"}})
    db["email_contacts"].create_index([("at", -1)])

    # ── Rate limits ──
    db["rate_limits"].create_index("expires_at", expireAfterSeconds=0)

    # ── Sign-in sessions ──
    db["sessions"].create_index([("uid", 1), ("ended_at", 1)])
    db["sessions"].create_index([("last_seen_at", -1)])
    db["sessions"].create_index([("signed_in_at", -1)])
    db["sessions"].create_index([("uid", 1), ("device_id", 1)])
    db["sessions"].create_index("device_id")  # whose browser an error came from
    # ── Time spent, per person per day ──
    db["activity"].create_index([("day", 1)])
    # Shared-page visits (share_sessions.py).
    db["share_sessions"].create_index([("data_id", 1)])
    db["share_sessions"].create_index([("last_seen_at", -1)])
    db["share_activity"].create_index([("day", 1)])
    db["share_activity"].create_index([("data_id", 1)])

    # Usage and errors are kept for good (all-time figures in the admin console): the
    # deletion indexes these collections once had go.
    for name in ("sessions", "activity", "share_sessions", "share_activity", "error_events"):
        if "expires_at_1" in db[name].index_information():
            db[name].drop_index("expires_at_1")

    log.info("Indexes ensured.")


def ensure_user_indexes() -> None:
    """Users, and the GitHub account registry they share data through."""
    from .github_account import register_existing_accounts

    users = get_db()["users"]
    users.create_index("firebase_uid", unique=True, sparse=True)
    # One account per email: plans, admin tools and billing all look people up by it.
    users.create_index("email", unique=True)
    users.create_index("role")
    # Several users may now connect one GitHub account (they share its data), so
    # the old one-user-per-GitHub-account index goes.
    old = users.index_information().get("github.id_1")
    if old and old.get("unique"):
        users.drop_index("github.id_1")
    users.create_index("github.id")
    users.create_index("github.data_id")
    users.create_index("deletion.delete_at", sparse=True)
    register_existing_accounts()
