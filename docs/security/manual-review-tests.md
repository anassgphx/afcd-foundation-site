# Phase 3 — Manual review as automated tests

Date: 21 Dec 2026. Branch `security/audit-2026-12-21` (local, not pushed). Fake data only (`*@example.test` staff, `*@example.org` applicants).
Run: `cd studio && npx vitest run tests/security`. **53 tests, all passing.** Nothing in the app was changed.

**How to read the tests.** A test named **KNOWN …** proves an open problem. It asserts what an attacker can do *today*, so it passes while the bug exists. In phase 4, each fix rewrites its KNOWN test to assert the safe behaviour, and that test becomes the regression test. Every other test proves a control that holds.

| File | Area | Tests |
|---|---|---|
| `tests/security/fixtures.ts` | Two programmes, an open call in each, one application each, staff in every role, two staff limited to one programme | — |
| `access.test.ts` | IDOR, vertical escalation, mass assignment | 12 |
| `auth.test.ts` | Sign-in limits, password policy, reset tokens, sessions | 13 |
| `input.test.ts` | XSS, CSV formulas, media uploads | 7 |
| `web.test.ts` | CSRF, clickjacking and headers, error leaks, security logging | 12 |
| `law0908.test.ts` | Erasure, retention, consent records | 9 |

## Problems proved by a test

| ID | Severity | What the test shows | Test |
|---|---|---|---|
| S-01 | **High** | A manager limited to one programme sends the same JSON with `Content-Type: multipart/form-data`. They can change another programme's applications, export them to Excel, and move a call out of their own programme | access › KNOWN S-01 |
| S-02 | **Medium** | A website admin points Studio's email at their own server, and the super admin's password-reset link goes through it. The same role can also download a full database backup | access › KNOWN S-02 (×2) |
| S-03 | Medium (decision) | A content editor and a media manager can read every application in every programme | access › KNOWN S-03 |
| G4 | Low | An applications viewer ("cannot change anything") can still save views | access › KNOWN G4 |
| S-07 | Low | The Inbox subscriber list returns each person's unsubscribe token. The Mailing screen hides it | access › KNOWN S-07 |
| S-09 | Low | Changing `X-Forwarded-For` escapes the per-IP sign-in limit (the per-email limit still holds). This is only safe because Caddy is in front | auth › KNOWN S-09 |
| S-05 | Low | `/projects/not-a-uuid` returns 500, and the server log prints the SQL query with its values | web › KNOWN S-05 |
| S-06 | Low | `/audit?limit=abc` ignores the 200-row cap | web › KNOWN S-06 |
| S-10 | Low | Some routes check the request body before checking sign-in, so a signed-out request gets 422 instead of 401 | web › KNOWN S-10 |
| B | Low | A refused action (403) is not written to the audit log (fix B from 12 Dec is not on main) | web › KNOWN fix B |
| L-01 | Low (09-08 art. 8) | Deleting a subscriber from the Inbox screen leaves their email in the mail outbox. The Mailing delete erases it | law0908 › KNOWN L-01 |
| L-02 | **Medium** (09-08 art. 8) | An applicant cannot be erased one at a time. "Delete" only moves them to the bin, and their answers and email stay. Only a whole call can be purged | law0908 › KNOWN L-02 |
| L-03 | Low (09-08 art. 4) | Contact messages store when consent was given, but not the wording the person agreed to | law0908 › KNOWN L-03 |

Recorded as accepted risks (the tests document them; no fix planned):
- Anyone who knows a staff email can lock that account for 15 minutes.
- `/auth/reset/check` has no rate limit. Tokens are 256-bit, so guessing one is not practical.

## Controls proved to hold

- **Programme limits** hold for JSON and `text/plain` bodies (A-01 stays fixed). A limited viewer cannot open another programme's application.
- **Roles:** editor, media and viewer roles get 403 on users, audit, backups, email settings, the Inbox, Mailing and bulk actions. A website admin cannot create or promote users or change programme access. Nobody can change their own role or switch their own account off.
- **Mass assignment:** `PATCH /me` and `PATCH /users/:id` refuse unknown fields (role, active, passwordHash, id). `POST /users` ignores a supplied id or hash and always stores an Argon2id hash.
- **Sign-in:**
  - 5 failures lock the email and 25 lock the IP.
  - Unknown, wrong-password and switched-off accounts all get the same answer.
  - Failures are logged with the IP and never with the typed password.
  - Passwords under 12 or over 256 characters are refused.
- **Reset links:** random or malformed tokens never work. A real token works once, ends every session and cancels the person's other open links.
- **Sessions:**
  - Only a hash of the session token is stored.
  - Logging out kills a copied cookie on the server.
  - Idle sessions expire.
  - A demotion applies on the very next request, and switching an account off ends its sessions.
  - Each sign-in gets a new token, and forged or oversized cookies are refused.
