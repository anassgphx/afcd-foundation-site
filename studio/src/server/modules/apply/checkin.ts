// AFCD Apply → event check-in for a call's selected participants and its guests. Internal: nothing is published on the
// website. The flow:
//   - staff set the event (day, start time, hotel) on the call's Check-in tab;
//   - 48 hours before the start, each selected participant and approved guest gets one email (their language, the text
//     from Email texts) with a personal link and a QR code; staff can also send it earlier, and remind those who have
//     not answered (once);
//   - the link opens a page with two buttons, "I'm coming" / "I can't come", and an optional arrival time;
//   - on the day, staff scan the QR code in Studio (or tick the person in the list), or people check themselves in with
//     the venue's own QR code and their email; the list of who came can be downloaded;
//   - guests register with a private link staff share (never listed on the website); staff approve them, or not.
// The token in the link and QR code is the only thing that opens someone's page. Answers, names and emails stay in
// Studio; the emails and pages show the person only their own details.
import { randomBytes } from 'node:crypto';
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import qrcode from 'qrcode-generator';
import sharp from 'sharp';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyAttendees, applyCalls, applyEvents, applySubmissions, users } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { deliver, mailSettings, mailPaused, MailServerDown } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { EMAIL } from './applicant.ts';
import { BUILT_IN, CHECKIN_INVITE, CHECKIN_REMINDER, effective, render } from './messages.ts';
import { zonedToUtc } from './time.ts';
import { workbook, S as XS, type Cell } from './xlsx.ts';

const HOUR = 3600_000;
export const LEAD = 48 * HOUR;                // the check-in email goes out this long before the start
const RETRY = 30 * 60_000, TRIES = 3, PER_TICK = 30;

type Me = NonNullable<Actor>;
type Call = typeof applyCalls.$inferSelect;
type Ev = typeof applyEvents.$inferSelect;
export type Lng = 'en' | 'fr' | 'ar';
export const lng = (l: string | undefined | null): Lng => (l === 'fr' || l === 'ar' ? l : 'en');
const uuid = z.string().uuid();
const A = applyAttendees;
const key = () => randomBytes(18).toString('base64url');           // 24 characters: guest and venue links
const token = () => randomBytes(24).toString('base64url');         // 32 characters: a person's link and QR code
const TOKEN = /^[A-Za-z0-9_-]{24,64}$/;

// ---------------------------------------------------------------- Event and its moments
/** The event's start as an instant (the call's time zone). */
export const startOf = (ev: Pick<Ev, 'date' | 'time'>, tz: string) => zonedToUtc(`${ev.date}T${ev.time}`, tz);
/** The calendar day in the call's time zone. */
const dayIn = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
/** before: the email is not due yet · checkin: the 48 hours before the start · day: the event day after the start ·
 *  after: the event is over (the day after). */
export type Phase = 'before' | 'checkin' | 'day' | 'after';
export function phaseOf(ev: Pick<Ev, 'date' | 'time'>, tz: string, now: Date): Phase {
  const start = startOf(ev, tz);
  if (!start) return 'after';
  if (dayIn(now, tz) > ev.date) return 'after';
  if (now >= start) return 'day';
  return start.getTime() - now.getTime() <= LEAD ? 'checkin' : 'before';
}
/** Whether this is the event day (any time of it), for check-in at the door. */
const isEventDay = (ev: Pick<Ev, 'date'>, tz: string, now: Date) => dayIn(now, tz) === ev.date;

