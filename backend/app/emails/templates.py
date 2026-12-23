"""The design every email shares, and the ready-made messages.

Tables and inline styles, because that's what mail apps show reliably. No images:
many apps hide them until asked, so the chart is made of table cells.

A message is plain text the admin can change before sending: blank lines make
paragraphs, and {name} becomes the person's first name.
"""

from html import escape
from urllib.parse import urlsplit

from .. import config

_FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
_INK, _BODY, _MUTED = "#18181b", "#3f3f46", "#6b6b74"
_DARK, _ACCENT, _BUTTON = "#0c0c0d", "#f76b15", "#c2410c"

# Who signs the console's emails. Plain links below the button rather than a row of
# icons: icons read as marketing (Gmail's Promotions tab), and need images.
SIGNATURE = {
    "name": "Hema Kalyan Murapaka", "initials": "HK",
    "links": [("Portfolio", "https://hemakalyan.dev"), ("GitHub", "https://github.com/KalyanM45"),
              ("LinkedIn", "https://www.linkedin.com/in/hemakalyan")],
}

# `group`: who the console suggests it for (people.py). `link` is a page of the app.
TEMPLATES = [
    {"id": "connect_github", "name": "Connect GitHub", "group": "connect",
     "about": "They signed up but haven't connected GitHub.",
     "subject": "One step left: connect your GitHub",
     "heading": "Your dashboard is one step away",
     "message": "Hi {name},\n\nThanks for signing up for GitPulse. Your account is ready, but it's still empty because "
                "GitHub isn't connected yet.\n\nIf something went wrong when you tried, reply to this email and I'll help.",
     "steps": [("Open GitPulse", "Sign in with the email you used before."),
               ("Connect GitHub", "GitHub asks you to approve it. GitPulse only reads; it never changes anything."),
               ("See your numbers", "The first sync starts right away.")],
     "button": "Connect GitHub", "link": "/connect"},
    {"id": "reconnect_github", "name": "Reconnect GitHub", "group": "reconnect",
     "about": "GitHub stopped accepting their connection, or they disconnected.",
     "subject": "Your GitHub connection needs a refresh",
     "heading": "Reconnect GitHub to keep your history going",
     "message": "Hi {name},\n\nGitPulse can't read your GitHub account at the moment, so your numbers have stopped "
                "updating.\n\nReconnecting takes one click. Everything recorded so far is still there. GitHub only keeps "
                "two weeks of traffic, so the sooner you reconnect, the fewer days are missed.",
     "steps": [], "button": "Reconnect GitHub", "link": "/connect"},
    {"id": "first_sync", "name": "First sync didn't finish", "group": "first_sync",
     "about": "GitHub is connected, but their first sync hasn't finished.",
     "subject": "Your GitPulse dashboard needs another try",
     "heading": "Your first sync didn't finish",
     "message": "Hi {name},\n\nYour GitHub account is connected, but the first sync didn't finish, so your dashboard is "
                "still empty.\n\nOpen GitPulse and press Sync to try again. If it stops again, reply to this email and "
                "I'll look into it.",
     "steps": [], "button": "Open GitPulse", "link": "/dashboard"},
    {"id": "issue_seen", "name": "We saw a problem", "group": "issue",
     "about": "They ran into an error and it's being looked at.",
     "subject": "Something went wrong on GitPulse, and we're on it",
     "heading": "Sorry, that shouldn't have happened",
     "message": "Hi {name},\n\nYou ran into an error on GitPulse recently. It's on our side, and I'm looking into it.\n\n"
                "If you remember what you were doing, reply and tell me. It helps find the cause faster.",
     "steps": [], "button": "Open GitPulse", "link": "/dashboard"},
    {"id": "issue_fixed", "name": "Problem fixed", "group": "issue",
     "about": "The error they ran into is fixed.",
     "subject": "Fixed: the problem you ran into on GitPulse",
     "heading": "It's fixed. Please try again",
     "message": "Hi {name},\n\nYou ran into an error on GitPulse recently. It's fixed now, so what you were trying to do "
                "should work.\n\nSorry for the trouble. If anything still looks wrong, reply to this email.",
     "steps": [], "button": "Try again", "link": "/dashboard"},
    {"id": "come_back", "name": "Come back", "group": "quiet",
     "about": "Everything works, but they haven't opened GitPulse for two weeks.",
     "subject": "See what changed on your GitHub",
     "heading": "Your numbers kept moving",
     "message": "Hi {name},\n\nIt's been a while since you opened GitPulse. Your stars, followers and traffic have been "
                "recorded in the meantime.\n\nHave a look at what changed while you were away.",
     "steps": [], "button": "See what changed", "link": "/dashboard"},
    {"id": "news", "name": "News", "group": "active",
     "about": "Something new to share. Write what it is before sending.",
     "subject": "New on GitPulse", "heading": "", "message": "Hi {name},\n\n",
     "steps": [], "button": "Take a look", "link": "/dashboard"},
    {"id": "blank", "name": "Write your own", "group": "all",
     "about": "The GitPulse design with your own words.",
     "subject": "", "heading": "", "message": "Hi {name},\n\n",
     "steps": [], "button": "", "link": ""},
]
BY_ID = {t["id"]: t for t in TEMPLATES}


