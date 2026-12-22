# AFCD Studio: what to do if something goes wrong

A short plan for a security incident in AFCD Studio (studio.afcdfoundation.com) or the public website. Keep it calm and in order: **contain, then understand, then fix, then tell**. Write down what you see and do, with times, as you go.

> AFCD Connect (`/opt/afcd`) shares the server but is a separate app with its own plan. Do not stop, change or reload anything of Connect's, **including the shared Caddy front door**, without the owner's agreement.

## Signs that something is wrong
- Settings → Security → Overview shows red, or many failed sign-ins or refused actions.
- Someone is signed in from a browser or address nobody recognises (Security → Sessions).
- The activity log shows actions nobody remembers doing: role changes, exports, backup downloads, email-server changes, erasures.
- Applicants or partners receive odd emails from AFCD.
- The website shows content nobody published.
- A password, a backup file or an export is shared by mistake, or a laptop with Studio open is lost.

## 1. Contain (first 30 minutes)
Do what fits; you do not need all of it.

| Situation | Do this |
|---|---|
| One account looks taken over | Security → Sessions → **All of theirs**. Then Users & roles → deactivate the account, or send a password reset. |
| Several accounts, or you are not sure | Sign everyone out: on the server, `docker compose exec studio-pg psql -U studio -d afcd_studio -c "delete from sessions;"` in `/srv/afcd-studio`. Ask every staff member to reset their password. |
| A super admin account is affected | Use another super admin to deactivate it at once. If there is no other, have the server administrator reset it: `cd /srv/afcd-studio && docker compose exec studio-app npm run user:password`. |
| The email server settings were changed | Settings → Email → put back the right server, and change the SMTP password at the provider. Assume password-reset links sent since the change were intercepted: sign everyone out and reset passwords. |
| A backup or export leaked | Note what it contained and when. Backups hold every password hash and all personal data: reset all staff passwords. |
| The website was defaced | Re-publish the right pages from Studio. If Studio's own content was changed, restore `site-content.tgz` (and the database) from the nightly backup in `/srv/afcd-studio/backups`; the public folder is refreshed from it within a minute. |
| Studio itself seems compromised (unknown files, odd processes) | Stop only Studio: `cd /srv/afcd-studio && docker compose stop studio-app`. The public site keeps working from its last copy. **Do not touch Connect's containers.** |

**Do not delete evidence.** Don't wipe logs or the database, and don't reinstall before step 2.

## 2. Understand
1. **Activity log** (Security → Activity log): filter by the person, by dates, and by "Refused actions only". Export it to CSV and keep the file somewhere safe.
2. **Sign-ins:** failures and "New address" flags. Sign-in records are kept only 7 days, so export early.
3. **Server logs:** `cd /srv/afcd-studio && docker compose logs studio-app --since 72h > studio-incident.log` (query parameters are redacted).
4. **Answer and write down:**
   - what happened and since when
   - which accounts were involved
   - **which personal data was seen, copied or changed**: applicants, contact messages, mailing list, staff
   - how many people are affected

## 3. Fix
- Close the hole that was used: patch, permission change, or deactivating an account. Add a test that proves it stays closed.
- Change any secret that may have leaked:
  - the SMTP password
  - Google connections (disconnect and reconnect in Settings)
  - `.env` values on the server
  - Changing `STUDIO_ENCRYPTION_KEY` makes the stored Google tokens unreadable: reconnect Google afterwards.
- If data was changed, restore from the nightly backup in `/srv/afcd-studio/backups`. Take a fresh backup of the current state first.
- **Back up any server file before replacing it. Never overwrite the server's `src/i18n` from git.**

## 4. Tell
- **Inside AFCD:** the director and the people whose accounts were involved, the same day.
- **People whose personal data was exposed:** tell them clearly what happened, what data, what AFCD did, and what they can do (for example, watch for phishing). Do this when there is a real risk to them.
- **CNDP (Commission nationale de contrôle de la protection des données à caractère personnel):** if personal data was exposed, contact the CNDP promptly. Check the CNDP's current guidance and get legal advice on what must be reported and by when. Keep the CNDP declaration number at hand; it is stored in Settings → Security → Data protection.
- Keep a short written record:
  - what happened, when it was found and when it was contained
  - which data, and how many people
  - who was told, and when
  - what was changed
  This record is part of AFCD's accountability under Law 09-08.

## 5. Afterwards
- Within two weeks, a 30-minute review: what worked, what was slow, and what to change in Studio or in this plan.
- Update this file.

## Contacts (fill in)
| Role | Name | How to reach |
|---|---|---|
| Studio owner / decision maker | | |
| Server administrator (VPS 2.25.8.220) | | |
| Data-protection contact | (see Settings → Security → Data protection) | |
| AFCD Connect owner (shared server, Caddy) | | |
