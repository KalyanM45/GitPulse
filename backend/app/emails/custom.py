"""Emails written with ChatGPT (or anything else): the prompt that describes our design,
and turning what comes back into an email that is safe to send.

The admin pastes HTML whose first line is `<!-- Subject: … -->`. Only plain formatting is
kept (no scripts, styles, images or forms), and the logo and the unsubscribe line are
added here, so an email can't go out without them.
"""

import re
from html import escape, unescape
from html.parser import HTMLParser

from .. import config
from .sender import EmailError
from .templates import first_name

MAX_LENGTH = 60_000

_SUBJECT = re.compile(r"<!--\s*subject\s*:\s*(.*?)\s*-->", re.I | re.S)
_VOID = {"br", "hr"}
_TAGS = {"table", "tbody", "thead", "tr", "td", "th", "div", "p", "h1", "h2", "h3", "a", "b", "strong", "i", "em", "u",
         "span", "ul", "ol", "li", "blockquote", "code", "center"} | _VOID
_DROP = {"script", "style", "title", "svg", "iframe", "object", "form", "select", "textarea", "button", "template", "noscript", "math"}
_ATTRS = {"style", "align", "valign", "width", "height", "bgcolor", "role", "cellpadding", "cellspacing", "border", "colspan", "rowspan", "href"}
_BAD_STYLE = re.compile(r"url\s*\(|expression|@import|position\s*:|javascript|behavior|\\|/\*", re.I)
_BLOCKS = {"p", "div", "h1", "h2", "h3", "tr", "li", "table", "br", "blockquote"}


class _Clean(HTMLParser):
    """Rebuilds the HTML from what's allowed, with every tag closed."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.text: list[str] = []
        self.open: list[str] = []
        self.links: list[str] = []
        self.dropping: list[str] = []

    def handle_starttag(self, tag, attrs):
        if self.dropping or tag in _DROP:
            if tag in _DROP:
                self.dropping.append(tag)
            return
        if tag not in _TAGS:
            return
        kept = []
        for k, v in attrs:
            v = (v or "").strip()
            if k not in _ATTRS or (k == "style" and _BAD_STYLE.search(v)):
                continue
            if k == "href":
                if tag != "a" or not v.lower().startswith(("https://", "mailto:", f"{config.APP_URL}/")):
                    continue
                kept.append('target="_blank"')
            kept.append(f'{k}="{escape(v)}"')
        if tag in _BLOCKS:
            self.text.append("\n")
        self.out.append(f"<{' '.join([tag, *kept])}>")
        if tag not in _VOID:
            self.open.append(tag)
            if tag == "a":
                self.links.append(dict(attrs).get("href") or "")

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in _VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if self.dropping:
            if tag == self.dropping[-1]:
                self.dropping.pop()
            return
        if tag not in self.open:
            return
        while True:
            last = self.open.pop()
            self.out.append(f"</{last}>")
            if last == "a" and self.links:
                url = self.links.pop()
                self.text.append(f": {url}" if url.startswith("http") else "")
            if last in _BLOCKS:
                self.text.append("\n")
            if last == tag:
                return

    def handle_data(self, data):
        if not self.dropping:
            self.out.append(escape(data, quote=False))
            self.text.append(re.sub(r"\s+", " ", data))

    def done(self) -> tuple[str, str]:
        self.close()
        while self.open:
            self.handle_endtag(self.open[-1])
        text = re.sub(r"[ \xa0]*\n\s*", "\n\n", "".join(self.text)).strip()
        return "".join(self.out).strip(), text


def parse(pasted: str) -> tuple[str, str, str]:
    """(subject, html, text) from what was pasted, {name} still in place."""
    if not pasted.strip():
        raise EmailError(400, "no_message", "Paste the email first.")
    subject = _SUBJECT.search(pasted)
    # Anything around the code block is the assistant talking.
    fenced = re.search(r"```[a-z]*\s*\n(.*?)```", pasted, re.I | re.S)
    clean = _Clean()
    clean.feed(fenced.group(1) if fenced else pasted)
    html, text = clean.done()
    if not text:
        raise EmailError(400, "no_message", "There's no text in what you pasted.")
    if not subject or not subject.group(1).strip():
        raise EmailError(400, "no_subject", "The first line has to be <!-- Subject: your subject -->.")
    return " ".join(unescape(subject.group(1)).split())[:150], html, text


def fill(pasted: str, name: str) -> tuple[str, str, str]:
    subject, html, text = parse(pasted)
    first = first_name(name)
    return subject.replace("{name}", first), html.replace("{name}", escape(first)), text.replace("{name}", first)


def example() -> str:
    """Our own pieces, as the email code makes them, so the prompt can't fall behind the design."""
    from . import invites as i
    from .templates import steps_table

    year = i.goals(2027)
    return "\n\n".join([
        "<!-- Subject: Your year on GitHub -->",
        "<!-- Heading: once, at the top -->\n" + i.heading("Your work deserves to be remembered"),
        "<!-- Paragraph -->\n" + i.paragraph("Hi {name},"),
        "<!-- Paragraph with bold words -->\n" + i.paragraph(f"<b {i.INK}>Connect once, then forget about it.</b> Focus on your work."),
        "<!-- Dark panel with big numbers -->\n" + year,
        "<!-- Numbered steps -->\n" + steps_table([("Open GitPulse", "Sign in with your email."), ("Connect GitHub", "GitPulse only reads.")]),
        "<!-- Main button -->\n" + i.link_button("Open GitPulse", f"{config.APP_URL}/dashboard", True),
        "<!-- Second button -->\n" + i.link_button("See an example first", f"{config.APP_URL}/demo/dashboard", False),
        "<!-- Small print -->\n" + i.small_print("Free, and it never changes anything in your GitHub account."),
    ])