export function eventText(ev: Pick<Ev, 'date' | 'time'>, tz: string, l: Lng) {
  const start = startOf(ev, tz);
  if (!start) return { date: ev.date, time: ev.time };
  const loc = l === 'ar' ? 'ar-MA' : l === 'fr' ? 'fr-FR' : 'en-GB';
  return { date: new Intl.DateTimeFormat(loc, { timeZone: tz, dateStyle: 'full' }).format(start), time: new Intl.DateTimeFormat(loc, { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(start) };
}

async function loadCall(db: DB, id: string) {
  const [c] = uuid.safeParse(id).success ? await db.select().from(applyCalls).where(eq(applyCalls.id, id)) : [];
  if (!c) throw new AppError(404, 'Call not found.');
  return c;
}
const loadEvent = async (db: DB, callId: string) => (await db.select().from(applyEvents).where(eq(applyEvents.callId, callId)))[0] ?? null;
async function needEvent(db: DB, callId: string) {
  const ev = await loadEvent(db, callId);
  if (!ev) throw new AppError(409, 'Set the event’s date, time and venue first.');
  return ev;
}

export const links = (cfg: Config, ev: Pick<Ev, 'guestKey' | 'venueKey'>) => ({ guest: `${cfg.origin}/checkin/v1/g/${ev.guestKey}`, venue: `${cfg.origin}/checkin/v1/v/${ev.venueKey}` });
export const personalUrl = (cfg: Config, t: string) => `${cfg.origin}/checkin/v1/p/${t}`;
export const qrUrl = (cfg: Config, t: string) => `${cfg.origin}/checkin/v1/qr/${t}.png`;

// ---------------------------------------------------------------- Event settings
const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
const eventSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the event’s date.'),
  time: z.string().regex(hhmm, 'Choose the start time.'),
  venue: z.string().trim().min(2, 'Name the hotel or venue.').max(160),
  address: z.string().trim().max(300).default(''),
  mapUrl: z.string().trim().max(500).refine((v) => !v || /^https:\/\/[^\s"'<>]+$/.test(v), 'The map link must start with https://').default(''),
  autoSend: z.boolean().default(false),
  guestsOpen: z.boolean().default(false),
  guestsApprove: z.boolean().default(true),
  guestsLimit: z.number().int().min(1).max(5000).nullable().default(null),
  selfCheckIn: z.boolean().default(true),
}).strict();

export async function saveEvent(db: DB, me: Me, callId: string, raw: unknown) {
  const c = await loadCall(db, callId);
  const b = eventSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the event details.');
  if (!startOf(b.data, c.timeZone)) throw new AppError(422, 'That date and time do not exist in the call’s time zone.');
  const cur = await loadEvent(db, c.id);
  const row = { ...b.data, updatedBy: me.id, updatedAt: new Date() };
  if (cur) await db.update(applyEvents).set(row).where(eq(applyEvents.callId, c.id));
  else await db.insert(applyEvents).values({ callId: c.id, ...row, guestKey: key(), venueKey: key() });
  await audit(db, me, 'apply.checkin.event', { type: 'apply_call', id: c.id }, `${cur ? 'Changed' : 'Set'} the event of ${c.reference}: ${b.data.date} ${b.data.time}, ${b.data.venue}`);
  return { ok: true };
}

/** A new guest or venue link: the old one stops working at once (for a link shared too widely). */
export async function newLink(db: DB, me: Me, callId: string, which: string) {
  if (which !== 'guest' && which !== 'venue') throw new AppError(404, 'Unknown link.');
  const c = await loadCall(db, callId); await needEvent(db, c.id);
  await db.update(applyEvents).set(which === 'guest' ? { guestKey: key() } : { venueKey: key() }).where(eq(applyEvents.callId, c.id));
  await audit(db, me, 'apply.checkin.link', { type: 'apply_call', id: c.id }, `New ${which === 'guest' ? 'guest registration' : 'venue check-in'} link for ${c.reference}; the old one no longer works`);
  return { ok: true };
}

// ---------------------------------------------------------------- Participants
/** Adds the selected participants who have no row yet (name, email and language from their application), and each team
 *  member of a selected team application who has an email (a team member without one can be added by hand once staff or
 *  the lead fill it in). A guest who registered with the same email becomes that participant. Idempotent. */
/** Keeps the check-in list in step with the selected applications: one row per person, the lead and every team member,
 *  with or without an email (no email: staff check them in at the desk; nothing is emailed). A row left by a deleted or
 *  no-longer-selected application moves to the application that now holds that person's email; names follow edits,
 *  and an email added later (staff, or the lead's link) is filled in. Rows are never deleted: they keep check-in history. */
export async function syncParticipants(db: DB, callId: string) {
  const subs = await db.select({ id: applySubmissions.id, name: applySubmissions.applicantName, email: applySubmissions.applicantEmail, lang: applySubmissions.lang, team: applySubmissions.team })
    .from(applySubmissions).where(and(eq(applySubmissions.callId, callId), isNull(applySubmissions.deletedAt), eq(applySubmissions.status, 'selected'))).orderBy(asc(applySubmissions.submittedAt));
  if (!subs.length) return;
  const have = await db.select({ id: A.id, submissionId: A.submissionId, memberKey: A.memberKey, email: A.email, kind: A.kind, name: A.name }).from(A).where(eq(A.callId, callId));
  const people = subs.flatMap((s) => [{ sub: s, key: '', name: s.name, email: s.email, phone: '' }, ...(s.team ?? []).map((m) => ({ sub: s, key: m.key, name: m.name, email: m.email, phone: m.phone }))])
    .map((p) => ({ ...p, email: EMAIL.test(p.email.trim().toLowerCase()) ? p.email.trim().toLowerCase() : '', name: p.name.trim() }));
  const live = new Set(people.map((p) => `${p.sub.id}:${p.key}`));
  const byPerson = new Map(have.filter((h) => h.submissionId).map((h) => [`${h.submissionId}:${h.memberKey}`, h]));
  const byEmail = new Map(have.filter((h) => h.email).map((h) => [h.email, h]));
  for (const p of people) {
    const pk = `${p.sub.id}:${p.key}`, row = byPerson.get(pk);
    if (row) {                                                            // known person: follow name edits, fill a missing email
      const set: Partial<typeof A.$inferInsert> = {};
      if (p.name && p.name !== row.name) set.name = p.name;
      if (!row.email && p.email && !byEmail.has(p.email)) { set.email = p.email; byEmail.set(p.email, { ...row, email: p.email }); }
      if (Object.keys(set).length) await db.update(A).set(set).where(eq(A.id, row.id));
      continue;
    }
    const same = p.email ? byEmail.get(p.email) : undefined;
    if (same && (same.kind === 'guest' || !live.has(`${same.submissionId}:${same.memberKey}`))) {
      // a guest who is now selected, or a row left by a deleted / no-longer-selected application: it becomes this person's
      await db.update(A).set({ kind: 'participant', submissionId: p.sub.id, memberKey: p.key, approval: 'approved', name: p.name || p.email }).where(eq(A.id, same.id));
      const moved = { ...same, kind: 'participant', submissionId: p.sub.id, memberKey: p.key };
      byEmail.set(p.email, moved); byPerson.set(pk, moved); continue;
    }
    if (same) continue;                                                   // one email in two selected applications: one row
    const [made] = await db.insert(A).values({ callId, kind: 'participant', submissionId: p.sub.id, memberKey: p.key, name: p.name || p.email || 'Team member', email: p.email, phone: p.phone, lang: lng(p.sub.lang), token: token() })
      .onConflictDoNothing().returning({ id: A.id });
    if (made) { const r = { id: made.id, submissionId: p.sub.id, memberKey: p.key, email: p.email, kind: 'participant', name: p.name }; byPerson.set(pk, r); if (p.email) byEmail.set(p.email, r); }
  }
}

// ---------------------------------------------------------------- The list
export type Status = 'pending_approval' | 'declined' | 'not_selected' | 'no_email' | 'not_sent' | 'queued' | 'failed' | 'no_reply' | 'coming' | 'not_coming';
type Person = { id: string; kind: 'participant' | 'guest'; name: string; email: string; phone: string; organization: string; lang: string; reference: string | null; teamMember: boolean; lead: string | null; teamSize: number;
  approval: string; rsvp: string; rsvpAt: Date | null; arrival: string; invitedAt: Date | null; remindedAt: Date | null; mail: string | null; mailFailed: boolean;
  checkedInAt: Date | null; checkInVia: string | null; checkedInBy: string | null; status: Status; createdAt: Date };

/** Who can get emails and be checked in: participants still selected, guests approved. */
const eligible = (p: { kind: string; approval: string; stillSelected: boolean }) => (p.kind === 'participant' ? p.stillSelected : p.approval === 'approved');

export async function rows(db: DB, callId: string) {
  return (await db.select({ a: A, subStatus: applySubmissions.status, subDeleted: applySubmissions.deletedAt, reference: applySubmissions.reference, lead: applySubmissions.applicantName, team: applySubmissions.team, by: users.name })
    .from(A).leftJoin(applySubmissions, eq(applySubmissions.id, A.submissionId)).leftJoin(users, eq(users.id, A.checkedInBy))
    .where(eq(A.callId, callId)).orderBy(asc(A.name))).map((r) => ({ ...r.a, reference: r.reference, checkedInByName: r.by, lead: r.lead, teamSize: 1 + (r.team?.length ?? 0),
      // still expected: the application is selected, and a team member is still in its team
      stillSelected: r.a.kind === 'participant' && r.subStatus === 'selected' && !r.subDeleted && (!r.a.memberKey || !!r.team?.some((m) => m.key === r.a.memberKey)) }));
}
export type Full = Awaited<ReturnType<typeof rows>>[number];

function statusOf(p: Full): Status {
  if (p.kind === 'guest' && p.approval === 'pending') return 'pending_approval';
  if (p.kind === 'guest' && p.approval === 'declined') return 'declined';
  if (p.kind === 'participant' && !p.stillSelected) return 'not_selected';
  if (p.rsvp === 'not_coming') return 'not_coming';
  if (!p.email) return 'no_email';                                      // a team member without an email: checked in at the desk
  if (p.mail) return 'queued';
  if (p.mailFailed && !p.invitedAt) return 'failed';
  if (p.rsvp === 'coming') return 'coming';
  return p.invitedAt ? 'no_reply' : 'not_sent';
}
const person = (p: Full): Person => ({ id: p.id, kind: p.kind as Person['kind'], name: p.name, email: p.email, phone: p.phone, organization: p.organization, lang: p.lang, reference: p.reference, teamMember: !!p.memberKey,
  lead: p.kind === 'participant' && p.teamSize > 1 ? p.lead : null, teamSize: p.kind === 'participant' ? p.teamSize : 1,
  approval: p.approval, rsvp: p.rsvp, rsvpAt: p.rsvpAt, arrival: p.arrival, invitedAt: p.invitedAt, remindedAt: p.remindedAt, mail: p.mail, mailFailed: p.mailFailed,
  checkedInAt: p.checkedInAt, checkInVia: p.checkInVia, checkedInBy: p.checkedInByName, status: statusOf(p), createdAt: p.createdAt });

/** Why no check-in email can go out now, or null. */
function sendBlocked(cfg: Config, ev: Ev | null, c: Call, now: Date) {
  if (!ev) return 'Set the event’s date, time and venue first.';
  if (phaseOf(ev, c.timeZone, now) === 'after') return 'The event is over.';
  if (!mailSettings(cfg).ready) return 'Email sending isn’t set up. An administrator can set it up in Inbox → Settings.';
  return null;
}

export async function checkinView(db: DB, cfg: Config, callId: string, now = new Date()) {
  const c = await loadCall(db, callId);
  const ev = await loadEvent(db, c.id);
  await syncParticipants(db, c.id);
  const all = (await rows(db, c.id)).map(person);
  const live = all.filter((p) => p.status !== 'pending_approval' && p.status !== 'declined' && p.status !== 'not_selected');
  const n = (f: (p: Person) => boolean) => live.filter(f).length;
  const start = ev ? startOf(ev, c.timeZone) : null;
  return {
    call: { id: c.id, reference: c.reference, title: c.title, timeZone: c.timeZone },
    event: ev ? { date: ev.date, time: ev.time, venue: ev.venue, address: ev.address, mapUrl: ev.mapUrl, autoSend: ev.autoSend, guestsOpen: ev.guestsOpen, guestsApprove: ev.guestsApprove,
      guestsLimit: ev.guestsLimit, selfCheckIn: ev.selfCheckIn, links: links(cfg, ev), start, sendAt: start ? new Date(start.getTime() - LEAD) : null, phase: phaseOf(ev, c.timeZone, now), today: isEventDay(ev, c.timeZone, now) } : null,
    counts: { expected: live.length, participants: n((p) => p.kind === 'participant'), guests: n((p) => p.kind === 'guest'), pendingGuests: all.filter((p) => p.status === 'pending_approval').length,
      emailed: n((p) => !!p.invitedAt), coming: n((p) => p.rsvp === 'coming'), notComing: n((p) => p.rsvp === 'not_coming'), noReply: n((p) => p.status === 'no_reply'),
      notSent: n((p) => !!p.email && !p.invitedAt && p.rsvp !== 'not_coming'), noEmail: n((p) => p.status === 'no_email'), arrived: n((p) => !!p.checkedInAt) },
    people: all, blocked: sendBlocked(cfg, ev, c, now), mailReady: mailSettings(cfg).ready,
  };
}

// ---------------------------------------------------------------- Emails
const NAME: Record<Lng, string> = { en: 'participant', fr: 'Madame, Monsieur', ar: 'السيدة، السيد' };
export const safeName = (n: string, l: Lng) => (!n.trim() || /[/@:<>{}]|www\.|[^\s.]{2,}\.[a-z]{2,}/i.test(n) ? NAME[l] : n.replace(/\s+/g, ' ').trim().slice(0, 80));
/** How people check in on the day, in the email's words: the venue's QR code (self check-in on), or their own. */
const HOW: Record<Lng, { venue: string; own: string }> = {
  en: { venue: 'On the day, check in at the welcome desk: scan the QR code you will find there with your phone, then enter the email address this message was sent to.',
    own: 'Your QR code is below. Show it on your phone (or printed) when you arrive: we scan it to check you in.' },
  fr: { venue: 'Le jour J, enregistrez-vous à l’accueil : scannez avec votre téléphone le code QR que vous y trouverez, puis saisissez l’adresse e-mail à laquelle ce message a été envoyé.',
    own: 'Votre code QR se trouve ci-dessous. Présentez-le sur votre téléphone (ou imprimé) à votre arrivée : nous le scannons pour vous enregistrer.' },
  ar: { venue: 'يوم الفعالية، سجّل حضورك عند مكتب الاستقبال: امسح بهاتفك رمز QR الموجود هناك، ثم أدخل عنوان البريد الإلكتروني الذي وصلتك عليه هذه الرسالة.',
    own: 'رمز QR الخاص بك أدناه. أظهره على هاتفك (أو مطبوعًا) عند وصولك: سنمسحه لتسجيل حضورك.' },
};
const QR_CAPTION: Record<Lng, string> = { en: 'Show this code when you arrive', fr: 'Présentez ce code à votre arrivée', ar: 'أظهر هذا الرمز عند وصولك' };

async function email(db: DB, cfg: Config, c: Call, ev: Ev, kind: 'invite' | 'reminder', l: Lng, t: string, name: string) {
  const k = kind === 'invite' ? CHECKIN_INVITE : CHECKIN_REMINDER;
  const when = eventText(ev, c.timeZone, l);
  const url = personalUrl(cfg, t);
  const vars = { applicant_name: name, call_title: c.title, event_date: when.date, event_time: when.time, venue: ev.venue, address: ev.address || ev.venue, contact_email: c.contactEmail, checkin_link: url, checkin_how: ev.selfCheckIn ? HOW[l].venue : HOW[l].own };
  const own = (await effective(db, c.id, k)).variants[l], x = { ...BUILT_IN[k][l], ...own };
  const subject = render(x.subject, vars, true);
  return { subject, ...(await compose(db, { lang: l, subject, heading: render(x.heading!, vars, true), preheader: subject.slice(0, 140), body: render(x.body, vars), button: { label: x.button!, url },
    // the person's own QR code only when staff scan it; with the venue's code people check themselves in
    ...(ev.selfCheckIn ? {} : { image: { url: qrUrl(cfg, t), alt: QR_CAPTION[l], width: 180, caption: QR_CAPTION[l] } }) })) };
}

export async function previewEmail(db: DB, cfg: Config, callId: string, kind: string, lang?: string) {
  const c = await loadCall(db, callId); const ev = await needEvent(db, c.id);
  const l = lng(lang);
  return email(db, cfg, c, ev, kind === 'reminder' ? 'reminder' : 'invite', l, 'personal-link-example-000000', { en: '[name]', fr: '[nom]', ar: '[الاسم]' }[l]);
}

const idsSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(5000).optional(), all: z.boolean().optional() }).strict();