def link_url(link: str) -> str | None:
    """A page of the app ("/connect") or a full https address; None for anything else."""
    link = link.strip()
    if link.startswith("/") and not link.startswith("//"):
        return config.APP_URL + link
    parts = urlsplit(link)
    return link if parts.scheme == "https" and parts.netloc else None


def first_name(name: str) -> str:
    first = (name or "").strip().split(" ")[0][:40]
    return first[:1].upper() + first[1:] if first else "there"


def render(draft: dict, name: str, unsubscribe: str | None = None, reason: str = "you have a GitPulse account",
           ) -> tuple[str, str, str]:
    """(subject, html, text) for one person. `draft`: subject, heading, message,
    button, link, signature (sign it as the developer), and the template's steps."""
    def fill(s: str) -> str:
        return (s or "").replace("{name}", first_name(name)).strip()

    subject = " ".join(fill(draft["subject"]).split())
    heading, body = fill(draft.get("heading", "")), fill(draft["message"])
    paragraphs = [p.strip() for p in body.replace("\r\n", "\n").split("\n\n") if p.strip()]
    steps = draft.get("steps") or []
    label = (draft.get("button") or "").strip()
    url = link_url(draft.get("link") or "") if label else None

    signed = bool(draft.get("signature"))

    text = "\n\n".join([
        *([heading] if heading else []), *paragraphs,
        *([
            "\n".join(f"{i}. {t}: {d}" for i, (t, d) in enumerate(steps, 1))] if steps else []),
        *([f"{label}: {url}"] if url else []),
        *(["\n".join([SIGNATURE["name"], *(f"{n}: {u}" for n, u in SIGNATURE["links"])])] if signed else []),
        f"--\nYou got this because {reason}." + (f"\nStop these emails: {unsubscribe}" if unsubscribe else ""),
    ])
    return subject, _html(subject, heading, paragraphs, steps, label, url, signed, unsubscribe, reason), text


def _chart() -> str:
    bars = "".join(
        f'<td valign="bottom" style="padding:0 5px 0 0;"><div style="width:12px;height:{h}px;line-height:{h}px;font-size:1px;'
        f'border-radius:3px 3px 0 0;background-color:{c};">&nbsp;</div></td>'
        for h, c in ((10, "#3a2416"), (16, "#5a3016"), (12, "#5a3016"), (24, "#8f4315"), (20, "#8f4315"), (34, "#c95714"),
                     (44, _ACCENT)))
    return f'<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>{bars}</tr></table>'


