# AFCD Studio and afcdfoundation.org: threat model

Phase 1 of the December 2026 security audit. **Recon only. Nothing was changed.**

- Code read: `main` at `186e7b7`, the branch the live server runs.
- Method: reading the code. No scan or request was sent to production.
- Earlier work this builds on: `SECURITY-REPORT.md` (12 Dec 2026, 27-point review) and [`docs/audit-2026-12.md`](../audit-2026-12.md) (7 Dec 2026, Apply fixes A-01 to A-03).
- Out of scope: AFCD Connect (`/opt/afcd`). It was not read, scanned or touched. Studio holds **no finance data and takes no payments**, so the brief's finance and payment-order parts do not apply.

Every finding below is a **candidate** until phase 3 proves or disproves it with a test. The labels show the state of each:

- **[confirmed in code]**: read and traced by hand.
- **[lead]**: reported by the automated route inventory and not yet re-checked by hand.

## 1. System map

```
Visitors ──https──► Caddy (front door, shared with AFCD Connect; owned by Connect)
                     ├─ afcdfoundation.org ─► static files /srv/afcd-website (read-only mount)
                     │     contact/newsletter forms, application pages ──POST──► Studio /forms/v1, /apply/v1
                     └─ studio.afcdfoundation.com ─► reverse_proxy studio-app:4400 (docker network "afcd-edge")
Staff browser ─https─► /studio/      React SPA (Vite build, dist/admin)
                      /studio/api/*  JSON API (Hono). Session cookie + CSRF header
Applicants ──────────► /apply/v1/*   bearer draft secret; /checkin/v1/* tokens; /mail/v1/* tokens

studio-app (node:22, runs as root in the container) ── internal net ── studio-pg (postgres:17)
   ├─ ./data  → /data            media originals, applicant files, avatars, documents, secret files (salt, mail settings)
   ├─ ./site  → /app             website checkout that Studio rebuilds (build.mjs), then sync-site.sh → /srv/afcd-website
   └─ ./backups → /server-backups:ro   nightly pg_dump + data.tgz, 14 days, same disk
Outbound: SMTP (nodemailer, admin-configured host), Google OAuth / Search Console / GA4 / Sheets (fixed Google hosts)
```

| Layer | What it is |
|---|---|
| Server | Node 22, Hono 4, drizzle-orm. Postgres 17 in production, PGlite locally. zod on every write. |
| Admin client | React 19 SPA built by Vite. Strict CSP: `script-src 'self'`, `frame-ancestors 'self'`. |
| Public site | Static HTML built by `build.mjs` from Studio data. Vanilla JS (`assets/main.js`, `assets/apply.js`). Caddy headers. CSP is **report-only** (SECURITY-REPORT fix A). |
| Auth | Email and password (Argon2id, 12+ characters). Server-side sessions: sha256 of a 32-byte token, 12 h sliding, 7-day cap. Cookie is `HttpOnly; Secure; SameSite=Strict; Path=/studio`. CSRF token header plus an Origin check. |
| Roles | 10 roles and 92 permissions in `studio/src/server/rbac.ts`. See [access-matrix.md](access-matrix.md). |
| Program scoping | `applyGuard` (`modules/apply/access.ts`) limits only the three application roles to their programs. |
| Jobs | One in-process scheduler (`index.ts`): scheduled publishing, call open/close, applicant emails, reminders, Google Sheets sync, retention flags, mailing outbox. |

### Entry points (about 500 handlers; full list in the route inventory, phase 2 appendix)

| Surface | Auth | Notes |
|---|---|---|
| `/studio/api/*` (about 470 routes) | session + permission | `perm()`/`requirePerm()` on every route except auth, `/public-config`, and the Google OAuth callback (which checks the session itself). |
| `/studio/media-file`, `/studio/avatar`, `/studio/preview`, `/studio/site` | any signed-in user | No permission check beyond sign-in. |
| `/forms/v1/:key` | public, CORS allow-list | Contact and newsletter forms. 16 KB limit. Rate limited by IP. |
| `/apply/v1/*` (11 routes) | public, then `Authorization: Bearer <draftId>.<secret>` | Application drafts, file uploads (600 KB each), submit, status. |
| `/checkin/v1/*` (9 routes) | public, token in the URL path | Person tokens, guest and venue keys, team-lead link. |
| `/mail/v1/*` (6 routes) | public, token in the URL path | Confirm, unsubscribe, click redirect, images. |

