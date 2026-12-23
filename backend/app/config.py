import os
from dotenv import load_dotenv

# Set by the Lambda runtime in every function. Lambda takes its settings from the
# function's environment (template.yaml), never from a .env file.
IS_LAMBDA = bool(os.getenv("AWS_LAMBDA_FUNCTION_NAME"))

if not IS_LAMBDA:
    load_dotenv()

GITHUB_TOKEN = os.getenv("GITHUB_TOKEN", "")
GITHUB_USERNAME = os.getenv("GITHUB_USERNAME", "")
# GitHub tokens for the weekly shared list behind ranks (developers_service), in the
# order they're tried: the second is used only when GitHub refuses the first. They
# need no permissions. Without any, an admin's own connection is used.
RANKS_GITHUB_KEYS = [k for k in (os.getenv("RANKS_GITHUB_KEY", "").strip(),
                                 os.getenv("RANKS_GITHUB_KEY_BACKUP", "").strip()) if k]
MONGODB_URI = os.getenv("MONGODB_URI", "mongodb://localhost:27017")
DB_NAME = os.getenv("DB_NAME", "github_analytics")
SYNC_INTERVAL_MINUTES = int(os.getenv("SYNC_INTERVAL_MINUTES", "60"))
# In-process scheduler (full syncs and followers & following checks) for local and Docker runs. Always off on Lambda:
# nothing runs between requests there, so EventBridge schedules the worker instead.
ENABLE_SCHEDULER = not IS_LAMBDA and os.getenv("ENABLE_SCHEDULER", "true").lower() in ("1", "true", "yes")

# The Lambda function that runs syncs (template.yaml sets it). When set, the API
# hands each sync to it with an asynchronous invoke instead of a background thread,
# because Lambda freezes a function as soon as its response is sent.
SYNC_WORKER_FUNCTION = os.getenv("SYNC_WORKER_FUNCTION", "")

# Comma-separated list of origins allowed to call this API, e.g.
#   CORS_ORIGINS=https://gitpulse.vercel.app,http://localhost:3000
# Defaults to "*" so local development and the existing deploy keep working.
CORS_ORIGINS = [
    o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",") if o.strip()
]

# Shared with the frontend (API_PROXY_SECRET there). The frontend sends it with
# the visitor's IP on every call it forwards; with it set, only that IP is
# trusted. Without it, X-Forwarded-For is used as is (anyone calling the API
# directly can set it, so it's only good for display).
PROXY_SECRET = os.getenv("PROXY_SECRET", "")


# ── Authentication (Firebase) ──────────────────────────────────────────────

# Firebase project whose sign-ins this API accepts. ID tokens are verified against
# Google's public keys, so no service-account private key is needed.
FIREBASE_PROJECT_ID = os.getenv("FIREBASE_PROJECT_ID", "")
# Lets admins set a member's password (see auth/firebase_admin.py): a Firebase
# service account key as JSON, or the SSM parameter holding it. Optional.
FIREBASE_ADMIN_KEY = os.getenv("FIREBASE_ADMIN_KEY", "")
FIREBASE_ADMIN_KEY_PARAM = os.getenv("FIREBASE_ADMIN_KEY_PARAM", "")

# ── Access ──
# "open":   any verified account gets in (each sees only their own data).
# "admins": only ADMIN_EMAILS get in. For the dev environment, so test builds
#           are never open to everyone.
ACCESS_MODE = os.getenv("ACCESS_MODE", "open").strip().lower()

# Comma-separated emails that can use the admin console (/admin).
ADMIN_EMAILS = {
    e.strip().lower() for e in os.getenv("ADMIN_EMAILS", "").split(",") if e.strip()
}

# The admin console's own site, e.g. https://admin.example.com. With it set, the
# console's sign-in is accepted from that site only. Empty: the console is at
# /admin on the app's own site (still with its own sign-in).
ADMIN_APP_URL = os.getenv("ADMIN_APP_URL", "").strip().rstrip("/")

# Where people write to ask for Pro or Pro Max while paid plans aren't on sale
# (shown on the Upgrade dialog). Defaults to the first of ADMIN_EMAILS.
CONTACT_EMAIL = (os.getenv("CONTACT_EMAIL", "").strip()
                 or next((e.strip().lower() for e in os.getenv("ADMIN_EMAILS", "").split(",") if e.strip()), ""))

# ── Email (Resend) ──
# Emails from the admin console, verification and password resets. EMAIL_FROM is an
# address on a domain verified in Resend. Without all three, Firebase sends the account
# emails and the console can only preview.
RESEND_API_KEY = os.getenv("RESEND_API_KEY", "").strip()
EMAIL_FROM = os.getenv("EMAIL_FROM", "").strip()
EMAIL_REPLY_TO = os.getenv("EMAIL_REPLY_TO", "").strip()  # where replies go

