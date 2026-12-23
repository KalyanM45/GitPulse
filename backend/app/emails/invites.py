"""Invites for people who don't have an account, sent one at a time from the console.

The admin gives an email address and, if they know it, a GitHub username. With one, the
email is written from their public activity; without, it has no numbers. Resend only
allows email to people who agreed to it, so the console asks for that before each one.

`email_contacts` has one row per person: email address, GitHub id and login if known.
Its id signs the unsubscribe link, and the row is how the console knows not to write again.
"""

import hashlib
import hmac
import re
from datetime import datetime, timedelta, timezone
from html import escape, unescape

import requests

from .. import config, database
from ..auth.sessions import aware
from ..tenant import use
from . import sender
from .sender import EmailError
from .templates import first_name

# From when a number is worth mentioning. Below, it's left out: nobody likes hearing theirs is small.
ACTIVE_DAYS, CONTRIBUTIONS, COMMITS, STREAK, STARS, FOLLOWERS = 100, 1000, 500, 10, 20, 100
# A beginner has at most this many repositories and followers.
FEW_REPOS, FEW_FOLLOWERS = 2, 20
# Someone invited can be invited again after this long.
AGAIN_AFTER = timedelta(days=30)

VERSIONS = [
    {"id": "days", "name": "Active days", "about": f"On GitHub {ACTIVE_DAYS} days a year or more"},
    {"id": "contributions", "name": "Contributions", "about": f"Fewer days, but {CONTRIBUTIONS:,} contributions or more"},
    {"id": "stars", "name": "Stars", "about": f"Less active, with a repository of {STARS} stars or more"},
    {"id": "beginner", "name": "Beginner", "about": "One or two repositories, just starting"},
    {"id": "general", "name": "General", "about": "Everyone else: no numbers"},
    {"id": "typo", "name": "Mistyped email", "about": "They signed up with an address that doesn't exist"},
]
_IDS = [v["id"] for v in VERSIONS]
NO_GITHUB = ["general", "beginner", "typo"]  # true for anyone: they have no numbers

_QUERY = """query($u:String!,$f:DateTime!,$t:DateTime!){user(login:$u){databaseId login name followers{totalCount}
 contributionsCollection(from:$f,to:$t){totalCommitContributions
  contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}
 repositories(first:1,ownerAffiliations:OWNER,isFork:false,privacy:PUBLIC,orderBy:{field:STARGAZERS,direction:DESC}){
  totalCount nodes{name stargazerCount}}}}"""


def _contacts():
    return database.get_db()["email_contacts"]


# ── Who ──────────────────────────────────────────────────────────────────────

def look_up(login: str, admin: dict) -> dict:
    """Someone's public activity over the last 365 days. Raises if they mustn't be written to."""
    from ..github_account import tenant_for
    from ..services.github_service import _graphql

    login = login.strip().removeprefix("https://github.com/").strip("/@ ")
    if not login or len(login) > 39 or not login.replace("-", "").isalnum():
        raise EmailError(400, "invalid_login", "Enter a GitHub username.")
    mine = tenant_for(admin)
    if mine is None or (admin.get("github") or {}).get("token_revoked_at"):
        raise EmailError(409, "github_not_connected", "Connect your own GitHub account first: people are looked up with it.")
    now = datetime.now(timezone.utc)
    try:
        with use(mine):
            user = _graphql(_QUERY, {"u": login, "f": (now - timedelta(days=364)).strftime("%Y-%m-%dT00:00:00Z"),
                                     "t": now.strftime("%Y-%m-%dT%H:%M:%SZ")}, timeout=20).get("user")
    except ValueError:
        user = None  # GitHub's answer for a name nobody has
    except requests.RequestException:
        raise EmailError(502, "github_no_answer", "GitHub didn't answer. Try again.")
    if not user:
        raise EmailError(404, "github_user_not_found", f"GitHub has no person called @{login}.")
    gid = user["databaseId"]
    if database.get_db()["users"].find_one({"$or": [{"github.id": gid}, {"github_link.id": gid}]}, {"_id": 1}):
        raise EmailError(409, "already_member", f"@{user['login']} already uses GitPulse.")
    if _contacts().find_one({"github_id": gid, "email_opt_out_at": {"$ne": None}}, {"_id": 1}):
        raise EmailError(409, "unsubscribed", f"@{user['login']} unsubscribed. Don't write to them.")
    return _summary(user)


