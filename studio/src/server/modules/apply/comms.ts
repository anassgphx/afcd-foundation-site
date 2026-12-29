// AFCD Apply → communication centre of a call: who is in each group and what they were told, sending to a group (now,
// after ten minutes in which it can still be stopped, or at a chosen time), what was sent and how it went, and the
// answers people gave with the Yes / No buttons. Sending itself is messages.ts: same queue, same checks.
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyAttendees, applyCalls, applyDecisions, applyMailRules, applyMessageBatches, applyMessages, applySubmissionEvents, applySubmissions, applyThreads, users } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { mailSettings } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { plain } from '../settings/email-markup.ts';
import { syncParticipants } from './checkin.ts';
import * as M from './messages.ts';
import { utcToLocal, zonedToUtc } from './time.ts';
import { answerButtons, answerClosed, audienceOf, AUDIENCE_LABEL, AUDIENCES, DECIDED, fits, isAudience, isQuestion, langOf, QUESTION, type Audience, type Lang, type Question } from './comms-shared.ts';

type Me = NonNullable<Actor>;
type Call = typeof applyCalls.$inferSelect;
export const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;
const uuid = z.string().uuid();
export const WHO = /^[0-9a-f-]{36}:[a-z0-9]{0,12}$/i;
/** Every email to a group waits this long first, so a mistake can be stopped before anyone gets it. */
export const HOLD_MIN = 10;

export async function loadCall(db: DB, id: string): Promise<Call> {
  const [c] = uuid.safeParse(id).success ? await db.select().from(applyCalls).where(eq(applyCalls.id, id)) : [];
  if (!c) throw new AppError(404, 'Call not found.');
  return c;
}

// ---------------------------------------------------------------- people
export type Asked = { id: string; at: string; answerBy: string | null; answer: string | null; answeredAt: string | null; via: string | null; reminders: number; status: string };
export type Person = { who: string; submissionId: string; memberKey: string; name: string; email: string; canEmail: boolean; lang: Lang; status: string; audience: Audience; reference: string; lead: string | null; submittedAt: string;
  told: string | null; telling: boolean; last: { subject: string; at: string; status: string } | null; emails: number; returned: boolean; coming: 'yes' | 'no' | null; asked: Asked | null; offer: Asked | null };

/** Everyone in a call who can be written to, one entry per person (team members too), with what they were told and answered.
 *  People who withdrew are left out of every group; only their conversation can still be read and answered (`withdrawn`). */