def _signature() -> str:
    dot = '<span style="color:#c4c4cb;">&nbsp;&middot;&nbsp;</span>'
    links = dot.join(f'<a href="{u}" style="color:#9a3412;text-decoration:underline;white-space:nowrap;">{n}</a>'
                     for n, u in SIGNATURE["links"])
    return (f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0;'
            f'border-top:1px solid #ececef;"><tr><td width="44" valign="top" style="padding:22px 0 0;"><div style="width:44px;'
            f'height:44px;border-radius:22px;background-color:{_DARK};font:600 15px/44px {_FONT};color:#ff8b3e;'
            f'text-align:center;" aria-hidden="true">{SIGNATURE["initials"]}</div></td>'
            f'<td valign="top" style="padding:22px 0 0 14px;"><div style="font:600 15px/1.45 {_FONT};color:{_INK};">'
            f'{SIGNATURE["name"]}</div>'
            f'<div style="padding-top:2px;font:500 13.5px/1.7 {_FONT};">{links}</div></td></tr></table>')


def _html(subject, heading, paragraphs, steps, label, url, signed, unsubscribe, reason) -> str:
    title = (f'<h1 style="margin:28px 0 0;font:600 26px/1.25 {_FONT};letter-spacing:-0.4px;color:#ffffff;">'
             f"{escape(heading)}</h1>") if heading else ""
    text = "".join(f'<p style="margin:0 0 16px;font:400 16px/1.6 {_FONT};color:{_BODY};">'
                   + escape(p).replace("\n", "<br>") + "</p>" for p in paragraphs)
    rows = "".join(
        f'<tr><td width="28" valign="top" style="padding:14px 0 14px 18px;"><div style="width:26px;height:26px;'
        f'border-radius:13px;background-color:#fdeadd;font:600 13px/26px {_FONT};color:#9a3412;text-align:center;">{i}</div></td>'
        f'<td valign="top" style="padding:14px 18px 14px 14px;"><div style="font:600 15px/1.5 {_FONT};color:{_INK};">'
        f'{escape(t)}</div><div style="font:400 14px/1.5 {_FONT};color:{_MUTED};">{escape(d)}</div></td></tr>'
        for i, (t, d) in enumerate(steps, 1))
    steps_html = (f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;'
                  f'background-color:#fafafa;border:1px solid #ececef;border-radius:10px;">{rows}</table>') if rows else ""
    button = (f'<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 8px;"><tr>'
              f'<td bgcolor="{_BUTTON}" style="border-radius:8px;mso-padding-alt:13px 24px;"><a href="{escape(url)}" style="display:inline-block;'
              f'padding:13px 24px;font:600 15px/1.2 {_FONT};color:#ffffff;text-decoration:none;border-radius:8px;">'
              f"{escape(label)}</a></td></tr></table>") if url else ""
    stop = (f' <a href="{escape(unsubscribe)}" style="color:{_MUTED};text-decoration:underline;">Stop these emails</a>.'
            if unsubscribe else "")
    # The inbox preview line; the filler keeps mail apps from adding the text below it.
    preheader = escape(" ".join(p for p in paragraphs if not p.lower().startswith("hi "))[:110])
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">
<title>{escape(subject)}</title></head>
<body style="margin:0;padding:0;background-color:#f1f1f3;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">{preheader}{"&zwnj;&nbsp;" * 60}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f1f1f3"><tr>
<td align="center" style="padding:32px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr><td bgcolor="{_DARK}" style="padding:28px 32px 30px;border-radius:14px 14px 0 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="bottom" style="font:600 18px/1.2 {_FONT};color:#ffffff;">Git<span style="color:#ff8b3e;">Pulse</span></td>
<td align="right" valign="bottom" width="130">{_chart()}</td></tr></table>
{title}</td></tr>
<tr><td bgcolor="#ffffff" style="padding:30px 32px 28px;border-radius:0 0 14px 14px;">{text}{steps_html}{button}{_signature() if signed else ""}</td></tr>
<tr><td align="center" style="padding:20px 24px 0;font:400 12.5px/1.6 {_FONT};color:{_MUTED};">
You got this because {escape(reason)}.{stop}</td></tr>
</table></td></tr></table></body></html>"""