def _summary(user: dict) -> dict:
    c = user["contributionsCollection"]
    days = [d["contributionCount"] for w in c["contributionCalendar"]["weeks"] for d in w["contributionDays"]][-365:]
    streak = run = 0
    for n in days:
        run = run + 1 if n else 0
        streak = max(streak, run)
    top = next(iter(user["repositories"]["nodes"]), None)
    return {
        "github_id": user["databaseId"], "login": user["login"], "name": user["name"] or "",
        "followers": user["followers"]["totalCount"], "repos": user["repositories"]["totalCount"],
        "active": sum(n > 0 for n in days), "gone": sum(n > 0 for n in days[:-14]), "streak": streak,
        "total": sum(days), "commits": c["totalCommitContributions"],
        "repo": {"name": top["name"], "stars": top["stargazerCount"]} if top else None,
        # Fortnights ending today, so the last one is exactly what GitHub still shows.
        "bars": [sum(days[max(0, len(days) - 14 * (i + 1)):len(days) - 14 * i]) for i in range(26)][::-1],
    }


def fits(p: dict) -> list[str]:
    """The versions that are true for this person, best first."""
    out = []
    if p["active"] >= ACTIVE_DAYS:
        out.append("days")
    if p["total"] >= CONTRIBUTIONS:
        out.append("contributions")
    if p["repo"] and p["repo"]["stars"] >= STARS:
        out.append("stars")
    if not out and p["repos"] <= FEW_REPOS and p["followers"] < FEW_FOLLOWERS:
        out.append("beginner")
    return out + [v for v in ("general", "beginner", "typo") if v not in out]


_SAM = {"github_id": 0, "login": "sam-dev", "name": "Sam", "followers": 900, "repos": 14, "active": 214, "gone": 205, "streak": 23,
        "total": 1643, "commits": 1204, "repo": {"name": "ai-gallery", "stars": 320},
        "bars": [31, 44, 38, 52, 20, 12, 35, 48, 61, 57, 40, 33, 8, 15, 42, 55, 70, 64, 49, 30, 26, 45, 58, 66, 51, 47]}


def preview(version: str, name: str, person: dict | None, unsubscribe: str) -> tuple[str, str, str]:
    """What would be sent. Without a person, versions with numbers show a made-up one."""
    if person or version in NO_GITHUB:
        return render(version, person or _SAM, name, unsubscribe)
    return render(version, _SAM, "Sam", unsubscribe)


# ── Sending one ──────────────────────────────────────────────────────────────

def email_hash(email: str) -> str:
    key = hashlib.sha256(f"invite-email:{config.TOKEN_ENCRYPTION_KEY}".encode()).digest()
    return hmac.new(key, email.encode(), hashlib.sha256).hexdigest()


def same_person(email: str | None, github_id: int | None) -> list[dict]:
    """Query clauses for this person's rows in `email_contacts`."""
    return ([{"email": email}, {"email_hash": email_hash(email)}] if email else []) + ([{"github_id": github_id}] if github_id else [])


def forget(email: str | None, github_id: int | None) -> None:
    """Their account was deleted. If they had unsubscribed, just enough stays to keep it that way."""
    who = same_person(email, github_id)
    if not who:
        return
    ids = [r["_id"] for r in _contacts().find({"$or": who}, {"_id": 1})]
    database.get_db()["email_log"].delete_many({"contact_id": {"$in": ids}})
    _contacts().delete_many({"$or": who, "email_opt_out_at": None})
    _contacts().update_many({"$or": who}, {"$unset": {"login": "", "email": ""}, **({"$set": {"email_hash": email_hash(email)}} if email else {})})


def headers(token: str) -> dict:
    return {"List-Unsubscribe": f"<{config.APP_URL}/api/email/stop?t={token}>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"}


