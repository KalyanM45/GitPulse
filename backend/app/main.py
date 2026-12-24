import logging
import threading
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import errors
from .auth.deps import require_tenant
from .config import ACCESS_MODE, ADMIN_EMAILS, CORS_ORIGINS, ENABLE_SCHEDULER, FIREBASE_PROJECT_ID, IS_LAMBDA
from .database import close_db, connect
from .demo import demo_info, require_demo_tenant
from .tracked import require_share_tenant
from .indexes import ensure_indexes
from .routes.access import router as access_router
from .routes.admin import router as admin_router
from .routes.auth import router as auth_router
from .routes.billing import router as billing_router
from .routes.emails import router as emails_router
from .routes.errors import router as errors_router
from .routes.settings import router as settings_router
from .routes.contributions import router as contributions_router
from .routes.insights import router as insights_router
from .routes.pulse import router as pulse_router
from .routes.rank_card import router as rank_card_router
from .routes.ranks import router as ranks_router
from .routes.followers import router as followers_router
from .routes.repos import router as repos_router
from .routes.tracked import router as tracked_router
from .scheduler import start_scheduler, stop_scheduler

log = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Open the pool before serving. pymongo connects lazily, so skipping this just
    # moves the handshake onto whichever request arrives first — and on a service
    # that spins down when idle, that is the request someone is waiting on.
    connect()

    # Off the startup path: create_index is a round trip per index and there are
    # over twenty of them, which on a cold boot is time the platform spends holding
    # the service out of rotation. They are idempotent and already exist in any
    # running deployment, so a few seconds of overlap is harmless. Not on Lambda,
    # which would freeze the thread mid-way on every cold start: the sync worker
    # creates them on each scheduled run instead.
    if not IS_LAMBDA:
        threading.Thread(target=_ensure_indexes_quietly, name="ensure-indexes", daemon=True).start()

    _warn_about_auth_config()
    if ENABLE_SCHEDULER:
        start_scheduler()
    yield
    stop_scheduler()
    close_db()


def _warn_about_auth_config() -> None:
    if not FIREBASE_PROJECT_ID:
        log.error("FIREBASE_PROJECT_ID is not set: every API request will be rejected as unauthenticated.")
    if ACCESS_MODE == "admins" and not ADMIN_EMAILS:
        log.error("Admins-only mode with no ADMIN_EMAILS: nobody can sign in.")


def _ensure_indexes_quietly() -> None:
    try:
        ensure_indexes()
    except Exception:
        # A failure here must not take the API down — every query still returns
        # correct results without an index, just more slowly.
        log.exception("Background index creation failed.")


# The interactive API docs are for local development: in production they would
# hand anyone a map of every route.
app = FastAPI(
    title="GitHub Analytics API",
    version="1.0.0",
    lifespan=lifespan,
    docs_url=None if IS_LAMBDA else "/docs",
    redoc_url=None if IS_LAMBDA else "/redoc",
    openapi_url=None if IS_LAMBDA else "/openapi.json",
)

# Order matters and is the reverse of the order added: the LAST middleware added is
# the outermost. CORS must be outermost so its headers are attached to every
# response, including ones that fail inside an inner layer — a 500 without
# Access-Control-Allow-Origin reaches the browser as an opaque CORS error, which
# hides the actual failure from the frontend.

# The dashboard's payloads are JSON full of repeated keys — a contribution year is
# 366 day objects, the repo list is 30 objects of ~15 fields. They compress by
# roughly 8-10x, which is the difference between one packet and twenty on a slow
# connection. 700 bytes is above the point where a response fits in a single
# segment anyway, so smaller bodies skip the CPU.
app.add_middleware(GZipMiddleware, minimum_size=700)

# Unhandled errors go to the admin console's Errors page (then on to the usual 500).
app.add_middleware(errors.RecordUnhandledErrors)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(StarletteHTTPException)
async def _http_error(request: Request, exc: StarletteHTTPException):
    """The usual answer; a 5xx a route chose to give is recorded as well."""
    if exc.status_code >= 500:
        d = exc.detail if isinstance(exc.detail, dict) else {"message": str(exc.detail)}
        await run_in_threadpool(errors.record_request_failure, request.scope, exc.status_code,
                                str(d.get("code") or f"http_{exc.status_code}"), str(d.get("message") or ""))
    return await http_exception_handler(request, exc)


# Auth/GitHub-connection routes check the user themselves. Everything else under
# /api is GitHub data: it needs a signed-in user with GitHub connected, and is
# scoped to that user's data (see tenant.py).
app.include_router(auth_router)
app.include_router(access_router)
app.include_router(admin_router)
app.include_router(tracked_router)
app.include_router(errors_router)
app.include_router(emails_router)
app.include_router(billing_router)
app.include_router(settings_router)
app.include_router(rank_card_router)  # public: /rank
_protected = [Depends(require_tenant)]
app.include_router(followers_router, dependencies=_protected)
app.include_router(repos_router, dependencies=_protected)
app.include_router(contributions_router, dependencies=_protected)
app.include_router(insights_router, dependencies=_protected)
app.include_router(pulse_router, dependencies=_protected)
app.include_router(ranks_router, dependencies=_protected)

# Public read-only demo: the same read endpoints again under /demo/api/*, scoped
# to the demo account and limited to GET (see demo.py). Year in Pulse is the
# owner's own (the recap and Generate): not served here or on shared pages.
_demo = [Depends(require_demo_tenant)]
for _router in (followers_router, repos_router, contributions_router, insights_router, ranks_router):
    app.include_router(_router, prefix="/demo", dependencies=_demo)


# Shared pages of tracked profiles: the same read endpoints under /shared/api/*,
# scoped by the link's token and access code (see tracked.py).
_shared = [Depends(require_share_tenant)]
for _router in (followers_router, repos_router, contributions_router, insights_router, ranks_router):
    app.include_router(_router, prefix="/shared", dependencies=_shared)


@app.get("/api/demo")
def demo():
    """Whose dashboard the demo shows (public profile only), for the demo banner."""
    return demo_info()


@app.get("/health")
def health():
    """Deliberately does not touch the database.

    This is the platform's liveness probe and the target of any keep-warm ping, so
    it runs constantly — it needs to answer in microseconds and must not report the
    service as unhealthy (and get it restarted) because Atlas hiccuped.
    """
    return {"status": "ok"}
