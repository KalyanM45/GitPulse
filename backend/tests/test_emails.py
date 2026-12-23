"""Emails: who's at which stage, sending once, stopping them, and account emails."""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import access, config, database
from app.auth import crypto, firebase_admin
from app.emails import invites, sender, service, templates
from app.main import app
from tests.test_access import ADMIN, h, setup  # noqa: F401  (setup is the autouse fixture)

NOW = datetime.now(timezone.utc)
SEND = "send-0123456789abcdef"


@pytest.fixture
def client():
    return TestClient(app)


@pytest.fixture
def outbox(monkeypatch):
    """What would have gone to Resend: (idempotency key, message)."""
    monkeypatch.setattr(config, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(config, "EMAIL_FROM", "hello@mail.example.com")
    monkeypatch.setattr(config, "EMAIL_REPLY_TO", "help@example.com")
    out = []

    class Ok:
        status_code, headers = 200, {"content-type": "application/json"}

        def __init__(self, n):
            self.n = n

        def json(self):
            return {"data": [{"id": f"id-{i}"} for i in range(self.n)]}

    def post(url, json, headers, timeout):
        assert url == "https://api.resend.com/emails/batch" and headers["User-Agent"]
        out.extend((headers["Idempotency-Key"], m) for m in json)
        return Ok(len(json))

    monkeypatch.setattr(sender.requests, "post", post)
    return out


def add(email, **extra):
    row = {"firebase_uid": f"uid-{email}", "email": email, "name": "ana lee", "role": "member", "created_at": NOW,
           "last_seen_at": NOW, **extra}
    return database.get_db()["users"].insert_one(row).inserted_id


def draft(tid="connect_github", **over):
    t = templates.BY_ID[tid]
    return {"template": tid, **{k: t[k] for k in ("subject", "heading", "message", "button", "link")}, **over}


def send(client, emails, d=None, sid=SEND):
    return client.post("/api/admin/emails/send", headers=h(ADMIN), json={"send_id": sid, "draft": d or draft(), "emails": emails})


def test_everyone_is_at_the_right_stage(client):
    db, gh = database.get_db(), {"id": 1, "login": "ana", "token_enc": crypto.encrypt("t")}
    add("new@example.com")
    add("left@example.com", github_link={"id": 1})
    add("refused@example.com", github={**gh, "token_revoked_at": NOW}, github_link={"id": 1})
    add("waiting@example.com", github=gh)
    for e, seen in (("active@example.com", NOW), ("quiet@example.com", NOW - timedelta(days=20))):
        db["meta"].insert_one({"_id": f"sync:{add(e, github=gh, last_seen_at=seen)}", "last_sync_at": NOW})
    add("leaving@example.com", deletion={"requested_at": NOW, "delete_at": NOW})
    db["error_events"].insert_one({"email": "new@example.com", "source": "connect", "message": "Popup closed", "at": NOW})
    page = client.get("/api/admin/emails", headers=h(ADMIN)).json()
    got = {p["email"].split("@")[0]: p for p in page["people"]}
    assert {k: v["stage"] for k, v in got.items() if k != "admin"} == {
        "new": "connect", "left": "reconnect", "refused": "reconnect", "waiting": "first_sync",
        "active": "active", "quiet": "quiet"}
    assert got["new"]["problem"]["what"] == "Popup closed" and got["active"]["problem"] is None
    assert page["ready"] is False


def test_sending_reaches_each_person_once(client, outbox):
    add("a@example.com"), add("b@example.com", name="")
    assert send(client, ["A@example.com", "b@example.com"]).json() == {"sent": 2, "skipped": []}
    assert [m["to"] for _, m in outbox] == [["a@example.com"], ["b@example.com"]]
    first = outbox[0][1]
    assert "Hi Ana," in first["html"] and "Hi there," in outbox[1][1]["text"]
    assert f"{config.APP_URL}/connect" in first["html"] and first["from"] == "GitPulse <hello@mail.example.com>"
    # Pressed twice: nothing more goes out.
    again = send(client, ["a@example.com", "b@example.com"]).json()
    assert again["sent"] == 0 and len(outbox) == 2
    log = client.get("/api/admin/emails/log", headers=h(ADMIN)).json()
    assert outbox[0][1]["reply_to"] == "help@example.com"
    assert log["total"] == 2 and {i["status"] for i in log["items"]} == {"sent"}
    done = client.get("/api/admin/activity", headers=h(ADMIN)).json()["items"]
    assert [(a["action"], a["target"]) for a in done] == [("email_sent", "2 members")]


def test_a_failed_send_can_be_tried_again_with_the_same_key(client, outbox, monkeypatch):
    add("a@example.com")
    works = sender.requests.post

    def down(*a, **k):
        raise sender.requests.RequestException("timeout")

    monkeypatch.setattr(sender.requests, "post", down)
    r = send(client, ["a@example.com"])
    assert r.status_code == 502 and r.json()["detail"]["code"] == "email_no_answer"
    assert database.get_db()["email_log"].find_one()["status"] == "failed"
    monkeypatch.setattr(sender.requests, "post", works)
    assert send(client, ["a@example.com"]).json()["sent"] == 1
    assert [k for k, _ in outbox] == [SEND] and database.get_db()["email_log"].count_documents({}) == 1


def test_stopping_emails(client, outbox):
    uid = add("a@example.com")
    send(client, ["a@example.com"])
    url = outbox[0][1]["headers"]["List-Unsubscribe"].strip("<>")
    assert url == f"{config.APP_URL}/api/email/stop?t={service.opt_out_token(uid)}"
    path = url.removeprefix(config.APP_URL)
    assert client.get(path).status_code == 405  # opening the link (or a scanner doing so) changes nothing
    assert client.post(path[:-1] + ("0" if path[-1] != "0" else "1")).status_code == 404
    assert client.post("/api/email/stop?t=nonsense").status_code == 404
    assert client.post(path).json() == {"stopped": True}
    r = send(client, ["a@example.com"], sid=SEND + "2").json()
    assert r == {"sent": 0, "skipped": [{"email": "a@example.com", "why": "Stopped emails"}]} and len(outbox) == 1
    client.post(path.replace("stop", "resume"))
    assert send(client, ["a@example.com"], sid=SEND + "3").json()["sent"] == 1


def gh_user(login="sam-dev", gid=77, active=214, per_day=6, stars=320, repos=14, followers=40):
    """GitHub's answer: `active` days in a row up to today."""
    days = [{"date": "2026-01-01", "contributionCount": per_day if i >= 365 - active else 0} for i in range(365)]
    return {"databaseId": gid, "login": login, "name": "sam roy", "followers": {"totalCount": followers},
            "contributionsCollection": {"totalCommitContributions": active * per_day, "contributionCalendar": {
                "totalContributions": active * per_day, "weeks": [{"contributionDays": days}]}},
            "repositories": {"totalCount": repos, "nodes": [{"name": "ai-<b>gallery", "stargazerCount": stars}] if repos else []}}


@pytest.fixture
def github(monkeypatch):
    """Who GitHub knows, and an admin whose own GitHub is connected."""
    from app.services import github_service

    known = {"sam-dev": gh_user()}
    monkeypatch.setattr(github_service, "_graphql", lambda q, v, timeout=0: {"user": known.get(v["u"])})
    TestClient(app).get("/api/admin/emails", headers=h(ADMIN))  # makes the admin's row
    database.get_db()["users"].update_one({"email": ADMIN}, {"$set": {
        "github": {"id": 1, "login": "boss", "token_enc": crypto.encrypt("t")}, "github_link": {"id": 1, "login": "boss"}}})
    return known


def invite(client, login="sam-dev", version="days", email="Sam@Example.com"):
    return client.post("/api/admin/emails/invites", headers=h(ADMIN), json={"email": email, "login": login, "name": "sam", "version": version})


def test_an_invite_is_about_them_and_can_be_stopped(client, github, outbox):
    p = client.get("/api/admin/emails/invites/person?login=@sam-dev", headers=h(ADMIN)).json()
    assert (p["active"], p["gone"], p["streak"], p["total"]) == (214, 200, 214, 1284)
    assert p["fits"] == ["days", "contributions", "stars", "general", "beginner"]
    assert invite(client).json() == {"email": "sam@example.com", "subject": "Your 214 days on GitHub"}
    (_, m), = outbox
    assert m["to"] == ["sam@example.com"] and m["from"] == "GitPulse <hello@mail.example.com>"
    assert "Hi Sam" in m["html"] and "200 of your 214 active days" in m["html"] and "200 of your 214 active days" in m["text"]
    assert "<b>gallery" not in m["html"] and "<img" not in m["html"] and "ai-<b>gallery has" not in m["html"]
    stop = m["headers"]["List-Unsubscribe"].strip("<>").removeprefix(config.APP_URL)
    assert stop.split("t=")[1] in m["html"] and stop.split("t=")[1] in m["text"]
    row = client.get("/api/admin/emails/invites", headers=h(ADMIN)).json()["sent"]["items"][0]
    assert (row["email"], row["login"], row["unsubscribed"]) == ("sam@example.com", "sam-dev", False)
    assert invite(client).json()["detail"]["code"] == "already_invited"
    assert client.post(stop).json() == {"stopped": True}
    # By the same address or the same GitHub account.
    assert invite(client, "", "general").json()["detail"]["code"] == "unsubscribed"
    assert invite(client, email="other@example.com").json()["detail"]["code"] == "unsubscribed" and len(outbox) == 1
    # It still holds once they have an account.
    add("else@example.com", github_link={"id": 77}), add("sam@example.com")
    assert [x["why"] for x in send(client, ["else@example.com", "sam@example.com"]).json()["skipped"]] == ["Stopped emails"] * 2
    client.post(stop.replace("stop", "resume"))
    assert send(client, ["else@example.com", "sam@example.com"], sid=SEND + "2").json()["sent"] == 2
    done = client.get("/api/admin/activity", headers=h(ADMIN)).json()["items"]
    assert ("invite_sent", "sam@example.com") in [(a["action"], a["target"]) for a in done]


def test_an_invite_without_github(client, outbox):
    assert invite(client, "", "days").json()["detail"]["code"] == "wrong_version"
    assert invite(client, "", "general", "not an email").status_code == 422 and outbox == []
    assert invite(client, "", "general").status_code == 200 and invite(client, "", "beginner", "b@example.com").status_code == 200
    html = outbox[0][1]["html"]
    assert "Hi Sam" in html and "sam-dev" not in html and "ai-gallery" not in html  # nothing made up
    assert client.get("/api/admin/emails/invites", headers=h(ADMIN)).json()["sent"]["total"] == 2


def test_inviting_again_after_a_while(client, github, outbox):
    contacts = database.get_db()["email_contacts"]
    invite(client, "", "general")
    contacts.update_one({}, {"$set": {"at": NOW - invites.AGAIN_AFTER - timedelta(days=1)}})
    assert invite(client).status_code == 200 and contacts.count_documents({}) == 1 and contacts.find_one()["github_id"] == 77


def test_an_invite_that_fails(client, outbox, monkeypatch):
    works, contacts = sender.requests.post, database.get_db()["email_contacts"]
    seen = []

    def down(*a, **k):
        seen.append(k["headers"]["Idempotency-Key"])
        raise sender.requests.RequestException("timeout")

    monkeypatch.setattr(sender.requests, "post", down)
    assert invite(client, "", "general").json()["detail"]["code"] == "email_no_answer"
    # It may have gone: its link works, but it isn't listed as sent.
    assert contacts.count_documents({}) == 1 and invites.sent()["total"] == 0
    monkeypatch.setattr(sender.requests, "post", works)
    assert invite(client, "", "general").status_code == 200 and [k for k, _ in outbox] == seen
    monkeypatch.setattr(sender, "send", lambda *a: (_ for _ in ()).throw(sender.EmailError(502, "email_refused", "x")))
    assert invite(client, "", "general", "b@example.com").status_code == 502 and contacts.count_documents({}) == 1


def test_an_unsubscribe_outlives_the_account(client, outbox):
    from app import account_deletion

    invite(client, "", "general")
    contacts = database.get_db()["email_contacts"]
    service.set_opt_out(service.opt_out_token(contacts.find_one()["_id"]))
    uid = add("sam@example.com")
    database.get_db()["users"].update_one({"_id": uid}, {"$unset": {"firebase_uid": ""}})
    account_deletion._erase(database.get_db()["users"].find_one({"_id": uid}))
    left = contacts.find_one()
    assert "email" not in left and "sam@example.com" not in str(left)
    assert invite(client, "", "general").json()["detail"]["code"] == "unsubscribed"
    add("sam@example.com")
    assert send(client, ["sam@example.com"]).json()["sent"] == 0


def test_a_test_invite_goes_only_to_the_admin(client, outbox, monkeypatch):
    monkeypatch.setattr(access, "ACCESS_MODE", "admins")
    r = client.post("/api/admin/emails/invites/test", headers=h(ADMIN), json={"version": "days", "name": "x"})
    assert r.json() == {"to": ADMIN} and outbox[0][1]["to"] == [ADMIN] and outbox[0][1]["subject"].startswith("[Test] ")
    assert database.get_db()["email_contacts"].count_documents({}) == 0


@pytest.mark.parametrize("person,best", [
    ({"active": 40, "per_day": 30}, "contributions"), ({"active": 9, "per_day": 1}, "stars"),
    ({"active": 9, "per_day": 1, "stars": 1, "repos": 2, "followers": 3}, "beginner"), ({"active": 0, "stars": 0, "repos": 0, "followers": 0}, "beginner"),
    ({"active": 9, "per_day": 1, "stars": 1, "repos": 9}, "general")])
def test_the_version_that_fits(client, github, outbox, person, best):
    github["sam-dev"] = gh_user(**person)
    assert client.get("/api/admin/emails/invites/person?login=sam-dev", headers=h(ADMIN)).json()["fits"][0] == best
    assert invite(client, version="days").json()["detail"]["code"] == "wrong_version"
    assert invite(client, version=best).status_code == 200


def test_who_cannot_be_invited(client, github, outbox, monkeypatch):
    assert invite(client, "nobody-here").status_code == 404 and invite(client, "no spaces").status_code == 400
    add("sam@example.com", github_link={"id": 77})
    assert invite(client).json()["detail"]["code"] == "already_member"
    assert invite(client, "", "general").json()["detail"]["code"] == "already_member"
    database.get_db()["users"].delete_one({"email": "sam@example.com"})
    monkeypatch.setattr(access, "ACCESS_MODE", "admins")
    assert invite(client).json()["detail"]["code"] == "admins_only"
    assert database.get_db()["email_contacts"].count_documents({}) == 0


def test_someone_who_replied_stop(client, github, outbox):
    invite(client)
    cid = client.get("/api/admin/emails/invites", headers=h(ADMIN)).json()["sent"]["items"][0]["id"]
    assert client.post(f"/api/admin/emails/invites/{cid}/stop", headers=h(ADMIN)).json() == {"ok": True}
    assert client.post("/api/admin/emails/invites/nonsense/stop", headers=h(ADMIN)).status_code == 404
    assert invite(client).json()["detail"]["code"] == "unsubscribed"


def test_invites_follow_the_calendar():
    for v in invites.VERSIONS:
        dec, _ = invites.render(v["id"], invites._SAM, "", "#", datetime(2026, 12, 23, tzinfo=timezone.utc)), None
        may, _ = invites.render(v["id"], invites._SAM, "", "#", datetime(2027, 5, 1, tzinfo=timezone.utc)), None
        assert "before 1 January" in dec[1] and "Start my 2027 record" in dec[1] and len(dec[1]) < 30_000
        assert "Hi there, and an early Happy New Year 2027!" in dec[1] and "Connect once, then forget about it." in may[1]
        jan = invites.render(v["id"], invites._SAM, "", "#", datetime(2027, 1, 5, tzinfo=timezone.utc))
        assert all("Hi there, and Happy New Year 2027!" in part for part in jan[1:]) and "New Year" not in may[1]
        assert "January" not in may[1] and "Connect today" in may[1] and "Start my 2027 record" in may[1]


def test_only_members_and_only_admins(client, outbox, monkeypatch):
    add("a@example.com")
    assert client.get("/api/admin/emails", headers=h("a@example.com")).status_code == 403
    assert client.post("/api/admin/emails/send", headers=h("a@example.com"),
                       json={"send_id": SEND, "draft": draft(), "emails": ["a@example.com"]}).status_code == 403
    assert send(client, ["stranger@example.com"]).json()["sent"] == 0
    # An admins-only copy never emails anyone else.
    monkeypatch.setattr(access, "ACCESS_MODE", "admins")
    assert send(client, ["a@example.com"], sid=SEND + "2").json()["sent"] == 0 and outbox == []


@pytest.mark.parametrize("change,code", [
    ({"subject": " "}, "no_subject"), ({"message": "Hi {name},\n\n"}, "no_message"),
    ({"link": "javascript:alert(1)"}, "bad_link"), ({"link": "//evil.example"}, "bad_link"), ({"template": "x"}, "no_template")])
def test_a_draft_that_cannot_go_out(client, outbox, change, code):
    add("a@example.com")
    r = send(client, ["a@example.com"], {**draft(), **change})
    assert r.json()["detail"]["code"] == code and outbox == []


def test_text_is_never_html(client):
    r = client.post("/api/admin/emails/preview", headers=h(ADMIN), json={
        "name": "<b>x</b>", "draft": draft(heading="<script>1</script>", message="Hi {name} <img src=x>")}).json()
    assert "<script>" not in r["html"] and "<img" not in r["html"] and "<b>x" not in r["html"].lower()


def test_every_email_stays_small(client):
    for tid in templates.BY_ID:  # "custom" shows the example from the prompt
        got = client.post("/api/admin/emails/preview", headers=h(ADMIN), json={"name": "Ana", "draft": draft(tid)}).json()["html"]
        assert len(got.encode()) < 30_000 and "<img" not in got  # Gmail cuts emails off at about 102 KB


def test_nothing_goes_out_until_it_is_set_up(client):
    add("a@example.com")
    assert send(client, ["a@example.com"]).json()["detail"]["code"] == "email_unavailable"
    assert database.get_db()["email_log"].count_documents({}) == 0
    assert client.post("/api/auth/email/reset", json={"email": "a@example.com"}).json()["detail"]["code"] == "email_unavailable"


def test_password_reset_email(client, outbox, monkeypatch):
    calls = []

    def link(kind, email, firebase_sends=False):
        calls.append((kind, email, firebase_sends))
        return None if email.startswith("nobody") else "https://p.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=a-b_1&apiKey=k&lang=en"

    monkeypatch.setattr(firebase_admin, "available", lambda: True)
    monkeypatch.setattr(firebase_admin, "email_link", link)
    # The same answer with and without an account.
    for e in ("a@example.com", "nobody@example.com"):
        assert client.post("/api/auth/email/reset", json={"email": e}).json() == {"ok": True}
    m = outbox[0][1]
    link = f"{config.APP_URL}/account-link#mode=resetPassword&code=a-b_1"
    assert link in m["text"] and link.replace("&", "&amp;") in m["html"] and "firebaseapp" not in m["html"] + m["text"]
    assert len(outbox) == 1 and "Stop these" not in outbox[0][1]["html"]
    # Resend down: Firebase sends its own.
    monkeypatch.setattr(sender, "send", lambda *a: (_ for _ in ()).throw(sender.EmailError(502, "x", "x")))
    assert client.post("/api/auth/email/reset", json={"email": "a@example.com"}).json() == {"ok": True}
    assert calls[-1] == ("PASSWORD_RESET", "a@example.com", True)
    codes = [client.post("/api/auth/email/reset", json={"email": "a@example.com"}).status_code for _ in range(5)]
    assert codes[-1] == 429


MINE = """Sure! Here it is:
```html
<!-- Subject: Hello {name} &amp; co -->
<h1 style="color:#18181b" onclick="x()">Hi {name}</h1><script>alert(1)</script><style>p{display:none}</style>
<img src="https://x.example/a.png"><p style="background:url(https://x.example/t)">Read <a href="javascript:alert(1)">this</a></p>
<table><tr><td><a href="https://ok.example/x">Go</a></td></tr></div>
```
Want changes?"""


def test_a_pasted_email_is_cleaned_and_finished(client, outbox):
    add("a@example.com", name="<b>ana")
    assert send(client, ["a@example.com"], draft("custom", html=MINE)).json()["sent"] == 1
    m = outbox[0][1]
    assert m["subject"] == "Hello <b>ana & co" and "&lt;b&gt;ana" in m["html"]
    assert "Stop these emails" in m["html"] and "Pulse</span>" in m["html"]
    for bad in ("script", "alert", "onclick", "<img", "display:none}", "x.example", "Sure!", "Want changes", "```", "Subject:"):
        assert bad not in m["html"], bad
    assert 'href="https://ok.example/x"' in m["html"] and "https://ok.example/x" in m["text"]
    assert m["html"].count("<table") == m["html"].count("</table>")  # what was left open is closed before our footer
    done = client.get("/api/admin/activity", headers=h(ADMIN)).json()["items"]
    assert "Hello {name} & co" in [a["detail"] for a in done]


@pytest.mark.parametrize("html,code", [("", "no_message"), ("<p>Hi</p>", "no_subject"), ("<!-- Subject: x --><script>a</script>", "no_message")])
def test_a_pasted_email_that_cannot_go_out(client, outbox, html, code):
    add("a@example.com")
    assert send(client, ["a@example.com"], draft("custom", html=html)).json()["detail"]["code"] == code
    assert database.get_db()["email_log"].count_documents({}) == 0 and outbox == []


def test_the_prompt_shows_the_design_we_send(client):
    from app.emails import custom

    text = client.get("/api/admin/emails/prompt", headers=h(ADMIN)).json()["prompt"]
    add("a@example.com")
    assert client.get("/api/admin/emails/prompt", headers=h("a@example.com")).status_code == 403
    assert "{name}" in text and "{{" not in text and "utm_" not in text
    # Every colour it names is one we use, and its example survives our own cleaning.
    invite_html = "".join(invites.render(v["id"], invites._SAM, "", "#")[1] for v in invites.VERSIONS)
    member_html = templates.render({**draft(), "steps": [("a", "b")]}, "x")[1]
    import re
    for colour in set(re.findall(r"#[0-9a-f]{6}", text)):
        assert colour in invite_html + member_html, colour
    _, html, _ = custom.parse(custom.example())
    assert html.count("style=") == custom.example().count("style=")
