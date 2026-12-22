# AFCD Studio: security audit, final report

- **Dates:** 21–22 December 2026.
- **Scope:** AFCD Studio (`studio/`, studio.afcdfoundation.com) and the public website (afcdfoundation.org). AFCD Connect (`/opt/afcd`) was **out of scope**: it was not touched, read or scanned.
- **Starting code:** `main` at `186e7b7`. All work is on the local branch `security/audit-2026-12-21`. **Nothing is committed, pushed or deployed.**
- **Method:** everything ran locally on fake data (`*@example.test` staff, `*@example.org` applicants). There were no scans, fuzzing or load tests against production.

---

## Résumé (français)

**En bref : aucune faille critique. Une faille importante a été trouvée et corrigée, et onze autres corrections suivent.** Toutes sont testées, mais aucune n'est encore en ligne.

- **La faille importante (S-01).** Un membre de l'équipe limité à certains programmes pouvait agir sur les candidatures d'autres programmes en envoyant sa requête sous une forme particulière. C'est corrigé et prouvé par un test.
- **Moyennes.**
  - Un administrateur du site pouvait changer le serveur d'e-mail ou télécharger toute la base de données, ce qui revient presque aux pouvoirs d'un super-administrateur. Ces actions sont désormais réservées aux super-administrateurs.
  - Tous les rôles voyaient toutes les candidatures. À votre demande, les rédacteurs et les gestionnaires de médias ne les voient plus.
- **Loi 09-08.**
  - On peut maintenant effacer définitivement une candidature. Les candidatures supprimées sont effacées automatiquement après 30 jours.
  - Supprimer un abonné efface aussi son adresse de la file d'envoi.
- **Nouvelle page Sécurité** (super-administrateurs) dans Paramètres. Elle montre les sessions ouvertes, les connexions, le journal d'activité (avec export) et un registre des données personnelles. Elle permet de déconnecter quelqu'un ou de débloquer un compte. Un nettoyage automatique (toutes les 15 minutes) supprime les anciennes traces.
- **Ce qui tient bien.** Mots de passe bien protégés, blocage après 5 essais, protection contre les attaques depuis d'autres sites, en-têtes de sécurité, aucune clé secrète dans le code, aucune bibliothèque vulnérable en production.
- **Reste à faire, avec votre accord :**
  - faire tourner Studio sous un compte non-administrateur sur le serveur (S-04)
  - garder le texte du consentement (L-03)
  - mettre la configuration Caddy du serveur dans le code (S-12)
  - la connexion en deux étapes, qui est la prochaine protection la plus utile
- **Avant la mise en ligne :** vérifiez la corbeille des candidatures, car tout ce qui y est depuis plus de 30 jours sera effacé. Les entrées du journal de plus de 2 ans seront aussi supprimées.

## Summary (English)

**In short: no critical flaw. One serious flaw was found and fixed, and eleven more fixes follow.** All of them are tested, but none is live yet.

- **The serious one (S-01).** Staff limited to some programmes could act on other programmes' applications by sending a request in a particular format. It is fixed and proven by a test.
- **Medium.**
  - A website admin could change the email server or download the whole database, which is close to super-admin power. Both are now super-admin only.
  - Every role could see every application. At your request, editors and media managers no longer can.
- **Law 09-08.**
  - One application can now be erased for good. Applications in Deleted are erased automatically after 30 days.
  - Deleting a subscriber now also removes their address from the mail outbox.
- **New Security page** for Super Administrators, in Settings. It shows open sessions, sign-ins, the activity log (with export) and a register of personal data. It can sign someone out or unblock an account. An automatic clean-up (every 15 minutes) removes old records.
- **What holds well.** Strong password storage, a lockout after 5 tries, cross-site attack protection, security headers, no secrets in the code, and no vulnerable library in production.
- **Still to do, with your OK:**
  - run Studio as a non-administrator account on the server (S-04)
  - keep the consent wording (L-03)
  - put the server's Caddy settings into the code (S-12)
  - two-step sign-in, the most useful next protection
- **Before deploying:** check Deleted in Applicants, because anything there for more than 30 days will be erased. Activity-log entries older than 2 years will also be deleted.

---

## 1. Results at a glance

