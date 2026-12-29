// AFCD Apply → communication centre: what Studio does by itself. A rule says when, who and which text; everything is off
// until someone switches it on, and switching on shows how many people it would write to at once.
//   enters      someone joins a group (for decided groups: once their decision email has gone out), after a wait
//   no_answer   someone has not pressed Yes or No, after some days, a few times at most
//   silence     someone has heard nothing from us for some days while their application is studied
//   event       some days before or after the event
//   received    someone writes to us: "we have your email" (once a day per person)
//   unanswered  an email waits too long: the team gets a note (never the applicant's words)
// The brakes, per call: pause everything, the hours automatic emails may leave, weekends, and a daily maximum. Nobody
// gets the same rule email twice, not even when a rule was stopped and started again. The emails go through the same
// queue as all others, which checks once more that the person is still in the group.
import { and, asc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyEvents, applyJourneys, applyMailRules, applyMailSettings, applyMessages, applyReplies, applySubmissionEvents, applySubmissions, applyThreads, users, type MailRuleSettings, type MessageVariant } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { deliver, mailSettings } from '../inbox/mail.ts';
import { mailboxState } from '../inbox/mailbox.ts';
import { compose } from '../settings/email-layout.ts';
import * as M from './messages.ts';
import { brakes, inHours, lastAllowed, nextAllowed, type Brakes } from './brakes.ts';
import { colleagues } from './replies.ts';
import { isOpen, loadCall, loadPeople, type Person } from './comms.ts';
import { AUDIENCES, AUDIENCE_LABEL, DECIDED, fits, statusesOf, type Audience, type Lang } from './comms-shared.ts';
import { utcToLocal, zonedToUtc } from './time.ts';

type Me = NonNullable<Actor>;
type Rule = typeof applyMailRules.$inferSelect;
type Call = typeof applyCalls.$inferSelect;
type Variants = Partial<Record<Lang, MessageVariant>>;
export const TRIGGERS = ['enters', 'no_answer', 'silence', 'event', 'received', 'unanswered'] as const;
export type Trigger = (typeof TRIGGERS)[number];
const uuid = z.string().uuid();
const HOUR = 3600_000, DAY = 24 * HOUR;
const span = (s: MailRuleSettings) => (s.amount ?? 1) * (s.unit === 'hours' ? HOUR : DAY);

