"""Per-account data isolation.

Every piece of GitHub data belongs to one GitHub account, stored under that
account's data id (`owner_id`; see github_account.account_id). Several GitPulse
users who each connected the same GitHub account share it. Rather than
trusting every query in every service to remember that filter — one forgotten
`{"owner_id": ...}` would show one user another user's followers — the services get
their collections through `tenant_db()`, which adds it to every read and write.

The current user ("tenant") lives in a context variable, set once per request by
the API guard (app.auth.deps.require_tenant) or per job by the sync runner. Using
tenant_db() with no tenant set raises instead of silently reading everyone's data.
"""

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass

from bson import ObjectId
from pymongo import UpdateOne
from pymongo.collection import Collection

from .database import get_db


@dataclass(frozen=True)
class Tenant:
    # The GitHub account's data id: every document's owner_id. Shared by all users
    # connected to that GitHub account (the first one's user id, for older data).
    user_id: ObjectId
    github_id: int
    github_login: str
    github_token: str
    # Set only for the public demo: the repositories it may show. None = no
    # restriction. When set, private repos are invisible to every query below.
    public_repos: frozenset[str] | None = None
    # The user whose GitHub token this is (flagged if GitHub rejects it).
    token_owner: ObjectId | None = None
    # A tracked profile (someone who hasn't connected yet): the token is an
    # admin's, so only public data is read, by login, and owner-only data
    # (traffic, profile views) is skipped. See tracked_service.
    public_only: bool = False


# Extra filters applied while `public_repos` is set, per collection.
def _visibility_filter(name: str, tenant: Tenant) -> dict:
    if tenant.public_repos is None:
        return {}
    if name == "repo_snapshots":
        return {"is_private": False}
    if name in ("traffic_daily", "star_snapshots", "attention_items", "stargazer_lists", "star_events"):
        return {"repo": {"$in": sorted(tenant.public_repos)}}
    return {}


_current: ContextVar[Tenant | None] = ContextVar("gitpulse_tenant", default=None)


class NoTenant(RuntimeError):
    pass


def current() -> Tenant:
    t = _current.get()
    if t is None:
        raise NoTenant("No user in scope: tenant-scoped data accessed outside a request or job.")
    return t


def set_current(tenant: Tenant) -> None:
    """For the request guard: lives until the request's context ends."""
    _current.set(tenant)


@contextmanager
def use(tenant: Tenant):
    """For background jobs: scope a block of work to one user."""
    token = _current.set(tenant)
    try:
        yield tenant
    finally:
        _current.reset(token)


class ScopedCollection:
    """A pymongo collection restricted to the current tenant's documents.

    Only the operations the services use are exposed — anything else fails loudly
    rather than bypassing the scope.
    """

    def __init__(self, col: Collection):
        self._col = col
        self._name = col.name

    @property
    def _owner(self) -> ObjectId:
        return current().user_id

    def _f(self, flt: dict | None) -> dict:
        flt = dict(flt or {})
        if "owner_id" in flt and flt["owner_id"] != self._owner:
            raise PermissionError("Query tried to reach another user's data.")
        flt["owner_id"] = self._owner
        extra = _visibility_filter(self._name, current())
        if not extra:
            return flt
        if extra.keys() & flt.keys():
            # Same field in both (e.g. {"repo": name}): both must hold.
            return {"$and": [flt, extra]}
        return {**flt, **extra}

    def _d(self, doc: dict) -> dict:
        return {**doc, "owner_id": self._owner}

    # reads
    def find(self, flt=None, *args, **kwargs):
        return self._col.find(self._f(flt), *args, **kwargs)

    def find_one(self, flt=None, *args, **kwargs):
        return self._col.find_one(self._f(flt), *args, **kwargs)

    def count_documents(self, flt=None, **kwargs):
        return self._col.count_documents(self._f(flt), **kwargs)

    def aggregate(self, pipeline: list, **kwargs):
        return self._col.aggregate([{"$match": self._f({})}, *pipeline], **kwargs)

    # writes (filter equality on owner_id means upserts insert it too)
    def update_one(self, flt, update, **kwargs):
        return self._col.update_one(self._f(flt), update, **kwargs)

    def update_many(self, flt, update, **kwargs):
        return self._col.update_many(self._f(flt), update, **kwargs)

    def replace_one(self, flt, doc, **kwargs):
        return self._col.replace_one(self._f(flt), self._d(doc), **kwargs)

    def delete_one(self, flt, **kwargs):
        return self._col.delete_one(self._f(flt), **kwargs)

    def delete_many(self, flt, **kwargs):
        return self._col.delete_many(self._f(flt), **kwargs)

    def insert_one(self, doc, **kwargs):
        return self._col.insert_one(self._d(doc), **kwargs)

    def insert_many(self, docs, **kwargs):
        return self._col.insert_many([self._d(d) for d in docs], **kwargs)

    def bulk_upsert(self, pairs: list[tuple[dict, dict]], **kwargs):
        """bulk_write of UpdateOne(filter, update, upsert=True), scoped."""
        if not pairs:
            return None
        return self._col.bulk_write(
            [UpdateOne(self._f(f), u, upsert=True) for f, u in pairs], **kwargs
        )

    def bulk_update(self, pairs: list[tuple[dict, dict]], **kwargs):
        """bulk_write of UpdateOne(filter, update), scoped; never creates a document."""
        if not pairs:
            return None
        return self._col.bulk_write([UpdateOne(self._f(f), u) for f, u in pairs], ordered=False, **kwargs)


class ScopedDB:
    def __getitem__(self, name: str) -> ScopedCollection:
        return ScopedCollection(get_db()[name])


_scoped = ScopedDB()


def tenant_db() -> ScopedDB:
    current()  # fail fast, before any query is built
    return _scoped