## 2. Assets (what an attacker wants)

| Asset | Where | Why it matters |
|---|---|---|
| Applicant personal data: names, emails, phones, free-text answers (may include birth date, gender, city, motivation), uploaded CVs and IDs, reviewer scores and comments | `apply_submissions`, `apply_drafts`, `apply_files` (disk), `apply_reviews`, `apply_attendees` | Largest volume of personal data. Covered by Law 09-08. Includes young people. |
| Subscriber list (emails, consent records) | `newsletter_subscribers` | Spam and phishing; consent proof under Law 09-08. |
| Contact messages (inbox) | `form_submissions`, `submission_events` | Free text, sometimes sensitive. |
| Staff accounts | `users`, `sessions` | Takeover leads to publishing on the public site and to all the data above. |
| The public website | `/srv/afcd-website`, built from Studio | Defacement or a malicious script on the foundation's site. |
| Secrets | `.env` (`STUDIO_ENCRYPTION_KEY`), `data/mail-settings.json` (encrypted SMTP password), `data/forms-ip-salt`, Google OAuth tokens (encrypted) | Unlock email sending, the Google account and the HMAC links. |
| Backups | `/srv/afcd-studio/backups` (same disk) | A full copy of all of the above. |

## 3. Trust boundaries

1. Internet → Caddy. TLS ends here. Caddy (v2) replaces any client-sent `X-Forwarded-For` by default.
2. Caddy → studio-app over the `afcd-edge` docker network. Studio trusts the **first** `X-Forwarded-For` value (`http.ts:19`). That is safe only while port 4400 is reachable from Caddy alone.
3. Public routes → staff API (cookie path `/studio`, CSRF, Origin check).
4. Staff roles among themselves (RBAC and program scoping).
5. Studio → website build (`build.mjs` renders DB content into HTML that visitors run).
6. Studio → third parties (SMTP host chosen in Settings, Google).
7. Studio container → host (bind mounts; the container runs as root).

## 4. STRIDE per key flow

Ratings: **H** high, **M** medium, **L** low. These are before testing and assume the attacker holds the role named.

### 4.1 Sign-in and sessions (`app.ts:137-165`, `auth/session.ts`)

| STRIDE | Threat | Current control | Gap / candidate |
|---|---|---|---|
| S | Password guessing | Argon2id; 5 failures per email or 25 per IP in 15 min; dummy hash for unknown emails | Lockout is per email, so an attacker can lock a real user out (denial of service). The IP limit depends on boundary 2. No MFA. **L-M** |
| S | Stolen session cookie | HttpOnly, Secure, SameSite=Strict, 12 h idle, 7-day cap, only the hash stored | Staff cannot see their own active sessions or revoke one at a time; "Sign out others" exists (`settings/ops.ts:91`). **L** |
| T | Login CSRF / session fixation | New random token on each login; no token is accepted from the client | none found |
| R | Deny having signed in | `auth.login`, `auth.login_failed` with IP in `audit_log` | Refused permissions (403) are not logged on `main` (SECURITY-REPORT fix B is written but **not deployed**). **L** |
| I | Account enumeration | Same message and timing for unknown, wrong and inactive | The local-only-password 403 comes only after a correct password: acceptable. |
| D | Lockout abuse; Argon2 CPU per request | Rate limit | Per-email lockout can be triggered by anyone who knows a staff email. **L** |
| E | — | — | see 4.3 |

### 4.2 Password reset and invitations (`modules/account/service.ts`, `app.ts:766-792`)