def send(email: str, login: str, name: str, version: str, admin: dict) -> dict:
    """Invite one person. Without a GitHub username, only a version with no numbers can go."""
    if not sender.available():
        sender.send([], "")  # raises: not set up
    reach(email, None)  # before asking GitHub anything
    person = look_up(login, admin) if login.strip() else None
    if version not in (fits(person) if person else NO_GITHUB):
        raise EmailError(400, "wrong_version", "That version isn't true for this person." if person
                         else "That version needs their GitHub username.")
    gid, now = person["github_id"] if person else None, datetime.now(timezone.utc)
    row, before = reach(email, gid)
    if any(r.get("email") and r.get("at") and now - aware(r["at"]) < AGAIN_AFTER for r in before):
        raise EmailError(409, "already_invited", f"They were invited in the last {AGAIN_AFTER.days} days.")
    who = {"email": email, **({"github_id": gid, "login": person["login"]} if person else {})}
    # `logged`: listed from email_log. Invites from before that have only this row.
    return deliver(row, who, lambda stop: preview(version, name, person, stop), admin, "invite", version,
                   {"version": version, "by": admin["email"], "at": now, "logged": True})


def reach(email: str, github_id: int | None) -> tuple[dict | None, list[dict]]:
    """(the contact row to use, all rows of this person). Raises if they mustn't be
    written to: they have an account, or unsubscribed."""
    if database.get_db()["users"].find_one({"email": email}, {"_id": 1}):
        raise EmailError(409, "already_member", f"{email} already has an account. Write to them from Members.")
    from . import delivery

    if email in delivery.dead([email]):
        raise EmailError(409, "undeliverable", f"{email} didn't accept an earlier email, or marked it as spam. Check the address.")
    before = list(_contacts().find({"$or": same_person(email, github_id)}))
    if any(r.get("email_opt_out_at") for r in before):
        raise EmailError(409, "unsubscribed", f"{email} unsubscribed. Don't write to them.")
    row = next((r for r in before if r.get("email") == email), None) or next((r for r in before if not r.get("email")), None)
    return row, before


def deliver(row: dict | None, who: dict, write, admin: dict, kind: str, version: str, after: dict) -> dict:
    """Send one email to someone without an account and put it in the log. `write` makes
    (subject, html, text) for an unsubscribe link; `after` is kept on their row."""
    from .service import log_one, opt_out_token

    # Their row comes first: its id signs the unsubscribe link.
    if row:
        _contacts().update_one({"_id": row["_id"]}, {"$set": who})
    cid = row["_id"] if row else _contacts().insert_one(dict(who)).inserted_id
    token = opt_out_token(cid)
    subject, html, text = write(f"{config.APP_URL}/email-preferences?t={token}")
    # The same email to the same person has the same key, so trying again can't send two.
    key = f"{kind}:" + hashlib.sha256(f"{cid}:{subject}:{html}".encode()).hexdigest()
    try:
        ids = sender.send([sender.message(who["email"], subject, html, text, headers(token))], key)
    except EmailError as e:
        if not row and e.code != "email_no_answer":  # without an answer it may have gone, and its link must work
            _contacts().delete_one({"_id": cid})
        raise
    _contacts().update_one({"_id": cid}, {"$set": after})
    log_one(kind, cid, who, version, subject, admin, ids[0] if ids else "")
    return {"email": who["email"], "subject": subject}


def send_test(version: str, name: str, person: dict | None, admin: dict) -> None:
    from .service import opt_out_token

    token = opt_out_token(admin["_id"])
    subject, html, text = preview(version, name, person, f"{config.APP_URL}/email-preferences?t={token}")
    sender.send([sender.message(admin["email"], f"[Test] {subject}", html, text, headers(token))],
                f"invite-test:{admin['_id']}:{datetime.now(timezone.utc).timestamp()}")


def stop(contact_id: str) -> str | None:
    """For someone who replied "stop" instead of pressing the link. Returns their address."""
    from bson import ObjectId

    from .service import opt_out_token, set_opt_out

    if not set_opt_out(opt_out_token(contact_id)):
        return None
    row = _contacts().find_one({"_id": ObjectId(contact_id)}) or {}
    return row.get("email") or f"@{row.get('login', '')}"


