# Security

This repository holds the AFCD Foundation website (afcdfoundation.org) and AFCD Studio, the staff app that manages it (studio.afcdfoundation.com).

## Reporting a problem

If you think you have found a security problem, **please tell us privately**. Don't open a public issue.

- Email: **anass@afcdteam.com**, with "Security" in the subject.
- Say what you found, where, and how to see it again. Please don't include real people's personal data.
- We aim to reply within 5 working days and will tell you when it is fixed.

Please test only against your own local copy. Don't scan, load-test or try to break into the live sites, and don't access or keep other people's data.

## Scope

| In scope | Out of scope |
|---|---|
| AFCD Studio (`studio/`) and its API under `/studio` | AFCD Connect, a separate staff app on the same server |
| The public website and its forms (contact, newsletter, applications) | Third-party services (Google, the mail provider, the host) |

## How Studio is protected (short version)

- **Sign-in:**
  - Passwords are stored as Argon2id hashes.
  - An email is locked after 5 failed tries in 15 minutes, and an address after 25.
  - Sessions live on the server and end after 12 idle hours, or 7 days at most.
- **Requests:** every change needs a CSRF token and must come from Studio's own origin. Cookies are `HttpOnly`, `SameSite=Strict` and `Secure`.
- **Roles:**
  - Ten roles, with permissions checked on the server for every route.
  - Application staff can be limited to some programmes.
  - Mail settings and backups are for Super Administrators only.
- **Records:**
  - Important actions and refused actions go to an append-only activity log, kept 2 years.
  - Super Administrators see sessions, sign-ins and the log in **Settings → Security**.
- **Personal data (Moroccan Law 09-08):**
  - Each kind of data has a retention period.
  - Deleted applications are erased after 30 days, and one can be erased on request.
  - The register is in Settings → Security → Data protection.
- **Checks:** security tests live in `studio/tests/security/` and run with the rest of the suite (`npm test` in `studio/`).

## For maintainers

- Never commit `.env`, `.data`, `node_modules` or any real secret. Use fake data (`@example.test`) in tests.
- Every security fix gets a regression test.
- **Before deploying:**
  - take a backup
  - back up any server file you replace
  - never overwrite the server's `src/i18n` from git
- The Caddy front door is shared with AFCD Connect: don't reload it without the owner's agreement.
- Full audit: [docs/security/final-report.md](docs/security/final-report.md). If something goes wrong: [docs/security/incident-response.md](docs/security/incident-response.md).