| STRIDE | Threat | Control | Gap / candidate |
|---|---|---|---|
| S | Guess or reuse a reset token | 32 random bytes, sha256 stored, 30 min (forgot) or 72 h (admin link), single use, all other links cancelled on use, sessions killed | Token travels in the URL **query** `?reset=`. Referrer-Policy `same-origin` limits leakage. **L** |
| S | **Take over a super admin through the mail server** [confirmed in code] | — | `website_admin` holds `settings.admin`, so it may set the SMTP host and port (`settings/routes.ts:81-85`; also `PUT /inbox/mail/settings` with `forms.manage`). It can then request "forgot password" for a super admin; the link is relayed through a server it controls. This is **vertical escalation website_admin → super_admin**, against the role description "everything except managing people's accounts". **M** (needs a trusted admin role) |
| I | Reset requests reveal accounts | Same answer either way; 3 per email and 10 per IP per hour | `/auth/reset/check` and `/auth/reset` have no rate limit (token entropy makes guessing infeasible). **L** |
| E | Creating or promoting a super admin | `users.manage` (super admin only); strict zod; you cannot change your own role | One super admin can demote or reset another. That is by design but not logged as a special event. **L** |

### 4.3 Roles and permissions (all `/studio/api`)

| STRIDE | Threat | Control | Gap / candidate |
|---|---|---|---|
| E | **Program-limited user acts on another program's applications** [confirmed in code] | `applyGuard` checks ids in the URL, `?call=` and the JSON body | The body check is **skipped when `Content-Type` contains `multipart/form-data`** (`access.ts:71`). Every staff `/apply` handler reads the body with `c.req.json()`, which ignores that header. A limited manager, reviewer or viewer can therefore bulk-change status, decide, export to XLSX, read and email applicants, edit assignments, and move a call out of their programs. It is the same class of bug as the fixed A-01. **H** (personal data of other programs, and actions on them) |
| E/I | **Every role reads every application** [confirmed in code; design decision] | `rbac.ts:95-98` adds `apply.read`, `apply.submission.read` and `apply.review` to all ten roles on purpose ("every Studio account takes part in evaluating") | A media manager, SEO manager or content editor can open every applicant's answers and files (`GET /apply/submissions/:id`, `/files/:file`). Program limits do not apply to these roles. That is hard to square with Law 09-08's proportionality rule (art. 3: data adequate, relevant, not excessive). **Needs the user's decision**, not just a code fix. **M** |
| E | Read-only roles change data [lead] | — | With only `apply.submission.read`, check-in scan, "mark arrived" and saved views are writable (`apply/routes.ts:110-111,339-341`). The Applications Viewer is described as "cannot change anything". **L** |
| E | Limited managers edit the shared form-templates library [lead] | Email templates are blocked for limited users (`access.ts:67`) | Form templates are not (`apply/routes.ts:217-222`). **L** |
| I | Content reviewers read the audit log | `audit.read` | The audit log holds staff emails, mistyped login emails and IPs. Proportionality question. **L** |
| I | Signed-in users without `media.read` fetch media and previews | requireUser only | Application reviewers can load any media file or draft preview by name or token. Low impact (names are random). **L** |

### 4.4 Applications: public applicant flow (`/apply/v1`, `modules/apply/applicant.ts`, `public.ts`)

| STRIDE | Threat | Control | Gap / candidate |
|---|---|---|---|
| S | Guess someone's draft or resume link | 32-byte secrets, sha256 stored, constant-time compare; resume links 72 h, single use | none found |
| T | Tamper with a submitted application | Edits only before the deadline and only if the call allows; old answers kept in history | none found |
| I | Status endpoint confirms who applied | `/apply/v1/status` | Not rate limited; check whether it answers differently for unknown emails. **phase 3** |
| D | Draft spam, upload flooding | 20 drafts per IP-hash per hour; 600 KB per file | Uploads and submit inside a draft are not rate limited. **L** |
| I | Check-in venue key enumerates participants [lead] | 20 tries per 10 min per IP (in memory, spoofable via boundary 2) | With the venue key on the day, it reveals whether an email is on the list plus the first name. **L** |
| I | Applicant files served with active content | Type checked from content (PDF/JPEG/PNG/WebP), stored outside the web root (700/600), served with a sandbox CSP and nosniff, downloads audited | none found |

