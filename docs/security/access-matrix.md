# AFCD Studio: access matrix

Phase 1 of the December 2026 security audit. This is generated from `studio/src/server/rbac.ts` on `main` at `186e7b7` (`ROLE_PERMISSIONS`, the same table the server enforces), plus a hand review of how routes use each permission. Companion to [threat-model.md](threat-model.md).

## Roles

| Code | Role | Described as (ROLE_DESCRIPTIONS) | Program-limitable? |
|---|---|---|---|
| SA | super_admin | Everything, including accounts, roles and passwords | no |
| WA | website_admin | Everything except managing people's accounts | no |
| CE | content_editor | Creates and edits content and uploads media; cannot approve or publish | no |
| CR | content_reviewer | Reviews and approves content and calls | no |
| MM | media_manager | Uploads, edits and removes media | no |
| SEO | seo_manager | Search: titles, descriptions, redirects, SEO settings | no |
| RO | read_only | Looks around; scores assigned applications | no |
| AM | application_manager | Runs calls end to end | **yes** |
| AR | application_reviewer | Sees every application, scores assigned ones | **yes** |
| AV | application_viewer | Sees calls and applications; cannot change, export or email | **yes** |

"Program-limitable" means a super admin can restrict the user to some programs (`apply_access`). That limit is enforced only by `applyGuard` and `scopeOf()` (`modules/apply/access.ts`), and **only for AM, AR and AV**. Every other role always sees every program.

## Resources × actions (what each role can do)

✓ = allowed by the server. "own" = limited to the user's own record. "assigned" = limited to assignments. "all" = every row.

| Resource | Read | Create / edit | Approve | Publish / send | Delete | Export | Who (from the permission table below) |
|---|---|---|---|---|---|---|---|
| Content: projects, pages, news, partners, pillars, about, team, events, opportunities, publications | all roles except AM/AR/AV (AM: projects and pillars read) | CE, WA, SA | CR, WA, SA | WA, SA | WA, SA (`content/delete.ts`) | — | `*.read/create/update/approve/publish` |
| Home page and text pages | `page.read` | `page.update` (CE) | `page.approve` (CR) | `page.publish` (WA, SA) | — | — | |
| Media library | all except AR/AV; any signed-in user can fetch files by name | upload/update: CE, MM, AM (upload), WA, SA | — | — | MM, WA, SA | originals: `media.read` | `media.*` |
| SEO, redirects, schema | `seo.read` | SEO, CE (`seo.update`) | CR | WA, SA | — | — | `seo.*` |
| Translations | `translation.read` | CE, `translation.update` | CR | WA, SA | — | — | |
| Settings: general, branding, contact | CR, SEO, WA, SA | SEO, WA, SA (`settings.update`; canonical domain and environment admin-only) | — | WA, SA (`settings.publish`) | — | — | |
| Settings: **email server, notifications, security facts, backups, diagnostics** | WA, SA | WA, SA (`settings.admin`) | — | — | backups: WA, SA | **full DB dump: WA, SA** | `settings.admin` |
| Inbox (contact messages) | WA, SA | WA, SA | — | replies: WA, SA | WA, SA | CSV: WA, SA | `forms.read/manage` |
| Mailing list and campaigns | WA, SA | WA, SA | — | WA, SA (`mailing.send`) | WA, SA | CSV: WA, SA | `mailing.*` |
| Calls for applications | all roles (`apply.read`) | AM, WA, SA | CR, AM, WA, SA | AM, WA, SA | purge: SA only | calls CSV: `apply.export` | `apply.call.*` |
| Application forms and templates | all roles | AM, WA, SA (`apply.form.edit`) | — | AM, WA, SA | archive: AM, WA, SA | JSON | |
| **Applications (personal data)** | **all roles, all programs** (AM/AR/AV limited by program) | status, notes, corrections: AM, WA, SA | decide: AM, WA, SA | emails: AM, WA, SA | bin: AM, WA, SA; erase: SA (whole call) | XLSX/CSV: AM, WA, SA | `apply.submission.*`, `apply.decide`, `apply.message`, `apply.export` |
| Applicant files | **all roles** | applicant only | — | — | with draft or call | — | `apply.submission.read` |
| Reviews / scores | own assignments: every role (`apply.review`) | own: every role | — | — | — | — | all scores: `apply.evaluation.manage` (AM, WA, SA) |
| Check-in lists | all roles | **arrive / scan: all roles** (see gap G4) | — | invites: AM, WA, SA | guests: AM, WA, SA | XLSX: `apply.export` | |
| Users and roles | `users.read`: WA, SA | `users.manage`: **SA only** | — | — | deactivate only (SA) | — | |
| Program limits (`apply_access`) | SA | SA (`users.manage`) | — | — | — | — | |
| Audit log | CR, WA, SA | nobody (append-only) | — | — | nobody | — | `audit.read` |
| Own account (profile, photo, password) | own | own (current password needed for email and password) | — | — | own photo | — | sign-in only |
| Sign out other sessions | own | — | — | — | own sessions | — | `settings.read` (see gap G7) |