# ── The email ────────────────────────────────────────────────────────────────
# No images and no <style>; colours and padding sit on table cells, which every mail app keeps.

_FONT = "font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;"
_TABLE = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"'
INK = 'style="color:#18181b"'


def paragraph(html: str) -> str:
    return f'<p style="{_FONT}margin:0 0 16px;font-size:16px;line-height:25px;color:#3f3f46">{html}</p>'


def _t(text: str, size: int, color: str, weight: int = 400, below: int = 0) -> str:
    return (f'<div style="{_FONT}font-size:{size}px;line-height:{round(size * 1.4)}px;color:{color};font-weight:{weight};'
            f'margin:0 0 {below}px">{text}</div>')


def _cell(height: int, color: str) -> str:
    return (f'height="{height}" bgcolor="{color}" style="height:{height}px;background-color:{color};'
            'font-size:1px;line-height:1px">&nbsp;</td>')


def _panel(inner: str) -> str:
    return (f'{_TABLE} style="margin:4px 0 22px"><tr><td bgcolor="#0c0c0d" style="background-color:#0c0c0d;'
            f'border-radius:12px;padding:22px 22px 18px">{inner}</td></tr></table>')


def _year_chart(bars: list[int]) -> str:
    top = max(*bars, 1)
    cells = "".join('<td valign="bottom" style="vertical-align:bottom;padding:0 2px;height:100px">'
                    f'{_TABLE}><tr><td {_cell(max(4, round(v / top * 100)), "#f76b15" if i == len(bars) - 1 else "#52525b")}</tr></table></td>'
                    for i, v in enumerate(bars))
    return _panel(
        _t("Your last 12 months on GitHub", 18, "#fafafa", 600, 2)
        + _t("GitHub can only show your visitors for the orange part.", 14, "#a1a1aa", 400, 18)
        + f'{_TABLE} style="table-layout:fixed"><tr>{cells}</tr></table>{_TABLE}><tr><td align="left" style="padding-top:8px">'
        + _t("A year ago", 12, "#a1a1aa") + '</td><td align="right" style="padding-top:8px">'
        + _t("Last 14 days", 12, "#ff8a3d", 600) + "</td></tr></table>")


def _reach_chart() -> str:
    def row(label: str, much: str, cells: str) -> str:
        return (f'{_TABLE}><tr><td align="left">{_t(label, 14, "#fafafa", 600, 6)}</td><td align="right">{_t(much, 14, "#a1a1aa", 400, 6)}'
                f'</td></tr></table>{_TABLE} style="table-layout:fixed;margin:0 0 16px"><tr>{cells}</tr></table>')

    return _panel(_t("How far back you can see your visitors", 16, "#fafafa", 600, 16)
                  + row("On GitHub", "the last 14 days", f'<td width="4%" {_cell(14, "#a1a1aa")}<td {_cell(14, "#27272a")}')
                  + row("With GitPulse", "every day from when you start", f'<td {_cell(14, "#f76b15")}'))


def goals(year: int) -> str:
    cells = "".join(f'<td align="center" valign="top" style="padding:0 4px">{_t(n, 34, "#ff8a3d", 700)}{_t(what, 14, "#d4d4d8")}</td>'
                    for n, what in (("1", "project you care about"), ("52", "weeks, one small commit in each"),
                                    ("365", "days to look back on")))
    return _panel(_t(f"A {year} resolution you can keep", 16, "#fafafa", 600, 16)
                  + f'{_TABLE} style="table-layout:fixed"><tr>{cells}</tr></table>')


def link_button(label: str, url: str, main: bool) -> str:
    bg, fg, line = ("#c2410c", "#ffffff", "#c2410c") if main else ("#ffffff", "#18181b", "#a1a1aa")
    return (f'{_TABLE} style="margin:0 0 10px"><tr><td align="center" bgcolor="{bg}" style="background-color:{bg};'
            f'border:1px solid {line};border-radius:10px;padding:14px 20px"><a href="{url}" target="_blank" style="{_FONT}display:block;'
            f'font-size:16px;line-height:20px;font-weight:600;color:{fg};text-decoration:none"><span style="color:{fg}">{label}</span></a></td></tr></table>')