| Severity | Found | Fixed and tested | Open |
|---|---|---|---|
| Critical | 0 | — | — |
| High | 1 | 1 (S-01) | 0 |
| Medium | 4 | 3 (S-02, S-03, L-02) | 1 (S-04, drafted, needs a server step) |
| Low | 16 | 8 (S-05–S-10, L-01, B) | 8 (S-11, S-12, L-03, G4–G8; some are design questions) |

**Evidence:**
- Full Studio suite: **768/768 passing** (125 files, 22 Dec). Type check clean.
- The security tests in `studio/tests/security/` (64 tests) prove each fix and each control below.
- The Security page was also checked by hand in a browser, on a local copy with fake accounts.

## 2. What was done, phase by phase

| Phase | Output |
|---|---|
| 1. Recon and threat model | [threat-model.md](threat-model.md), [access-matrix.md](access-matrix.md) (10 roles × every module), [appendix-route-inventory.md](appendix-route-inventory.md) (502 routes) |
| 2. Automated scanning | [scan-results.md](scan-results.md): npm audit, osv-scanner, gitleaks (614 commits), Semgrep (294 rules), and an in-process probe of all 502 routes |
| 3. Manual review as tests | [manual-review-tests.md](manual-review-tests.md): access, auth, input, web and Law 09-08 tests |
| 4. Fixes | 12 fixes, each with a regression test (§3) |
| 5. Security module | [security-module-proposal.md](security-module-proposal.md). Step 1 is built (§4) |

## 3. Fixes (all local, not deployed)

| ID | Severity | Problem | Fix | OWASP 2025 | ASVS 5.0 | Test |
|---|---|---|---|---|---|---|
| S-01 | High | Programme limits skipped with a multipart Content-Type | Limited staff get 415 for any multipart write to staff `/apply` | A01 | V8.2 | access › S-01 |
| S-02 | Medium | Website admin could set the mail server (and so take reset links) and download or delete DB backups | Super admin only, also for restoring an email revision | A01, A06 | V8.2, V6.4 | access › S-02 ×2 |
| S-03 | Medium | Every role read all applications | Editors and media managers keep only "My reviews" (`apply.review`), as decided by the foundation | A01 | V8.2, V14.1 | access › S-03 |
| L-02 | Medium | No way to erase one applicant (art. 8) | "Erase for good" from Deleted (super admin, reference typed). Deleted is emptied after 30 days. The activity log keeps the reference only | A01 | V14.2 | law0908 › L-02 ×3 |
| S-05 | Low | Bad ids gave a 500 and wrote query parameters (personal data) to the log | 404, and logs are redacted | A10, A09 | V16.5 | web › S-05 ×2 |
| S-06 | Low | Audit `limit` cap bypassed with a non-number | Clamped to 1–200 | A10 | V2.2 | web › S-06 |
| S-07 | Low | Inbox subscriber list returned unsubscribe secrets | Stripped | A04 | V14.2 | access › S-07 |
| S-08 | Low | AES-GCM tag length not enforced | 16-byte tag required | A04 | V11.3 | input › S-08 |
| S-09 | Low | Per-IP limits trusted a forged first `X-Forwarded-For` | Uses the address Caddy adds (the last entry) | A07 | V6.3 | auth › S-09 |
| S-10 | Low | Workflow routes checked the body before sign-in | Sign-in checked first (401) | A01 | V8.2 | web › S-10 |
| L-01 | Low | Inbox subscriber delete left the address in the outbox | Shared `forgetOutbox` | — | V14.2 | law0908 › L-01 |
| B | Low | Refused actions (403) were not logged | Logged as `auth.permission_denied`, once per person and page every 10 minutes | A09 | V16.3 | web › fix B |

ASVS IDs are given at the requirement-group level (chapter.section).

## 4. Settings → Security (phase 5, step 1)

- **Who:** Super Administrators only. The server refuses everyone else (403); tested and checked in the browser.
- **What:** five tabs.
  - Overview: nine live checks.
  - Sessions: sign out one session, or all of a person's.
  - Sign-ins: blocked accounts, with Unblock.
  - Activity log: filters, and a CSV export that can't run formulas.
  - Data protection: CNDP number, data-protection contact, a personal-data register, erasures.