// ---------------------------------------------------------------- the rules offered from the first day
const T = (en: [string, string], fr: [string, string], ar: [string, string]): Variants => ({ en: { subject: en[0], body: en[1] }, fr: { subject: fr[0], body: fr[1] }, ar: { subject: ar[0], body: ar[1] } });
type Recipe = { id: string; trigger: Trigger; name: string; why: string; settings: MailRuleSettings; variants?: Variants; template?: M.Key };
export const RECIPES: Recipe[] = [
  { id: 'remind', trigger: 'no_answer', name: 'Remind people who haven’t answered', why: 'When someone hasn’t pressed Yes or No, Studio asks again. It stops as soon as they answer or write to you.', settings: { amount: 2, unit: 'days', times: 2 },
    variants: T(['We are waiting for your answer: {{call_title}}', 'Dear {{applicant_name}},\n\nWe have not received your answer yet about “{{call_title}}”. It takes one click, and it helps us prepare.'],
      ['Nous attendons votre réponse : {{call_title}}', 'Bonjour {{applicant_name}},\n\nNous n’avons pas encore reçu votre réponse au sujet de « {{call_title}} ». Un clic suffit, et cela nous aide à nous organiser.'],
      ['ننتظر إجابتك: {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nلم نتوصل بعد بإجابتك بخصوص «{{call_title}}». تكفي نقرة واحدة، وهي تساعدنا على التحضير.']) },
  { id: 'received', trigger: 'received', name: 'Tell people we got their email', why: 'When someone writes to you, they get a short confirmation, at most once a day.', settings: {},
    variants: T(['We have received your email', 'Dear {{applicant_name}},\n\nThank you for your email about “{{call_title}}”. The team will read it and answer you soon. You do not need to write again.'],
      ['Nous avons bien reçu votre email', 'Bonjour {{applicant_name}},\n\nMerci pour votre email au sujet de « {{call_title}} ». L’équipe va le lire et vous répondra bientôt. Il n’est pas nécessaire d’écrire à nouveau.'],
      ['توصلنا برسالتك', 'مرحبًا {{applicant_name}}،\n\nشكرًا على رسالتك بخصوص «{{call_title}}». سيقرؤها الفريق ويجيبك قريبًا. لا حاجة إلى إعادة الإرسال.']) },
  { id: 'unanswered', trigger: 'unanswered', name: 'Warn the team when someone waits too long', why: 'When an email has had no answer for a while, the colleague in charge gets a note by email.', settings: { amount: 24, unit: 'hours', people: [] } },
  { id: 'before', trigger: 'event', name: 'Practical information before the event', why: 'The programme, the place and what to bring, sent by itself before the event.', settings: { audience: 'selected', when: 'before', amount: 7, unit: 'days', hour: 10, onlyComing: true }, template: 'participant_info' },
  { id: 'silence', trigger: 'silence', name: 'Keep people informed while you decide', why: 'Someone who has heard nothing for a while is told their application is still being studied.', settings: { audience: 'review', amount: 14, unit: 'days', times: 2 },
    variants: T(['Your application is still being reviewed: {{call_title}}', 'Dear {{applicant_name}},\n\nWe are still reviewing the applications for “{{call_title}}”, and yours ({{reference}}) is among them. You do not need to do anything. We will write to you as soon as there is a decision.'],
      ['Votre candidature est toujours à l’étude : {{call_title}}', 'Bonjour {{applicant_name}},\n\nNous étudions encore les candidatures pour « {{call_title}} », et la vôtre ({{reference}}) en fait partie. Vous n’avez rien à faire. Nous vous écrirons dès qu’une décision sera prise.'],
      ['ما زال طلبك قيد الدراسة: {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nما زلنا ندرس الطلبات الخاصة بـ«{{call_title}}»، ومن بينها طلبك ({{reference}}). ليس عليك القيام بأي شيء. سنراسلك فور اتخاذ قرار.']) },
  { id: 'thanks', trigger: 'event', name: 'Thank people after the event', why: 'A thank-you to everyone who took part.', settings: { audience: 'selected', when: 'after', amount: 1, unit: 'days', hour: 10, onlyComing: true }, template: 'participant_thanks' },
  { id: 'next', trigger: 'enters', name: 'Next steps after someone is selected', why: 'A second email some time after the good news, with what happens next.', settings: { audience: 'selected', amount: 1, unit: 'days' }, template: 'participant_info' },
];

