"""Invites for people who don't have an account, written from their public GitHub activity.

GitPulse never sends these: the email service only allows email to people who asked for
it. The admin copies one and sends it from their own mailbox, to someone they know.

`email_contacts` has one row per person written to (their GitHub id and login, no name or
address). Its id signs the email's unsubscribe link, and the row is how the console
knows not to write to them again.
"""

from datetime import datetime, timedelta, timezone
from html import escape

import requests

from .. import config, database
from ..auth.sessions import aware
from ..tenant import use
from .sender import EmailError
from .templates import first_name

# From when a number is worth mentioning. Below, it's left out: nobody likes hearing theirs is small.
ACTIVE_DAYS, CONTRIBUTIONS, COMMITS, STREAK, STARS, FOLLOWERS = 100, 1000, 500, 10, 20, 100
# A beginner has at most this many repositories and followers.
FEW_REPOS, FEW_FOLLOWERS = 2, 20

VERSIONS = [
    {"id": "days", "name": "Active days", "about": f"On GitHub {ACTIVE_DAYS} days a year or more"},
    {"id": "contributions", "name": "Contributions", "about": f"Fewer days, but {CONTRIBUTIONS:,} contributions or more"},
    {"id": "stars", "name": "Stars", "about": f"Less active, with a repository of {STARS} stars or more"},
    {"id": "beginner", "name": "Beginner", "about": "One or two repositories, just starting"},
    {"id": "general", "name": "General", "about": "Everyone else: no numbers"},
]
_IDS = [v["id"] for v in VERSIONS]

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
    before = _contacts().find_one({"github_id": gid}) or {}
    if before.get("email_opt_out_at"):
        raise EmailError(409, "unsubscribed", f"@{user['login']} unsubscribed. Don't write to them.")
    return {**_summary(user), "written_at": aware(before["at"]).isoformat() if before else None}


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
    return out + [v for v in ("general", "beginner") if v not in out]


_SAM = {"github_id": 0, "login": "sam-dev", "name": "Sam", "followers": 900, "repos": 14, "active": 214, "gone": 205, "streak": 23,
        "total": 1643, "commits": 1204, "repo": {"name": "ai-gallery", "stars": 320},
        "bars": [31, 44, 38, 52, 20, 12, 35, 48, 61, 57, 40, 33, 8, 15, 42, 55, 70, 64, 49, 30, 26, 45, 58, 66, 51, 47]}


def sample(version: str) -> tuple[str, str]:
    """A version as a made-up person would get it."""
    return render(version, _SAM, "Sam", f"{config.APP_URL}/email-preferences")


# ── Writing to someone ───────────────────────────────────────────────────────

def write(login: str, name: str, version: str, admin: dict) -> dict:
    """The finished email for one person, kept on record with their unsubscribe link."""
    from .service import opt_out_token

    person = look_up(login, admin)
    if version not in fits(person):
        raise EmailError(400, "wrong_version", "That version isn't true for this person.")
    _contacts().update_one({"github_id": person["github_id"]}, {"$set": {
        "login": person["login"], "version": version, "by": admin["email"], "at": datetime.now(timezone.utc)}}, upsert=True)
    row = _contacts().find_one({"github_id": person["github_id"]}, {"_id": 1})
    subject, html = render(version, person, name, f"{config.APP_URL}/email-preferences?t={opt_out_token(row['_id'])}")
    return {"login": person["login"], "subject": subject, "html": html}


def stop(contact_id: str) -> bool:
    """For someone who replied "stop" instead of pressing the link."""
    from .service import opt_out_token, set_opt_out

    return set_opt_out(opt_out_token(contact_id))


def written(page: int = 1, limit: int = 10) -> dict:
    rows = _contacts().find({}).sort([("at", -1), ("_id", 1)]).skip((page - 1) * limit).limit(limit)
    names = {v["id"]: v["name"] for v in VERSIONS}
    return {"page": page, "total": _contacts().count_documents({}), "items": [{
        "id": str(r["_id"]), "login": r.get("login", ""), "version": names.get(r.get("version"), ""), "by": r.get("by", ""),
        "at": aware(r["at"]).isoformat(), "unsubscribed": bool(r.get("email_opt_out_at"))} for r in rows]}


# ── The email ────────────────────────────────────────────────────────────────
# It gets pasted into Gmail, so: no images, no <style>, colours and padding on table
# cells, and no percentage widths in styles (copying turns them into pixels).

_FONT = "font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;"
_TABLE = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"'
_INK = 'style="color:#18181b"'


def _p(html: str) -> str:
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