/** "Send now": the check-in email for those who have not had it (chosen people, or everyone). Waits in the queue. */
export async function sendInvites(db: DB, cfg: Config, me: Me, callId: string, raw: unknown, now = new Date()) {
  const b = idsSchema.safeParse(raw);
  if (!b.success || (!b.data.all && !b.data.ids)) throw new AppError(422, 'Choose who gets the check-in email.');
  const c = await loadCall(db, callId); const ev = await loadEvent(db, c.id);
  const why = sendBlocked(cfg, ev, c, now); if (why) throw new AppError(409, why);
  await syncParticipants(db, c.id);
  const want = b.data.ids ? new Set(b.data.ids) : null;
  const go = (await rows(db, c.id)).filter((p) => (!want || want.has(p.id)) && eligible(p) && !!p.email && !p.invitedAt && !p.mail && p.rsvp !== 'not_coming');
  const queued = go.length ? (await db.update(A).set({ mail: 'invite', mailAttempts: 0, mailTriedAt: null, mailFailed: false })
    .where(and(inArray(A.id, go.map((p) => p.id)), isNull(A.mail), isNull(A.invitedAt))).returning({ id: A.id })).length : 0;
  if (queued) await audit(db, me, 'apply.checkin.send', { type: 'apply_call', id: c.id }, `Check-in email to ${queued} ${queued === 1 ? 'person' : 'people'} of ${c.reference}`, { count: queued });
  return { queued, skipped: (want?.size ?? go.length) - queued };
}

