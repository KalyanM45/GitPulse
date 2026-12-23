# System Design: Emails

GitPulse sends email through [Resend](https://resend.com) (`backend/app/emails/`).

| Setting | What it is |
|---|---|
| `RESEND_API_KEY` | A key with sending access |
| `EMAIL_FROM` | The sender, on a domain verified in Resend |
| `EMAIL_REPLY_TO` | Where replies go |

Without all three, the console can still write and preview, and Firebase sends the
account emails itself.

## From the admin console (`/admin/emails`)

An admin picks people, picks a message, edits it if needed and sends. Each member is
in one group:

| Group | Who |
|---|---|
| Not connected | Never connected GitHub |
| Reconnect | GitHub refused their token, or they disconnected |
| First sync | Connected, first sync not finished |
| Quiet | Set up, not seen for 14 days |
| Active | Set up and seen in the last 14 days |

"Had a problem" lists anyone with an error in the last 30 days, whichever group they
are in. People deleting their account are left out.

- **Once per person.** Each send has an id. `email_log` has one row per person per
  send, and the id is also Resend's idempotency key, so pressing Send again after a
  timeout reaches nobody twice.
- **Stopping.** Every one of these emails has a signed link and the one-click
  unsubscribe headers. Someone who stopped them can't be picked. Opening the link
  changes nothing by itself, since mail scanners open links.
- **Signature.** Emails end with the developer's name and links (`SIGNATURE` in
  `templates.py`) unless the admin turns it off. Verification and password reset
  emails never have it.
- **Limits.** Up to 100 people per send. Messages are plain text, and buttons open a
  page of the app or an `https` address.
- **Record.** The log keeps who, when and the subject, until the person's account is
  deleted. The send also appears in Activity.

## Verification and password reset

Firebase makes the link and handles the click; GitPulse sends the email. If Resend
refuses, Firebase sends its own. A reset request gets the same answer whether or not
the address has an account, and each address can ask 5 times an hour.
