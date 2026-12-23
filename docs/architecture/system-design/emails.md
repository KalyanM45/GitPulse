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

The Invites tab emails one person without an account, through Resend like every other
email. The admin enters an address and, if they know it, a GitHub username. With a
username the email is written from their public activity over the last 365 days; without
one it has no numbers.

| Version | Used when | Needs GitHub |
|---|---|---|
| Active days | 100 or more active days | Yes |
| Contributions | 1,000 or more contributions | Yes |
| Stars | A repository with 20 or more stars | Yes |
| Beginner | One or two repositories and few followers | No |
| General | Everyone else | No |
| Mistyped email | They signed up with an address that doesn't exist | No |

- **Only with their agreement.** Resend allows email only to people who agreed to it, and
  the same Resend account sends sign-in emails, so the console asks before each send.
- **Only true numbers.** A version that isn't true for the person can't be sent, and
  small numbers are left out.
- **Not twice.** Someone invited can't be invited again for 30 days, and people with an
  account are refused.
- **On record.** `email_contacts` keeps the email address, the GitHub id and username if
  known, the version and the date. Every send is also in the Sent tab.
- **Unsubscribing.** Someone who unsubscribed can't be invited again, by address or by
  GitHub account, and gets no console emails if they sign up later. An admin can also do
  it for someone who replied "stop". If their account is deleted, only a hash of the
  address and the GitHub id stay, so it still holds.

## People who didn't finish signing up

An account is stored the first time someone comes in with a verified email, so those who
stop before that exist only in Firebase. `backend/app/unfinished.py` lists them for the
Members and Emails pages.

- **One email, once a week.** They can only get "Finish signing up", at most once in 7 days.
  Like a verification email, it has no unsubscribe link.
- **Their own link.** The button verifies their email, or opens the dashboard if it already is.

## Shared pages

The Shared pages tab writes to people an admin made a shared page for, until they sign up.
Which email is true depends on the page, so the other one can't be sent:

| Email | Used when | Its button |
|---|---|---|
| Hasn't opened it | Nobody has opened the link | Opens their page, with a new link |
| Hasn't signed up | The page has been opened | Sign in with GitHub |

- **A new link each time.** Only a hash of a link's access code is stored, so the first
  email makes a new code and the old link stops. If Resend refuses the email, the old code
  is put back.
- **The same rules as invites.** Only with their agreement, never to someone who
  unsubscribed or has an account, and the same email at most once in 7 days.

## Sent

One list of everything sent from the console, labelled Member, Invite or Shared page. Someone
without an account who replied "stop" is unsubscribed from here.

**Whether it arrived** (`backend/app/emails/delivery.py`). Opening the Emails page asks
Resend what became of recent emails: delivered, delayed, bounced, marked as spam. An
address that bounced or reported spam isn't written to again. This needs a Resend key with
full access; with a send-only key, everything else works and Sent says it can't tell.

## Emails written elsewhere

The info button beside the Emails title gives a prompt for ChatGPT with the whole design:
colours, sizes, the rules mail apps need, and the HTML of each piece, taken from the code
that makes our own emails (`emails/custom.py`). The answer is pasted into the Message box
in Members, which recognises a finished design, and is sent like any other message.

What's pasted is rebuilt from an allowed list of tags and attributes, so scripts, styles,
images and forms never go out, and only `https:` and `mailto:` links stay. The unsubscribe
line is added after it. The first line gives the subject: `<!-- Subject: … -->`.

## Verification and password reset

Firebase makes the code; GitPulse sends the email, and its button opens `/account-link` on
the app, which gives the code back to Firebase. (Links to a domain other than the
sender's can count as spam.) The code comes after the `#`, so no server log has it. If Resend
refuses, Firebase sends its own. A reset request gets the same answer whether or not
the address has an account, and each address can ask 5 times an hour.
