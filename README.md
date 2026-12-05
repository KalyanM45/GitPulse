<div align="center">

# GitPulse

**GitHub forgets. GitPulse doesn't.**

Long-term GitHub traffic history, follower tracking and repository insights, on one dashboard.

[![Live](https://img.shields.io/badge/Live-app.hemakalyan.dev%2Fgitpulse-4f8ef7?style=flat&logo=vercel&logoColor=white)](https://app.hemakalyan.dev/gitpulse)
[![Stars](https://img.shields.io/github/stars/KalyanM45/GitPulse?style=flat&logo=github&color=yellow)](https://github.com/KalyanM45/GitPulse/stargazers)
[![Issues](https://img.shields.io/github/issues/KalyanM45/GitPulse?style=flat&logo=github)](https://github.com/KalyanM45/GitPulse/issues)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat)](LICENSE)

[Live demo](https://app.hemakalyan.dev/gitpulse) · [Documentation](docs/README.md) · [Report a bug](https://github.com/KalyanM45/GitPulse/issues)

</div>

---

## Table of contents

- [About](#about)
- [Features](#features)
- [How it works](#how-it-works)
- [Tech stack](#tech-stack)
- [Documentation](#documentation)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Contributing](#contributing)
- [License](#license)

## About

GitHub only keeps **14 days** of repository traffic, and it keeps no record of
**who followed or unfollowed you**. GitPulse fills that gap. It syncs your account
on a schedule and stores everything day by day, so your history keeps growing long
after GitHub has forgotten it.

- **Anyone** can explore a live, read-only demo of a real dashboard.
- **Sign up** with a verified email, connect your GitHub account in one click, and get your own private dashboard.

## Features

| | |
|---|---|
| 📈 **Traffic history** | Daily views and clones per repository, kept forever, plus referrers and popular files |
| 👥 **Audience** | Every follow and unfollow with the window it happened in; not following back, fans, back and forth, lost. Renames are recognised, not counted as losses. |
| ⭐ **Repository insights** | Star history from the first star, commits, languages, releases, license and top repositories |
| 👁️ **Profile views** | Daily profile views from the view counter in your profile README |
| 🟩 **Contributions** | Heatmaps by year, streaks and rhythm, and where your work went (organisation repositories included) |
| 🔔 **Needs attention** | Issues and pull requests waiting on your reply, time to close and merge, an upkeep checklist |
| 📊 **Trends** | One range (7, 30, 90 days or all time) for every figure and chart, compared with the period before |
| 🔐 **Private by design** | Each user sees only their own data; GitHub tokens are encrypted; GitPulse never writes to GitHub |
| 🛠️ **Admin console** | Members, plans, signed-in devices and usage metrics |
| 👀 **Live demo** | A real dashboard to explore before signing up, with private repositories hidden |

Plans: **Free** syncs every two days; **Pro** and **Pro Max** sync more often, add
Sync now and hourly follower checks. Paid plans are coming soon.

## How it works

```mermaid
flowchart LR
    U([You]) --> W[Web app<br/>Next.js]
    W -- sign in --> F[Firebase Auth]
    W -- secure API calls --> A[API<br/>FastAPI]
    A --> D[(MongoDB)]
    A -- your own GitHub token --> G[GitHub API]
    S[Scheduled sync<br/>by plan] --> A
```

1. You sign in, and the API verifies your identity on every request.
2. You connect GitHub once, and GitPulse stores your access token encrypted.
3. Syncs pull your followers, repositories, traffic and contributions, and record
   the changes as history.
4. The dashboard reads that history, scoped strictly to your account.

The full design is in the [High-Level Design](docs/architecture/high-level-design.md).

## Tech stack

| Layer | Technology |
|---|---|
| **Frontend** | Next.js 15 · React 19 · TypeScript · Tailwind CSS 4 · TanStack Query · Recharts · Framer Motion |
| **Authentication** | Firebase Authentication: email/password, email verification, GitHub OAuth |
| **Backend** | Python 3.13 · FastAPI · PyMongo · PyJWT · cryptography |
| **Database** | MongoDB Atlas |
| **Infrastructure** | Vercel · AWS Lambda (SAM) · EventBridge schedules · CloudWatch logs, metrics and alarms |
| **Payments** | Razorpay (India: UPI, cards, netbanking) · Stripe (international cards) |
| **Testing** | pytest + mongomock · TypeScript type-checking |

## Documentation

| Document | What you'll find |
|---|---|
| [**High-Level Design**](docs/architecture/high-level-design.md) | Problem, requirements, architecture, deployment, design decisions |
| [**Low-Level Design**](docs/architecture/low-level-design.md) | Code structure, API reference, database schemas, core algorithms |
| [**Workflows**](docs/product/workflows.md) | Demo, sign-up, onboarding, syncing, step by step |
| [**Scenarios**](docs/product/scenarios.md) | Every user situation and what the app should do |
| [**System design**](docs/README.md#system-design-deep-dives) | Deep-dives: authentication, multi-tenancy, sync engine, access control, demo, security |
| [**Future Scope**](docs/product/future-scope.md) | The roadmap: what's planned next and why |

## Project structure

```
GitPulse/
├── backend/              FastAPI service
│   ├── app/
│   │   ├── auth/         Identity: Firebase token checks, sessions, request guards, encryption
│   │   ├── billing/      Free, Pro and Pro Max plans, Razorpay and Stripe subscriptions
│   │   ├── routes/       HTTP endpoints
│   │   ├── services/     GitHub client, sync steps and dashboard figures
│   │   ├── tenant.py     Per-user data isolation
│   │   ├── access.py     Who gets in, and admin member tools
│   │   ├── demo.py       Read-only demo
│   │   └── lambda_handler.py  AWS Lambda entry points (API and sync worker)
│   └── tests/            Backend test suite
├── frontend/             Next.js app
│   └── src/
│       ├── app/          Pages: landing, auth, connect, dashboard, audience, repositories, plans, admin, demo
│       ├── components/   UI components
│       └── lib/          API clients, Firebase, hooks
├── scripts/              Deploy to AWS Lambda; run a sync locally
├── docs/                 Design documentation
└── template.yaml         AWS SAM: Lambda functions, schedules, CloudWatch
```

## Getting started

To run GitPulse yourself you'll need **Python 3.13**, **Node.js 20+**, a
**MongoDB** database and a **Firebase** project with Email/Password and GitHub
sign-in enabled.

```bash
# Backend
cd backend
python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env                               # fill in your values
uvicorn app.main:app --port 8000

# Frontend (second terminal)
cd frontend
npm install
cp .env.example .env.local                         # Firebase web config + API origin
npm run dev                                        # http://localhost:3000/gitpulse
```

Every setting is described inline in [`backend/.env.example`](backend/.env.example)
and [`frontend/.env.example`](frontend/.env.example).

**Run the tests:**

```bash
cd backend && python -m pytest tests -q
cd frontend && npm run typecheck
```

## Contributing

Contributions, bug reports and ideas are welcome.

1. Fork the repository and create a branch: `git checkout -b feature/my-change`
2. Make your change, with tests where it makes sense.
3. Run the tests and type-check (above).
4. Open a pull request explaining what changed and why.

Found a bug or have a suggestion? [Open an issue](https://github.com/KalyanM45/GitPulse/issues).

## License

Released under the [MIT License](LICENSE).

## Acknowledgements

Built on the GitHub REST and GraphQL APIs, Firebase, MongoDB Atlas, AWS Lambda,
Vercel, Razorpay and Stripe, and the open-source libraries listed above.