### 4.5 Staff application handling: review, decisions, emails, exports (`/studio/api/apply/*`)

| STRIDE | Threat | Control | Gap / candidate |
|---|---|---|---|
| E | Cross-program actions | applyGuard | multipart bypass (4.3) **H** |
| T | Decide on a withdrawn application | Fixed in A-02 (Dec 7) | Regression test exists |
| I | CSV/XLSX formula injection | `'` prefix on `= + - @ TAB CR` (`calls.ts:422`, `export.ts:111`, `forms/service.ts:102`); XLSX uses inline strings | Leading spaces before `=` are not handled. **L** |
| I | **Data copied to Google Sheets stays in Drive** | `drive.file` scope; private answers excluded | Name, email and all non-private answers go to Google; unlinking or purging a call does not remove the spreadsheet. Law 09-08 transfer and retention question. **M** |
| R | Who exported or printed what | `apply.submission.export`, `apply.file.download`, etc. in the audit log | none found |

### 4.6 Uploads: media, avatars, documents, pillar videos, applicant files

| STRIDE | Threat | Control | Gap / candidate |
|---|---|---|---|
| T/E | Upload a script or SVG that runs on the site | Type from magic bytes; SVG and HTML refused; images re-encoded with sharp; WebP copies strip metadata | **Media originals keep EXIF** (GPS) and are stored, not published. Check whether `/media/:id/original` hands EXIF to staff only. **L** |
| D | Decompression bomb / huge image | `MAX_UPLOAD_MB` 15; Caddy 60 MB | Check sharp `limitInputPixels`. **phase 2/3** |
| T | Path traversal in file names | Stored under random hex names; served through strict regexes (`app.ts:798-850`) | none found |

### 4.7 Exports and backups (`settings/ops.ts`, `settings/routes.ts:127-135`)

| STRIDE | Threat | Control | Gap / candidate |
|---|---|---|---|
| I | **Full database download** | `settings.admin` (super admin and **website admin**), audited | The dump holds every password hash, session row, applicant and subscriber. A website admin can take it home. Combined with 4.2 this makes website admin effectively a super admin. **M** |
| A (availability) | Lose data with the server | Nightly backup, 14 days, **same disk**, root-only | No off-site copy and no restore drill on record. **M** (resilience) |
| I | Key and data together | `STUDIO_ENCRYPTION_KEY` now in `.env` (fix C) | Backups made before 12 Dec 2026 contain the old key file next to the encrypted SMTP password; they age out after 14 days (i.e. by 26 Dec). **L** |

### 4.8 Settings, mail and Google connections

| STRIDE | Threat | Control | Gap / candidate |
|---|---|---|---|
| E | SMTP host as an escalation path | settings.admin | 4.2 **M** |
| I | Internal port probing (SSRF) through the SMTP host and port or the domain check [lead] | admin-only fields; domain check needs `settings.update` (SEO manager has it) but the URL itself is admin-only | Low value (no cloud metadata service on a VPS). **L** |
| I | **Unsubscribe secrets shown in the Inbox** [confirmed in code] | The mailing module hides them (`mailing/service.ts:128`) | `GET /inbox/subscribers` returns whole rows (`inbox/service.ts:245`): the plaintext unsubscribe `token`, `confirm_token_hash`, `consent.ipHash`. Only super and website admins hold `forms.read`. **L** |
| S | Google OAuth hijack | PKCE + state, single use, 10 min; tokens AES-256-GCM | none found |

### 4.9 Publishing pipeline (Studio → public site)

| STRIDE | Threat | Control | Gap / candidate |
|---|---|---|---|
| T | Stored XSS on the public site from content | Every renderer escapes; URL fields must be https; 25 XSS test files | The builder canvases render server HTML in **unsandboxed same-origin `srcDoc` iframes** (`Builder.tsx:253`, `Home.tsx:476`, `About.tsx:431`). One escaping slip would run inside Studio's origin; the CSP `script-src 'self'` is the safety net. **L** |
| T | Defacement by a content editor | Approve/publish permissions kept separate from create/edit | none found |
| I | Website CSP | Report-only since 12 Dec | Ready to enforce (needs a Caddy reload, which also touches AFCD Connect: ask first). **L** |

