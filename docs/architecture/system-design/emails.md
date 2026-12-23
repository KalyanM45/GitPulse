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
- **Limits.** Up to 100 people per send. Messages are plain text, and buttons open a
  page of the app or an `https` address.
- **Record.** The log keeps who, when and the subject, until the person's account is
  deleted. The send also appears in Activity.

## Invites

The Invites tab writes an email for someone without an account, from their public GitHub
activity over the last 365 days. GitPulse never sends it: Resend only allows email to
people who asked for it, so an admin copies it and sends it from their own mailbox, to
someone they know.

| Version | Used when |
|---|---|
| Active days | 100 or more active days |
| Contributions | 1,000 or more contributions |
| Stars | A repository with 20 or more stars |
| Beginner | One or two repositories and few followers |
| General | Everyone else |

- **Only true numbers.** A version that isn't true for the person can't be chosen, and
  small numbers are left out.
- **On record.** `email_contacts` keeps the person's GitHub id and username, the version
  and the date. No name and no email address.
- **Unsubscribing.** Each email has its own signed link. Someone who used it can't be
  written to again, and gets no console emails if they sign up later. An admin can also
  do it for someone who replied "stop".

## Verification and password reset

Firebase makes the link and handles the click; GitPulse sends the email. If Resend
refuses, Firebase sends its own. A reset request gets the same answer whether or not
the address has an account, and each address can ask 5 times an hour.
