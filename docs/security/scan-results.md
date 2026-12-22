# AFCD Studio: automated scan results (phase 2)

- Date: 21 Dec 2026.
- Code: `main` at `186e7b7`.
- Where: everything ran **on the auditor's Mac**, against a local copy. Nothing was sent to production.
- Data: fake only. The in-memory database was seeded with `*@example.test` accounts.
- Companion docs: [threat-model.md](threat-model.md) and [access-matrix.md](access-matrix.md).

## Tools

| Tool | Version | Source | What it checked |
|---|---|---|---|
| npm audit | npm 11.20 | built in | `studio/package-lock.json`, root `package-lock.json` |
| osv-scanner | 2.8.0 (sha256 verified) | github.com/google/osv-scanner | same lockfiles, against the OSV database |
| gitleaks | 8.30.1 (sha256 verified) | github.com/gitleaks/gitleaks | all 614 commits on every branch; the working tree; the built browser bundles |
| Semgrep | 1.136.0 (Python 3.9 limit), metrics off | pypi.org | 294 rules from p/typescript, javascript, nodejs, react, owasp-top-ten, secrets, xss, sql-injection, across 390 files |
| In-process DAST probe | custom (`createApp` + the test harness) | this audit | headers, cookies, CORS, CSRF, sign-in sweep of all **502** `/studio` routes, low-privilege sweep, error leaks, path traversal, login throttling |

A note on DAST: a listening local server could not be started from this session, because adding a launch config was refused. The probe drives the real Hono app in-process instead, the same way the 680 existing tests do. That covers the application completely. It does **not** cover Caddy's own behaviour; that is checked against the Caddy config instead.

## Summary

| Severity | Count | Items |
|---|---|---|
| Critical | 0 | — |
| High | 1 | S-01 (from phase 1, proof comes in phase 3) |
| Medium | 3 | S-02, S-03, S-04 |
| Low | 8 | S-05 … S-12 |
| Info / passed | — | see "What passed" |

**No leaked secret and no vulnerable dependency in anything the server runs.**

## Findings

Mapping: OWASP Top 10:2025 IDs; ASVS 5.0.0 is mapped to chapter level (V8 Authorization, V13 Configuration, and so on). Requirement-level IDs come in the final report.

### S-01: Program limits skipped with a multipart Content-Type. **High**
- **OWASP:** A01 Broken Access Control. **ASVS:** V8 Authorization (operation-level checks), V4 API.
- **Evidence:** `studio/src/server/modules/apply/access.ts:71` skips the body check when `content-type` contains `multipart/form-data`. Every staff `/apply` handler reads the body with `c.req.json()`, which ignores the header. Confirmed by reading the code. The automated proof is test SEC-01 in phase 3.
- **Impact:** a manager, reviewer or viewer limited to some programs can act on other programs' applications: status, decisions, XLSX export, emails, assignments, and moving a call.
- **Fix:** run the body check for every non-GET request, whatever the Content-Type. Staff `/apply` routes take no uploads; if one ever does, parse its form fields explicitly. Add a regression test. *Touches permissions, so it needs the user's OK.*

### S-02: Website admin can reach super-admin powers. **Medium**
- **OWASP:** A01 Broken Access Control; A06 Insecure Design. **ASVS:** V8, V6 (account recovery), V14 Data Protection.
- **Evidence:**
  - `settings/routes.ts:81-85`: the SMTP host is editable with `settings.admin`. `inbox/routes` mail settings are editable with `forms.manage`. Both are held by website_admin (`rbac.ts:78`).
  - `settings/routes.ts:129`: the full DB download needs only `settings.admin`.
- **Impact:** point mail at your own server, then "forgot password" for a super admin, and the reset link comes to you. A DB dump also gives every password hash and all personal data.
- **Fix:** require `users.manage` (super admin) to change the mail server and to download backups, and alert the super admins when either happens. *Permissions: needs the user's OK.*

### S-03: Every role reads all applications and applicant files. **Medium (design decision)**
- **OWASP:** A01. **ASVS:** V8; V14 Data Protection. **Law 09-08:** art. 3 (proportionality).
- **Evidence:** the probe signed in as **content_editor**: `GET /studio/api/apply/submissions` → **200**, `GET /apply/calls` → 200. Source: `rbac.ts:95-98` (`EVALUATE` added to every role on purpose).
- **Fix options:** (a) keep it and record the reason; (b) give `apply.submission.read` to the application roles and admins only, and show other staff only the applications assigned to them. *The user decides.*

