# GitPulse Documentation

How GitPulse is designed and how it works, for anyone curious about the system
behind it.

## Start here

| Document | Read it for |
|---|---|
| [High-Level Design](hld.md) | The problem, requirements, components, deployment and key design decisions |
| [Low-Level Design](lld.md) | Code structure, the full API reference, database schemas and core algorithms |
| [Workflows](workflows.md) | Every journey step by step: demo, sign-up, onboarding, syncing |
| [Scenarios](scenarios.md) | Every user situation and the screen it should land on |
| [Future Scope](Future%20Scope.md) | The roadmap: planned features, platform work, security and performance |

## System design deep-dives

| Subsystem | Covers |
|---|---|
| [Authentication](system-design/authentication.md) | Firebase sign-in, token verification, server-side sessions, the browser's session state |
| [Multi-tenancy & GitHub connections](system-design/multi-tenancy.md) | Keeping users' data apart; connecting GitHub; encrypted tokens |
| [Sync engine](system-design/sync-engine.md) | How GitHub's current-state APIs become a growing history |
| [Access](system-design/access-control.md) | Open sign-up, the admins-only dev copy, the admin members page |
| [Live demo](system-design/demo.md) | A read-only real dashboard, with private data filtered out |
| [Security](system-design/security.md) | Threats and the control for each |

## Suggested reading order

1. **[HLD](hld.md)** for the shape of the system.
2. **[Workflows](workflows.md)** to see it in motion.
3. **[LLD](lld.md)** and the deep-dives for the parts you care about.
4. **[Future Scope](Future%20Scope.md)** for where it's heading.

Diagrams are written in [Mermaid](https://mermaid.js.org/) and render directly on GitHub.
