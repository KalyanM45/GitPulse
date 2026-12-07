"""Compact star history written before stars were stored per change.

Reads MONGODB_URI and DB_NAME from the environment. Without --apply it only
reports what it would change.

    python scripts/compact_star_history.py            # preview
    python scripts/compact_star_history.py --apply    # do it
"""

import os
import sys

from pymongo import MongoClient

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app.services.star_service import compact_star_history  # noqa: E402


def main() -> None:
    apply = "--apply" in sys.argv
    db = MongoClient(os.environ["MONGODB_URI"])[os.environ["DB_NAME"]]
    before = db.command("collStats", "star_snapshots")
    result = compact_star_history(db, apply=apply)
    print(("Applied: " if apply else "Preview (nothing changed): ") + ", ".join(f"{k} {v}" for k, v in result.items()))
    if apply:
        after = db.command("collStats", "star_snapshots")
        print(f"star_snapshots: {before['count']} -> {after['count']} rows")


if __name__ == "__main__":
    main()