def prompt() -> str:
    url = config.APP_URL
    return f"""Write an email for GitPulse as HTML, in GitPulse's own design.

WHAT I WANT THE EMAIL TO SAY
[Describe it here: who it's for, what it's about, and what they should do next.]

ABOUT GITPULSE
GitPulse saves a developer's GitHub numbers every day: visits, clones, stars and followers, including who unfollowed. GitHub itself shows visits and clones for only the last 14 days. It is free to start, only reads from GitHub, and never changes anything there.

HOW TO WRITE
- Write to one person, about them. Short paragraphs of one to three sentences, in simple words.
- Start with "Hi {{name}}," exactly like that. GitPulse replaces {{name}} with their first name. There are no other placeholders.
- Use only facts I gave you or that are above. Never invent numbers, quotes, customers or deadlines.
- GitPulse shows how many people visited, never who they were. Don't say otherwise.
- No emojis, no ALL CAPS, no "act now" pressure.
- Subject: under 50 characters, and true.
- Aim for 80 to 180 words, one main button and at most one second button.

DESIGN
- White background, one column, 560px wide at most. It must also read well on a phone.
- Font: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif, written on every element.
- Heading: 26px, bold, #18181b. Paragraphs: 16px, 25px line height, #3f3f46. Bold words inside them: #18181b. Small print: 13px, #6b6b74.
- Dark panel: background #0c0c0d, 12px corners, 22px padding. Inside it: white text #fafafa, grey text #a1a1aa, big numbers 34px bold in #ff8a3d, chart bars #f76b15 for the highlight and #52525b for the rest.
- Main button: background #c2410c, white text, 10px corners, full width. Second button: white, #18181b text, 1px #a1a1aa border.
- Light box for steps: background #fafafa, 1px #ececef border, 10px corners. Step number: #9a3412 on a #fdeadd circle.
- Orange is only for the main button and the numbers that matter. No other colours.

RULES THAT KEEP IT WORKING IN GMAIL AND OUTLOOK
- Only tables, div, p, h1, h2, a, b, span, ul, li and br. Every style goes in a style="" attribute.
- No images, no <style> or <script>, no classes, no web fonts, no forms, no CSS background images, no position or flexbox. They get removed.
- Draw charts with table cells that have a background colour, never with pictures.
- Put background colours on table cells, with bgcolor as well.
- Links must start with https://. Useful ones: {url}/signup, {url}/connect, {url}/dashboard, {url}/demo/dashboard
- Don't add a logo, a signature, a footer or an unsubscribe link. GitPulse adds what's needed.

COPY THESE PIECES
Reuse this HTML as it is and change only the words and links. Leave out the pieces you don't need, and leave out their comments.

{example()}

WHAT TO ANSWER WITH
One HTML code block and nothing else. Its first line must be the subject, like this:
<!-- Subject: Your year on GitHub -->
After it comes only the content, from the heading to the last line. No <html>, <head> or <body>.
"""
