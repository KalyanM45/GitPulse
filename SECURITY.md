# Security Policy

## Supported Versions

GitPulse is released continuously. Security fixes go to the latest version only:

| Version | Supported |
|---|---|
| Hosted app ([app.hemakalyan.dev/gitpulse](https://app.hemakalyan.dev/gitpulse)) | Yes |
| Latest `main` branch | Yes |
| Older commits | No |

If you self-host, keep your copy up to date with `main`.

## Reporting a Vulnerability

Please do not report security issues in public issues, discussions or pull
requests. Report them privately in one of these ways:

- [Report a vulnerability](https://github.com/KalyanM45/GitPulse/security/advisories/new) on GitHub (preferred)
- Email mhemakalyan@gmail.com with the subject "GitPulse security"

Please include:

- A description of the issue and its impact
- Steps to reproduce it
- The affected page, API route or file

## What to Expect

- A reply within 3 business days
- Updates while the fix is in progress
- Credit in the published security advisory, unless you prefer to stay anonymous

## Please Do Not

- Access, change or delete other people's data. Test only with your own accounts.
- Run denial-of-service attacks or automated scanners against the hosted app
- Share the issue publicly before it is fixed

## Out of Scope

- Issues in third-party services GitPulse uses (GitHub, Vercel, AWS, MongoDB Atlas, Firebase)
- Missing security headers or best practices without a working exploit
- Social engineering and physical attacks

How GitPulse protects data is described in the
[security design](docs/architecture/system-design/security.md).