- **XSS:** every payload is escaped in plain and rich text. Only https, mailto, tel and local page links are allowed (`javascript:`, `data:`, `//`, `http:` and attribute break-outs become `#`).
- **CSV:** cells starting with `= + - @ TAB CR` are prefixed with `'`, including in the real Inbox export of a visitor's message.
- **Uploads:**
  - SVG, HTML, GIF and fake images are refused, whatever the file name says.
  - A PNG with HTML appended is only ever served as an `attachment` with `image/png` and `nosniff`.
  - An image that claims 400 MP is refused.
- **CSRF:** a request without the token, with a wrong token, from another origin or as a plain `text/plain` form gets 403. Another site cannot sign anyone in or out. The cookie is HttpOnly, SameSite=Strict and Path=/studio, and the API sends no CORS headers.
- **Clickjacking and headers:** responses carry `X-Frame-Options: SAMEORIGIN`, a CSP with `frame-ancestors 'self'`, `script-src 'self'` and `object-src 'none'`, plus `nosniff` and `Referrer-Policy: same-origin`.
- **Errors:** bad JSON and unknown routes give short answers with no stack traces, and the browser never sees SQL.
- **Logging:** sign-ins, failures, user creation and exports are audited with the IP, and no password ever appears in the log. The API has no way to edit or delete audit entries.
- **Law 09-08:**
  - Deleting a contact message erases its acknowledgement email row too.
  - Deleting someone from Mailing blanks their address in the outbox.
  - Old contact messages and never-confirmed newsletter addresses are deleted on schedule.
  - A message without consent is refused, and extra fields are not stored.

## Not covered by these tests

- Production was not touched (local-only rule).
- The admin React app itself was not tested in a browser. Its XSS safety rests on React escaping and the CSP above.
- Google Sheets copies of applications, which stay in Drive, cannot be tested locally.
- The per-person data export (art. 7) does not exist, so there is nothing to test. It is listed for phase 5.

## Phase 4 status (21 Dec 2026)

Fixed in the worktree. Each fix rewrote its KNOWN test into a regression test:

| ID | Fix | Files |
|---|---|---|
| S-01 | Staff limited to programmes get 415 for any multipart write to `/studio/api/apply/*` (no staff apply route takes uploads) | `modules/apply/access.ts` |
| S-02 | Super admin only: set the mail server, restore an email revision, download or delete a backup. Existing settings tests adjusted. The UI still shows these buttons to website admins, who get a clear 403 message | `modules/settings/routes.ts` |
| S-03 | Decided by the foundation (22 Dec): content editors and media managers keep only `apply.review` (My reviews). They no longer see calls, applicants, analytics or alumni. 7 existing apply tests were updated to the new rule. Side effect: they cannot link an opportunity to a call | `rbac.ts` |
| B | A 403 for a signed-in person is audited as `auth.permission_denied` (who, method and path, IP), at most once per person and path every 10 minutes | `app.ts`, `audit.ts` |
| S-09 | `clientIp` uses the last `X-Forwarded-For` entry (the one Caddy adds), so a forged first entry no longer escapes the per-IP limit | `http.ts` |
| S-10 | Any `POST */transition` needs a signed-in user before its body is read (401, not 422) | `app.ts` |
| L-02 | "Erase for good" for one application in Deleted (super admin, reference typed): application, answers, files on disk, draft, resume links, reviews, decisions, emails and check-in rows erased; audit keeps the reference only. Deleted is emptied after 30 days by the scheduler. No schema change | `apply/erase.ts`, `apply/routes.ts`, `index.ts`, `admin/apply/Submissions.tsx` |
| S-05 | A malformed id (Postgres 22P02) gives 404. Other DB errors are logged without query parameters (`redactQueryError`) | `app.ts`, `http.ts` |
| S-06 | The audit `limit` is clamped to 1–200, and any non-number falls back to 100 | `app.ts` |
| S-07 | The Inbox subscriber list strips `token` and `confirmTokenHash` | `modules/inbox/service.ts` |
| L-01 | An Inbox subscriber delete calls the new `forgetOutbox` (cancels queued mail and blanks the outbox address), shared with Mailing | `modules/inbox/service.ts`, `modules/mailing/service.ts` |
| S-08 | AES-GCM uses `authTagLength: 16` and refuses short tags | `modules/google/crypto.ts` |

Full suite: 761/761 with all twelve fixes (22 Dec).

Still open: G4 (question: door check-in by viewers looks intentional), S-04 (drafted, plus `s04-runbook.md`; server step needs approval), L-03 (`law0908-proposals.md`, user's decision), S-11 (dev-only esbuild), S-12 (Caddy drift and fix D).
