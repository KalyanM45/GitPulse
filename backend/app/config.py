import os
from dotenv import load_dotenv

# Set by the Lambda runtime in every function. Lambda takes its settings from the
# function's environment (template.yaml), never from a .env file.
IS_LAMBDA = bool(os.getenv("AWS_LAMBDA_FUNCTION_NAME"))

if not IS_LAMBDA:
    load_dotenv()

GITHUB_TOKEN = os.getenv("GITHUB_TOKEN", "")
GITHUB_USERNAME = os.getenv("GITHUB_USERNAME", "")
MONGODB_URI = os.getenv("MONGODB_URI", "mongodb://localhost:27017")
DB_NAME = os.getenv("DB_NAME", "github_analytics")
SYNC_INTERVAL_MINUTES = int(os.getenv("SYNC_INTERVAL_MINUTES", "60"))
# In-process hourly follower sync, for local and Docker runs. Always off on Lambda:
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


# ── Authentication (Firebase) ──────────────────────────────────────────────

# Firebase project whose sign-ins this API accepts. ID tokens are verified against
# Google's public keys, so no service-account private key is needed.
FIREBASE_PROJECT_ID = os.getenv("FIREBASE_PROJECT_ID", "")
# Lets admins set a member's password (see auth/firebase_admin.py): a Firebase
# service account key as JSON, or the SSM parameter holding it. Optional.
FIREBASE_ADMIN_KEY = os.getenv("FIREBASE_ADMIN_KEY", "")
FIREBASE_ADMIN_KEY_PARAM = os.getenv("FIREBASE_ADMIN_KEY_PARAM", "")

# ── Access (invite-only program) ──
# "invite": only admins and invited emails get in; everyone else can request access.
# "open":   any verified user gets in (each still sees only their own data).
# "admins": only ADMIN_EMAILS get in, and nobody can ask for access. For the dev
#           environment, so test builds are never open to members.
ACCESS_MODE = os.getenv("ACCESS_MODE", "invite").strip().lower()

# Comma-separated emails that can approve requests and manage invites (/admin).
# Admins always have access.
ADMIN_EMAILS = {
    e.strip().lower() for e in os.getenv("ADMIN_EMAILS", "").split(",") if e.strip()
}

# Optional extra invitees set in config rather than from the admin page.
ALLOWED_EMAILS = {
    e.strip().lower() for e in os.getenv("ALLOWED_EMAILS", "").split(",") if e.strip()
}

# Encrypts users' GitHub tokens at rest. Any long random string; MUST stay the same
# once set (changing it makes every stored token unreadable, so users would have to
# reconnect GitHub).
TOKEN_ENCRYPTION_KEY = os.getenv("TOKEN_ENCRYPTION_KEY", "")

# GitHub permissions requested when a user connects their account. `repo` is what
# GitHub requires for repository traffic (views/clones) and private repositories.
GITHUB_SCOPES = ["repo", "read:user"]

# ── Public demo ──
# The GitHub account whose dashboard anyone can browse, read-only, at /demo
# (normally the owner's). Empty = no demo.
DEMO_GITHUB_LOGIN = os.getenv("DEMO_GITHUB_LOGIN", "").strip()
# Hide private repositories (names, traffic, stars) from the demo. On by default.
DEMO_HIDE_PRIVATE_REPOS = os.getenv("DEMO_HIDE_PRIVATE_REPOS", "true").lower() in ("1", "true", "yes")

# ── Email notifications (new access requests) ──
# Any SMTP provider. Gmail: host smtp.gmail.com, port 587, your address as user,
# and an App Password (Google Account → Security → 2-Step Verification → App
# passwords). Unset = requests are still saved and shown on /admin, just not emailed.
SMTP_HOST = os.getenv("SMTP_HOST", "")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "")
SMTP_FROM = os.getenv("SMTP_FROM", "") or SMTP_USER
# Who gets the emails. Defaults to the admins.
NOTIFY_EMAILS = [
    e.strip() for e in os.getenv("NOTIFY_EMAILS", ",".join(sorted(ADMIN_EMAILS))).split(",") if e.strip()
]
# Public URL of the frontend, for links in emails.
APP_URL = os.getenv("APP_URL", "http://localhost:3000").rstrip("/")


# ── Billing (Pro subscription) ──
# Off: everyone gets every feature (Pro Max), exactly as before billing existed.
# On:  users are on Free unless they hold an active Pro or Pro Max subscription;
#      admins always have Pro Max. What each plan gets is in billing/plans.py.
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