/** "Remind": once, to people who got the check-in email and have not answered. */
export async function sendReminders(db: DB, cfg: Config, me: Me, callId: string, raw: unknown, now = new Date()) {
  const b = idsSchema.safeParse(raw);
  if (!b.success || (!b.data.all && !b.data.ids)) throw new AppError(422, 'Choose who gets the reminder.');
  const c = await loadCall(db, callId); const ev = await loadEvent(db, c.id);
  const why = sendBlocked(cfg, ev, c, now); if (why) throw new AppError(409, why);
  if (ev && phaseOf(ev, c.timeZone, now) === 'day') throw new AppError(409, 'The event has started: reminders are no longer sent.');
  const want = b.data.ids ? new Set(b.data.ids) : null;
  const go = (await rows(db, c.id)).filter((p) => (!want || want.has(p.id)) && eligible(p) && p.invitedAt && !p.remindedAt && !p.mail && p.rsvp === 'pending');
  const queued = go.length ? (await db.update(A).set({ mail: 'reminder', mailAttempts: 0, mailTriedAt: null, mailFailed: false })
    .where(and(inArray(A.id, go.map((p) => p.id)), isNull(A.mail), isNull(A.remindedAt))).returning({ id: A.id })).length : 0;
  if (queued) await audit(db, me, 'apply.checkin.remind', { type: 'apply_call', id: c.id }, `Check-in reminder to ${queued} ${queued === 1 ? 'person' : 'people'} of ${c.reference}`, { count: queued });
  return { queued, skipped: (want?.size ?? go.length) - queued };
}

