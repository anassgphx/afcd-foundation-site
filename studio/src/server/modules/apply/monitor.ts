// AFCD Apply → intake monitoring for one call: applications so far against a target, the pace of the last days, a
// forecast to the deadline and what is needed per day. Alerts by email to Studio users chosen on the call: a weekly
// summary (Monday morning, Morocco time) and a warning when intake is behind target in the last two weeks (at most every
// three days). Counts only: no applicant's name, address or answer ever goes into these emails.
import { and, count, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyDrafts, applySubmissions, projects, users, type CallMonitoring } from '../../db/schema.ts';
import { startedDraft } from './drafts.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { can, type Role } from '../../rbac.ts';
import * as MAIL from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { programsOf } from './access.ts';
import { STAGES } from './stages.ts';

type Me = NonNullable<Actor>;
type Call = typeof applyCalls.$inferSelect;
const S = applySubmissions;
const DAY = 864e5;
const ZONE = 'Africa/Casablanca';
const uuid = z.string().uuid();

export type IntakeState = 'none' | 'reached' | 'on_track' | 'behind' | 'closed';
/** Where intake stands. Pace = applications per day over the last 7 days (or since the first one, if sooner). */
export async function intake(db: DB, call: Call, now = new Date()) {
  const live = and(eq(S.callId, call.id), isNull(S.deletedAt));
  const [{ n: total }] = await db.select({ n: count() }).from(S).where(live);
  const [{ n: drafts }] = await db.select({ n: count() }).from(applyDrafts).where(and(eq(applyDrafts.callId, call.id), startedDraft()));
  const [first] = await db.select({ at: S.submittedAt }).from(S).where(live).orderBy(S.submittedAt).limit(1);
  const since = Math.max(now.getTime() - 7 * DAY, (call.opensAt ?? first?.at ?? now).getTime());
  const windowDays = Math.max(1, (now.getTime() - since) / DAY);
  const [{ n: recent }] = await db.select({ n: count() }).from(S).where(and(live, gte(S.submittedAt, new Date(since))));
  const [{ n: week }] = await db.select({ n: count() }).from(S).where(and(live, gte(S.submittedAt, new Date(now.getTime() - 7 * DAY))));
  const pace = recent / windowDays;
  const open = call.status === 'open';
  const closes = call.closesAt;
  const daysLeft = closes ? Math.max(0, (closes.getTime() - now.getTime()) / DAY) : null;
  const forecast = open && daysLeft !== null ? Math.round(total + pace * daysLeft) : null;
  const target = call.monitoring?.target ?? null;
  const neededPerDay = target && daysLeft && total < target ? (target - total) / daysLeft : null;
  const state: IntakeState = !target ? 'none' : total >= target ? 'reached' : !open ? 'closed' : forecast !== null && forecast >= target ? 'on_track' : 'behind';
  return { total, drafts, week, pace: Math.round(pace * 10) / 10, open, opensAt: call.opensAt, closesAt: closes, daysLeft: daysLeft === null ? null : Math.round(daysLeft * 10) / 10,
    forecast, target, places: call.places, suggested: call.places ? call.places * 3 : null, neededPerDay: neededPerDay === null ? null : Math.round(neededPerDay * 10) / 10, state };
}

/** Intake of every call still taking applications (open, paused, scheduled), within the user's programs, for the
 *  page across programs. Counts only. */
export async function intakeAll(db: DB, calls: string[] | null, now = new Date()) {
  const rows = await db.select().from(applyCalls).where(and(inArray(applyCalls.status, ['open', 'paused', 'scheduled']), calls === null ? undefined : calls.length ? inArray(applyCalls.id, calls) : sql`false`));
  const names = new Map((rows.some((r) => r.projectId) ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, rows.filter((r) => r.projectId).map((r) => r.projectId!))) : []).map((p) => [p.id, p.name]));
  const out = [];
  for (const c of rows) out.push({ id: c.id, reference: c.reference, title: c.title, status: c.status, program: c.projectId ? names.get(c.projectId) ?? 'No program' : 'No program', ...(await intake(db, c, now)) });
  return out.sort((a, b) => (a.closesAt?.getTime() ?? Infinity) - (b.closesAt?.getTime() ?? Infinity));
}

async function loadCall(db: DB, id: string) {
  if (!uuid.safeParse(id).success) throw new AppError(404, 'Call not found.');
  const [c] = await db.select().from(applyCalls).where(eq(applyCalls.id, id));
  if (!c) throw new AppError(404, 'Call not found.');
  return c;
}

/** Studio users who may get this call's alerts: active, allowed to see applications, and not limited away from its program. */
async function eligible(db: DB, call: Call) {
  const rows = await db.select({ id: users.id, name: users.name, email: users.email, role: users.role }).from(users).where(eq(users.active, true));
  const out: { id: string; name: string; email: string }[] = [];
  for (const u of rows) {
    if (!can(u.role as Role, 'apply.read')) continue;
    const progs = await programsOf(db, u);
    if (progs && (!call.projectId || !progs.includes(call.projectId))) continue;
    out.push({ id: u.id, name: u.name, email: u.email });
  }
  return out.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
}