# Encrypts users' GitHub tokens at rest. Any long random string; MUST stay the same
# once set (changing it makes every stored token unreadable, so users would have to
# reconnect GitHub).
TOKEN_ENCRYPTION_KEY = os.getenv("TOKEN_ENCRYPTION_KEY", "")
# To rotate it: set the new key above and put the old one here (comma-separated
# for several). Tokens stored under an old key still decrypt and are re-encrypted
# under the new one the next time they're read; drop old keys once that's done.
TOKEN_ENCRYPTION_KEYS_OLD = [k.strip() for k in os.getenv("TOKEN_ENCRYPTION_KEYS_OLD", "").split(",") if k.strip()]

# GitHub permissions requested when a user connects their account. `repo` is what
# GitHub requires for repository traffic (views/clones) and private repositories.
GITHUB_SCOPES = ["repo", "read:user"]

# ── Public demo ──
# The GitHub account whose dashboard anyone can browse, read-only, at /demo
# (normally the owner's). Empty = no demo.
DEMO_GITHUB_LOGIN = os.getenv("DEMO_GITHUB_LOGIN", "").strip()
# Hide private repositories (names, traffic, stars) from the demo. On by default.
DEMO_HIDE_PRIVATE_REPOS = os.getenv("DEMO_HIDE_PRIVATE_REPOS", "true").lower() in ("1", "true", "yes")

# Public URL of the frontend, for links (billing return pages).
APP_URL = os.getenv("APP_URL", "http://localhost:3000").rstrip("/")


# ── Billing (Pro subscription) ──
# Either way, people are on Free unless an admin gives them Pro or Pro Max (or,
# with billing on, they buy one); admins always have Pro Max.
# Off: nothing can be bought; the app says paid plans are coming soon and points
#      to CONTACT_EMAIL. On: checkout and subscriptions work.
# What each plan gets is in billing/plans.py.
#      Subscriptions are sold through Razorpay (India: UPI, cards, netbanking)
#      and/or Stripe (international cards), whichever are configured.
BILLING_ENABLED = os.getenv("BILLING_ENABLED", "false").lower() in ("1", "true", "yes")

# Razorpay: Dashboard → Account & Settings → API Keys, and Subscriptions → Plans
# (one plan per tier).
RAZORPAY_KEY_ID = os.getenv("RAZORPAY_KEY_ID", "")
RAZORPAY_KEY_SECRET = os.getenv("RAZORPAY_KEY_SECRET", "")
RAZORPAY_WEBHOOK_SECRET = os.getenv("RAZORPAY_WEBHOOK_SECRET", "")
RAZORPAY_PLAN_ID = os.getenv("RAZORPAY_PLAN_ID", "")                  # Pro
RAZORPAY_PLAN_ID_PRO_MAX = os.getenv("RAZORPAY_PLAN_ID_PRO_MAX", "")  # Pro Max
# Razorpay subscriptions need a fixed number of billing cycles (of the plan's period).
RAZORPAY_TOTAL_COUNT = int(os.getenv("RAZORPAY_TOTAL_COUNT", "120"))
# Shown on the billing page and the upgrade prompt. The amount actually charged is
# the plan's, set in Razorpay / Stripe. The USD price matches the INR one by cost of
# living, not by exchange rate.
RAZORPAY_PRICE_LABEL = os.getenv("RAZORPAY_PRICE_LABEL") or "₹199 / 6 months"
RAZORPAY_PRICE_LABEL_PRO_MAX = os.getenv("RAZORPAY_PRICE_LABEL_PRO_MAX") or "₹499 / 6 months"

# Stripe: Developers → API keys, a recurring Price per tier, and a webhook endpoint.
STRIPE_SECRET_KEY = os.getenv("STRIPE_SECRET_KEY", "")
STRIPE_WEBHOOK_SECRET = os.getenv("STRIPE_WEBHOOK_SECRET", "")
STRIPE_PRICE_ID = os.getenv("STRIPE_PRICE_ID", "")                  # Pro
STRIPE_PRICE_ID_PRO_MAX = os.getenv("STRIPE_PRICE_ID_PRO_MAX", "")  # Pro Max
STRIPE_PRICE_LABEL = os.getenv("STRIPE_PRICE_LABEL") or "$9 / 6 months"
STRIPE_PRICE_LABEL_PRO_MAX = os.getenv("STRIPE_PRICE_LABEL_PRO_MAX") or "$19 / 6 months"