def _button(label: str, path: str, main: bool) -> str:
    return link_button(label, f"{config.APP_URL}{path}?utm_source=invite&amp;utm_medium=email", main)


def heading(html: str) -> str:
    return f'<h1 style="{_FONT}margin:0 0 18px;font-size:26px;line-height:33px;font-weight:700;color:#18181b">{html}</h1>'


def small_print(html: str) -> str:
    return f'<p style="{_FONT}margin:2px 0 22px;font-size:13px;line-height:20px;color:#6b6b74;text-align:center">{html}</p>'


def page(subject: str, content: str, unsubscribe: str, source: str = "") -> str:
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
        f'<title>{escape(subject)}</title></head><body style="margin:0;padding:16px;background-color:#ffffff">'
        f'{_TABLE} align="center" style="max-width:560px;margin:0 auto"><tr><td style="padding:8px 4px">{content}'
        f'<p style="{_FONT}margin:0;font-size:13px;line-height:20px;color:#6b6b74">{source}Don\'t want these emails? '
        f'<a href="{escape(unsubscribe)}" target="_blank" style="color:#52525b;text-decoration:underline">Unsubscribe</a>, or reply "stop".</p>'
        "</td></tr></table></body></html>")


def stop_text(unsubscribe: str) -> str:
    return f'Don\'t want these emails? Unsubscribe: {unsubscribe} or reply "stop".'


def greeting(today: datetime) -> str:
    """What follows "Hi Sam"."""
    if (today.month, today.day) >= (12, 15):
        return f", and an early Happy New Year {today.year + 1}!"
    return f", and Happy New Year {today.year}!" if today.month == 1 else ","


def _typo(name: str, unsubscribe: str, year: int, soon: bool) -> tuple[str, str, str]:
    """Short, with one thing to do. It may reach a stranger: it names nobody."""
    subject = "Your GitPulse sign-up didn't go through"
    story = [f"Hi {escape(first_name(name))},",
             "Someone signed up for GitPulse, but the email address had a typo, so our verification email never arrived. "
             "We think it was you.",
             "GitPulse saves how many people visit your GitHub, and who stars and follows you. GitHub itself shows visits for only 14 "
             f"days. {'Join before 1 January' if soon else 'Join today'} and you'll have {'all' if soon else 'the rest'} of {year} to look back on."]
    note, stranger = "It takes a minute, and there's nothing to verify.", "Not you? Ignore this, and we won't write again."
    html = page(subject, heading("Your sign-up didn't go through") + "".join(paragraph(x) for x in story)
                + _button("Sign up with GitHub", "/signup", True) + small_print(note) + paragraph(stranger), unsubscribe)
    text = "\n\n".join(unescape(x) for x in [*story, f"Sign up with GitHub: {config.APP_URL}/signup", note, stranger, stop_text(unsubscribe)])
    return subject, html, text