export async function loadPeople(db: DB, callId: string, o: { withdrawn?: boolean } = {}): Promise<Person[]> {
  const [subs, msgs, decided, rsvps] = await Promise.all([
    db.select({ id: applySubmissions.id, name: applySubmissions.applicantName, email: applySubmissions.applicantEmail, lang: applySubmissions.lang, status: applySubmissions.status, reference: applySubmissions.reference, team: applySubmissions.team, at: applySubmissions.submittedAt })
      .from(applySubmissions).where(and(eq(applySubmissions.callId, callId), isNull(applySubmissions.deletedAt), o.withdrawn ? undefined : ne(applySubmissions.status, 'withdrawn'))).orderBy(asc(applySubmissions.submittedAt), asc(applySubmissions.id)),
    db.select({ id: applyMessages.id, sub: applyMessages.submissionId, member: applyMessages.memberKey, decision: applyMessages.decisionId, status: applyMessages.status, subject: applyMessages.subject, sentAt: applyMessages.sentAt, at: applyMessages.createdAt,
      question: applyMessages.question, rootId: applyMessages.rootId, answerBy: applyMessages.answerBy, answer: applyMessages.answer, answeredAt: applyMessages.answeredAt, via: applyMessages.answerVia, bouncedAt: applyMessages.bouncedAt, to: applyMessages.toEmail })
      // a question answered (by phone) before its email left was cancelled, but its answer counts
      .from(applyMessages).where(and(eq(applyMessages.callId, callId), or(ne(applyMessages.status, 'cancelled'), isNotNull(applyMessages.answer)))).orderBy(desc(applyMessages.createdAt)),
    db.select({ sub: applyDecisions.submissionId, outcome: applyDecisions.outcome, at: applyDecisions.notifiedAt, id: applyDecisions.id }).from(applyDecisions).where(and(eq(applyDecisions.callId, callId), eq(applyDecisions.status, 'approved'))),
    db.select({ sub: applyAttendees.submissionId, member: applyAttendees.memberKey, rsvp: applyAttendees.rsvp }).from(applyAttendees).where(and(eq(applyAttendees.callId, callId), eq(applyAttendees.kind, 'participant'))),
  ]);
  const by = new Map<string, typeof msgs>();
  for (const m of msgs) { const k = `${m.sub}:${m.member}`; const l = by.get(k); if (l) l.push(m); else by.set(k, [m]); }
  const rsvp = new Map(rsvps.map((r) => [`${r.sub}:${r.member}`, r.rsvp]));
  const dec = new Map(decided.map((d) => [`${d.sub}:${d.outcome}`, d]));
  const tellingAny = new Set(msgs.filter((m) => m.decision && m.status !== 'cancelled').map((m) => m.decision));
  return subs.flatMap((s) => {
    const d = dec.get(`${s.id}:${s.status}`);
    return [{ key: '', name: s.name, email: s.email, lead: null as string | null }, ...(s.team ?? []).map((m) => ({ key: m.key, name: m.name, email: m.email, lead: s.name }))].map((p): Person => {
      const who = `${s.id}:${p.key}`, mine = by.get(who) ?? [];
      const asked = (q: Question): Asked | null => {
        const root = mine.find((m) => m.question === q && !m.rootId);
        return root ? { id: root.id, at: (root.sentAt ?? root.at).toISOString(), answerBy: root.answerBy?.toISOString() ?? null, answer: root.answer, answeredAt: root.answeredAt?.toISOString() ?? null, via: root.via, reminders: mine.filter((m) => m.rootId === root.id && m.status !== 'cancelled').length, status: root.status } : null;
      };
      // sent once is told, also when it is being sent again
      const tells = d ? mine.filter((m) => m.decision === d.id && m.status !== 'cancelled') : [], tell = tells.find((m) => m.status === 'sent') ?? tells[0];
      // decisions told before emails were kept per person: the decision itself says when
      const told = tell?.status === 'sent' ? tell.sentAt : d?.at && !tellingAny.has(d.id) ? d.at : null;
      const c = asked('coming'), r = rsvp.get(who), last = mine.find((m) => m.status !== 'cancelled');
      return { who, submissionId: s.id, memberKey: p.key, name: p.name || p.email || 'No name', email: p.email, canEmail: EMAIL.test(p.email), lang: langOf(s.lang), status: s.status, audience: audienceOf(s.status)!, reference: s.reference, lead: p.lead, submittedAt: s.at.toISOString(),
        told: told?.toISOString() ?? null, telling: !told && !!tell && tell.status !== 'failed', last: last ? { subject: last.subject, at: (last.sentAt ?? last.at).toISOString(), status: last.status } : null, emails: mine.filter((m) => m.status === 'sent').length,
        returned: mine.some((m) => m.bouncedAt && m.to === p.email), coming: r === 'coming' ? 'yes' : r === 'not_coming' ? 'no' : (c?.answer as 'yes' | 'no' | null) ?? null, asked: c, offer: asked('place') };
    });
  });
}
const DAY = 864e5;
export const isOpen = (a: Asked | null, now: Date) => !!a && !a.answer && a.status !== 'failed' && !(a.answerBy && new Date(a.answerBy) <= now);

