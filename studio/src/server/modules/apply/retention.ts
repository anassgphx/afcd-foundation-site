// AFCD Apply → data retention. Each call keeps its applications for a period after its deadline (6, 12, 24 or 36 months;
// 12 by default); people selected (alumni) are kept 5 years. Nothing is ever deleted or changed here: 30 days before the
// date Studio warns, and once it has passed the call is flagged "past retention", recorded once in the audit log, so the
// team can decide what to do. A manager can postpone a call's date with a reason (recorded).
import { and, count, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import { applyCalls, applySubmissions, type CallRetention } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { within } from './access.ts';

type Me = NonNullable<Actor>;
type Call = typeof applyCalls.$inferSelect;
export const RETENTION_MONTHS = [6, 12, 24, 36] as const;
export const ALUMNI_MONTHS = 60;
const WARN_DAYS = 30;
const DAY = 864e5;
const uuid = z.string().uuid();

const addMonths = (d: Date, m: number) => { const x = new Date(d); x.setUTCMonth(x.getUTCMonth() + m); return x; };
export type RetentionState = 'none' | 'ok' | 'soon' | 'past';
const stateOf = (due: Date | null, now: Date): RetentionState => (!due ? 'none' : due <= now ? 'past' : due.getTime() - now.getTime() <= WARN_DAYS * DAY ? 'soon' : 'ok');

/** When a call's applications pass their date. Before a deadline exists (or while the call still takes applications) there is none. */
export function datesOf(call: Pick<Call, 'closesAt' | 'status' | 'retentionMonths' | 'retention'>, _now?: Date) {
  const ended = !!call.closesAt && !['draft', 'changes_requested', 'in_review', 'approved', 'scheduled', 'open', 'paused'].includes(call.status);
  if (!call.closesAt || !ended) return { dueAt: null, alumniDueAt: null, normalDueAt: null };
  const normal = addMonths(call.closesAt, call.retentionMonths);
  const hold = call.retention?.holdUntil ? new Date(call.retention.holdUntil) : null;
  const dueAt = hold && hold > normal ? hold : normal;
  const alumni = addMonths(call.closesAt, ALUMNI_MONTHS);
  return { dueAt, alumniDueAt: hold && hold > alumni ? hold : alumni, normalDueAt: normal };
}

async function counts(db: DB, callId: string) {
  const live = and(eq(applySubmissions.callId, callId), isNull(applySubmissions.deletedAt));
  const [{ n: others }] = await db.select({ n: count() }).from(applySubmissions).where(and(live, ne(applySubmissions.status, 'selected')));
  const [{ n: alumni }] = await db.select({ n: count() }).from(applySubmissions).where(and(live, eq(applySubmissions.status, 'selected')));
  return { others, alumni };
}

export async function retentionOf(db: DB, call: Call, now = new Date()) {
  const d = datesOf(call, now);
  const n = await counts(db, call.id);
  const r = call.retention ?? {};
  return {
    months: call.retentionMonths, options: RETENTION_MONTHS, alumniMonths: ALUMNI_MONTHS,
    dueAt: d.dueAt, alumniDueAt: d.alumniDueAt, state: stateOf(d.dueAt, now), alumniState: stateOf(d.alumniDueAt, now),
    applications: n.others, alumni: n.alumni,
    hold: r.holdUntil ? { until: r.holdUntil, reason: r.holdReason ?? '', by: r.holdBy ?? '', at: r.holdAt ?? '' } : null,
    flaggedAt: r.flaggedAt ?? null, alumniFlaggedAt: r.alumniFlaggedAt ?? null,
  };
}

async function loadCall(db: DB, id: string) {
  if (!uuid.safeParse(id).success) throw new AppError(404, 'Call not found.');
  const [c] = await db.select().from(applyCalls).where(eq(applyCalls.id, id));
  if (!c) throw new AppError(404, 'Call not found.');
  return c;
}
export const getRetention = async (db: DB, id: string) => retentionOf(db, await loadCall(db, id));

export async function setRetentionMonths(db: DB, me: Me, id: string, raw: unknown) {
  const call = await loadCall(db, id);
  const b = z.object({ months: z.number().int().refine((m) => (RETENTION_MONTHS as readonly number[]).includes(m), 'Choose 6, 12, 24 or 36 months.') }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Choose the period.');
  if (b.data.months === call.retentionMonths) return retentionOf(db, call);
  const [next] = await db.update(applyCalls).set({ retentionMonths: b.data.months, retention: { ...call.retention, flaggedAt: null } }).where(eq(applyCalls.id, id)).returning();
  await audit(db, me, 'apply.retention', { type: 'apply_call', id }, `Retention of ${call.reference}: ${call.retentionMonths} → ${b.data.months} months after the deadline`, { from: call.retentionMonths, to: b.data.months });
  return retentionOf(db, next);
}

/** Postpones (or with until: null, cancels a postponement). A reason is required and kept. */
export async function postpone(db: DB, me: Me, id: string, raw: unknown) {
  const call = await loadCall(db, id);
  const b = z.object({ until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), reason: z.string().trim().max(1000) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Give a date (YYYY-MM-DD) and a reason.');
  if (b.data.reason.length < 3) throw new AppError(422, 'Give the reason: it is kept in the activity log.', [{ path: 'reason', message: 'Required' }]);
  const until = b.data.until ? new Date(`${b.data.until}T12:00:00Z`) : null;
  const { normalDueAt } = datesOf(call);
  if (until && (until.getTime() <= Date.now() || (normalDueAt && until <= normalDueAt))) throw new AppError(422, 'The new date must be later than today and than the normal retention date.', [{ path: 'until', message: 'Too early' }]);
  const r: CallRetention = until ? { ...call.retention, holdUntil: until.toISOString(), holdReason: b.data.reason, holdBy: me.email, holdAt: new Date().toISOString(), flaggedAt: null }
    : { ...call.retention, holdUntil: null, holdReason: undefined, holdBy: undefined, holdAt: undefined };
  const [next] = await db.update(applyCalls).set({ retention: r }).where(eq(applyCalls.id, id)).returning();
  await audit(db, me, 'apply.retention_postpone', { type: 'apply_call', id }, until ? `Postponed the retention date of ${call.reference} to ${b.data.until}` : `Cancelled the postponed retention date of ${call.reference}`, { until: b.data.until, reason: b.data.reason });
  return retentionOf(db, next);
}

/** For Apply's overview: every ended call whose date is near or past (within the user's programs). */
export async function retentionDue(db: DB, calls: string[] | null, now = new Date()) {
  const rows = await db.select().from(applyCalls).where(and(isNotNull(applyCalls.closesAt), inArray(applyCalls.status, ['closed', 'under_evaluation', 'completed', 'archived']), within(applyCalls.id, calls)));
  const out = [];
  for (const c of rows) {
    const d = datesOf(c, now); const st = stateOf(d.dueAt, now), ast = stateOf(d.alumniDueAt, now);
    if (st !== 'soon' && st !== 'past' && ast !== 'soon' && ast !== 'past') continue;
    const n = await counts(db, c.id);
    if (!n.others && !n.alumni) continue;
    out.push({ id: c.id, reference: c.reference, title: c.title, state: st, dueAt: d.dueAt, alumniState: ast, alumniDueAt: d.alumniDueAt, applications: n.others, alumni: n.alumni, held: !!c.retention?.holdUntil });
  }
  return out.sort((a, b) => (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0));
}

/** The daily job: raises each flag once, when a call's date has passed, and records it. Changes no application. */
export async function runRetention(db: DB, now = new Date()) {
  const rows = await db.select().from(applyCalls).where(and(isNotNull(applyCalls.closesAt), inArray(applyCalls.status, ['closed', 'under_evaluation', 'completed', 'archived'])));
  let flagged = 0;
  for (const c of rows) {
    const d = datesOf(c, now), r = c.retention ?? {};
    const next: CallRetention = { ...r };
    if (d.dueAt && d.dueAt <= now && !r.flaggedAt) {
      const n = await counts(db, c.id);
      next.flaggedAt = now.toISOString();
      if (n.others) await audit(db, null, 'apply.retention_due', { type: 'apply_call', id: c.id }, `${n.others} application${n.others === 1 ? '' : 's'} of ${c.reference} passed the retention date (${c.retentionMonths} months after the deadline). Nothing was deleted.`);
    }
    if (d.alumniDueAt && d.alumniDueAt <= now && !r.alumniFlaggedAt) {
      const n = await counts(db, c.id);
      next.alumniFlaggedAt = now.toISOString();
      if (n.alumni) await audit(db, null, 'apply.retention_due', { type: 'apply_call', id: c.id }, `${n.alumni} selected participant${n.alumni === 1 ? '' : 's'} of ${c.reference} passed the 5-year retention date. Nothing was deleted.`);
    }
    if (next.flaggedAt !== r.flaggedAt || next.alumniFlaggedAt !== r.alumniFlaggedAt) { await db.update(applyCalls).set({ retention: next }).where(eq(applyCalls.id, c.id)); flagged++; }
  }
  return flagged;
}