/** The minute tick: queues the check-in email 48 hours before each event (when automatic sending is on), then sends what
 *  is queued, a few at a time. A row is claimed before sending, so two runs never send the same email. */
export async function runCheckins(db: DB, cfg: Config, now = new Date()) {
  let sent = 0, failed = 0;
  const evs = await db.select({ ev: applyEvents, c: applyCalls }).from(applyEvents).innerJoin(applyCalls, eq(applyCalls.id, applyEvents.callId));
  for (const { ev, c } of evs) {
    const ph = phaseOf(ev, c.timeZone, now);
    if (!ev.autoSend || (ph !== 'checkin' && ph !== 'day')) continue;
    await syncParticipants(db, c.id);
    const go = (await rows(db, c.id)).filter((p) => eligible(p) && !!p.email && !p.invitedAt && !p.mail && !p.mailFailed && p.rsvp !== 'not_coming');
    if (go.length) {
      const n = (await db.update(A).set({ mail: 'invite', mailAttempts: 0, mailTriedAt: null }).where(and(inArray(A.id, go.map((p) => p.id)), isNull(A.mail), isNull(A.invitedAt))).returning({ id: A.id })).length;
      if (n) await audit(db, null, 'apply.checkin.send', { type: 'apply_call', id: c.id }, `Check-in email to ${n} ${n === 1 ? 'person' : 'people'} of ${c.reference} (automatic, 48 hours before)`, { count: n });
    }
  }
  if (!mailSettings(cfg).ready || mailPaused()) return { sent, failed };    // sending switched off, or the server refuses everyone: they wait
  const due = and(sql`${A.mail} is not null`, lt(A.mailAttempts, TRIES), or(isNull(A.mailTriedAt), lt(A.mailTriedAt, new Date(now.getTime() - RETRY))));
  const queue = await db.select().from(A).where(due).orderBy(asc(A.createdAt)).limit(PER_TICK);
  const cache = new Map<string, { c: Call; ev: Ev | null; people: Map<string, Full> }>();
  for (const a of queue) {
    if (!cache.has(a.callId)) cache.set(a.callId, { c: await loadCall(db, a.callId), ev: await loadEvent(db, a.callId), people: new Map((await rows(db, a.callId)).map((p) => [p.id, p])) });
    const { c, ev, people } = cache.get(a.callId)!;
    const full = people.get(a.id);
    // the event is over or gone, the person is no longer expected, or a reminder no longer makes sense: nothing is sent
    const ph = ev ? phaseOf(ev, c.timeZone, now) : 'after';
    const stale = !ev || ph === 'after' || !full || !eligible(full) || (a.mail === 'reminder' && (a.rsvp !== 'pending' || ph === 'day')) || (a.mail === 'invite' && a.rsvp === 'not_coming');
    if (stale) { await db.update(A).set({ mail: null }).where(eq(A.id, a.id)); continue; }
    const claim = await db.update(A).set({ mailTriedAt: now, mailAttempts: a.mailAttempts + 1 }).where(and(eq(A.id, a.id), eq(A.mailAttempts, a.mailAttempts), due)).returning({ id: A.id });
    if (!claim.length) continue;
    const kind = a.mail === 'reminder' ? 'reminder' : 'invite', l = lng(a.lang);
    try {
      const { subject, ...msg } = await email(db, cfg, c, ev, kind, l, a.token, safeName(a.name, l));
      await deliver(cfg, { to: a.email, subject, ...msg });
    } catch (e) {
      if (e instanceof MailServerDown) { await db.update(A).set({ mailTriedAt: a.mailTriedAt, mailAttempts: a.mailAttempts }).where(eq(A.id, a.id)); break; }   // not this person's fault: not counted as a try
      if (a.mailAttempts + 1 >= TRIES) await db.update(A).set({ mail: null, mailFailed: true }).where(eq(A.id, a.id));
      console.error(`[apply] check-in email for ${c.reference} not sent: ${(e as Error).message.replace(/\S+@\S+/g, '(address)')}`);
      failed++; continue;
    }
    await db.update(A).set({ mail: null, mailFailed: false, ...(kind === 'invite' ? { invitedAt: now } : { remindedAt: now }) }).where(eq(A.id, a.id));
    sent++;
  }
  return { sent, failed };
}