// ---------------------------------------------------------------- Control
export async function control(db: DB, cfg: Config, me: Me, callId: string, now = new Date()) {
  const c = await loadCall(db, callId), people = await loadPeople(db, c.id);
  const groups = AUDIENCES.map((k) => {
    const g = people.filter((p) => k === 'all' || p.audience === k), decided = DECIDED.includes(k);
    return { key: k, label: AUDIENCE_LABEL[k], people: g.length, noEmail: g.filter((p) => !p.canEmail).length, returned: g.filter((p) => p.returned).length,
      ...(decided ? { told: g.filter((p) => p.told).length, telling: g.filter((p) => p.telling).length, toTell: g.filter((p) => p.canEmail && !p.told && !p.telling).length } : {}) };
  });
  const sel = people.filter((p) => p.audience === 'selected'), offers = people.filter((p) => p.offer);
  const coming = { yes: sel.filter((p) => p.coming === 'yes').length, no: sel.filter((p) => p.coming === 'no').length, waiting: sel.filter((p) => !p.coming && isOpen(p.asked, now)).length,
    notAsked: sel.filter((p) => !p.coming && !p.asked).length, closed: sel.filter((p) => !p.coming && p.asked && !isOpen(p.asked, now)).length };
  const offered = { open: offers.filter((p) => p.audience === 'waitlisted' && isOpen(p.offer, now)).length, yes: offers.filter((p) => p.offer!.answer === 'yes').length, no: offers.filter((p) => p.offer!.answer === 'no').length,
    accepted: offers.filter((p) => p.offer!.answer === 'yes' && p.audience === 'waitlisted').map((p) => ({ who: p.who, name: p.name, reference: p.reference, at: p.offer!.answeredAt })) };
  const threads = await db.select({ state: applyThreads.state, since: applyThreads.waitingSince, owner: applyThreads.ownerId, snooze: applyThreads.snoozeUntil, sub: applyThreads.submissionId }).from(applyThreads)
    .innerJoin(applySubmissions, eq(applySubmissions.id, applyThreads.submissionId)).where(and(eq(applyThreads.callId, c.id), eq(applyThreads.state, 'open'), isNull(applySubmissions.deletedAt)));
  const due = threads.filter((t) => !t.snooze || t.snooze <= now);
  const q = await db.select({ status: applyMessages.status, later: sql<boolean>`${applyMessages.nextAttemptAt} > ${new Date(now.getTime() + HOLD_MIN * 60_000 + 5000).toISOString()}::timestamptz`, n: sql<number>`count(*)::int` }).from(applyMessages)
    .where(and(eq(applyMessages.callId, c.id), inArray(applyMessages.status, ['queued', 'sending', 'failed']))).groupBy(applyMessages.status, sql`2`);
  const sum = (f: (r: (typeof q)[number]) => boolean) => q.filter(f).reduce((n, r) => n + r.n, 0);
  return {
    call: { id: c.id, title: c.title, reference: c.reference, timeZone: c.timeZone, contactEmail: c.contactEmail }, groups, coming, offers: offered, freePlaces: Math.max(0, coming.no - offered.open - offered.yes),
    replies: { open: due.length, mine: due.filter((t) => t.owner === me.id).length, late: due.filter((t) => t.since && now.getTime() - t.since.getTime() > DAY).length },
    sending: { queued: sum((r) => r.status !== 'failed' && !r.later), planned: sum((r) => r.status !== 'failed' && r.later), failed: sum((r) => r.status === 'failed'), returned: people.filter((p) => p.returned).length },
    mailReady: mailSettings(cfg).ready, holdMinutes: HOLD_MIN,
  };
}
export const people = async (db: DB, callId: string) => ({ people: await loadPeople(db, (await loadCall(db, callId)).id) });

// ---------------------------------------------------------------- writing to a group
const local = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const sendSchema = z.object({ audience: z.enum(AUDIENCES), people: z.array(z.string().regex(WHO)).min(1, 'Choose who gets this email.').max(5000), key: z.enum(M.KEYS).nullable().default(null), variants: z.unknown(),
  question: z.enum(['coming', 'place']).nullable().default(null), answerBy: local.nullable().default(null), sendAt: local.nullable().default(null), confirm: z.number().int() }).strict();

function moment(v: string | null, tz: string, now: Date, what: string, maxDays: number) {
  if (!v) return null;
  const d = zonedToUtc(v, tz);
  if (!d) throw new AppError(422, `${what}: this time does not exist in the call’s time zone.`);
  if (d.getTime() <= now.getTime()) throw new AppError(422, `${what} must be in the future.`);
  if (d.getTime() > now.getTime() + maxDays * DAY) throw new AppError(422, `${what} can be at most ${maxDays} days from now.`);
  return d;
}