// ---------------------------------------------------------------- the brakes
export { inHours, nextAllowed } from './brakes.ts';
export async function saveBrakes(db: DB, me: Me, callId: string, raw: unknown) {
  const b = z.object({ paused: z.boolean(), fromHour: z.number().int().min(0).max(23), toHour: z.number().int().min(1).max(24), weekends: z.boolean(), dailyMax: z.number().int().min(1, 'At least one email a day.').max(400, 'At most 400 a day: Gmail stops accounts that send more.') }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the settings.');
  if (b.data.toHour <= b.data.fromHour) throw new AppError(422, 'The end of the sending hours must be after their start.');
  const c = await loadCall(db, callId), was = await brakes(db, c.id), v = { ...b.data, updatedAt: new Date() };
  await db.insert(applyMailSettings).values({ callId: c.id, ...v }).onConflictDoUpdate({ target: applyMailSettings.callId, set: v });
  // what was held back is looked at again at once
  if (was.paused && !b.data.paused) await db.update(applyMessages).set({ nextAttemptAt: new Date() }).where(and(eq(applyMessages.callId, c.id), eq(applyMessages.kind, 'rule'), eq(applyMessages.status, 'queued')));
  await audit(db, me, 'apply.rules.settings', { type: 'apply_call', id: c.id }, was.paused !== b.data.paused ? `Automatic emails ${b.data.paused ? 'paused' : 'running again'} for ${c.reference}` : `Automatic emails of ${c.reference}: ${b.data.fromHour}:00 to ${b.data.toHour}:00${b.data.weekends ? '' : ', not at weekends'}, at most ${b.data.dailyMax} a day`);
  return b.data;
}

// ---------------------------------------------------------------- who is due
export type Due = { p: Person; at: Date; key: string; root?: string; question?: 'coming' | 'place'; answerBy?: Date | null };
type Ctx = { call: Call; people: Person[]; now: Date; entries: Map<string, Date>; lastIn: Map<string, Date>; waiting: Set<string>; done: Map<string, Date>; event: { start: Date; end: string } | null; brakes: Brakes };

async function context(db: DB, call: Call, now: Date): Promise<Ctx> {
  const [people, ev, [j], moves, threads, done, b] = await Promise.all([
    loadPeople(db, call.id), db.select().from(applyEvents).where(eq(applyEvents.callId, call.id)), db.select().from(applyJourneys).where(eq(applyJourneys.callId, call.id)),
    db.select({ sub: applySubmissionEvents.submissionId, to: applySubmissionEvents.toValue, at: applySubmissionEvents.createdAt }).from(applySubmissionEvents).innerJoin(applySubmissions, eq(applySubmissions.id, applySubmissionEvents.submissionId))
      .where(and(eq(applySubmissions.callId, call.id), eq(applySubmissionEvents.kind, 'status'))).orderBy(asc(applySubmissionEvents.createdAt)),
    db.select().from(applyThreads).where(eq(applyThreads.callId, call.id)),
    db.select({ k: applyMessages.dedupeKey, at: sql<string>`coalesce(${applyMessages.sentAt}, ${applyMessages.createdAt})` }).from(applyMessages).where(and(eq(applyMessages.callId, call.id), eq(applyMessages.kind, 'rule'))),
    brakes(db, call.id),
  ]);
  const date = ev[0]?.date ?? j?.startDate ?? null, start = date ? zonedToUtc(`${date}T${ev[0]?.time ?? '09:00'}`, call.timeZone) : null;
  return { call, people, now, entries: new Map(moves.map((m) => [`${m.sub}:${m.to}`, m.at])), lastIn: new Map(threads.filter((t) => t.lastInAt).map((t) => [`${t.submissionId}:${t.memberKey}`, t.lastInAt!])),
    waiting: new Set(threads.filter((t) => t.state === 'open').map((t) => `${t.submissionId}:${t.memberKey}`)), done: new Map(done.map((d) => [d.k, new Date(d.at)])), event: start && date ? { start, end: j?.endDate && j.endDate >= date ? j.endDate : date } : null, brakes: b };
}
const later = (...ds: (Date | null | undefined)[]) => new Date(Math.max(...ds.filter((d): d is Date => !!d).map((d) => d.getTime())));

/** Everyone the rule will write to as things stand now, and when; past times mean "at the next run". */
export function dueFor(r: Pick<Rule, 'id' | 'trigger' | 'settings' | 'enabledAt'>, x: Ctx): Due[] {
  const s = r.settings, since = r.enabledAt ?? x.now, wait = span(s), out: Due[] = [];
  const push = (p: Person, at: Date, key: string, more: Partial<Due> = {}) => { if (!x.done.has(p.memberKey ? `${key}:${p.memberKey}` : key)) out.push({ p, at, key, ...more }); };
  const doneAt = (p: Person, key: string) => x.done.get(p.memberKey ? `${key}:${p.memberKey}` : key);
  // nothing automatic gives a result away: people of a decided group count once they were told
  const reach = x.people.filter((p) => p.canEmail && !p.returned && (!DECIDED.includes(p.audience) || p.told));
  const group = s.audience ? reach.filter((p) => fits(s.audience!, p.status)) : reach;
  for (const p of r.trigger === 'no_answer' ? reach : group) {
    if (r.trigger === 'enters') {
      const moved = statusesOf(s.audience as Audience).map((st) => x.entries.get(`${p.submissionId}:${st}`)).find(Boolean);
      const at = p.told && DECIDED.includes(p.audience) ? new Date(p.told) : s.audience === 'review' || s.audience === 'all' ? new Date(p.submittedAt) : moved;
      if (at && (at >= since || s.existing)) push(p, later(new Date(at.getTime() + wait), at < since ? since : null), `rule:${r.id}:${p.submissionId}:1`);
    } else if (r.trigger === 'no_answer') {
      const q = p.audience === 'selected' && !p.coming && isOpen(p.asked, x.now) ? 'coming' as const : p.audience === 'waitlisted' && isOpen(p.offer, x.now) ? 'place' as const : null, a = q === 'coming' ? p.asked! : p.offer!;
      if (!q || a.status !== 'sent') continue;
      const root = new Date(a.at), wrote = x.lastIn.get(p.who);
      if (wrote && wrote > root) continue;                         // they wrote to us: a person answers, not a rule
      for (let n = 1, prev = root; n <= (s.times ?? 1); n++) {
        const key = `rule:${r.id}:${p.submissionId}:${a.id}:${n}`, sent = doneAt(p, key);
        if (sent) { prev = sent; continue; }
        const at = later(new Date(prev.getTime() + wait), since);
        if (!a.answerBy || new Date(a.answerBy) > at) push(p, at, key, { root: a.id, question: q, answerBy: a.answerBy ? new Date(a.answerBy) : null });
        break;
      }
    } else if (r.trigger === 'silence') {
      if (x.waiting.has(p.who)) continue;
      const last = later(p.last ? new Date(p.last.at) : new Date(p.submittedAt), x.lastIn.get(p.who));
      for (let n = 1; n <= (s.times ?? 1); n++) { const key = `rule:${r.id}:${p.submissionId}:${n}`; if (doneAt(p, key)) continue; push(p, later(new Date(last.getTime() + wait), since), key); break; }
    } else if (r.trigger === 'event' && x.event) {
      if (p.coming === 'no' || (s.onlyComing && p.coming !== 'yes')) continue;
      const day = s.when === 'after' ? x.event.end : utcToLocal(x.event.start, x.call.timeZone).slice(0, 10), base = zonedToUtc(`${day}T${String(s.hour ?? 10).padStart(2, '0')}:00`, x.call.timeZone);
      if (!base) continue;
      const at = new Date(base.getTime() + (s.when === 'after' ? 1 : -1) * wait);
      // switched on too late, or paused over its moment: an old "one week to go" is worse than none. Waiting for the hours,
      // a weekend or the daily maximum is not late.
      if (at < since || x.now.getTime() - lastAllowed(x.brakes, x.call.timeZone, at, group.length).getTime() > 36 * HOUR || (s.when !== 'after' && x.now >= x.event.start)) continue;
      push(p, at, `rule:${r.id}:${p.submissionId}:${day}`);
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

// ---------------------------------------------------------------- the list and the editor
const settingsSchema = z.object({ audience: z.enum(AUDIENCES).optional(), amount: z.number().int().min(1, 'Wait at least 1.').max(720).optional(), unit: z.enum(['hours', 'days']).optional(), times: z.number().int().min(1).max(5, 'At most five reminders.').optional(), when: z.enum(['before', 'after']).optional(),
  hour: z.number().int().min(0).max(23).optional(), existing: z.boolean().optional(), onlyComing: z.boolean().optional(), people: z.array(z.string().uuid()).max(20).optional() }).strict();
const variant = z.object({ subject: z.string().trim().min(3, 'Write the subject.').max(200).refine((v) => !/[\r\n]/.test(v), 'The subject is one line.'), body: z.string().trim().min(10, 'Write the message.').max(10_000) }).strict();
const ruleSchema = z.object({ trigger: z.enum(TRIGGERS), name: z.string().trim().min(3, 'Give the rule a name.').max(120), settings: settingsSchema, variants: z.object({ en: variant.optional(), fr: variant.optional(), ar: variant.optional() }).strict(), enabled: z.boolean(), rev: z.number().int().min(0).default(0), confirm: z.number().int().min(0).optional() }).strict();

const USES: Record<Trigger, (keyof MailRuleSettings)[]> = { enters: ['audience', 'amount', 'unit', 'existing'], no_answer: ['amount', 'unit', 'times'], silence: ['audience', 'amount', 'unit', 'times'], event: ['audience', 'when', 'amount', 'unit', 'hour', 'onlyComing'], received: [], unanswered: ['amount', 'unit', 'people'] };
async function check(db: DB, call: Call, raw: unknown) {
  const b = ruleSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the rule.');
  const d = b.data, s = Object.fromEntries(Object.entries(d.settings).filter(([k, v]) => v !== undefined && USES[d.trigger].includes(k as keyof MailRuleSettings))) as MailRuleSettings;
  if (['enters', 'silence', 'event'].includes(d.trigger) && !s.audience) throw new AppError(422, 'Choose the group it writes to.');
  if (['enters', 'silence', 'event', 'no_answer', 'unanswered'].includes(d.trigger) && !s.amount) throw new AppError(422, 'Say how long to wait.');
  if (d.trigger === 'event') s.unit = 'days';
  if (span(s) > 90 * DAY) throw new AppError(422, 'Wait at most 90 days.');
  if (d.trigger === 'silence' && span(s) < 3 * DAY) throw new AppError(422, 'Leave at least 3 days between these emails.');
  if (d.trigger === 'no_answer' && span(s) < 12 * HOUR) throw new AppError(422, 'Give people at least 12 hours before a reminder.');
  const vs = Object.fromEntries(Object.entries(d.variants).filter(([, v]) => v)) as Variants;
  if (d.trigger !== 'unanswered') {
    const texts = Object.values(vs).flatMap((v) => [v!.subject, v!.body]);
    if (!texts.length) throw new AppError(422, 'Write the email in at least one language.');
    const bad = texts.flatMap((t) => M.unknownVariables(t));
    if (bad.length) throw new AppError(422, `Unknown variable: ${[...new Set(bad)].map((v) => `{{${v}}}`).join(', ')}.`);
    if ((await M.checkParts(db, Object.values(vs).map((v) => v!.body))).length) throw new AppError(422, 'An automatic email can’t hold a form button.');
    const hole = d.enabled && texts.map((t) => t.match(M.PLACEHOLDER)?.[0]).find(Boolean);
    if (hole) throw new AppError(422, `Fill in or remove ${hole} before switching this on.`);
  }
  if (s.people?.length) { const ok = new Set((await colleagues(db, call)).map((u) => u.id)); if (s.people.some((id) => !ok.has(id))) throw new AppError(422, 'One of these colleagues can’t read this call’s emails (no account or no access).'); }
  return { ...d, settings: s, variants: vs };
}

const nextOf = (due: Due[], b: Brakes, x: Ctx) => ({ now: due.filter((d) => d.at <= x.now).length, planned: due.length,
  people: due.slice(0, 100).map((d) => ({ who: d.p.who, name: d.p.name, reference: d.p.reference, lang: d.p.lang, at: nextAllowed(b, x.call.timeZone, d.at < x.now ? x.now : d.at).toISOString() })) });

export async function listRules(db: DB, cfg: Config, callId: string, now = new Date()) {
  const c = await loadCall(db, callId), b = await brakes(db, c.id), x = await context(db, c, now);
  const [rules, stats, [ev]] = await Promise.all([db.select({ r: applyMailRules, by: users.name }).from(applyMailRules).leftJoin(users, eq(users.id, applyMailRules.updatedBy)).where(eq(applyMailRules.callId, c.id)).orderBy(asc(applyMailRules.createdAt)),
    db.select({ id: applyMessages.ruleId, sent: sql<number>`count(*) filter (where ${applyMessages.status} = 'sent')::int`, last: sql<string | null>`max(${applyMessages.sentAt})`, answers: sql<number>`count(*) filter (where ${applyMessages.answer} is not null and ${applyMessages.status} = 'sent')::int` }).from(applyMessages).where(and(eq(applyMessages.callId, c.id), eq(applyMessages.kind, 'rule'))).groupBy(applyMessages.ruleId),
    db.select({ date: applyEvents.date, autoSend: applyEvents.autoSend }).from(applyEvents).where(eq(applyEvents.callId, c.id))]);
  const st = new Map(stats.map((s) => [s.id, s]));
  const recipes = await Promise.all(RECIPES.map(async (r) => ({ id: r.id, trigger: r.trigger, name: r.name, why: r.why, settings: r.settings, variants: r.template ? (await M.effective(db, c.id, r.template)).variants : r.variants ?? {} })));
  const [{ today }] = await db.select({ today: sql<number>`count(*)::int` }).from(applyMessages).where(and(eq(applyMessages.callId, c.id), eq(applyMessages.kind, 'rule'), gte(applyMessages.createdAt, new Date(now.getTime() - DAY))));
  return { brakes: b, open: inHours(b, c.timeZone, now), today, recipes, mailbox: mailboxState(cfg), mailReady: mailSettings(cfg).ready, timeZone: c.timeZone, eventDate: x.event ? x.event.start.toISOString() : null,
    rules: rules.map(({ r, by }) => { const due = r.enabled ? dueFor(r, x) : [], s = st.get(r.id), n = nextOf(due, b, x); return { id: r.id, trigger: r.trigger, name: r.name, settings: r.settings, variants: r.variants, enabled: r.enabled, enabledAt: r.enabledAt, rev: r.rev, by, updatedAt: r.updatedAt,
      sent: s?.sent ?? 0, lastSent: s?.last ? new Date(s.last).toISOString() : null, answers: s?.answers ?? 0, planned: n.planned, next: n.people[0] ?? null }; }),
    // the emails that already leave by themselves from other tabs, so everything automatic is seen in one place
    builtIn: { receipt: c.receiptEnabled, stages: c.autoStageEmails, stageKeys: Object.entries(M.STAGE_KEYS).map(([key, status]) => ({ key, status, label: M.KEY_LABEL[key as M.Key] })), checkin: ev ? { date: ev.date, on: ev.autoSend } : null } };
}

/** Who a rule would write to, before it is saved or switched on. */
export async function previewRule(db: DB, callId: string, id: string | null, raw: unknown, now = new Date()) {
  const c = await loadCall(db, callId), d = await check(db, c, { ...(raw as object), enabled: false }), [r] = id && uuid.safeParse(id).success ? await db.select().from(applyMailRules).where(and(eq(applyMailRules.id, id), eq(applyMailRules.callId, c.id))) : [];
  const x = await context(db, c, now);
  return { ...nextOf(dueFor({ id: r?.id ?? 'new', trigger: d.trigger, settings: d.settings, enabledAt: r?.enabled ? r.enabledAt : now }, x), await brakes(db, c.id), x), noEvent: d.trigger === 'event' && !x.event };
}

export async function saveRule(db: DB, me: Me, callId: string, id: string | null, raw: unknown, now = new Date()) {
  const c = await loadCall(db, callId), d = await check(db, c, raw);
  const [cur] = id ? (uuid.safeParse(id).success ? await db.select().from(applyMailRules).where(and(eq(applyMailRules.id, id), eq(applyMailRules.callId, c.id))) : []) : [];
  if (id && !cur) throw new AppError(404, 'This rule no longer exists.');
  if (cur && cur.rev !== d.rev) throw new AppError(409, 'Someone else changed this rule after you opened it. Reload and try again.');
  if (!cur && (await db.select({ n: sql<number>`count(*)::int` }).from(applyMailRules).where(eq(applyMailRules.callId, c.id)))[0].n >= 30) throw new AppError(409, 'A call can have at most 30 rules. Delete one first.');
  const enabledAt = d.enabled ? (cur?.enabled ? cur.enabledAt : now) : null;
  if (d.enabled) {
    const x = await context(db, c, now);
    if (d.trigger === 'event' && !x.event) throw new AppError(409, 'Set the event’s date first (Check-in tab): this rule counts from it.');
    // switching on (or widening) a rule that writes to people at once needs their number confirmed
    const at = dueFor({ id: cur?.id ?? 'new', trigger: d.trigger, settings: d.settings, enabledAt }, x).filter((y) => y.at <= now).length;
    if (at && d.confirm !== at) throw new AppError(409, `This would write to ${at} ${at === 1 ? 'person' : 'people'} straight away. Confirm the number to go on.`, [{ path: 'confirm', message: String(at) }]);
  }
  const v = { trigger: d.trigger, name: d.name, settings: d.settings, variants: d.variants, enabled: d.enabled, enabledAt, updatedBy: me.id, updatedAt: now };
  const [r] = cur ? await db.update(applyMailRules).set({ ...v, rev: cur.rev + 1 }).where(and(eq(applyMailRules.id, cur.id), eq(applyMailRules.rev, cur.rev))).returning() : await db.insert(applyMailRules).values({ callId: c.id, ...v }).returning();
  if (!r) throw new AppError(409, 'Someone else changed this rule after you opened it. Reload and try again.');
  if (cur?.enabled && !d.enabled) await stopQueued(db, cur.id);
  await audit(db, me, 'apply.rule', { type: 'apply_call', id: c.id }, `${c.reference}: automatic email “${r.name}” ${!cur ? 'added' : cur.enabled !== r.enabled ? '' : 'changed'}${!cur || cur.enabled !== r.enabled ? `${cur ? '' : ', '}switched ${r.enabled ? 'on' : 'off'}` : ''}`);
  return { id: r.id, rev: r.rev };
}
const stopQueued = (db: DB, ruleId: string) => db.update(applyMessages).set({ status: 'cancelled', lastError: 'Not sent: the rule was switched off.', updatedAt: new Date() }).where(and(eq(applyMessages.ruleId, ruleId), eq(applyMessages.status, 'queued')));
export async function deleteRule(db: DB, me: Me, callId: string, id: string) {
  const c = await loadCall(db, callId);
  if (!uuid.safeParse(id).success) throw new AppError(404, 'This rule no longer exists.');
  await stopQueued(db, id);
  const [r] = await db.delete(applyMailRules).where(and(eq(applyMailRules.id, id), eq(applyMailRules.callId, c.id))).returning();
  if (!r) throw new AppError(404, 'This rule no longer exists.');
  await audit(db, me, 'apply.rule.delete', { type: 'apply_call', id: c.id }, `${c.reference}: automatic email “${r.name}” deleted`);
  return { ok: true };
}

// ---------------------------------------------------------------- running
async function queue(db: DB, call: Call, r: Rule, d: Due, now: Date) {
  const [s] = await db.select().from(applySubmissions).where(and(eq(applySubmissions.id, d.p.submissionId), isNull(applySubmissions.deletedAt)));
  if (!s) return false;
  const v = r.variants[d.p.lang] ?? r.variants.en ?? Object.values(r.variants)[0];
  if (!v) return false;
  return !!(await M.enqueue(db, { call, sub: s, kind: 'rule', dedupeKey: d.key, subject: v.subject, body: v.body, queuedBy: null, only: new Set([d.p.memberKey]),
    extra: { nextAttemptAt: now, createdAt: now, ruleId: r.id, audience: (d.question ? (d.question === 'coming' ? 'selected' : 'waitlisted') : r.settings.audience as Audience | undefined) ?? null, question: d.question ?? null, rootId: d.root ?? null, answerBy: d.answerBy ?? null } }));
}

/** The scheduler's step, every minute: queues what the rules that are on have to send now. */
export async function runRules(db: DB, cfg: Config, now = new Date()) {
  const out = { queued: 0, alerts: 0 };
  if (!mailSettings(cfg).ready) return out;
  const rows = await db.select({ r: applyMailRules, c: applyCalls }).from(applyMailRules).innerJoin(applyCalls, eq(applyCalls.id, applyMailRules.callId)).where(and(eq(applyMailRules.enabled, true), sql`${applyCalls.status} <> 'archived'`, sql`${applyMailRules.trigger} <> 'received'`)).orderBy(asc(applyMailRules.createdAt));
  const calls = new Map<string, { c: Call; rules: Rule[] }>();
  for (const { r, c } of rows) { const x = calls.get(c.id) ?? { c, rules: [] }; x.rules.push(r); calls.set(c.id, x); }
  for (const { c, rules } of calls.values()) {
    const b = await brakes(db, c.id);
    if (b.paused || !inHours(b, c.timeZone, now)) continue;
    const alert = rules.find((r) => r.trigger === 'unanswered');
    if (alert) out.alerts += await warnTeam(db, cfg, c, alert, now);
    const mail = rules.filter((r) => r.trigger !== 'unanswered');
    if (!mail.length) continue;
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(applyMessages).where(and(eq(applyMessages.callId, c.id), eq(applyMessages.kind, 'rule'), sql`${applyMessages.status} <> 'cancelled'`, gte(applyMessages.createdAt, new Date(now.getTime() - DAY))));
    let left = b.dailyMax - n;
    if (left <= 0) continue;                                     // the rest goes out tomorrow
    const x = await context(db, c, now), today = new Set<string>();
    for (const r of mail) for (const d of dueFor(r, x)) {
      if (left <= 0) break;
      if (d.at > now || today.has(d.p.who)) continue;            // two rules due at once: one email now, the other at a later run
      if (await queue(db, c, r, d, now)) { out.queued++; left--; today.add(d.p.who); }
    }
  }
  return out;
}

/** "We have your email", queued when an email arrives (at any hour: the person is there now). */
export async function onReceived(db: DB, r: typeof applyReplies.$inferSelect, now = new Date()) {
  const [rule] = await db.select().from(applyMailRules).where(and(eq(applyMailRules.callId, r.callId), eq(applyMailRules.trigger, 'received'), eq(applyMailRules.enabled, true))).limit(1);
  if (!rule || (await brakes(db, r.callId)).paused) return false;
  // an email from before the rule (or read late) gets no "thank you for your email" out of the blue
  if (rule.enabledAt && r.receivedAt < rule.enabledAt || now.getTime() - r.receivedAt.getTime() > 6 * HOUR) return false;
  const call = await loadCall(db, r.callId), p = (await loadPeople(db, call.id)).find((x) => x.submissionId === r.submissionId && x.memberKey === r.memberKey);
  if (!p?.canEmail || p.email.toLowerCase() !== r.fromEmail) return false;
  const [s] = await db.select().from(applySubmissions).where(eq(applySubmissions.id, r.submissionId)), v = rule.variants[p.lang] ?? rule.variants.en ?? Object.values(rule.variants)[0];
  if (!s || !v) return false;
  return !!(await M.enqueue(db, { call, sub: s, kind: 'rule', dedupeKey: `rule:${rule.id}:${r.submissionId}:${utcToLocal(now, call.timeZone).slice(0, 10)}`, subject: v.subject, body: v.body, queuedBy: null, only: new Set([r.memberKey]), extra: { nextAttemptAt: now, createdAt: now, ruleId: rule.id, replyToId: r.id } }));
}

/** One note to the colleague in charge (or the people named in the rule) about the emails that wait too long. */
async function warnTeam(db: DB, cfg: Config, call: Call, r: Rule, now: Date) {
  const late = await db.select({ t: applyThreads, reference: applySubmissions.reference }).from(applyThreads).innerJoin(applySubmissions, eq(applySubmissions.id, applyThreads.submissionId))
    .where(and(eq(applyThreads.callId, call.id), eq(applyThreads.state, 'open'), isNull(applyThreads.alertedAt), isNull(applySubmissions.deletedAt), sql`${applyThreads.waitingSince} <= ${new Date(now.getTime() - span(r.settings)).toISOString()}::timestamptz`, sql`(${applyThreads.snoozeUntil} is null or ${applyThreads.snoozeUntil} <= ${now.toISOString()}::timestamptz)`)).orderBy(asc(applyThreads.waitingSince)).limit(200);
  if (!late.length) return 0;
  // only colleagues who may still read this call's emails
  const active = new Map((await colleagues(db, call)).map((u) => [u.id, u.email]));
  const to = new Map<string, typeof late>();
  for (const l of late) for (const id of new Set([...(l.t.ownerId ? [l.t.ownerId] : []), ...(r.settings.people ?? [])])) { const e = active.get(id); if (e) to.set(e, [...(to.get(e) ?? []), l]); }
  let sent = 0; const told = new Set<string>();
  for (const [email, list] of to) {
    const n = list.length, hours = (d: Date) => { const h = Math.round((now.getTime() - d.getTime()) / HOUR); return h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`; }, subject = `${n} email${n === 1 ? '' : 's'} waiting for an answer: ${call.title}`.slice(0, 200);
    const msg = await compose(db, { subject, heading: n === 1 ? 'Someone is waiting for an answer' : `${n} people are waiting for an answer`, body: `${list.slice(0, 15).map((l) => `- ${l.reference}, waiting for ${hours(l.t.waitingSince!)}`).join('\n')}${n > 15 ? `\n- and ${n - 15} more` : ''}`, rich: { image: () => null, form: () => '' }, button: { label: 'Open the emails', url: `${cfg.origin}/studio/apply/calls/${call.id}/emails?tab=replies` }, signature: 'AFCD Studio' });
    try { await deliver(cfg, { to: email, subject, ...msg, headers: { 'Auto-Submitted': 'auto-generated' } }); sent++; list.forEach((l) => told.add(l.t.id)); } catch (e) { console.error('[apply] note to the team not sent', (e as Error).message); }
  }
  if (told.size) await db.update(applyThreads).set({ alertedAt: now }).where(inArray(applyThreads.id, [...told]));
  return sent;
}
export const audienceName = (a: string) => AUDIENCE_LABEL[a as Audience] ?? a;