const settingsOut = (m: CallMonitoring) => ({ target: m.target ?? null, recipients: m.recipients ?? [], weekly: !!m.weekly, behind: !!m.behind,
  lastWeeklyAt: m.lastWeeklyAt ?? null, lastBehindAt: m.lastBehindAt ?? null, lastError: m.lastError ?? null });

export async function getMonitoring(db: DB, cfg: Config, callId: string, withPeople: boolean) {
  const call = await loadCall(db, callId);
  return { settings: settingsOut(call.monitoring ?? {}), intake: await intake(db, call), mailReady: MAIL.mailSettings(cfg).ready, people: withPeople ? await eligible(db, call) : null };
}

const schema = z.object({
  target: z.number().int().min(1, 'The target is at least 1.').max(100000).nullable(),
  recipients: z.array(z.string().uuid()).max(20),
  weekly: z.boolean(), behind: z.boolean(),
}).strict();
export async function setMonitoring(db: DB, cfg: Config, me: Me, callId: string, raw: unknown) {
  const call = await loadCall(db, callId);
  const r = schema.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the settings.', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const d = r.data;
  const ok = new Set((await eligible(db, call)).map((u) => u.id));
  if (d.recipients.some((id) => !ok.has(id))) throw new AppError(422, 'Only active Studio users who can see this call can get its alerts.', [{ path: 'recipients', message: 'Not allowed' }]);
  if ((d.weekly || d.behind) && !d.recipients.length) throw new AppError(422, 'Choose at least one person to get the alerts.', [{ path: 'recipients', message: 'Choose someone' }]);
  if (d.behind && !d.target) throw new AppError(422, 'Set a target first: the warning compares intake with it.', [{ path: 'target', message: 'Set a target' }]);
  const cur = call.monitoring ?? {};
  const next: CallMonitoring = { ...cur, target: d.target, recipients: [...new Set(d.recipients)], weekly: d.weekly, behind: d.behind };
  await db.update(applyCalls).set({ monitoring: next }).where(eq(applyCalls.id, call.id));
  const parts = [`target ${d.target ?? 'none'}`, `weekly summary ${d.weekly ? 'on' : 'off'}`, `behind-target warning ${d.behind ? 'on' : 'off'}`, `${next.recipients!.length} recipient${next.recipients!.length === 1 ? '' : 's'}`];
  await audit(db, me, 'apply.monitoring', { type: 'apply_call', id: call.id }, `Intake monitoring of ${call.reference}: ${parts.join(', ')}`, { target: d.target, weekly: d.weekly, behind: d.behind, recipients: next.recipients });
  return getMonitoring(db, cfg, call.id, true);
}

// ---------------------------------------------------------------- the emails
const n = (x: number) => x.toLocaleString('en-GB');
const date = (d: Date | null, tz: string) => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(d) : 'not set');
const STATE_TEXT: Record<IntakeState, string> = { none: 'No target set', reached: 'Target reached', on_track: 'On track for the target', behind: 'Behind the target', closed: 'Closed below the target' };

async function summary(db: DB, cfg: Config, call: Call, kind: 'weekly' | 'behind' | 'test', now: Date) {
  const it = await intake(db, call, now);
  const stages = await db.select({ s: S.status, n: count() }).from(S).where(and(eq(S.callId, call.id), isNull(S.deletedAt))).groupBy(S.status);
  const link = `${cfg.origin}/studio/apply/calls/${call.id}/analytics`;
  const https = /^https:\/\//.test(link);
  const subject = kind === 'behind' ? `AFCD Studio: ${call.title} is behind its intake target` : `AFCD Studio: weekly applications summary, ${call.title}`;
  const rows = [
    { label: 'Applications', value: `${n(it.total)}${it.target ? ` of ${n(it.target)} (target)` : ''}` },
    { label: 'This week', value: n(it.week) },
    { label: 'Started, not submitted', value: n(it.drafts) },
    { label: 'Pace', value: `${it.pace} a day` },
    ...(it.forecast !== null ? [{ label: 'Forecast at the deadline', value: n(it.forecast) }] : []),
    ...(it.neededPerDay !== null && it.open ? [{ label: 'Needed to reach the target', value: `${it.neededPerDay} a day` }] : []),
    { label: 'Deadline', value: `${date(it.closesAt, call.timeZone)}${it.daysLeft !== null && it.open ? ` (${Math.ceil(it.daysLeft)} day${Math.ceil(it.daysLeft) === 1 ? '' : 's'} left)` : ''}` },
    ...stages.filter((s) => s.n).map((s) => ({ label: (STAGES as Record<string, { label: string }>)[s.s]?.label ?? s.s, value: n(s.n) })),
  ];
  const intro = kind === 'behind'
    ? `At the current pace (${it.pace} a day) the call would end with about ${n(it.forecast ?? it.total)} applications, below the target of ${n(it.target ?? 0)}. Consider sharing the call again or reminding partners.`
    : `${STATE_TEXT[it.state]}. ${n(it.week)} new application${it.week === 1 ? '' : 's'} in the last 7 days.`;
  const msg = await compose(db, {
    subject, heading: `${call.title} · ${call.reference}`, preheader: intro.slice(0, 140),
    body: [kind === 'test' ? 'This is a test of the alert, with this call’s real counts.' : '', intro, https ? '' : `Open the call’s analytics: ${link}`, 'For privacy, this email has counts only: no names, addresses or answers.'].filter(Boolean).join('\n\n'),
    details: { title: 'Intake', rows }, button: https ? { label: 'Open the analytics', url: link } : null,
    signature: 'You get this because you were chosen for this call’s alerts in AFCD Studio (Analytics → Monitoring).',
  });
  const text = [`${call.title} · ${call.reference}`, '', intro, '', ...rows.map((r) => `${r.label}: ${r.value}`), '', `Open the call’s analytics: ${link}`, '', 'For privacy, this email has counts only: no names, addresses or answers.'].join('\n');
  return { subject, ...msg, text };
}

