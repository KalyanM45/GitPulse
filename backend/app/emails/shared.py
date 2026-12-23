"""Emails about a shared page (tracked.py), to the person it's about.

There are two: one for someone who hasn't opened their link, one for someone whose
page has been opened but who hasn't signed up. Sent one at a time, like invites, and
to the same rules (invites.reach).

Only a hash of a link's access code is kept, so the first email makes a new code: the
link in it is the one that works, and any sent before stops.
"""

import re
from datetime import datetime, timedelta, timezone
from html import escape, unescape
from urllib.parse import quote

from .. import config, database, tracked
from ..auth.sessions import aware
from . import invites, sender
from .invites import INK, _panel, _t, _TABLE, heading, link_button, paragraph, small_print
from .sender import EmailError
from .templates import first_name

VERSIONS = [
    {"id": "not_opened", "name": "Hasn't opened it", "about": "Their page is ready, with a new link to open it"},
    {"id": "not_joined", "name": "Hasn't signed up", "about": "The page was opened: what signing in adds"},
]
_IDS = [v["id"] for v in VERSIONS]
# The same email can go to the same person again after this long.
AGAIN_AFTER = timedelta(days=7)

_SAM = {"login": "sam-dev", "name": "Sam"}


def _contacts():
    return database.get_db()["email_contacts"]


def version_for(doc: dict) -> str:
    return "not_joined" if doc.get("opened_at") else "not_opened"


def people() -> list[dict]:
    """Everyone with a shared page who hasn't signed up, newest first."""
    docs = tracked.waiting()
    known = {c["github_id"]: c for c in _contacts().find({"github_id": {"$in": [d["github_id"] for d in docs]}})}
    out = []
    for d in docs:
        c = known.get(d["github_id"]) or {}
        last = c.get("shared") or {}
        out.append({
            "id": str(d["_id"]), "login": d["login"], "name": d.get("name") or "", "avatar_url": d.get("avatar_url") or "",
            "version": version_for(d), "added_at": aware(d["added_at"]).isoformat(),
            "last_viewed_at": aware(d["last_viewed_at"]).isoformat() if d.get("last_viewed_at") else None,
            "expired": tracked.status(d) == "expired",
            "email": c.get("email") or "", "unsubscribed": bool(c.get("email_opt_out_at")),
            "last_email_at": aware(last["at"]).isoformat() if last.get("at") else None,
        })
    return out


def _person(profile_id: str | None) -> dict:
    return tracked.find(profile_id) if profile_id else _SAM


def preview(version: str, name: str, profile_id: str | None) -> tuple[str, str, str]:
    p = _person(profile_id)
    return render(version, p, name or ("" if profile_id else p["name"]), "#", "#")


def send_test(version: str, name: str, profile_id: str | None, admin: dict) -> None:
    """To the admin. Its link opens the demo: a real one would replace the person's."""
    from .service import opt_out_token

    token = opt_out_token(admin["_id"])
    subject, html, text = render(version, _person(profile_id), name, f"{config.APP_URL}/demo/dashboard",
                                 f"{config.APP_URL}/email-preferences?t={token}")
    sender.send([sender.message(admin["email"], f"[Test] {subject}", html, text, invites.headers(token))],
                f"shared-test:{admin['_id']}:{datetime.now(timezone.utc).timestamp()}")


def send(profile_id: str, email: str, name: str, version: str, admin: dict) -> dict:
    if not sender.available():
        sender.send([], "")  # raises: not set up
    doc = tracked.find(profile_id)
    if tracked.claimed(doc):
        raise EmailError(409, "already_member", f"@{doc['login']} already signed up.")
    if version != version_for(doc):
        raise EmailError(400, "wrong_version", "Their page hasn't been opened yet." if version == "not_joined"
                         else "Their page has been opened already.")
    who = {"email": email, "github_id": doc["github_id"], "login": doc["login"]}
    row, before = invites.reach(email, doc["github_id"])
    now = datetime.now(timezone.utc)
    for r in before:
        last = r.get("shared") or {}
        if last.get("version") == version and now - aware(last["at"]) < AGAIN_AFTER:
            raise EmailError(409, "already_sent", f"They got this email in the last {AGAIN_AFTER.days} days.")

    # A page opened in the meantime keeps its link: only an unopened one gets a new code.
    link, undo = "", None
    if version == "not_opened":
        code, undo = tracked.new_link_code(doc)
        link = f"{config.APP_URL}/shared#t={quote(doc['share_token'])}&c={quote(code)}"
    try:
        out = invites.deliver(row, who, lambda stop: render(version, doc, name, link, stop), admin, "shared", version,
                              {"shared": {"version": version, "at": now}})
    except EmailError as e:
        if e.code != "email_no_answer":
            if undo:
                undo()
            raise
        raise EmailError(e.status, e.code, "Resend didn't answer, so it may or may not have gone. Check with them before sending again.")
    return out