export async function send(db: DB, cfg: Config, me: Me, callId: string, raw: unknown, now = new Date()) {
  const b = sendSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the email.');
  if (!mailSettings(cfg).ready) throw new AppError(409, 'Email sending isn’t set up. An administrator can set it up in Inbox → Settings.');
  const c = await loadCall(db, callId), d = b.data, list = [...new Set(d.people)];
  const all = new Map((await loadPeople(db, c.id)).map((p) => [p.who, p]));
  const chosen = list.map((w) => all.get(w));
  if (chosen.some((p) => !p)) throw new AppError(409, 'Some of these people are no longer in this call. Reload and choose again.');
  const ps = chosen as Person[], out = ps.filter((p) => !fits(d.audience, p.status));
  if (out.length) throw new AppError(409, `No longer in “${AUDIENCE_LABEL[d.audience]}”: ${out.slice(0, 5).map((p) => p.name).join(', ')}${out.length > 5 ? '…' : ''}. Reload and choose again.`);
  if (d.question && ps.some((p) => p.status !== QUESTION[d.question!].status)) throw new AppError(422, d.question === 'coming' ? 'Only selected people can be asked if they are coming.' : 'A free place can only be offered to people on the waiting list.');
  // writing to a decided group before its decision email would give the result away by accident
  const early = d.key && d.key in M.DECISION_OF ? [] : ps.filter((p) => DECIDED.includes(p.audience) && !p.told);
  if (early.length && (d.audience !== 'all' || d.question)) throw new AppError(409, `${early.length === 1 ? `${early[0].name} has` : `${early.length} people have`} not been told the result yet. Send the decision email first, or leave them out.`);
  const answerBy = moment(d.answerBy, c.timeZone, now, 'The last day to answer', 120), at = moment(d.sendAt, c.timeZone, now, 'The sending time', 90) ?? new Date(now.getTime() + HOLD_MIN * 60_000);
  if (answerBy && !d.question) throw new AppError(422, 'A last day to answer needs answer buttons.');
  if (answerBy && answerBy.getTime() < at.getTime() + 3600_000) throw new AppError(422, 'Give people at least an hour to answer after the email leaves.');
  const r = await M.composeSend(db, me, { key: d.key, submissionIds: [...new Set(ps.map((p) => p.submissionId))], people: list, variants: d.variants, confirm: d.confirm },
    { callId: c.id, audience: d.audience, question: d.question, answerBy, nextAttemptAt: at });
  return { ...r, batch: r.batches[0] ?? null, leavesAt: at.toISOString() };
}

