# Phase 5: the Security page in Settings (proposal)

**Status:** Step 1 built on 22 Dec, approved by the user ("Yes, build Step 1"). Step 2 is not built.

## What Studio already has
- **Settings → Security & access** is a facts card. It shows how many people hold each role, failed sign-ins (24 hours and 7 days), how many sessions are open, whether HTTPS and secure cookies are on, where the encryption key comes from, and the fixed rules (password length, lockout). It also has one button: "sign out my other sessions".
- **Activity log** (a separate page) shows the last 200 audit entries, with no filters and no export.
- **Settings → Backups** lists, creates, downloads and deletes backups.
- **Behind the scenes:** every session records its address and browser. Every sign-in attempt is recorded with email, address and result. The audit log cannot be edited. Since fix B, refused actions are logged too.

**Gaps found while surveying (art. 3: keep personal data no longer than needed):**
- ~~Sign-in attempts (email + address) are never deleted.~~ Correction, found while building: Studio already deletes sign-in attempts after 7 days (`recordAttempt` in `auth/session.ts`). The page keeps that 7-day rule instead of the 90 days proposed.
- Expired sessions (address + browser) stay in the database until that person signs in again.
- The audit log keeps addresses forever.
- Studio has no two-step sign-in (a code from a phone).

## Proposed page: Settings → Security
Five tabs. Everything in **Step 1** uses data Studio already has: **no database change**.

### Step 1 (no database change)
1. **Overview.** One list of checks, each green or amber, with a plain-English line and a link to fix it:
   - HTTPS and secure cookies are on.
   - The encryption key is set on the server.
   - The newest backup is under 36 hours old.
   - There are at least 2 Super Administrators, but not more than 3.
   - Failed sign-ins and refused actions in the last 24 hours.
   - Accounts that never signed in, or haven't signed in for 90 days.
   - Calls past their retention date.
2. **Sessions.** Who is signed in right now: person, browser, address, when they signed in, and roughly when they were last active. Super Administrators can sign out one session, or all of one person's sessions (useful when someone leaves or loses a laptop). Each sign-out is logged.
3. **Sign-ins.** Recent sign-in attempts, filterable by person or address. It highlights repeated failures and a person signing in from a new address. Accounts locked right now (5 failures in 15 minutes) appear with an **Unlock** button.
4. **Activity log.** The current log, with filters (person, kind of action, dates), a "refused actions" filter, and a CSV export (Super Administrators only; the export itself is logged).
5. **Data protection (Law 09-08).** A register of personal data, built from the live settings, so it is never out of date:
   - What Studio holds: contact messages, newsletter addresses, applicants, staff accounts, sign-in records.
   - How many of each, and how long each is kept.
   - A list of erasures carried out (Inbox, mailing list, applications), with dates and no names.
   - A field for the CNDP declaration number and the data-protection contact. These go in the existing settings store, not a new table.

**Also in Step 1, a nightly clean-up:**
- Sign-in attempts older than 90 days are deleted.
- Expired sessions are deleted.
- Audit entries older than 2 years are deleted. This is the only place anything is ever removed from the log, and it is logged.

### Step 2 (needs a database change, so separate approval)
6. **Incidents.** A simple register: what happened, when it was found, how serious it was, which data, how many people, whether the CNDP or the people affected were told, actions taken, and when it was closed. It links to `docs/security/incident-response.md` (still to write).
7. **Backups health.** Record the date of the last *restore test*, and warn after 90 days without one. (A backup you have never restored is a hope, not a backup.)

### Not in this module (separate projects, if wanted)
- **Two-step sign-in** for Super Administrators. This is the most valuable next protection, but it is a feature of its own: it needs a phone app, recovery codes, and a careful roll-out.
- **Editable policies** (password length, lockout, session length). Showing them read-only is safer. Changing them stays a code change, with tests.
- **L-03 consent wording.** This is already proposed in `law0908-proposals.md`.

## Decisions for the user
1. **Who sees the page.** Proposed: Super Administrators only. Website administrators keep today's facts card.
2. **How long to keep sign-in records.** Proposed: 90 days.
3. **How long to keep the audit log.** Proposed: 2 years (today: forever).
4. **Step 2 (incidents and restore-test record).** Build it now or later.

## Size and testing
- **Step 1:** about 1 to 2 days of work. One new server module (`modules/security/`), five tabs, and the nightly clean-up. Tests will cover:
  - only Super Administrators can open it or sign others out
  - unlock works and is logged
  - the export is logged
  - the clean-up keeps exactly what it should
  - nothing on the page shows a password hash, session token or reset link
- **Step 2:** about half a day more, plus one database migration.

## User's decisions (22 Dec)
- Super Administrators only.
- Sign-in records kept 90 days.
- Activity log kept 2 years.
- Step 1 now; Step 2 (incidents, restore-test record) later.

## What was built (Step 1)
- Server: `studio/src/server/modules/security/service.ts` and `routes.ts`, under `/studio/api/security/*`. Super Administrators only; checked once for the whole path.
- Screen: `studio/src/admin/pages/SecurityCenter.tsx`, shown in Settings → Security & access for Super Administrators. Everyone else still sees the old facts card.
- Clean-up: `purgeSecurityRecords`, run by the scheduler every 15 minutes. It deletes expired sessions, sign-in attempts after 7 days, and activity-log entries after 2 years.
- Recorded in the activity log: signing a session out (`security.sessions_revoked`), unblocking an account (`security.unlock`), exporting the log (`security.audit_export`), saving the data-protection details (`security.dataprotection`), and the clean-up removing old entries (`security.audit_purge`).
- Tests: `studio/tests/security/module.test.ts` (7 tests).
- Not checked in a browser: adding a launch entry for a local Studio was blocked.
- Deploy note: on the first run, activity-log entries older than 2 years are deleted.
