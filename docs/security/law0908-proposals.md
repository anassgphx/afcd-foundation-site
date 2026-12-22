# Law 09-08: proposals for L-02 and L-03

**Status:** L-02 is built (22 Dec, approved by the user; see below). L-03 is a proposal only, nothing built. Each needs the user's decision first: L-02 adds a permanent-delete action, and L-03 changes the database.

## L-02: erase one applicant for good (art. 8, right to erasure) — BUILT

Built as proposed, in `studio/src/server/modules/apply/erase.ts`. Tested in `tests/security/law0908.test.ts`: after an erase, no table holds the applicant's name or email, and the file is gone from disk. Only a super admin can erase, and only from Deleted. The nightly job erases after 30 days. The 30 days is a fixed value in the code (`BIN_DAYS`), not a screen setting.

**Today:** "Delete" moves an application to the bin. The name, email, answers and files stay, with no time limit. Only a whole archived call can be erased (super admin, `purge.ts`).

**Proposal:**
1. Add an **"Erase for good"** button on an application that is already in the bin. Super admin only, and confirmed by typing the reference.
   - It deletes the application. Its reviews, decisions, emails, history and check-in rows go with it, because the database already removes them along with the application.
   - It also deletes the applicant's uploaded files from disk, their unfinished draft, and their resume links.
   - What stays is one audit-log line with only the reference (for example "APP-2026-0042 erased at the applicant's request"). No name, no email.
   - This works the same way as the existing whole-call erase. It needs **no database change**.
2. **Empty the bin automatically** after 30 days, through the same nightly job that already deletes old contact messages. The number of days is a setting.
3. **A copy may still exist in Google Sheets.** If a call was exported to Google Sheets, the row stays in Drive. The erase screen will say so, and staff must delete that row themselves. Studio cannot reach into a copy someone made by hand.

**Tests to add:**
- After an erase, no table holds the applicant's email or name.
- The applicant's files are gone from disk.
- Only a super admin can erase.
- An application must be in the bin first.

## L-03: keep the wording people agreed to (art. 4, consent you can prove)

**Today:** a contact message records *when* the person ticked "I agree", but not *what* the sentence said. The newsletter already keeps a consent record.

**Proposal (database change):**
- Add a `consent_version` column to contact messages. It holds a short code for the privacy sentence shown at the time, such as `contact-2026-12`.
- Keep every version's wording in a small table: version, the text in each language, and when it started. The exact wording can then be shown for any message.
- The contact form already sends the page it came from. The server records the version that is current when the message arrives, so the website needs no change.
- Applications already store the call's privacy notice with the call. For a full record, each application would also note which version of that notice it saw. This is optional, and the same idea.

**Tests to add:**
- A new message stores the current version.
- Changing the wording creates a new version.
- Older messages still show the wording they agreed to.
