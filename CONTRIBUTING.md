# Contributing to GitPulse

Thanks for taking the time to contribute! Bug reports, ideas, documentation fixes
and code are all welcome. This guide explains how to get set up and how changes
are reviewed.

## Ways to contribute

- **Report a bug:** [open a bug report](https://github.com/KalyanM45/GitPulse/issues/new?template=bug_report.yml)
  with what you did, what you expected and what happened. Screenshots and the
  browser console output help a lot.
- **Suggest a feature:** [open a feature request](https://github.com/KalyanM45/GitPulse/issues/new?template=feature_request.yml)
  describing the problem it solves. Check the [roadmap](docs/product/future-scope.md)
  first; it may already be planned. Questions and rough ideas can go to
  [Discussions](https://github.com/KalyanM45/GitPulse/discussions).
- **Report an accessibility problem:** [open an accessibility issue](https://github.com/KalyanM45/GitPulse/issues/new?template=accessibility.yml).
- **Improve the docs:** typos, unclear explanations and missing details are all
  worth a pull request.
- **Write code:** pick an open issue, or something from the roadmap. For anything
  large, comment on the issue or open one first so the approach can be agreed
  before you spend time on it.

Security issues are the exception: please report them privately as described
in the [security policy](SECURITY.md), not in a public issue.

## Development setup

You'll need **Python 3.13**, **Node.js 20+**, a **MongoDB** database and a
**Firebase** project with Email/Password and GitHub sign-in enabled.

```bash
git clone https://github.com/<your-username>/GitPulse.git
cd GitPulse

# Backend
cd backend
python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env                               # fill in your values
uvicorn app.main:app --reload --port 8000

# Frontend (second terminal)
cd frontend
npm install
cp .env.example .env.local
npm run dev                                        # http://localhost:3000/gitpulse
```

Every setting is explained in `backend/.env.example` and `frontend/.env.example`.
Locally, interactive API docs are at <http://localhost:8000/docs>.

## Before you open a pull request

Run the checks CI runs:

```bash
cd backend && python -m pytest -q
cd frontend && npm run typecheck && npm run build
```

Then make sure:

- [ ] New behaviour has tests where it makes sense (`backend/tests` uses pytest
      with mongomock, so no database is needed).
- [ ] Every database read and write for a user's data goes through `tenant_db()`.
      Never pass a user id into a service; see
      [multi-tenancy](docs/architecture/system-design/multi-tenancy.md).
- [ ] No secrets, tokens or personal data are committed. `.env` files and
      `samconfig.toml` are gitignored; keep it that way.
- [ ] Docs are updated if you changed an API route, a schema or a user-visible flow
      ([low-level design](docs/architecture/low-level-design.md),
      [workflows](docs/product/workflows.md), [scenarios](docs/product/scenarios.md)).

## Code style

- **Backend:** routes stay thin (validate, call a service, shape the response);
  business logic lives in `services/`. API errors use one shape:
  `{"detail": {"code": "...", "message": "..."}}`, with a message a person can act on.
- **Frontend:** TypeScript with no `any` where a type is known; data fetching goes
  through the TanStack Query hooks in `src/lib/hooks.ts`; every data section is
  wrapped in `QueryGate` so failures show a clear message and a Retry button.
- **Comments** explain *why*, not *what*, and describe the code as it is now.
- **Wording in the UI** is short, plain and specific: say what happened and what to do next.

## Commits and pull requests

1. Create a branch from `main`: `git checkout -b feature/short-description`.
2. Keep each commit focused, with a message that says what changed and why:

   ```
   Show the follow window on the history drawer

   GitHub never says when someone followed, so the drawer now shows the
   window between the two syncs instead of a single time.
   ```

3. Open a pull request and fill in the template: the change, how you tested it
   and, for UI changes, a screenshot.
4. A maintainer will review it. Small, focused pull requests are reviewed fastest.

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). Report
unacceptable behaviour to mhemakalyan@gmail.com.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