### S-04: Studio container runs as root. **Medium (hardening)**
- **OWASP:** A02 Security Misconfiguration. **ASVS:** V13 Configuration.
- **Evidence:** Semgrep `dockerfile.security.missing-user` and `missing-user-entrypoint` on `deploy/studio/Dockerfile:13-14`.
- **Fix:** `USER node`, and `chown` the mounted `data/` and `site/` folders to the node uid on the server. A deploy change, so it needs the user's OK and a backup first.

### S-05: Invalid ids cause a 500, and the full SQL query with its parameters goes to the server log. **Low**
- **OWASP:** A10 Mishandling of Exceptional Conditions; A09 Security Logging and Alerting Failures. **ASVS:** V16 Logging and Error Handling.
- **Evidence:** `GET /studio/api/projects/not-a-uuid` → `500 {"error":"Something went wrong on the server."}`. The client sees nothing sensitive, but `app.ts:130` `console.error(err)` printed the whole query and `params: ['not-a-uuid']`. On other routes the parameters can be emails or answers.
- **Fix:** in `onError`, map Postgres `22P02` (invalid input) to 404. Log `err.message` and the route only, never `params`.

### S-06: The audit log cap is ignored when `limit` is not a positive number. **Low**
- **OWASP:** A10. **ASVS:** V2 Validation; V4.
- **Evidence:** `GET /studio/api/audit?limit=abc` → 200 and `?limit=-5` → 200, both returning rows. `app.ts:759` computes `Math.min(200, Number(...))`, which gives `NaN` or a negative number, so the 200-row cap does not hold. Only audit readers (SA, WA, CR) are affected. Phase 3 will confirm whether every row comes back.
- **Fix:** parse with `z.coerce.number().int().min(1).max(200).catch(100)`.

### S-07: Unsubscribe secrets returned by the Inbox subscriber list. **Low**
- **OWASP:** A01 / A04 Cryptographic Failures (secret exposure). **ASVS:** V14 Data Protection.
- **Evidence:** `modules/inbox/service.ts:245` selects whole rows (the `token`, `confirmTokenHash` and `consent.ipHash` columns). The Mailing module strips them (`mailing/service.ts:128`).
- **Fix:** reuse the Mailing module's `pub()` projection.

### S-08: AES-GCM authentication tag length not enforced. **Low**
- **OWASP:** A04 Cryptographic Failures. **ASVS:** V11 Cryptography.
- **Evidence:** Semgrep `gcm-no-tag-length`, `modules/google/crypto.ts:27`. `createDecipheriv('aes-256-gcm', …)` has no `authTagLength`, so a shortened tag would be accepted. Exploiting it needs write access to the stored secrets.
- **Fix:** pass `{ authTagLength: 16 }` to both `createCipheriv` and `createDecipheriv`.

### S-09: IP-based limits trust the first `X-Forwarded-For` value. **Low**
- **OWASP:** A07 Authentication Failures; A02. **ASVS:** V6; V13.
- **Evidence:** `http.ts:19`. In the probe, the per-email limit still blocked a forged-header attempt (6th try → 429). The per-IP limits (25 logins, forms, check-in) take the forged value. Behind Caddy, which replaces the header, this is safe; it is unsafe if port 4400 is ever exposed.
- **Fix:** take the **last** hop, or the socket address unless the request comes from the Caddy container. Document that port 4400 must stay private.

### S-10: Validation runs before the permission check on transition routes. **Low / info**
- **OWASP:** A01 (defence in depth). **ASVS:** V8.
- **Evidence:** in the unauthenticated sweep, 13 `…/transition` routes answer `422` instead of `401`. They parse the body before `requirePerm`, for example `app.ts:258-262`. Nothing is changed or revealed.
- **Fix:** call `requireUser(c)` first.

### S-11: Developer tool vulnerability (esbuild, GHSA-67mh-4wv8-2f99). **Low**
- **OWASP:** A03 Software Supply Chain Failures. **ASVS:** V15 Secure Coding and Architecture (dependencies).
- **Evidence:** npm audit shows 4 moderate entries, and osv-scanner shows 1, all via `drizzle-kit` → `@esbuild-kit` → `esbuild 0.18.20`. `npm audit --omit=dev` shows **0**. The issue only affects a running esbuild dev server, which Studio never starts.
- **Fix:** update `drizzle-kit` when a release drops `@esbuild-kit`; no urgency.