// ---------------------------------------------------------------- Guests (staff side)
const guestSchema = z.object({
  name: z.string().trim().min(2, 'Write the guest’s full name.').max(120),
  email: z.string().trim().toLowerCase().max(200).refine((v) => EMAIL.test(v), 'Check the email address.'),
  phone: z.string().trim().max(40).default(''),
  organization: z.string().trim().max(160).default(''),
  lang: z.enum(['en', 'fr', 'ar']).default('en'),
}).strict();

export async function addGuest(db: DB, me: Me, callId: string, raw: unknown) {
  const c = await loadCall(db, callId); await needEvent(db, c.id);
  const b = guestSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the guest’s details.');
  const [r] = await db.insert(A).values({ callId: c.id, kind: 'guest', ...b.data, approval: 'approved', rsvp: 'coming', rsvpAt: new Date(), token: token(), addedBy: me.id }).onConflictDoNothing().returning({ id: A.id });
  if (!r) throw new AppError(409, 'This email is already on the list.');
  await audit(db, me, 'apply.checkin.guest', { type: 'apply_call', id: c.id }, `Added a guest to the event of ${c.reference}`);
  return { id: r.id };
}

export async function decideGuests(db: DB, me: Me, callId: string, raw: unknown) {
  const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(5000), approval: z.enum(['approved', 'declined']) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose the guests.');
  const c = await loadCall(db, callId);
  const n = (await db.update(A).set({ approval: b.data.approval, ...(b.data.approval === 'declined' ? { mail: null } : {}) })
    .where(and(eq(A.callId, c.id), eq(A.kind, 'guest'), inArray(A.id, b.data.ids))).returning({ id: A.id })).length;
  if (n) await audit(db, me, 'apply.checkin.guests', { type: 'apply_call', id: c.id }, `${b.data.approval === 'approved' ? 'Approved' : 'Declined'} ${n} guest${n === 1 ? '' : 's'} of ${c.reference}`, { count: n });
  return { changed: n };
}

export async function removeGuest(db: DB, me: Me, callId: string, id: string) {
  const c = await loadCall(db, callId);
  if (!uuid.safeParse(id).success) throw new AppError(404, 'Guest not found.');
  const [r] = await db.delete(A).where(and(eq(A.id, id), eq(A.callId, c.id), eq(A.kind, 'guest'))).returning({ id: A.id });
  if (!r) throw new AppError(404, 'Guest not found.');
  await audit(db, me, 'apply.checkin.guest_remove', { type: 'apply_call', id: c.id }, `Removed a guest from the event of ${c.reference}`);
  return { ok: true };
}

// ---------------------------------------------------------------- Check-in at the door (staff)
type Seen = { id: string; name: string; kind: 'participant' | 'guest'; organization: string; rsvp: string; checkedInAt: Date | null };
export type ScanResult = { result: 'ok' | 'already' | 'not_approved' | 'not_selected' | 'other_event' | 'unknown'; person?: Seen; event?: string };
/** The token from a scanned QR code: the whole link or the token itself. */
export const tokenFrom = (code: string) => { const m = /\/checkin\/v1\/p\/([A-Za-z0-9_-]+)/.exec(code) ?? /^([A-Za-z0-9_-]+)$/.exec(code.trim()); return m && TOKEN.test(m[1]) ? m[1] : null; };