### 4.10 Platform and operations

| Item | Finding | Rating |
|---|---|---|
| Container runs as root | `deploy/studio/Dockerfile` has no `USER` line. An RCE in Studio or one of its libraries would be root inside the container, with write access to `./site`. | **M** (hardening) |
| Unhandled errors logged with query parameters | `app.ts:130` `console.error(err)` may print personal data into docker logs. | **L** |
| Fixes from 12 Dec not on `main` | `auth/alerts.ts` (lockout alerts, 403 logging) and the removal of `@tiptap/extension-character-count` are not in `main`. | **L** |
| Tables never cleaned | `audit_log`, expired `sessions` rows (IP, user agent), the three email outboxes. | **L-M** (Law 09-08 retention) |

## 5. Personal data map and Law 09-08

Law 09-08 (Morocco, 2009) and the CNDP require: a lawful purpose and proportionate data (art. 3); information and consent (art. 4-5); the rights of access, correction and objection (art. 7-9); security (art. 23-24); and a CNDP declaration or authorisation before processing (art. 12). Transfers abroad (Google Sheets, possibly the SMTP provider) need CNDP authorisation or an adequate destination (art. 43-44).

| Person | Data | Collected by | Retention today | Access | Erase on request? |
|---|---|---|---|---|---|
| Applicant | name, email, phone, team members, answers, files, scores, decisions, emails sent, check-in record | `/apply/v1`, staff | Drafts: 30 days. Submissions: **flag only** at 6-36 months, never deleted automatically. Outbox: forever. | Every Studio role (see 4.3) | **Soft bin only.** Real erasure only by purging a whole archived call (super admin). The draft copy, Sheets copy, check-in rows and audit entries remain. |
| Subscriber | email, name, language, tags, consent proof | `/forms/v1/newsletter` with double opt-in, imports | Unconfirmed: 30 days. Others: forever. | super and website admin | Yes (Mailing delete). The Inbox delete leaves `to_email` in the outbox. |
| Contact sender | name, email, phone, organisation, message, salted IP hash | `/forms/v1/contact` | 365 days by default (configurable) | super and website admin | Yes (permanent delete) |
| Staff | email, name, photo, IPs, user agents, login history | admin | Forever (deactivate only) | super admin (accounts); audit readers | No delete |
| Team page people | name, role, bio, photo, email, links | staff | Published | public | Manual |

Gaps to cover in phase 3 tests and the phase 5 module: no per-person export (right of access); no true per-person erase for applicants; contact consent stores the time but not the wording; transfers to Google; no CNDP declaration reference recorded in Studio.

## 6. Top candidates for phases 2-4 (ranked)

| # | Candidate | Rating | Kind of fix (phase 4) |
|---|---|---|---|
| 1 | applyGuard skipped with a multipart Content-Type | H | Permissions: one-line guard change plus a test. **Needs your OK.** |
| 2 | Website admin → super admin through the SMTP host, plus full DB download | M | Permissions: move the email server and backup download to `users.manage` / super admin. **Needs your OK.** |
| 3 | Every role reads all applicant data | M | **Your decision:** keep it, or limit `apply.submission.read` to application roles and assigned reviewers. |
| 4 | Container runs as root | M | Dockerfile `USER node` plus file ownership on the server. Deploy needs your OK. |
| 5 | Backups on the same disk, no restore drill | M | Off-site copy (encrypted) and a documented restore test. |
| 6 | Applicant erasure, per-person export, retention that only flags | M | Law 09-08 features (phase 5 Security module). |
| 7 | Google Sheets copies outlive the call | M | Warn on unlink/purge; document the transfer. |
| 8 | Unsubscribe token in the Inbox list | L | Return only public fields. |
| 9 | Viewer can write check-in and saved views; limited managers edit global form templates | L | Permission tweaks. **Needs your OK.** |
| 10 | Tables with no cleanup (audit, sessions, outboxes) | L | Retention jobs. |
| 11 | 12 Dec fixes B and D not on main; website CSP still report-only | L | Ship, with your OK. |