### S-12: Repo and server have drifted, and two earlier fixes are not on `main`. **Low**
- **OWASP:** A02; A08 Software or Data Integrity Failures. **ASVS:** V13.
- **Evidence:**
  - `deploy/caddy/afcdfoundation.caddy` on `main` has **no** `Content-Security-Policy-Report-Only` header, but the 12 Dec report says the server copy has it.
  - `auth/alerts.ts` (lockout alerts, 403 logging) is not on `main`.
  - `@tiptap/extension-character-count` is still in `package.json`.
- **Fix:** commit the server's Caddy file and the 12 Dec fixes B and D to `main`, with the user's OK.

## What passed (with evidence)

| Check | Result | Evidence |
|---|---|---|
| Vulnerable runtime dependencies | **0** (Studio prod, website) | `npm audit --omit=dev`: 0; root `npm audit`: 0; osv-scanner: only the dev esbuild |
| Secrets in git history (614 commits, all branches) | **0 real** | 5 gitleaks hits, all fake test `idempotencyKey` strings in `studio/tests/apply-*.test.ts` |
| Secrets in the working tree | **0 committed** | One git-ignored local file of dev test-account passwords (`studio/.dev-credentials.json`, never committed; contents not printed). `.env` and `.data` are ignored |
| Secrets in browser bundles (admin SPA, apply.js, main.js ×3, announce.js) | **0** | gitleaks: none. Pattern search for Google/OpenAI/GitHub keys, private keys, DB URLs, the server IP, salts: none. No `process.env` / `import.meta.env` values inlined. No source maps |
| Studio security headers | ✅ | CSP `default-src 'self'; script-src 'self'; frame-ancestors 'self'; object-src 'none'…`, X-Frame-Options SAMEORIGIN, nosniff, Referrer-Policy, Permissions-Policy, COOP, HSTS on https. Public check-in pages: `default-src 'none'; frame-ancestors 'none'` |
| Session cookie | ✅ | `HttpOnly; SameSite=Strict; Path=/studio`, plus `Secure` on https, Max-Age 12 h |
| CORS | ✅ | Forms from `https://evil.example` → 403 (POST and preflight). The Studio API sends **no** `Access-Control-Allow-*` header even to a foreign origin with a cookie. Preflight on `/studio/api/users` → 404 |
| CSRF | ✅ | With a session: no token → 403; valid token plus foreign Origin → 403; wrong token → 403; text/plain form post → 403 |
| Clickjacking | ✅ | `X-Frame-Options: SAMEORIGIN` + `frame-ancestors 'self'` (Studio), `'none'` (check-in) |
| Authentication on every route | ✅ | 502 `/studio` routes hit without a session. Only the intended public ones answer (auth/*, public-config, health, the SPA shell); the 13 transitions are covered in S-10 |
| Privilege checks | ✅ | content_editor → 403 on users, audit, backups, inbox and mailing subscribers, email settings, creating users |
| Path traversal | ✅ | 10 encoded `../` attempts on assets, site, media, avatar, preview, brand, QR and mail images → all 404, no file content |
| Login throttling | ✅ | 5 failures, then 429 for the same email, even with a forged `X-Forwarded-For` |
| SQL injection | ✅ | Semgrep sql-injection pack: 0. The only `sql.raw` uses take constants (route inventory §6) |
| XSS sinks | ✅ (2 false positives) | Semgrep `raw-html-format` on `pages/blocks.ts:160` and `settings/email-layout.ts:285`: every value there is passed through `esc()`, comes from an enum, or goes through `richText()` |
| CSV/XLSX formula injection | ✅ | Every export prefixes `= + - @ TAB CR` with `'`; XLSX uses inline strings (route inventory §4). Leading spaces are not handled (L) |
| Image decompression bombs | ✅ | sharp's default `limitInputPixels` (268 MP) applies; applicant files 80 MP, avatars 50 MP |

## Not covered by this phase

- Live production headers were **not** re-fetched, per the brief's local-only rule. The website's headers come from the Caddy config (S-12). The 12 Dec live read-only check is the latest evidence.
- No authenticated crawl by a full DAST tool (ZAP or similar is not installed).
- Business-logic abuse (IDOR, mass assignment, Law 09-08 rights) is phase 3, as automated tests.

## Raw outputs

These are kept outside the repo in the auditor's scratch folder: `npm-audit-*.json`, `osv.json`, `gitleaks-*.json` (redacted), `semgrep.json`, `probe-output.md`. They can be regenerated with the commands above.