export async function scan(db: DB, me: Me, callId: string, raw: unknown, now = new Date()): Promise<ScanResult> {
  const b = z.object({ code: z.string().max(500) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Scan a code.');
  const c = await loadCall(db, callId);
  const t = tokenFrom(b.data.code);
  if (!t) return { result: 'unknown' };
  const [hit] = await db.select({ id: A.id, callId: A.callId }).from(A).where(eq(A.token, t));
  if (!hit) return { result: 'unknown' };
  if (hit.callId !== c.id) { const [o] = await db.select({ ref: applyCalls.reference, title: applyCalls.title }).from(applyCalls).where(eq(applyCalls.id, hit.callId)); return { result: 'other_event', event: o ? `${o.ref} · ${o.title}` : undefined }; }
  const p = (await rows(db, c.id)).find((x) => x.id === hit.id)!;
  const view = (x: Full, at = x.checkedInAt): Seen => ({ id: x.id, name: x.name, kind: x.kind as Seen['kind'], organization: x.organization, rsvp: x.rsvp, checkedInAt: at });
  if (p.kind === 'guest' && p.approval !== 'approved') return { result: 'not_approved', person: view(p) };
  if (p.kind === 'participant' && !p.stillSelected) return { result: 'not_selected', person: view(p) };
  if (p.checkedInAt) return { result: 'already', person: view(p) };
  const [u] = await db.update(A).set({ checkedInAt: now, checkedInBy: me.id, checkInVia: 'scan' }).where(and(eq(A.id, p.id), isNull(A.checkedInAt))).returning({ at: A.checkedInAt });
  if (!u) return { result: 'already', person: view(p, now) };
  await audit(db, me, 'apply.checkin.arrive', { type: 'apply_call', id: c.id }, `Checked in one ${p.kind} at the event of ${c.reference} (QR code)`);
  return { result: 'ok', person: view(p, now) };
}

/** Ticking someone in the list (or undoing it). Staff can check in anyone on the list, also someone flagged. */
export async function setArrived(db: DB, me: Me, callId: string, id: string, raw: unknown, now = new Date()) {
  const b = z.object({ arrived: z.boolean() }).strict().safeParse(raw);
  if (!b.success || !uuid.safeParse(id).success) throw new AppError(422, 'Say whether the person arrived.');
  const c = await loadCall(db, callId);
  const [u] = await db.update(A).set(b.data.arrived ? { checkedInAt: now, checkedInBy: me.id, checkInVia: 'list' } : { checkedInAt: null, checkedInBy: null, checkInVia: null })
    .where(and(eq(A.id, id), eq(A.callId, c.id), b.data.arrived ? isNull(A.checkedInAt) : sql`true`)).returning({ id: A.id, kind: A.kind });
  if (!u) {
    const [exists] = await db.select({ id: A.id }).from(A).where(and(eq(A.id, id), eq(A.callId, c.id)));
    if (exists && b.data.arrived) return { ok: true, already: true };
    throw new AppError(404, 'Person not found.');
  }
  await audit(db, me, b.data.arrived ? 'apply.checkin.arrive' : 'apply.checkin.undo', { type: 'apply_call', id: c.id }, b.data.arrived ? `Checked in one ${u.kind} at the event of ${c.reference} (list)` : `Undid a check-in at the event of ${c.reference}`);
  return { ok: true };
}

// ---------------------------------------------------------------- Download
const STATUS_TEXT: Record<Status, string> = { pending_approval: 'Waiting for approval', declined: 'Declined', not_selected: 'No longer selected', no_email: 'No email (check in at the desk)', not_sent: 'Email not sent yet', queued: 'Email being sent',
  failed: 'Email failed', no_reply: 'No reply', coming: 'Coming', not_coming: 'Can’t come' };
/** "Lead · team of 3" / "Team member of Amina" / "": how a person belongs to a team (lists and downloads). */
export const teamText = (p: { kind: string; teamMember: boolean; lead: string | null; teamSize: number }) =>
  p.kind !== 'participant' || p.teamSize < 2 ? '' : p.teamMember ? `Team member of ${p.lead ?? 'the lead'}` : `Lead · team of ${p.teamSize}`;
/** Teams kept together: each application's lead first, then its members; guests after. */
const grouped = <T extends { kind: string; reference: string | null; teamMember: boolean; name: string }>(xs: T[]) =>
  [...xs].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'participant' ? -1 : 1) || (a.reference ?? '').localeCompare(b.reference ?? '') || Number(a.teamMember) - Number(b.teamMember) || a.name.localeCompare(b.name));
const VIA: Record<string, string> = { scan: 'QR code scanned', list: 'Ticked in the list', self: 'Self check-in at the venue' };

/** The attendance list as a spreadsheet: everyone, or only those who came. Recorded like any export of personal data. */
export async function exportList(db: DB, me: Me, callId: string, which: string) {
  const c = await loadCall(db, callId); const ev = await needEvent(db, c.id);
  await syncParticipants(db, c.id);
  const only = which === 'arrived';
  const people = grouped((await rows(db, c.id)).map(person).filter((p) => (only ? !!p.checkedInAt : true)));
  const time = (d: Date | null) => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: c.timeZone, dateStyle: 'short', timeStyle: 'short' }).format(d) : '');
  const cols = [['Type', 12], ['Name', 28], ['Email', 30], ['Phone', 16], ['Organisation', 24], ['Reference', 14], ['Team', 26], ['Reply', 20], ['Expected arrival', 12], ['Arrived at', 16], ['How', 22], ['Checked in by', 20]] as const;
  const out: Cell[][] = people.map((p) => [p.kind === 'participant' ? (p.teamMember ? 'Team member' : 'Participant') : 'Guest', p.name, p.email, p.phone, p.organization, p.reference ?? '', teamText(p), STATUS_TEXT[p.status], p.arrival,
    time(p.checkedInAt), p.checkInVia ? VIA[p.checkInVia] ?? p.checkInVia : '', p.checkedInBy ?? '']);
  const bytes = workbook([{ name: only ? 'Arrived' : 'Attendance', title: `${c.reference} · ${c.title}`, note: `${ev.venue}, ${ev.date} ${ev.time} · ${only ? `${people.length} arrived` : `${people.length} people`} · exported ${time(new Date())}`,
    columns: cols.map(([header, width]) => ({ header, width })), rows: out.map((r) => r.map((v) => ({ v: v as string, s: XS.text }))) }], { title: `${c.reference} attendance`, author: 'AFCD Studio' });
  await audit(db, me, 'apply.checkin.export', { type: 'apply_call', id: c.id }, `Downloaded the ${only ? 'arrivals' : 'attendance list'} of ${c.reference} (${people.length} ${people.length === 1 ? 'person' : 'people'})`, { count: people.length });
  return { bytes, name: `${c.reference}-${only ? 'arrived' : 'attendance'}.xlsx` };
}

// ---------------------------------------------------------------- Public side (personal page, guests, venue)
export async function byToken(db: DB, t: string) {
  if (!TOKEN.test(t)) return null;
  const [r] = await db.select({ a: A, c: applyCalls, ev: applyEvents, subStatus: applySubmissions.status, subDeleted: applySubmissions.deletedAt })
    .from(A).innerJoin(applyCalls, eq(applyCalls.id, A.callId)).innerJoin(applyEvents, eq(applyEvents.callId, A.callId)).leftJoin(applySubmissions, eq(applySubmissions.id, A.submissionId))
    .where(eq(A.token, t));
  if (!r) return null;
  const ok = r.a.kind === 'participant' ? r.subStatus === 'selected' && !r.subDeleted : r.a.approval === 'approved';
  return { a: r.a, c: r.c, ev: r.ev, ok };
}