# ── The two emails ───────────────────────────────────────────────────────────

def _inside() -> str:
    def row(what: str, about: str) -> str:
        return (f'<tr><td width="12" valign="top" style="padding:7px 12px 0 0"><div style="width:8px;height:8px;border-radius:4px;'
                f'background-color:#f76b15;font-size:1px;line-height:1px">&nbsp;</div></td><td style="padding:0 0 14px">'
                f'{_t(what, 15, "#fafafa", 600)}{_t(about, 14, "#a1a1aa")}</td></tr>')

    return _panel(_t("What's on your page", 18, "#fafafa", 600, 16) + f"{_TABLE}>"
                  + row("Followers", "Who's new, and who left")
                  + row("Stars", "Which repositories people star, and when")
                  + row("Contributions", "Your year, and your best days") + "</table>")


def _compare() -> str:
    def row(what: str, now: str, then: str, first: bool = False) -> str:
        line = "" if first else "border-top:1px solid #2e2e31;"
        return (f'<tr><td style="{line}padding:10px 8px 10px 0">{_t(what, 14, "#fafafa")}</td>'
                f'<td align="center" width="24%" style="{line}padding:10px 4px">{_t(now, 14, "#a1a1aa")}</td>'
                f'<td align="center" width="24%" style="{line}padding:10px 0 10px 4px">{_t(then, 14, "#ff8a3d", 600)}</td></tr>')

    return _panel(f"{_TABLE}>" + row("", "Now", "Signed in", True) + row("Followers, stars, contributions", "Yes", "Yes")
                  + row("How many people visit your repositories", "No", "Yes") + row("How often they're cloned", "No", "Yes")
                  + row("Your private repositories", "No", "Only you") + "</table>")


def render(version: str, p: dict, name: str, link: str, unsubscribe: str, today: datetime | None = None) -> tuple[str, str, str]:
    """(subject, html, text). Never says *they* opened the page: it could have been
    whoever shared it."""
    if version not in _IDS:
        raise EmailError(404, "no_template", "That email doesn't exist.")
    hello = f"Hi {escape(first_name(name))}{invites.greeting(today or datetime.now(timezone.utc))}"
    login = f"<b {INK}>@{escape(p['login'])}</b>"
    if version == "not_opened":
        subject, head, label = "Your GitHub dashboard is ready to open", "A private dashboard about your GitHub", "Open my dashboard"
        story = [f"There's a page waiting for you with everything public about {login} in one place."]
        panel = _inside()
        after = ["Nothing is prepared until you open it. The first visit builds the page, which takes a minute or two. After that "
                 "it keeps note of what changes, like who unfollowed you, which GitHub never tells you."]
        note = (f"No sign-up needed. The link is only for you and works for {tracked.LINK_TTL.days} days. "
                "If you got one before, use this one instead.")
        url = link
    else:
        subject, head, label = "Make your GitHub dashboard yours", "Your dashboard has a part only you can open", "Sign in with GitHub"
        story = [f"The page about {login} shows what everyone can see. Sign in with GitHub, and you get the rest, "
                 "along with everything the page has saved so far."]
        panel = _compare()
        after = ["GitHub shows visits and clones for only the last 14 days. Once a day drops off, nobody can bring it back.",
                 f"<b {INK}>Connect once, then forget about it.</b> There's nothing to check and nothing to keep up."]
        note = "Free, and it never changes anything in your GitHub account."
        url = f"{config.APP_URL}/signup?utm_source=shared&utm_medium=email"
    source = "You got this because someone at GitPulse shared a page about your public GitHub profile with you. "
    html = invites.page(subject, heading(head) + paragraph(hello) + "".join(paragraph(x) for x in story) + panel
                        + "".join(paragraph(x) for x in after) + link_button(label, escape(url), True) + small_print(note),
                        unsubscribe, source)
    rows = {"not_opened": "On your page: followers (who's new, who left), stars and contributions.",
            "not_joined": "Signing in adds how many people visit and clone your repositories, and your private repositories, only for you."}
    text = "\n\n".join(unescape(re.sub(r"<[^>]+>", "", x)) for x in [head, hello, *story, rows[version], *after])
    return subject, html, "\n\n".join([text, f"{label}: {url}", note, source + invites.stop_text(unsubscribe)])