/** The email as this person will get it, buttons included (they open nothing here). */
export async function preview(db: DB, cfg: Config, callId: string, raw: unknown) {
  const b = z.object({ who: z.string().regex(WHO), subject: z.string().max(200), body: z.string().max(20_000), lang: z.enum(['en', 'fr', 'ar']).optional(), question: z.enum(['coming', 'place']).nullable().optional(), answerBy: local.nullable().optional() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose someone to preview the email for.');
  const c = await loadCall(db, callId), [id, key] = b.data.who.split(':');
  const [s] = await db.select().from(applySubmissions).where(and(eq(applySubmissions.id, id), eq(applySubmissions.callId, c.id)));
  if (!s) throw new AppError(404, 'Person not found.');
  const [who] = M.personsOf(s, new Set([key])), lang = b.data.lang ?? langOf(s.lang), vars = M.varsOf({ ...s, applicantName: who.name, lang }, c);
  return { to: who.email, name: who.name, lang, unknown: [...new Set([...M.unknownVariables(b.data.subject), ...M.unknownVariables(b.data.body)])],
    ...(await draw(db, cfg, c, { subject: M.render(b.data.subject, vars, true), body: M.renderBody(b.data.body, vars), lang, question: b.data.question ?? null, answerBy: b.data.answerBy ? zonedToUtc(b.data.answerBy, c.timeZone) : null })) };
}
async function draw(db: DB, cfg: Config, c: Call, m: { subject: string; body: string; lang: Lang; question: string | null; answerBy: Date | null }) {
  const q = isQuestion(m.question) ? answerButtons(`${cfg.origin}/checkin/v1/a/their-own-link`, m, m.question, m.lang, c.timeZone) : '';
  const body = [m.body.trimEnd(), q].filter(Boolean).join('\n\n');
  return { subject: m.subject, ...(await compose(db, { subject: m.subject, body, lang: m.lang, rich: { image: await M.pictures(db, cfg, body, true), form: () => `${cfg.origin}/checkin/v1/f/their-own-link` } })) };
}

// ---------------------------------------------------------------- Sent
const state = (r: { total: number; sent: number; waiting: number; cancelled: number; failed: number }, leaves: Date | null, now: Date) =>
  (r.waiting && !r.sent && leaves && leaves > now ? 'planned' : r.waiting ? 'sending' : r.cancelled === r.total && r.total ? 'stopped' : 'done') as 'planned' | 'sending' | 'stopped' | 'done';

export async function sentList(db: DB, callId: string, now = new Date()) {
  const c = await loadCall(db, callId), n = (w: ReturnType<typeof sql>) => sql<number>`count(*) filter (where ${w})::int`;
  const counts = { total: sql<number>`count(*)::int`, sent: n(sql`${applyMessages.status} = 'sent'`), waiting: n(sql`${applyMessages.status} in ('queued','sending')`), failed: n(sql`${applyMessages.status} = 'failed'`), cancelled: n(sql`${applyMessages.status} = 'cancelled'`),
    returned: n(sql`${applyMessages.bouncedAt} is not null`), yes: n(sql`${applyMessages.answer} = 'yes'`), no: n(sql`${applyMessages.answer} = 'no'`), next: sql<string | null>`min(${applyMessages.nextAttemptAt}) filter (where ${applyMessages.status} = 'queued')`, last: sql<string | null>`max(${applyMessages.sentAt})` };
  const batches = await db.select({ id: applyMessageBatches.id, kind: applyMessageBatches.kind, subject: applyMessageBatches.subject, audience: applyMessageBatches.audience, question: applyMessageBatches.question, sendAt: applyMessageBatches.sendAt, at: applyMessageBatches.createdAt, by: users.name, ...counts })
    .from(applyMessageBatches).innerJoin(applyMessages, eq(applyMessages.batchId, applyMessageBatches.id)).leftJoin(users, eq(users.id, applyMessageBatches.queuedBy)).where(eq(applyMessageBatches.callId, c.id))
    .groupBy(applyMessageBatches.id, users.name).orderBy(desc(applyMessageBatches.createdAt)).limit(200);
  const auto = await db.select({ kind: applyMessages.kind, rule: applyMessages.ruleId, name: applyMailRules.name, stage: sql<string>`case when ${applyMessages.kind} = 'stage' then split_part(${applyMessages.dedupeKey}, ':', 2) else '' end`, ...counts })
    .from(applyMessages).leftJoin(applyMailRules, eq(applyMailRules.id, applyMessages.ruleId)).where(and(eq(applyMessages.callId, c.id), isNull(applyMessages.batchId), inArray(applyMessages.kind, ['receipt', 'stage', 'rule'])))
    .groupBy(applyMessages.kind, applyMessages.ruleId, applyMailRules.name, sql`4`);
  const iso = (v: string | null) => (v ? new Date(v).toISOString() : null);
  return {
    // the subject as people read it: the programme's name filled in, their own details as "…"
    batches: batches.map((r) => ({ ...r, subject: r.subject.replace(/\{\{\s*call_title\s*\}\}/g, () => c.title).replace(/\{\{\s*\w+\s*\}\}/g, '…'), next: iso(r.next), last: iso(r.last), state: state(r, r.next ? new Date(r.next) : null, now) })),
    automatic: auto.map((r) => ({ ...r, id: r.kind === 'rule' ? `rule:${r.rule ?? ''}` : r.kind === 'stage' ? `stage:${r.stage}` : 'receipt', next: iso(r.next), last: iso(r.last),
      name: r.name ?? (r.kind === 'receipt' ? M.KEY_LABEL.receipt : r.kind === 'stage' ? M.KEY_LABEL[r.stage as M.Key] ?? 'Stage email' : 'A rule that was deleted') })).sort((a, b) => (b.last ?? '').localeCompare(a.last ?? '')),
  };
}
/** Everyone one sending went to (a batch, a rule, the receipts or one stage email). */
export async function sentPeople(db: DB, callId: string, id: string) {
  const c = await loadCall(db, callId), [kind, key] = id.split(':');
  const where = uuid.safeParse(id).success ? eq(applyMessages.batchId, id) : kind === 'rule' ? and(eq(applyMessages.kind, 'rule'), uuid.safeParse(key).success ? eq(applyMessages.ruleId, key) : isNull(applyMessages.ruleId))
    : kind === 'stage' ? and(eq(applyMessages.kind, 'stage'), isNull(applyMessages.batchId), sql`split_part(${applyMessages.dedupeKey}, ':', 2) = ${key ?? ''}`) : kind === 'receipt' ? and(eq(applyMessages.kind, 'receipt'), isNull(applyMessages.batchId)) : null;
  if (!where) throw new AppError(404, 'Not found.');
  const rows = await db.select({ id: applyMessages.id, sub: applyMessages.submissionId, member: applyMessages.memberKey, to: applyMessages.toEmail, lang: applyMessages.lang, status: applyMessages.status, error: applyMessages.lastError, sentAt: applyMessages.sentAt, next: applyMessages.nextAttemptAt, bouncedAt: applyMessages.bouncedAt,
    answer: applyMessages.answer, answeredAt: applyMessages.answeredAt, name: applySubmissions.applicantName, team: applySubmissions.team, reference: applySubmissions.reference })
    .from(applyMessages).innerJoin(applySubmissions, eq(applySubmissions.id, applyMessages.submissionId)).where(and(eq(applyMessages.callId, c.id), where)).orderBy(desc(applyMessages.createdAt), asc(applySubmissions.applicantName)).limit(2000);
  return { people: rows.map(({ team, ...r }) => ({ ...r, who: `${r.sub}:${r.member}`, name: (r.member ? team?.find((m) => m.key === r.member)?.name : r.name) || r.to })) };
}
/** Stops what has not left yet: those emails are never sent. */
export async function stop(db: DB, me: Me, callId: string, batch: string) {
  const c = await loadCall(db, callId);
  const rows = uuid.safeParse(batch).success ? await db.update(applyMessages).set({ status: 'cancelled', lastError: 'Stopped by the team before it was sent.', updatedAt: new Date() })
    .where(and(eq(applyMessages.batchId, batch), eq(applyMessages.callId, c.id), eq(applyMessages.status, 'queued'))).returning({ id: applyMessages.id }) : [];
  if (!rows.length) throw new AppError(409, 'Nothing is left to stop: these emails were already sent or stopped.');
  await audit(db, me, 'apply.messages.stop', { type: 'apply_call', id: c.id }, `Stopped ${rows.length} email(s) of ${c.reference} before they were sent`, { batch });
  return { stopped: rows.length };
}
/** Sends a planned email at once instead of waiting. */
export async function sendNow(db: DB, me: Me, callId: string, batch: string) {
  const c = await loadCall(db, callId);
  const rows = uuid.safeParse(batch).success ? await db.update(applyMessages).set({ nextAttemptAt: new Date(), updatedAt: new Date() })
    .where(and(eq(applyMessages.batchId, batch), eq(applyMessages.callId, c.id), eq(applyMessages.status, 'queued'))).returning({ id: applyMessages.id }) : [];
  if (!rows.length) throw new AppError(409, 'Nothing is waiting to be sent.');
  await audit(db, me, 'apply.messages.now', { type: 'apply_call', id: c.id }, `Sent ${rows.length} planned email(s) of ${c.reference} at once`, { batch });
  return { sending: rows.length };
}

/** One email as it was (or will be) received. */
export async function message(db: DB, cfg: Config, callId: string, id: string) {
  const c = await loadCall(db, callId);
  const [m] = uuid.safeParse(id).success ? await db.select().from(applyMessages).where(and(eq(applyMessages.id, id), eq(applyMessages.callId, c.id))) : [];
  if (!m) throw new AppError(404, 'Email not found.');
  return { id: m.id, to: m.toEmail, status: m.status, error: m.lastError, sentAt: m.sentAt, next: m.nextAttemptAt, plain: plain(m.body), ...(await draw(db, cfg, c, { subject: m.subject, body: m.body, lang: langOf(m.lang), question: m.question, answerBy: m.answerBy })) };
}

// ---------------------------------------------------------------- answers
/** Keeps an answer with the email that asked (and its reminders), and with the check-in list for "Are you coming?". */
async function keep(db: DB, a: { callId: string; submissionId: string; memberKey: string; question: Question; answer: 'yes' | 'no'; root: string | null; via: 'link' | 'staff'; by: string | null }, now: Date) {
  if (a.root) await db.update(applyMessages).set({ answer: a.answer, answeredAt: now, answerVia: a.via, updatedAt: now }).where(sql`coalesce(${applyMessages.rootId}, ${applyMessages.id}) = ${a.root}`);
  if (a.question === 'coming') {
    await syncParticipants(db, a.callId);
    await db.update(applyAttendees).set({ rsvp: a.answer === 'yes' ? 'coming' : 'not_coming', rsvpAt: now, ...(a.answer === 'no' ? { mail: null } : {}) }).where(and(eq(applyAttendees.submissionId, a.submissionId), eq(applyAttendees.memberKey, a.memberKey)));
  }
  // the question and its reminders that did not leave yet are no longer needed (a decision email still is: it says more)
  if (a.root) await db.update(applyMessages).set({ status: 'cancelled', lastError: 'Not sent: the person has answered.', updatedAt: now }).where(and(sql`coalesce(${applyMessages.rootId}, ${applyMessages.id}) = ${a.root}`, eq(applyMessages.status, 'queued'), isNull(applyMessages.decisionId)));
  await db.insert(applySubmissionEvents).values({ submissionId: a.submissionId, actorId: a.by, kind: 'answer', toValue: a.answer, body: QUESTION[a.question].label, meta: { question: a.question, via: a.via, member: a.memberKey } });
}

/** The email behind a button, for the page it opens. */
export async function asked(db: DB, messageId: string, now = new Date()) {
  const [r] = await db.select({ m: applyMessages, s: { name: applySubmissions.applicantName, team: applySubmissions.team, status: applySubmissions.status, deletedAt: applySubmissions.deletedAt }, c: applyCalls })
    .from(applyMessages).innerJoin(applySubmissions, eq(applySubmissions.id, applyMessages.submissionId)).innerJoin(applyCalls, eq(applyCalls.id, applyMessages.callId)).where(eq(applyMessages.id, messageId));
  if (!r || !isQuestion(r.m.question) || r.s.deletedAt) return null;
  const q = r.m.question, root = r.m.rootId ?? r.m.id;
  const [last] = await db.select({ id: applyMessages.id }).from(applyMessages).where(and(eq(applyMessages.submissionId, r.m.submissionId), eq(applyMessages.memberKey, r.m.memberKey), eq(applyMessages.question, q), isNull(applyMessages.rootId), eq(applyMessages.status, 'sent'))).orderBy(desc(applyMessages.createdAt)).limit(1);
  // over: the time has passed, a newer email asks again, or the person is no longer in the group it was for
  const closed = answerClosed(r.m, now) || r.s.status !== QUESTION[q].status || (!!last && last.id !== root);
  return { call: r.c, question: q, root, closed, answer: r.m.answer as 'yes' | 'no' | null, answerBy: r.m.answerBy, lang: langOf(r.m.lang), submissionId: r.m.submissionId, memberKey: r.m.memberKey, name: (r.m.memberKey ? r.s.team?.find((m) => m.key === r.m.memberKey)?.name : r.s.name) ?? '' };
}
export async function answer(db: DB, messageId: string, value: unknown, now = new Date()) {
  const a = await asked(db, messageId, now);
  if (!a) return { error: 'gone' as const };
  if (a.closed) return { error: 'closed' as const };
  if (value !== 'yes' && value !== 'no') return { error: 'choose' as const };
  if (a.answer === value) return { ok: true as const };
  await db.transaction(async (tx) => {
    await keep(tx as unknown as DB, { callId: a.call.id, submissionId: a.submissionId, memberKey: a.memberKey, question: a.question, answer: value, root: a.root, via: 'link', by: null }, now);
    await audit(tx, null, 'apply.answer', { type: 'apply_submission', id: a.submissionId }, `Someone in ${a.call.reference} answered “${QUESTION[a.question].label}”: ${value}`);
  });
  return { ok: true as const };
}
/** The answer someone gave by phone or in an email, written down by staff. */
export async function markAnswer(db: DB, me: Me, callId: string, raw: unknown, now = new Date()) {
  const b = z.object({ who: z.string().regex(WHO), question: z.enum(['coming', 'place']), answer: z.enum(['yes', 'no']) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose the answer.');
  const c = await loadCall(db, callId), p = (await loadPeople(db, c.id)).find((x) => x.who === b.data.who), q = b.data.question;
  if (!p) throw new AppError(404, 'Person not found.');
  if (p.status !== QUESTION[q].status) throw new AppError(409, q === 'coming' ? 'This person is not selected.' : 'This person is no longer on the waiting list.');
  const root = (q === 'coming' ? p.asked : p.offer)?.id ?? null;
  if (q === 'place' && !root) throw new AppError(409, 'Offer the place first.');
  await db.transaction(async (tx) => {
    await keep(tx as unknown as DB, { callId: c.id, submissionId: p.submissionId, memberKey: p.memberKey, question: q, answer: b.data.answer, root, via: 'staff', by: me.id }, now);
    await audit(tx, me, 'apply.answer', { type: 'apply_submission', id: p.submissionId }, `${p.reference}: noted the answer to “${QUESTION[q].label}”: ${b.data.answer}`);
  });
  return { ok: true };
}
export const localNow = (c: { timeZone: string }, now: Date) => utcToLocal(now, c.timeZone);
export { isAudience };
