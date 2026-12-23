"""Follow a repository by its GitHub id, so a new name keeps its history.

Everything stored about a repository is filed under its name, which is also what the
pages and links use. Names change, though, and can be reused, while GitHub's id for a
repository never does. So each sync first compares ids:

  - renamed: its history is moved to the new name;
  - a different repository under a known name (the old one was deleted, or renamed and
    its name reused): the old history is set aside, so the new one starts clean.
"""

import logging
import uuid

from ..tenant import tenant_db as get_db

log = logging.getLogger(__name__)

# Collections that file rows under a repository's name, in `repo`.
_BY_NAME = ("traffic_daily", "star_snapshots", "attention_items", "stargazer_lists", "star_events")


def _move(old: str, new: str) -> None:
    db = get_db()
    for col in _BY_NAME:
        db[col].update_many({"repo": old}, {"$set": {"repo": new}})


def _has_history(name: str) -> bool:
    db = get_db()
    return any(db[col].find_one({"repo": name}, {"_id": 1}) for col in _BY_NAME)


def follow_renames(repos: list[dict]) -> int:
    """Line stored history up with GitHub's current list ({"id", "name"} rows),
    before anything is written for this sync. Returns how many were renamed."""
    db = get_db()
    snaps = db["repo_snapshots"]
    now_named = {r["id"]: r["name"] for r in repos if r.get("id")}
    id_of = {r["name"]: r["id"] for r in repos if r.get("id")}
    stored = [d for d in snaps.find({}, {"_id": 0, "name": 1, "repo_id": 1}) if d.get("repo_id")]

    renamed = {d["name"]: now_named[d["repo_id"]] for d in stored
               if d["repo_id"] in now_named and now_named[d["repo_id"]] != d["name"]}
    # No longer the account's, and its name now belongs to another repository.
    replaced = [d["name"] for d in stored if d["repo_id"] not in now_named and d["name"] in id_of]
    if not renamed and not replaced:
        return 0

    # Through a name nobody has, so two repositories can swap names.
    tag = uuid.uuid4().hex[:8]
    for old in renamed:
        _move(old, f"~moving:{tag}:{old}")
        snaps.update_one({"name": old}, {"$set": {"name": f"~moving:{tag}:{old}"}})
    for name in replaced:
        _move(name, f"~deleted:{tag}:{name}")
        snaps.delete_one({"name": name})
    for old, new in renamed.items():
        if _has_history(new):  # left by a repository that had this name long ago
            _move(new, f"~deleted:{tag}:{new}")
        snaps.delete_one({"name": new})
        _move(f"~moving:{tag}:{old}", new)
        snaps.update_one({"name": f"~moving:{tag}:{old}"}, {"$set": {"name": new}})
        log.info("A repository was renamed; its history moved with it.")
    return len(renamed)
