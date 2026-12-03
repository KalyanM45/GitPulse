"""Link a GitPulse login (email) to a GitHub account by hand, or undo a link.

Users link their own account once, through the GitHub popup and a confirmation,
and can't change it afterwards. This is the admin's way round that:

  # Link an email to a GitHub account. The email must have signed up already.
  python backend/scripts/link_github.py link you@example.com KalyanM45

  # ...and give it the GitHub connection of another login of the SAME person,
  # so its dashboard works straight away without the popup. Only for two logins
  # owned by one person: it shares that login's GitHub token.
  python backend/scripts/link_github.py link you@example.com KalyanM45 --with-token-of main@example.com

  # Remove a link (and the connection), so the user can link a different account.
  python backend/scripts/link_github.py unlink someone@example.com

Prints what it would do; add --apply to write it.
"""

import argparse
import os
import re
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.database import get_db  # noqa: E402


def _user(db, email: str) -> dict:
    user = db["users"].find_one({"email": email.strip().lower()})
    if not user:
        sys.exit(f"No GitPulse user with email {email}. They need to sign up first.")
    return user


def _github_account(db, login: str) -> tuple[int, str]:
    """The id and exact login of a GitHub account GitPulse knows about."""
    pattern = {"$regex": f"^{re.escape(login)}$", "$options": "i"}
    acc = db["github_accounts"].find_one({"login": pattern})
    if acc:
        return acc["_id"], acc["login"]
    u = db["users"].find_one({"github.login": pattern}) or db["users"].find_one({"github_link.login": pattern})
    if u:
        gh = u.get("github") or u["github_link"]
        return gh["id"], gh["login"]
    sys.exit(f"GitPulse doesn't know GitHub @{login} yet: someone has to connect it once through the app.")


def link(db, email: str, login: str, token_of: str | None, apply: bool) -> None:
    user = _user(db, email)
    gh_id, gh_login = _github_account(db, login)
    now = datetime.now(timezone.utc)
    changes = {"github_link": {"id": gh_id, "login": gh_login, "linked_at": now, "by_admin": True}}

    current = user.get("github") or {}
    if current.get("id") and current["id"] != gh_id:
        print(f"{email} is connected to @{current.get('login')}: that connection is removed.")
    unset = {"github": ""} if current.get("id") and current["id"] != gh_id else {}

    if token_of:
        source = _user(db, token_of)
        sgh = source.get("github") or {}
        if sgh.get("id") != gh_id or not sgh.get("token_enc"):
            sys.exit(f"{token_of} has no GitHub connection to @{gh_login} to share.")
        if sgh.get("token_revoked_at"):
            sys.exit(f"{token_of}'s GitHub token was rejected by GitHub: reconnect that login first.")
        # Same data id as the source (theirs is their user id if it predates the registry).
        changes["github"] = {**sgh, "connected_at": now, "data_id": sgh.get("data_id") or source["_id"]}
        unset = {}
        print(f"{email} gets {token_of}'s GitHub connection (same data, synced together).")

    print(f"Link {email} -> GitHub @{gh_login} (id {gh_id}).")
    if not apply:
        print("Dry run: add --apply to write it.")
        return
    update = {"$set": changes, **({"$unset": unset} if unset else {})}
    db["users"].update_one({"_id": user["_id"]}, update)
    print("Done.")


def unlink(db, email: str, apply: bool) -> None:
    user = _user(db, email)
    link_ = user.get("github_link") or user.get("github")
    if not link_:
        sys.exit(f"{email} isn't linked to any GitHub account.")
    print(f"Unlink {email} from GitHub @{link_.get('login')}. Its synced data stays, for anyone else linked to it.")
    if not apply:
        print("Dry run: add --apply to write it.")
        return
    db["users"].update_one({"_id": user["_id"]}, {"$unset": {"github_link": "", "github": ""}})
    print("Done. They can link a GitHub account again from the app.")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    pl = sub.add_parser("link")
    pl.add_argument("email")
    pl.add_argument("github_login")
    pl.add_argument("--with-token-of", metavar="EMAIL")
    pl.add_argument("--apply", action="store_true")
    pu = sub.add_parser("unlink")
    pu.add_argument("email")
    pu.add_argument("--apply", action="store_true")
    a = p.parse_args()

    db = get_db()
    if a.cmd == "link":
        link(db, a.email, a.github_login, a.with_token_of, a.apply)
    else:
        unlink(db, a.email, a.apply)


if __name__ == "__main__":
    main()