def _goals(year: int) -> str:
    cells = "".join(f'<td align="center" valign="top" style="padding:0 4px">{_t(n, 34, "#ff8a3d", 700)}{_t(what, 14, "#d4d4d8")}</td>'
                    for n, what in (("1", "project you care about"), ("52", "weeks, one small commit in each"),
                                    ("365", "days to look back on")))
    return _panel(_t(f"A {year} resolution you can keep", 16, "#fafafa", 600, 16)
                  + f'{_TABLE} style="table-layout:fixed"><tr>{cells}</tr></table>')


def _button(label: str, path: str, main: bool) -> str:
    bg, fg, line = ("#c2410c", "#ffffff", "#c2410c") if main else ("#ffffff", "#18181b", "#a1a1aa")
    url = f"{config.APP_URL}{path}?utm_source=invite&amp;utm_medium=email"
    return (f'{_TABLE} style="margin:0 0 10px"><tr><td align="center" bgcolor="{bg}" style="background-color:{bg};'
            f'border:1px solid {line};border-radius:10px;padding:14px 20px"><a href="{url}" target="_blank" style="{_FONT}display:block;'
            f'font-size:16px;line-height:20px;font-weight:600;color:{fg};text-decoration:none"><span style="color:{fg}">{label}</span></a></td></tr></table>')


def render(version: str, p: dict, name: str, unsubscribe: str, today: datetime | None = None) -> tuple[str, str]:
    """(subject, html). In November and December it's about the year ahead."""
    if version not in _IDS:
        raise EmailError(404, "no_template", "That version doesn't exist.")
    today = today or datetime.now(timezone.utc)
    soon = today.month >= 11
    year = today.year + soon
    repo = p["repo"] if p["repo"] and p["repo"]["stars"] >= STARS else None
    noticed = f'And people noticed: <b {_INK}>{escape(repo["name"])}</b> has {repo["stars"]:,} stars.' if repo else ""
    forgets = "GitHub shows visits and clones for only the last 14 days. After that they're gone, and you're never told who unfollowed you."
    saves = "GitPulse saves every day for you, even when you don't open it: how many people visited, who followed and who left."
    start = (f"Connect before 1 January, and you'll be able to look back on all of your {year}." if soon
             else "Connect today, and every day from now on is yours to look back on.")

    if version == "days":
        subject, head = f"Your {p['active']} days on GitHub", f"You were active on GitHub {p['active']} of the last 365 days"
        did = ([f"{p['commits']:,} commits"] if p["commits"] >= COMMITS else [f"{p['total']:,} contributions"] if p["total"] >= 300 else [])
        did += [f"a best streak of {p['streak']} days in a row"] if p["streak"] >= STREAK else []
        story = [" ".join(x for x in (f"That's {', with '.join(did)}." if did else "", noticed) if x)]
        chart = _year_chart(p["bars"])
        after = ["GitHub remembers the work. It doesn't remember how many people came to see it: visits and clones disappear after "
                 f"14 days. For <b {_INK}>{p['gone']} of your {p['active']} active days</b>, those numbers are already gone from GitHub.", saves]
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
        chart = _goals(year)
        after = ["The hard part is staying motivated while the numbers are small, and GitHub shows your visitors for only 14 days. "
                 "GitPulse keeps every one from the day you connect, so you can watch yourself grow."]
        start = "Connect before 1 January, and your story is saved from day one." if soon else "Connect today, and your story is saved from day one."
    else:
        subject, head = "How many people visit your GitHub?", "Do you know how many people visit your GitHub?"
        story = ["Someone may be reading your code right now. A month from now, GitHub won't be able to tell you."]
        chart, after = _reach_chart(), [forgets, saves]

    source = f"The numbers are from your public GitHub profile, @{escape(p['login'])}. " if version in ("days", "contributions", "stars") else ""
    html = (
        f'{_TABLE} style="max-width:560px"><tr><td style="padding:8px 4px"><h1 style="{_FONT}margin:0 0 18px;font-size:26px;'
        f'line-height:33px;font-weight:700;color:#18181b">{head}</h1>'
        + _p(f"Hi {escape(first_name(name))},") + "".join(_p(s) for s in story if s) + chart + "".join(_p(a) for a in after)
        + _p(f"<b {_INK}>{start}</b>") + _button(f"Start my {year} record", "/signup", True) + _button("See an example first", "/demo/dashboard", False)
        + f'<p style="{_FONT}margin:2px 0 22px;font-size:13px;line-height:20px;color:#6b6b74;text-align:center">Free, and it never changes '
          "anything in your GitHub account.</p>"
        + _p("Hema Kalyan")
        + f'<p style="{_FONT}margin:0;font-size:13px;line-height:20px;color:#6b6b74">{source}Don\'t want these emails? '
          f'<a href="{escape(unsubscribe)}" target="_blank" style="color:#52525b;text-decoration:underline">Unsubscribe</a>, or reply "stop".</p>'
          "</td></tr></table>")
    return subject, html
