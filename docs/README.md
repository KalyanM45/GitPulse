# GitPulse Documentation

How GitPulse is designed and how it works, for anyone curious about the system
behind it.

## Start here

| Document | Read it for |
|---|---|
| [High-Level Design](architecture/high-level-design.md) | The problem, requirements, components, deployment and key design decisions |
| [Low-Level Design](architecture/low-level-design.md) | Code structure, the full API reference, database schemas and core algorithms |
| [Workflows](product/workflows.md) | Every journey step by step: demo, sign-up, onboarding, syncing |
| [Scenarios](product/scenarios.md) | Every user situation and the screen it should land on |
| [Future Scope](product/future-scope.md) | The roadmap: planned features, platform work, security and performance |
| [Delivered](product/delivered.md) | Finished roadmap items and how they work: time zone, sync schedule, sync history, issue links |

## System design deep-dives

| Subsystem | Covers |
|---|---|
| [Authentication](architecture/system-design/authentication.md) | Firebase sign-in, token verification, server-side sessions, the browser's session state |
| [Multi-tenancy & GitHub connections](architecture/system-design/multi-tenancy.md) | Keeping users' data apart; connecting GitHub; encrypted tokens |
| [Sync engine](architecture/system-design/sync-engine.md) | How GitHub's current-state APIs become a growing history |
| [Access](architecture/system-design/access-control.md) | Open sign-up, roles, admins-only mode, the admin console |
| [Emails](architecture/system-design/emails.md) | Emails from the admin console, verification and password resets |
| [Live demo](architecture/system-design/demo.md) | A read-only real dashboard, with private data filtered out |
| [Security](architecture/system-design/security.md) | Threats and the control for each |

## Suggested reading order

1. **[HLD](architecture/high-level-design.md)** for the shape of the system.
2. **[Workflows](product/workflows.md)** to see it in motion.
3. **[LLD](architecture/low-level-design.md)** and the deep-dives for the parts you care about.
4. **[Future Scope](product/future-scope.md)** for where it's heading.

## Layout

```
docs/
├── README.md                    This index
├── architecture/
│   ├── high-level-design.md     The system as a whole
│   ├── low-level-design.md      Modules, API, schemas, algorithms
│   └── system-design/           One deep-dive per subsystem
└── product/
    ├── workflows.md             User journeys
    ├── scenarios.md             Expected behaviour, case by case
    ├── future-scope.md          Roadmap
    └── delivered.md             Finished roadmap items
```

Diagrams are written in [Mermaid](https://mermaid.js.org/) and render directly on GitHub.