## Gaps found in the matrix

| # | Gap | Evidence | Rating |
|---|---|---|---|
| G1 | Program limits can be bypassed by AM/AR/AV with `Content-Type: multipart/form-data` | `modules/apply/access.ts:71` | H |
| G2 | WA can change the SMTP server and download full DB dumps, which reaches SA powers (password reset interception, password hashes) | `settings/routes.ts:81-85,127-135`; `rbac.ts:78` | M |
| G3 | Every role reads all applications and files, all programs. Program limits apply only to AM/AR/AV. | `rbac.ts:91-98`; `apply/routes.ts:74-75` | M (design decision) |
| G4 | AV ("cannot change anything") and every other role can mark arrivals, scan check-in and save views | `apply/routes.ts:110-111,339-341` | L |
| G5 | Limited AM can edit the global form-templates library | `apply/routes.ts:217-222` vs `access.ts:67` | L |
| G6 | Any signed-in user can fetch media files, previews and site assets without `media.read` / `page.read` | `app.ts:798-850` | L |
| G7 | "Sign out other sessions" sits behind `settings.read`, so roles without it (CE, MM, RO, AM, AR, AV) cannot end their own other sessions | `settings/routes.ts:123` | L |
| G8 | One SA can demote, deactivate or reset another SA with no extra confirmation or alert | `app.ts:779-792` | L |

Each of G1-G7 gets an automated test in phase 3 (`studio/tests/security/`). The test proves or disproves the gap against a local Studio with fake data.

## Full permission table (generated)

| Permission | SA | WA | CE | CR | MM | SEO | RO | AM | AR | AV |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `dashboard.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `project.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · |
| `project.create` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `project.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `project.seo` | ✓ | ✓ | ✓ | · | · | ✓ | · | · | · | · |
| `project.archive` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `project.review` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `project.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `project.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `page.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `page.create` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `page.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `page.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `page.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `news.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `news.create` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `news.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `news.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `news.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `partner.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `partner.create` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `partner.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `partner.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `partner.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `pillar.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · |
| `pillar.create` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `pillar.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `pillar.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `pillar.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `about.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `about.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `about.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `about.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `team.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `team.create` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `team.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `team.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `team.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `event.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `event.create` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `event.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `event.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `event.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `opportunity.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `opportunity.create` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `opportunity.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `opportunity.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `opportunity.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `publication.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `publication.create` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `publication.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `publication.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `publication.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `forms.read` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `forms.manage` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `mailing.read` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `mailing.manage` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `mailing.send` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `seo.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `seo.update` | ✓ | ✓ | ✓ | · | · | ✓ | · | · | · | · |
| `seo.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `seo.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `translation.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `translation.update` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · |
| `translation.approve` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `translation.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `media.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · |
| `media.upload` | ✓ | ✓ | ✓ | · | ✓ | · | · | ✓ | · | · |
| `media.update` | ✓ | ✓ | ✓ | · | ✓ | · | · | · | · | · |
| `media.delete` | ✓ | ✓ | · | · | ✓ | · | · | · | · | · |
| `site.rebuild` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `audit.read` | ✓ | ✓ | · | ✓ | · | · | · | · | · | · |
| `users.read` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `users.manage` | ✓ | · | · | · | · | · | · | · | · | · |
| `settings.read` | ✓ | ✓ | · | ✓ | · | ✓ | · | · | · | · |
| `settings.update` | ✓ | ✓ | · | · | · | ✓ | · | · | · | · |
| `settings.admin` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `settings.publish` | ✓ | ✓ | · | · | · | · | · | · | · | · |
| `apply.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `apply.call.manage` | ✓ | ✓ | · | · | · | · | · | ✓ | · | · |
| `apply.call.approve` | ✓ | ✓ | · | ✓ | · | · | · | ✓ | · | · |
| `apply.call.publish` | ✓ | ✓ | · | · | · | · | · | ✓ | · | · |
| `apply.export` | ✓ | ✓ | · | · | · | · | · | ✓ | · | · |
| `apply.form.edit` | ✓ | ✓ | · | · | · | · | · | ✓ | · | · |
| `apply.submission.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `apply.submission.manage` | ✓ | ✓ | · | · | · | · | · | ✓ | · | · |
| `apply.review` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `apply.evaluation.manage` | ✓ | ✓ | · | · | · | · | · | ✓ | · | · |
| `apply.decide` | ✓ | ✓ | · | · | · | · | · | ✓ | · | · |
| `apply.message` | ✓ | ✓ | · | · | · | · | · | ✓ | · | · |