def render(version: str, p: dict, name: str, unsubscribe: str, today: datetime | None = None) -> tuple[str, str, str]:
    """(subject, html, text). In November and December it's about the year
    ahead; from 15 December to the end of January it wishes them a happy new year."""
    if version not in _IDS:
        raise EmailError(404, "no_template", "That version doesn't exist.")
    today = today or datetime.now(timezone.utc)
    soon = today.month >= 11
    year = today.year + soon
    if version == "typo":
        return _typo(name, unsubscribe, year, soon)
    repo = p["repo"] if p["repo"] and p["repo"]["stars"] >= STARS else None
    noticed = f'And people noticed: <b {INK}>{escape(repo["name"])}</b> has {repo["stars"]:,} stars.' if repo else ""
    forgets = "GitHub shows visits and clones for only the last 14 days. After that they're gone, and you're never told who unfollowed you."
    saves = "GitPulse saves every day: how many people visited, who followed and who left."
    start = (f"Connect before 1 January, and you'll be able to look back on all of your {year}." if soon
             else "Connect today, and every day from now on is yours to look back on.")

    # Said to everyone, just before the button.
    once = (f"<b {INK}>Connect once, then forget about it.</b> There's nothing to check and nothing to keep up. "
            "Focus on your work, and let the numbers wait until you want to look back on your year.")

    if version == "days":
        subject, head = f"Your {p['active']} days on GitHub", f"You were active on GitHub {p['active']} of the last 365 days"
        did = ([f"{p['commits']:,} commits"] if p["commits"] >= COMMITS else [f"{p['total']:,} contributions"] if p["total"] >= 300 else [])
        did += [f"a best streak of {p['streak']} days in a row"] if p["streak"] >= STREAK else []
        story = [" ".join(x for x in (f"That's {', with '.join(did)}." if did else "", noticed) if x)]
        chart = _year_chart(p["bars"])
        after = ["GitHub remembers the work. It doesn't remember how many people came to see it: visits and clones disappear after "
                 f"14 days. For <b {INK}>{p['gone']} of your {p['active']} active days</b>, those numbers are already gone from GitHub.", saves]
    elif version == "contributions":
        subject, head = f"Your {p['total']:,} contributions on GitHub", f"You made {p['total']:,} contributions on GitHub in the last year"
        story, chart, after = [noticed], _year_chart(p["bars"]), [forgets, saves]
    elif version == "stars":
        subject, head = f"How many people visited {p['repo']['name']}?", f"{p['repo']['stars']:,} people starred {escape(p['repo']['name'])}. How many visited?"
        story = ["Your work keeps getting found" + (f", and {p['followers']:,} people follow you for it." if p["followers"] >= FOLLOWERS else ".")]
        chart, after = _reach_chart(), [forgets, saves]
    elif version == "beginner":
        subject, head = f"Make {year} your year on GitHub", f"Make {year} the year people see what you can build"
        when = ("In January", "In March", "By December") if soon else ("This week", "In a few months", "A year from now")
        story = ["Every developer you look up to started with one repository and no followers.",
                 f"Picture your {year}. {when[0]}, you push one small project. {when[1]}, someone you've never met stars it. {when[2]}, you "
                 "have a year of real work that anyone hiring can open and read.",
                 "If you want to grow in tech, GitHub is one of the best places to do it. People can see what you build, not just read about it."]
        chart = goals(year)
        after = ["The hard part is staying motivated while the numbers are small, and GitHub shows your visitors for only 14 days. "
                 "GitPulse keeps every one from the day you connect, so you can watch yourself grow."]
        start = "Connect before 1 January, and your story is saved from day one." if soon else "Connect today, and your story is saved from day one."
    else:
        subject, head = "How many people visit your GitHub?", "Do you know how many people visit your GitHub?"
        story = ["Someone may be reading your code right now. A month from now, GitHub won't be able to tell you."]
        chart, after = _reach_chart(), [forgets, saves]

    source = f"The numbers are from your public GitHub profile, @{escape(p['login'])}. " if version in ("days", "contributions", "stars") else ""
    html = page(subject, (
        heading(head) + paragraph(f"Hi {escape(first_name(name))}{greeting(today)}") + "".join(paragraph(x) for x in story if x) + chart
        + "".join(paragraph(a) for a in [*after, once]) + paragraph(f"<b {INK}>{start}</b>")
        + _button(f"Start my {year} record", "/signup", True) + _button("See an example first", "/demo/dashboard", False)
        + small_print("Free, and it never changes anything in your GitHub account.")), unsubscribe, source)
    text = "\n\n".join(unescape(re.sub(r"<[^>]+>", "", x)) for x in [
        head, f"Hi {escape(first_name(name))}{greeting(today)}", *(x for x in story if x), *after, once, start,
        f"Start my {year} record: {config.APP_URL}/signup", f"See an example first: {config.APP_URL}/demo/dashboard",
        source + escape(stop_text(unsubscribe))])
    return subject, html, text