async function send(db: DB, cfg: Config, call: Call, kind: 'weekly' | 'behind', now: Date) {
  const ok = new Set((await eligible(db, call)).map((u) => u.id));
  const ids = (call.monitoring?.recipients ?? []).filter((id) => ok.has(id));
  const to = ids.length ? await db.select({ email: users.email }).from(users).where(inArray(users.id, ids)) : [];
  const errors: string[] = [];
  if (to.length) {
    const m = await summary(db, cfg, call, kind, now);
    for (const u of to) { try { await MAIL.deliver(cfg, { to: u.email, ...m }); } catch (e) { errors.push((e as Error).message.slice(0, 200)); } }
  }
  const next: CallMonitoring = { ...call.monitoring, [kind === 'weekly' ? 'lastWeeklyAt' : 'lastBehindAt']: now.toISOString(), lastError: errors[0] ?? null };
  await db.update(applyCalls).set({ monitoring: next }).where(eq(applyCalls.id, call.id));
  await audit(db, null, errors.length && errors.length === to.length ? 'apply.alert_failed' : 'apply.alert_sent', { type: 'apply_call', id: call.id },
    `${kind === 'weekly' ? 'Weekly summary' : 'Behind-target warning'} of ${call.reference} to ${to.length - errors.length} of ${to.length} recipient${to.length === 1 ? '' : 's'}${errors.length ? `: ${errors[0]}` : ''}`);
  return to.length - errors.length;
}

/** Morocco-time weekday (0 = Sunday) and hour. */
function local(now: Date) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(now);
  return { day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.find((x) => x.type === 'weekday')!.value), hour: Number(p.find((x) => x.type === 'hour')!.value) };
}

/** Called by the scheduler: sends the alerts that are due. Never more than one weekly summary per call in six days, and
 *  one behind-target warning in three. */
export async function runAlerts(db: DB, cfg: Config, now = new Date()) {
  if (!MAIL.mailSettings(cfg).ready) return 0;
  const calls = (await db.select().from(applyCalls).where(eq(applyCalls.status, 'open'))).filter((c) => (c.monitoring?.recipients ?? []).length && (c.monitoring?.weekly || c.monitoring?.behind));
  const { day, hour } = local(now);
  let sent = 0;
  for (const c of calls) {
    const m = c.monitoring ?? {};
    const ago = (x?: string | null) => (x ? now.getTime() - new Date(x).getTime() : Infinity);
    if (m.weekly && day === 1 && hour >= 8 && ago(m.lastWeeklyAt) >= 6 * DAY) sent += await send(db, cfg, c, 'weekly', now);
    if (m.behind && m.target) {
      const fresh = (await db.select().from(applyCalls).where(eq(applyCalls.id, c.id)))[0];
      const it = await intake(db, fresh, now);
      if (it.state === 'behind' && it.daysLeft !== null && it.daysLeft <= 14 && ago(fresh.monitoring?.lastBehindAt) >= 3 * DAY) sent += await send(db, cfg, fresh, 'behind', now);
    }
  }
  return sent;
}

/** The weekly summary of this call, now, to the signed-in user only. */
export async function sendTest(db: DB, cfg: Config, me: Me, callId: string) {
  const call = await loadCall(db, callId);
  if (!MAIL.mailSettings(cfg).ready) throw new AppError(409, 'Set up email sending first (Settings → Email & SMTP).');
  const m = await summary(db, cfg, call, 'test', new Date());
  await MAIL.deliver(cfg, { to: me.email, ...m });
  await audit(db, me, 'apply.alert_test', { type: 'apply_call', id: call.id }, `Sent a test intake summary of ${call.reference} to themselves`);
  return { ok: true, to: me.email };
}
