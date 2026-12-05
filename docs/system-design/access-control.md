# System Design: Access

## Goal

Anyone can sign up and get their own private dashboard. The dev copy of the app
stays closed to everyone but the admins, so unfinished builds are never public.

## Model

Firebase lets anyone create an account. The API checks every request
(`backend/app/access.py`, `backend/app/auth/deps.py`):

```mermaid
flowchart TD
    T[valid Firebase token] --> V{email verified?}
    V -- no --> U[403 email_not_verified]
    V -- yes --> M{ACCESS_MODE}
    M -- open --> Y[access: their own data only]
    M -- admins --> A{in ADMIN_EMAILS?}
    A -- yes --> Y
    A -- no --> N[403 admins_only]
```

| Mode | Where | Who gets in |
|---|---|---|
| `open` (default) | Production | Anyone with a verified email |
| `admins` | Dev environment | Only `ADMIN_EMAILS` |

Signing up is not the same as seeing someone else's data: every request is scoped
to the caller's own account (see [multi-tenancy](multi-tenancy.md) and
[security](security.md)).

## Admin page (`/admin/access`)

Lists everyone with an account, plus admins and anyone given a plan before signing
up. For each person an admin can:

- give Free, Pro or Pro Max without paying (`pro_grants`, applied when they sign up);
- set a new password or email a reset link;
- see their devices and sign them out everywhere.

Admins (`ADMIN_EMAILS`) always have Pro Max and can open `/admin`.
