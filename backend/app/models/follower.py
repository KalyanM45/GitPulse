from datetime import datetime, timezone
from typing import Literal


def make_follower_snapshot(
    github_id: int,
    login: str,
    avatar_url: str,
    html_url: str,
    captured_at: datetime,
    name: str = "",
    since_at: datetime | None = None,
) -> dict:
    return {
        "github_id": github_id,
        "login": login,
        # GitHub's follower list carries no display name — it's resolved separately
        # in one batched GraphQL call. "" means the profile has no name set, which
        # is common; it does not mean "unknown".
        "name": name,
        "avatar_url": avatar_url,
        "html_url": html_url,
        "captured_at": captured_at,
        # GitHub never says when someone followed: only that they weren't in the
        # previous check (since_at) and are in this one (captured_at). None on the
        # first sync, when there is no previous check.
        "since_at": since_at,
    }


def make_follower_event(
    github_id: int,
    login: str,
    avatar_url: str,
    html_url: str,
    event_type: Literal["followed", "unfollowed"],
    event_at: datetime,
    name: str = "",
    since_at: datetime | None = None,
) -> dict:
    return {
        "github_id": github_id,
        "login": login,
        "name": name,
        "avatar_url": avatar_url,
        "html_url": html_url,
        "event_type": event_type,
        "event_at": event_at,
        # The change happened between since_at (the previous check) and event_at
        # (the check that noticed it); GitHub keeps no follow date to narrow it.
        "since_at": since_at,
    }
