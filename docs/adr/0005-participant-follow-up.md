# Participant follow-up (Applications → Follow-up)

**Why.** Once people are selected, the programme manager needs their logistics, where they stand before the programme,
what they thought of each session, and what changed at the end, in one place and ready for a report.

**Goals.** Forms at any moment of a programme (on selection, before, each session, after, any date, by hand), for
everyone or some groups. Groups, sessions, forms and questions can be added, edited, duplicated, moved and deleted, with
undo. One link per person. Answers as a table, before/after on the same questions, results by group, Excel.

**Not now.** Guests, file uploads, conditional questions, linking answers to certificates, several scale lengths.

**Must never happen.** An email nobody asked for: a form is a draft until turned on, and automatic sending is a separate
switch, off by default. A selected person must not learn the outcome from a form: "on selection" forms wait for the
decision email. A form that promises hidden names must never show them, not even through a small group.

## Approaches
1. Extend the application form builder to several forms per call: one engine, but `apply_forms` is one per call and its
   versions, drafts and eligibility rules do not fit; high risk for live applications.
2. **Chosen: own small module on top of the check-in list.** `apply_attendees` already holds one row per selected person
   (team members too) with a private token, kept in step with decisions. Public pages stay under `/checkin/v1`, so the
   server's proxy does not change.
3. External form tool: no shared identity between before and after, personal data leaves Studio.

## Parts
- `apply_journeys` (programme start and end), `apply_groups`, `apply_attendees.group_id`,
  `apply_participant_forms`, `apply_participant_answers` (one row per form and person: email state and answers).
- A form that comes "after" points at the one it is compared with (`pair_id`) and repeats its questions marked
  "ask again", so wording is the same by construction. Works for the programme and for a single session.
- Public: `/checkin/v1/f/<token>` (my forms), `/f/<token>/<form>` (answer), `/s/<key>` (session QR code, by email
  address; earlier answers are never shown there).
- The pages show the programme's logo and poster from its project (Studio → Projects), else the call's image, else the
  project's photo; the rest is black, white and grey. `/checkin/v1/img/<key>-<size>.webp|png` serves those pictures only,
  because participants have no Studio session. The follow-up emails carry the programme's logo beside AFCD's.
- Applications → Follow-up lists the calls with selected people or forms; each opens on its
  own page (`/studio/apply/follow-up/<call>`), apart from the call's screens.
- The logistics button is added to the "selected" email for the lead; team members get their own email after it.
- Names hidden: rows are shuffled and carry no name or group; nothing is shown under 5 answers; no breakdown when a
  segment has fewer than 5. Cannot be switched off once someone has answered.
- Deleting a form or group is a soft delete with undo; people and answers of a deleted group stay.
- Rights: see = application managers only, because the answers hold health needs and contacts; plan and groups = call management; send = messages; Excel = export.
