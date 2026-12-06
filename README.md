<div align="center">

# GitPulse

### GitHub forgets. GitPulse doesn't.

Long-term traffic history, follower tracking and repository insights for your GitHub account, on one dashboard.

[![Live demo](https://img.shields.io/badge/Live_demo-app.hemakalyan.dev-4f8ef7?style=for-the-badge&logo=vercel&logoColor=white)](https://app.hemakalyan.dev/gitpulse/demo/dashboard)
[![Get started](https://img.shields.io/badge/Get_started-free-22c55e?style=for-the-badge&logo=github&logoColor=white)](https://app.hemakalyan.dev/gitpulse)

[![License: MIT](https://img.shields.io/github/license/KalyanM45/GitPulse?style=flat-square&color=green)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/KalyanM45/GitPulse?style=flat-square&logo=github&color=yellow)](https://github.com/KalyanM45/GitPulse/stargazers)
[![Open issues](https://img.shields.io/github/issues/KalyanM45/GitPulse?style=flat-square&logo=github)](https://github.com/KalyanM45/GitPulse/issues)
[![Last commit](https://img.shields.io/github/last-commit/KalyanM45/GitPulse/main?style=flat-square&logo=git&logoColor=white)](https://github.com/KalyanM45/GitPulse/commits/main)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square)](CONTRIBUTING.md)
[![Sponsor](https://img.shields.io/badge/Sponsor-%E2%9D%A4-db61a2?style=flat-square&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/KalyanM45)

![Next.js](https://img.shields.io/badge/Next.js_15-000000?style=flat-square&logo=nextdotjs&logoColor=white)
![React](https://img.shields.io/badge/React_19-20232a?style=flat-square&logo=react&logoColor=61dafb)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white)
![Python](https://img.shields.io/badge/Python_3.13-3776ab?style=flat-square&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?style=flat-square&logo=fastapi&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-47a248?style=flat-square&logo=mongodb&logoColor=white)
![AWS Lambda](https://img.shields.io/badge/AWS_Lambda-ff9900?style=flat-square&logo=awslambda&logoColor=white)
![Firebase](https://img.shields.io/badge/Firebase_Auth-dd2c00?style=flat-square&logo=firebase&logoColor=white)

[Live demo](https://app.hemakalyan.dev/gitpulse/demo/dashboard) · [Documentation](docs/README.md) · [Roadmap](docs/product/future-scope.md) · [Report a bug](https://github.com/KalyanM45/GitPulse/issues/new) · [Suggest an idea](https://github.com/KalyanM45/GitPulse/discussions/new?category=ideas)

</div>

---

## Table of contents

- [Why GitPulse](#why-gitpulse)
- [Features](#features)
- [Plans](#plans)
- [How it works](#how-it-works)
- [Tech stack](#tech-stack)
- [Getting started](#getting-started)
- [Project structure](#project-structure)
- [Documentation](#documentation)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Support the project](#support-the-project)
- [Security](#security)
- [License](#license)

## Why GitPulse

GitHub shows repository traffic for only the **last 14 days**, and it keeps no
record of **who followed or unfollowed you** or how many people opened your
profile. Once a day scrolls out of that window, it's gone.

GitPulse syncs your account on a schedule and stores everything day by day, so
your history keeps growing long after GitHub has forgotten it:

- **See the long view:** traffic, stars and followers over months and years, not two weeks.
- **Know your audience:** who followed, who left, who doesn't follow back, and when.
- **Stay on top of your work:** the issues and pull requests waiting on your reply, in one place.
- **Try it first:** a live, read-only demo of a real dashboard, no sign-up needed.

## Features

| | Feature | What you get |
|---|---|---|
| 📈 | **Traffic history** | Daily views and clones per repository, kept forever, plus referrers and popular pages |
| 👥 | **Audience** | Every follow and unfollow, with the day it happened; not following back, fans, back and forth, lost. Renamed accounts are recognised, not counted as losses. |
| ⭐ | **Repository insights** | Star history from the very first star, commits, languages, releases, license and top repositories |
| 👁️ | **Profile views** | Daily profile views, read from the view counter in your profile README |
| 🟩 | **Contributions** | Heatmaps by year, streaks and weekly rhythm, and where your work went, organisation repositories included |
| 🔔 | **Needs attention** | Issues and pull requests waiting on you, time to close and merge, and an upkeep checklist |
| 📊 | **Trends** | One range (7, 30, 90 days or all time) for every figure and chart, compared with the period before |
| 🔄 | **Background sync** | Scheduled syncs, plus Sync now with live progress; open tabs refresh themselves |
| 🔐 | **Private by design** | Each person sees only their own data; GitHub tokens are encrypted at rest; GitPulse never writes to GitHub |
| 🛠️ | **Admin console** | Members, plans, signed-in devices and usage metrics |

## Plans

| | Free | Pro | Pro Max |
|---|:---:|:---:|:---:|
| Full history and every dashboard | ✓ | ✓ | ✓ |
| Followers & following checks | Every 24 hours | Every 12 hours | Every 3 hours |
| Repository syncs | Every 48 hours | Every 24 hours | Every 24 hours |
| Sync now | — | 3 a day | Unlimited |
| AI reports *(coming soon)* | — | 5 repositories | All repositories |

Free is available today. Pro and Pro Max are coming soon.

## How it works

```mermaid
flowchart LR
    U([You]) --> W[Web app<br/>Next.js]
    W -- sign in --> F[Firebase Auth]
    W -- secure API calls --> A[API<br/>FastAPI on AWS Lambda]
    A --> D[(MongoDB)]
    E[EventBridge<br/>schedule] --> S[Sync worker<br/>AWS Lambda]
    A -- start a sync --> S
    S -- your own GitHub token --> G[GitHub API]
    S --> D
```

1. **Sign up** with a verified email. The API checks your identity and session on every request.
2. **Connect GitHub** in one click (OAuth). Your access token is stored encrypted.
3. **Syncs** pull your followers, repositories, traffic, stars and contributions, and record what changed as history.
4. **The dashboard** reads that history, scoped strictly to your account.

The full design is in the [High-Level Design](docs/architecture/high-level-design.md).

## Tech stack

| Layer | Technology |
|---|---|
| **Frontend** | Next.js 15 · React 19 · TypeScript · Tailwind CSS 4 · TanStack Query · Recharts · Framer Motion |
| **Authentication** | Firebase Authentication: email and password, email verification, GitHub OAuth |
| **Backend** | Python 3.13 · FastAPI · PyMongo · PyJWT · cryptography |
| **Database** | MongoDB Atlas |
| **Infrastructure** | AWS Lambda and EventBridge (AWS SAM) · CloudWatch · Vercel · GitHub Actions |
| **Payments** | Razorpay (UPI, cards, netbanking) · Stripe (international cards) |
| **Testing** | pytest with mongomock · TypeScript type checking |

## Getting started

### Prerequisites

- **Python 3.13** and **Node.js 20+**
- A **MongoDB** database (a free MongoDB Atlas cluster works)
- A **Firebase** project with Email/Password and GitHub sign-in enabled
- A **GitHub OAuth app**, connected to Firebase's GitHub provider

### Run locally

```bash
git clone https://github.com/KalyanM45/GitPulse.git
cd GitPulse

# Backend
cd backend
python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env                               # fill in your values
uvicorn app.main:app --port 8000

# Frontend (second terminal)
cd frontend
npm install
cp .env.example .env.local                         # Firebase web config and API origin
npm run dev
```

Open <http://localhost:3000/gitpulse>. Every setting is described in
[`backend/.env.example`](backend/.env.example) and
[`frontend/.env.example`](frontend/.env.example).

Prefer Docker? With `backend/.env` filled in, `docker compose up --build` runs both.

### Run the tests

```bash
cd backend && python -m pytest -q      # API, sync, auth, billing and isolation tests
cd frontend && npm run typecheck && npm run build
```

### Deploy

The backend is described in [`template.yaml`](template.yaml) (AWS SAM): the API and
sync worker Lambda functions, their schedules and CloudWatch alarms. Copy
[`samconfig.example.toml`](samconfig.example.toml) to `samconfig.toml`, fill in
your values, and run `scripts/deploy-lambda.ps1 -Guided` the first time. The
frontend deploys to Vercel from the `frontend` folder.

## Project structure

```
GitPulse/
├── backend/                  FastAPI service (API and sync worker)
│   ├── app/
│   │   ├── auth/             Firebase token checks, sessions, request guards, encryption
│   │   ├── billing/          Free, Pro and Pro Max; Razorpay and Stripe subscriptions
│   │   ├── routes/           HTTP endpoints
│   │   ├── services/         GitHub client, sync steps and dashboard figures
│   │   ├── tenant.py         Per-account data isolation
│   │   ├── access.py         Who gets in, members and plans
│   │   ├── demo.py           Read-only public demo
│   │   └── lambda_handler.py AWS Lambda entry points
│   └── tests/                Backend test suite
├── frontend/                 Next.js app
│   └── src/
│       ├── app/              Landing, sign-in, connect, dashboard, audience,
│       │                     repositories, plans, admin, demo
│       ├── components/       UI components
│       └── lib/              API clients, Firebase, hooks
├── docs/                     Architecture and product documentation
├── infra/                    GitHub Actions deploy role (CloudFormation)
├── scripts/                  Deploy to AWS Lambda; run a sync locally
└── template.yaml             AWS SAM: functions, schedules, alarms
```

## Documentation

| Document | What you'll find |
|---|---|
| [**High-Level Design**](docs/architecture/high-level-design.md) | Problem, requirements, architecture, deployment, design decisions |
| [**Low-Level Design**](docs/architecture/low-level-design.md) | Modules, API reference, database schemas, core algorithms |
| [**System design**](docs/README.md#system-design-deep-dives) | Authentication, multi-tenancy, sync engine, access, demo, security |
| [**Workflows**](docs/product/workflows.md) | Demo, sign-up, onboarding and syncing, step by step |
| [**Scenarios**](docs/product/scenarios.md) | Every user situation and what the app does |
| [**Future Scope**](docs/product/future-scope.md) | The roadmap |

## Roadmap

Coming up next: a refreshed landing page, an Issues page, choosing when your
account syncs, paid plans, AI reports and a GitPulse profile view counter. The
full list, with the reasoning behind each item, is in
[Future Scope](docs/product/future-scope.md).

## Contributing

Contributions are welcome: bug reports, ideas, docs and code. Read the
[contributing guide](CONTRIBUTING.md) to get set up and learn how changes are
reviewed. For anything large, open an issue first so the approach can be agreed.

## Support the project

GitPulse is free and open source. If it's useful to you:

- ⭐ **Star the repository**: it helps others find it.
- 💖 **[Sponsor on GitHub](https://github.com/sponsors/KalyanM45)**: it pays for hosting and new features.
- 🗣️ **Share it** with someone who'd like to see their GitHub history.

## Security

Please don't report security issues in public issues. Use GitHub's
[private vulnerability reporting](https://github.com/KalyanM45/GitPulse/security/advisories/new)
instead. How GitPulse protects data is described in the
[security design](docs/architecture/system-design/security.md).

## License

Released under the [MIT License](LICENSE).

<div align="center">

Built on the GitHub REST and GraphQL APIs, Firebase, MongoDB Atlas, AWS and Vercel.

**[⬆ Back to top](#gitpulse)**

</div>