- **Accountability:** every action is logged. The page never shows a password hash, session token, CSRF token or reset link (tested).
- **Retention:** a clean-up every 15 minutes deletes expired sessions, sign-in attempts after 7 days (the existing rule), and activity-log entries after 2 years.
- **Step 2 (not built, needs a database change):** an incident register and a restore-test reminder.

## 5. Controls proven to hold

- **Passwords:** stored as Argon2id. Sign-in gives the same answer for an unknown account, a wrong password or a deactivated account (timing not measured).
- **Lockout:** 5 failures lock the email for 15 minutes; 25 lock the address.
- **Sessions:** server-side, with only a hash of the token stored. Sliding 12 hours, 7 days at most. The cookie is `HttpOnly; SameSite=Strict; Secure`.
- **CSRF:** a token plus an Origin check. Every forged-request variant gets 403.
- **CORS:** the Studio API sends no CORS headers. Forms accept only the site's own origins.
- **Headers:** CSP, frame-ancestors, nosniff, Referrer-Policy, Permissions-Policy, COOP, HSTS.
- **Every route:** all 502 routes were tried signed-out, and only the intended public ones answer.
- **Roles:** low roles get 403 on users, audit, backups, Inbox, Mailing and settings. No mass assignment of role or active. Nobody can change their own role.
- **Input:** no SQL injection (parameterised queries only). Rich text and email templates are escaped. CSV and XLSX exports neutralise formulas. Uploads are typed from their bytes; SVG and HTML are refused; image size is capped.
- **Secrets:** none in 614 commits, in the working tree, or in the browser bundles.
- **Dependencies:** 0 vulnerable production dependencies.
- **Audit log:** append-only; the app has no edit or delete path. The only deletion is the 2-year clean-up, which is logged itself.

## 6. Open items (each needs the user's decision or OK)

| ID | What | Next step |
|---|---|---|
| S-04 | The Studio container runs as root | One-line Dockerfile change, plus a server step with a few minutes of downtime: [s04-runbook.md](s04-runbook.md) |
| L-03 | The consent wording is not stored with contact messages (art. 4) | Small database change: [law0908-proposals.md](law0908-proposals.md) |
| S-12 | Caddy on the server differs from the repo; fix D from 12 Dec is not on `main` | Copy the server's Caddy file into the repo. **Never reload Caddy without asking: it belongs to AFCD Connect** |
| S-11 | esbuild (dev tool only, via drizzle-kit) | Update drizzle-kit when a fixed release exists. Not in production |
| G4 | Applications viewers can mark arrivals and save views | Looks intentional (volunteers at the door). Confirm or remove |
| G5 | A limited application manager can edit the global form templates | Decide whether to restrict |
| G6 | Any signed-in staff member can open media files, previews and site assets without media or page rights | Low impact (staff only, nothing private there today). Decide whether to check rights |
| G7 | Roles without `settings.read` cannot sign out their own other sessions | Move the button to My profile |
| G8 | One super admin can demote or reset another with no alert | Email the other super admins when this happens |
| — | No two-step sign-in | The most useful next protection; a separate project |
| — | No per-person data export (art. 7, right of access) | Can be built on the same base as erasure |

**Accepted risks**, documented by tests:
- Anyone who knows a staff email can lock that account for 15 minutes.
- The reset-token check has no rate limit (tokens are 256-bit).

## 7. Before deploying

1. **Review the changes and approve the push and deploy explicitly.** Nothing is committed yet.
2. Take a backup.
3. **Check Applicants → Deleted** on the live Studio: anything there for more than 30 days is erased within about 15 minutes of the first start.
4. Activity-log entries older than 2 years will be deleted at the first clean-up.
5. Tell website admins they can no longer change the email server or download backups. Tell editors and media managers they now see only "My reviews".
6. **Do not overwrite the server's `src/i18n` from git.** No Caddy reload is needed for these changes.
7. **After the deploy:**
   - sign in as a super admin and open Settings → Security
   - fix anything shown in red
   - fill in the CNDP number and the data-protection contact

## 8. Limits of this audit

- Production was not scanned or probed (by rule). Live headers come from the 12 Dec read-only check and the Caddy file.
- The admin app was checked in a browser only for the new Security page. The erase-button flow was checked through tests.
- Copies outside Studio (Google Sheets exports, downloads, mailboxes) cannot be reached or tested.
- The S-04 server step was not run locally.