/** A QR code as SVG (pages) or PNG (emails: they do not show SVG). */
export function qrSvg(text: string, cell = 6) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  return q.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
}
/** The QR code that opens a person's page, only for someone expected at the event. */
export async function qrPng(db: DB, cfg: Config, t: string) {
  const r = await byToken(db, t);
  if (!r?.ok) return null;
  return sharp(Buffer.from(qrSvg(personalUrl(cfg, t), 10))).resize(360, 360, { kernel: 'nearest' }).flatten({ background: '#ffffff' }).png().toBuffer();
}

/** "I'm coming" / "I can't come", until the event starts. */
export async function reply(db: DB, t: string, raw: { answer?: string; arrival?: string }, now = new Date()) {
  const r = await byToken(db, t);
  if (!r?.ok) return { error: 'gone' as const };
  const start = startOf(r.ev, r.c.timeZone);
  if (!start || start <= now) return { error: 'closed' as const };
  if (raw.answer !== 'coming' && raw.answer !== 'not_coming') return { error: 'choose' as const };
  const arrival = raw.answer === 'coming' && raw.arrival && hhmm.test(raw.arrival) ? raw.arrival : '';
  await db.update(A).set({ rsvp: raw.answer, rsvpAt: now, arrival, ...(raw.answer === 'not_coming' ? { mail: null } : {}) }).where(eq(A.id, r.a.id));
  await audit(db, null, 'apply.checkin.reply', { type: 'apply_call', id: r.c.id }, `A ${r.a.kind} of ${r.c.reference} replied: ${raw.answer === 'coming' ? 'coming' : 'can’t come'}`);
  return { ok: true as const };
}

export async function byKey(db: DB, which: 'guest' | 'venue', k: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(k)) return null;
  const [r] = await db.select({ ev: applyEvents, c: applyCalls }).from(applyEvents).innerJoin(applyCalls, eq(applyCalls.id, applyEvents.callId))
    .where(which === 'guest' ? eq(applyEvents.guestKey, k) : eq(applyEvents.venueKey, k));
  return r ?? null;
}

/** Whether guests can register now, and if not, why (shown on the page). */
export async function guestState(db: DB, ev: Ev, c: Call, now = new Date()) {
  if (!ev.guestsOpen) return 'closed' as const;
  const start = startOf(ev, c.timeZone);
  if (!start || start <= now) return 'closed' as const;
  if (ev.guestsLimit) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(A).where(and(eq(A.callId, c.id), eq(A.kind, 'guest'), inArray(A.approval, ['pending', 'approved'])));
    if (n >= ev.guestsLimit) return 'full' as const;
  }
  return 'open' as const;
}

export async function registerGuest(db: DB, k: string, raw: Record<string, string>, now = new Date()) {
  const r = await byKey(db, 'guest', k);
  if (!r) return { error: 'gone' as const };
  const st = await guestState(db, r.ev, r.c, now);
  if (st !== 'open') return { error: st };
  if ((raw.website ?? '').trim()) return { ok: true as const, pending: true };        // a robot filled the hidden field
  const b = guestSchema.safeParse({ name: raw.name ?? '', email: raw.email ?? '', phone: raw.phone ?? '', organization: raw.organization ?? '', lang: lng(raw.lang) });
  if (!b.success) return { error: 'invalid' as const, field: String(b.error.issues[0]?.path[0] ?? '') };
  const approval = r.ev.guestsApprove ? 'pending' : 'approved';
  const [row] = await db.insert(A).values({ callId: r.c.id, kind: 'guest', ...b.data, approval, rsvp: 'coming', rsvpAt: now, token: token() }).onConflictDoNothing().returning({ id: A.id });
  if (!row) return { error: 'exists' as const };
  await audit(db, null, 'apply.checkin.guest_register', { type: 'apply_call', id: r.c.id }, `A guest registered for the event of ${r.c.reference}${approval === 'pending' ? ' (waiting for approval)' : ''}`);
  return { ok: true as const, pending: approval === 'pending' };
}

/** Self check-in at the venue: the event day only, with the email the person was invited with. */
export async function selfCheckIn(db: DB, k: string, raw: Record<string, string>, now = new Date()) {
  const r = await byKey(db, 'venue', k);
  if (!r) return { error: 'gone' as const };
  if (!r.ev.selfCheckIn) return { error: 'off' as const };
  if (!isEventDay(r.ev, r.c.timeZone, now)) return { error: 'not_today' as const };
  const email = (raw.email ?? '').trim().toLowerCase();
  if (!EMAIL.test(email)) return { error: 'invalid' as const };
  const p = (await rows(db, r.c.id)).find((x) => x.email === email);
  if (!p || !eligible(p)) return { error: 'not_found' as const };
  const first = safeName(p.name, lng(p.lang)).split(/\s+/)[0] ?? '';
  if (p.checkedInAt) return { ok: true as const, already: true, first };
  await db.update(A).set({ checkedInAt: now, checkInVia: 'self' }).where(and(eq(A.id, p.id), isNull(A.checkedInAt)));
  await audit(db, null, 'apply.checkin.arrive', { type: 'apply_call', id: r.c.id }, `One ${p.kind} checked in at the event of ${r.c.reference} (self check-in)`);
  return { ok: true as const, already: false, first };
}
