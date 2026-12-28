// AFCD Apply, staff side of applications: a paginated, filtered list (never every application in the browser), the
// application with its answers in the form's order, audited file downloads, status changes (single or bulk, with a
// reason and a confirmed count) and eligibility corrections that keep the automatic result next to the staff one.
import { readFileSync, existsSync } from 'node:fs';
import { alias } from 'drizzle-orm/pg-core';
import { PEOPLE_SQL } from './team.ts';
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { APPLICATION_STATUSES, ELIGIBILITY, applyCalls, applyDecisions, applyDrafts, applyFiles, applyFormVersions, applyMessages, applySubmissionEvents, applySubmissions, users } from '../../db/schema.ts';
import { pastParticipant } from './alumni.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { filePath } from './files.ts';
import { STAGES } from './stages.ts';
import { applicantField, type FormDef } from './engine.ts';
import { autoStageEmail } from './messages.ts';
import { within } from './access.ts';
import { startedDraft } from './drafts.ts';

type Me = NonNullable<Actor>;
type Status = (typeof APPLICATION_STATUSES)[number];
const uuid = z.string().uuid();

export const STATUS_LABEL = Object.fromEntries(Object.entries(STAGES).map(([k, d]) => [k, d.label])) as Record<Status, string>;
/** The stages before a decision, in pipeline order. */
export const OPEN_STAGES: Status[] = ['submitted', 'eligibility_review', 'under_evaluation', 'shortlisted', 'interview'];
const OUTCOME_STAGES: Status[] = ['selected', 'waitlisted', 'not_selected'];
/** Moves staff can make directly: from any open stage to any other, or withdrawn; a withdrawn application back to any
 *  open stage; and a decided one reopened (back to an open stage, or withdrawn) with a reason, which sets its approved
 *  decision aside. Final outcomes (selected, waitlisted, not selected) only come from an approved decision
 *  (decisions.ts): someone proposes, someone else approves (or a Super Administrator, in one step), and nothing is sent
 *  to applicants. */
export const MOVES: Partial<Record<Status, Status[]>> = Object.fromEntries([
  ...OPEN_STAGES.map((s) => [s, [...OPEN_STAGES.filter((x) => x !== s), 'withdrawn']]),
  ['withdrawn', [...OPEN_STAGES]],
  ...OUTCOME_STAGES.map((s) => [s, [...OPEN_STAGES, 'withdrawn']]),
]);

// ---------------------------------------------------------------- List
const listSchema = z.object({
  call: z.string().uuid().optional(),
  // one status, or several separated by commas (a pipeline stage such as shortlisted,interview)
  status: z.string().max(200).transform((v) => [...new Set(v.split(',').map((x) => x.trim()).filter(Boolean))]).pipe(z.array(z.enum(APPLICATION_STATUSES)).max(APPLICATION_STATUSES.length)).optional(), eligibility: z.enum(ELIGIBILITY).optional(),
  bin: z.literal('1').optional(),   // 1 = only applications in the bin; otherwise the bin is left out
  team: z.enum(['individual', 'team']).optional(),   // applications with no team members, or with at least one
  q: z.string().trim().max(120).optional(), cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(10).max(100).default(50),
});
const enc = (d: Date, id: string) => Buffer.from(`${d.toISOString()}|${id}`).toString('base64url');
function dec(c: string) {
  const [iso, id] = Buffer.from(c, 'base64url').toString().split('|');
  if (!iso || !uuid.safeParse(id).success || Number.isNaN(Date.parse(iso))) throw new AppError(422, 'Bad page link.');
  return { at: new Date(iso), id };
}

/** Newest first, 50 at a time, keyset pagination on (submitted_at, id), which the indexes cover. */
export async function listSubmissions(db: DB, raw: Record<string, string | undefined>, calls: string[] | null = null) {
  const p = listSchema.safeParse(raw);
  if (!p.success) throw new AppError(422, 'Check the filters.');
  const f = p.data;
  const where: SQL[] = [f.bin ? isNotNull(applySubmissions.deletedAt) : isNull(applySubmissions.deletedAt)];
  if (f.call) where.push(eq(applySubmissions.callId, f.call));
  const sc = within(applySubmissions.callId, calls); if (sc) where.push(sc);
  if (f.status?.length) where.push(f.status.length === 1 ? eq(applySubmissions.status, f.status[0]) : inArray(applySubmissions.status, f.status));
  if (f.eligibility) where.push(eq(applySubmissions.eligibility, f.eligibility));
  if (f.team) where.push(f.team === 'team' ? sql`jsonb_array_length(${applySubmissions.team}) > 0` : sql`jsonb_array_length(${applySubmissions.team}) = 0`);
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    where.push(or(ilike(applySubmissions.reference, like), ilike(applySubmissions.applicantName, like), ilike(applySubmissions.applicantEmail, like), sql`${applySubmissions.team}::text ilike ${like}`)!);   // a team member's name or email finds their team
  }
  const base = and(...where);
  const page = f.cursor ? (() => { const c = dec(f.cursor!); return or(lt(applySubmissions.submittedAt, c.at), and(eq(applySubmissions.submittedAt, c.at), lt(applySubmissions.id, c.id))); })() : undefined;
  const rows = await db.select({
    id: applySubmissions.id, reference: applySubmissions.reference, applicantName: applySubmissions.applicantName, applicantEmail: applySubmissions.applicantEmail,
    status: applySubmissions.status, eligibility: applySubmissions.eligibility, overridden: sql<boolean>`${applySubmissions.eligibilityOverride} is not null`,
    submittedAt: applySubmissions.submittedAt, deletedAt: applySubmissions.deletedAt, lang: applySubmissions.lang, callId: applySubmissions.callId, callReference: applyCalls.reference, callTitle: applyCalls.title,
    past: pastParticipant(calls), teamSize: sql<number>`jsonb_array_length(${applySubmissions.team}) + 1`,
  }).from(applySubmissions).innerJoin(applyCalls, eq(applyCalls.id, applySubmissions.callId))
    .where(page ? (base ? and(base, page) : page) : base).orderBy(desc(applySubmissions.submittedAt), desc(applySubmissions.id)).limit(f.limit + 1);
  const [{ total, people }] = await db.select({ total: count(), people: sql<number>`coalesce(sum(jsonb_array_length(${applySubmissions.team}) + 1), 0)::int` }).from(applySubmissions).where(base);
  const more = rows.length > f.limit;
  const items = rows.slice(0, f.limit);
  return { items, total, people, next: more ? enc(items[items.length - 1].submittedAt, items[items.length - 1].id) : null };
}

/** Counts per call for the filters and the overview (never personal data). */
export async function submissionCounts(db: DB, callId?: string, calls: string[] | null = null) {
  const w = and(isNull(applySubmissions.deletedAt), callId ? eq(applySubmissions.callId, callId) : undefined, within(applySubmissions.callId, calls));
  const [{ deleted }] = await db.select({ deleted: count() }).from(applySubmissions).where(and(isNotNull(applySubmissions.deletedAt), callId ? eq(applySubmissions.callId, callId) : undefined, within(applySubmissions.callId, calls)));
  const byStatus = await db.select({ k: applySubmissions.status, n: count() }).from(applySubmissions).where(w).groupBy(applySubmissions.status);
  const [{ people: selectedPeople }] = await db.select({ people: PEOPLE_SQL }).from(applySubmissions).where(and(w, eq(applySubmissions.status, 'selected')));   // team members included, as in the Participants tab
  const byElig = await db.select({ k: applySubmissions.eligibility, n: count() }).from(applySubmissions).where(w).groupBy(applySubmissions.eligibility);
  const [{ drafts }] = await db.select({ drafts: count() }).from(applyDrafts).where(and(startedDraft(), callId ? eq(applyDrafts.callId, callId) : undefined, within(applyDrafts.callId, calls)));
  return { status: Object.fromEntries(byStatus.map((r) => [r.k, r.n])), eligibility: Object.fromEntries(byElig.map((r) => [r.k, r.n])), drafts, deleted, selectedPeople, total: byStatus.reduce((s, r) => s + r.n, 0) };
}

/** Applications per call and status, and drafts in progress per call: the Applicants table. Counts only, no personal data. */
export async function countsByCall(db: DB, calls: string[] | null = null) {
  const rows = await db.select({ call: applySubmissions.callId, k: applySubmissions.status, n: count() }).from(applySubmissions).where(and(isNull(applySubmissions.deletedAt), within(applySubmissions.callId, calls))).groupBy(applySubmissions.callId, applySubmissions.status);
  const drafts = await db.select({ call: applyDrafts.callId, n: count() }).from(applyDrafts).where(and(startedDraft(), within(applyDrafts.callId, calls))).groupBy(applyDrafts.callId);
  const out: Record<string, { status: Record<string, number>; total: number; drafts: number }> = {};
  const of = (id: string) => (out[id] ??= { status: {}, total: 0, drafts: 0 });
  for (const r of rows) { const o = of(r.call); o.status[r.k] = r.n; o.total += r.n; }
  for (const r of drafts) of(r.call).drafts = r.n;
  return out;
}

// ---------------------------------------------------------------- One application
async function load(db: DB, id: string) {
  if (!uuid.safeParse(id).success) throw new AppError(404, 'Application not found.');
  const [s] = await db.select().from(applySubmissions).where(eq(applySubmissions.id, id));
  if (!s) throw new AppError(404, 'Application not found.');
  return s;
}
/** Applications in the bin are read-only until restored. */
function live(s: typeof applySubmissions.$inferSelect) {
  if (s.deletedAt) throw new AppError(409, `${s.reference} is in the bin. Restore it first.`);
  return s;
}

export async function getSubmission(db: DB, id: string) {
  const s = await load(db, id);
  const [c] = await db.select({ id: applyCalls.id, reference: applyCalls.reference, title: applyCalls.title, status: applyCalls.status, timeZone: applyCalls.timeZone }).from(applyCalls).where(eq(applyCalls.id, s.callId));
  const [v] = await db.select({ number: applyFormVersions.number, definition: applyFormVersions.definition }).from(applyFormVersions).where(eq(applyFormVersions.id, s.versionId));
  const files = await db.select({ id: applyFiles.id, fieldId: applyFiles.fieldId, name: applyFiles.originalName, kind: applyFiles.kind, mime: applyFiles.mime, bytes: applyFiles.bytes, sha256: applyFiles.sha256, createdAt: applyFiles.createdAt })
    .from(applyFiles).where(eq(applyFiles.submissionId, s.id)).orderBy(asc(applyFiles.createdAt));
  const events = await db.select({ id: applySubmissionEvents.id, kind: applySubmissionEvents.kind, fromValue: applySubmissionEvents.fromValue, toValue: applySubmissionEvents.toValue, body: applySubmissionEvents.body,
    meta: applySubmissionEvents.meta, createdAt: applySubmissionEvents.createdAt, actorName: users.name }).from(applySubmissionEvents).leftJoin(users, eq(users.id, applySubmissionEvents.actorId))
    .where(eq(applySubmissionEvents.submissionId, s.id)).orderBy(desc(applySubmissionEvents.createdAt), desc(applySubmissionEvents.id)).limit(300);
  const proposer = alias(users, 'proposer'), decider = alias(users, 'decider');
  const decisions = await db.select({ id: applyDecisions.id, outcome: applyDecisions.outcome, status: applyDecisions.status, reason: applyDecisions.reason, decisionNote: applyDecisions.decisionNote,
    createdAt: applyDecisions.createdAt, decidedAt: applyDecisions.decidedAt, notifiedAt: applyDecisions.notifiedAt, proposedBy: applyDecisions.proposedBy, proposer: proposer.name, decider: decider.name })
    .from(applyDecisions).leftJoin(proposer, eq(proposer.id, applyDecisions.proposedBy)).leftJoin(decider, eq(decider.id, applyDecisions.decidedBy))
    .where(eq(applyDecisions.submissionId, s.id)).orderBy(desc(applyDecisions.createdAt));
  const [cx] = await db.select({ eligibility: applyCalls.eligibility, places: applyCalls.places }).from(applyCalls).where(eq(applyCalls.id, s.callId));
  const [{ n: selected }] = await db.select({ n: PEOPLE_SQL }).from(applySubmissions).where(and(eq(applySubmissions.callId, s.callId), eq(applySubmissions.status, 'selected'), isNull(applySubmissions.deletedAt)));   // people, not applications
  const { ipHash: _ip, idempotencyKey: _k, ...rest } = s;
  return { ...rest, call: { ...c, eligibility: cx?.eligibility ?? [], places: cx?.places ?? null, selected }, version: v, files, events, decisions, moves: MOVES[s.status] ?? [] };
}

/** Downloads one file of an application: signed in, permission checked by the route, recorded, always an attachment. */
export async function fileForDownload(db: DB, cfg: Config, me: Me, submissionId: string, fileId: string) {
  const s = await load(db, submissionId);
  if (!uuid.safeParse(fileId).success) throw new AppError(404, 'File not found.');
  const [f] = await db.select().from(applyFiles).where(and(eq(applyFiles.id, fileId), eq(applyFiles.submissionId, s.id)));
  if (!f || !existsSync(filePath(cfg, f.storageKey))) throw new AppError(404, 'File not found.');
  await db.insert(applySubmissionEvents).values({ submissionId: s.id, actorId: me.id, kind: 'download', meta: { file: f.id, name: f.originalName } });
  await audit(db, me, 'apply.file.download', { type: 'apply_submission', id: s.id }, `Downloaded a file of ${s.reference}`, { file: f.id });
  return { bytes: new Uint8Array(readFileSync(filePath(cfg, f.storageKey))), name: f.originalName, mime: f.mime };
}

// ---------------------------------------------------------------- Status
const statusSchema = z.object({ to: z.enum(APPLICATION_STATUSES), reason: z.string().trim().max(1000).default('') }).strict();

const FORWARD: Status[] = ['under_evaluation', 'shortlisted', 'interview'];
async function move(tx: DB, me: Me, s: typeof applySubmissions.$inferSelect, to: Status, reason: string, opts: { quiet?: boolean } = {}) {
  live(s);
  if (!(MOVES[s.status] ?? []).includes(to)) throw new AppError(409, `${s.reference}: cannot move from ${STATUS_LABEL[s.status]} to ${STATUS_LABEL[to]}.`);
  // an application marked ineligible moves forward only with a recorded reason (an override); it never becomes eligible by moving
  if (s.eligibility === 'ineligible' && FORWARD.includes(to) && reason.trim().length < 3) throw new AppError(422, `${s.reference} is marked ineligible: give the reason for moving it forward anyway.`);
  // reopening a decided application: its approved decision no longer stands (kept in the history, marked withdrawn)
  if (OUTCOME_STAGES.includes(s.status)) {
    if (reason.trim().length < 3) throw new AppError(422, `${s.reference} has a decision (${STATUS_LABEL[s.status]}): give the reason for reopening it.`);
    await tx.update(applyDecisions).set({ status: 'withdrawn', decidedBy: me.id, decidedAt: new Date(), decisionNote: `Reopened: ${reason.trim()}`.slice(0, 2000) })
      .where(and(eq(applyDecisions.submissionId, s.id), eq(applyDecisions.status, 'approved')));
  }
  await tx.update(applySubmissions).set({ status: to, updatedAt: new Date() }).where(eq(applySubmissions.id, s.id));
  await tx.insert(applySubmissionEvents).values({ submissionId: s.id, actorId: me.id, kind: 'status', fromValue: s.status, toValue: to, body: reason });
  if (!opts.quiet) await autoStageEmail(tx, me, s, to);   // when the call sends this stage's email automatically
}

export async function setStatus(db: DB, me: Me, id: string, raw: unknown) {
  const b = statusSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose the new status.');
  if (b.data.to === 'withdrawn' && b.data.reason.length < 3) throw new AppError(422, 'Say why the application is withdrawn.');
  return db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const [s] = await t2.select().from(applySubmissions).where(eq(applySubmissions.id, (await load(t2, id)).id)).for('update');
    await move(t2, me, s, b.data.to, b.data.reason);
    await audit(tx, me, 'apply.submission.status', { type: 'apply_submission', id: s.id }, `${s.reference}: ${STATUS_LABEL[s.status]} → ${STATUS_LABEL[b.data.to]}`, b.data.reason ? { reason: b.data.reason } : undefined);
    return { status: b.data.to };
  });
}

/** Undo a final decision (selected, waiting list, not selected): the application goes back to the stage it was in
 *  before the decision (from its history; Shortlisted when that is unknown), the approved decision is set aside (kept
 *  in the history, marked withdrawn) and a decision email still waiting in the queue is cancelled. Nothing is sent:
 *  the result says whether the decision email had already gone out, so staff can contact the person themselves.
 *  A team goes back together (the team is part of its application). */
export async function undoDecision(db: DB, me: Me, id: string, raw: unknown) {
  const b = z.object({ reason: z.string().trim().min(3, 'Give the reason for the record.').max(1000) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Give the reason for the record.');
  return db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const [s] = await t2.select().from(applySubmissions).where(eq(applySubmissions.id, (await load(t2, id)).id)).for('update');
    if (!OUTCOME_STAGES.includes(s.status)) throw new AppError(409, `${s.reference} has no final decision to undo (it is ${STATUS_LABEL[s.status]}).`);
    const [ev] = await t2.select({ from: applySubmissionEvents.fromValue }).from(applySubmissionEvents)
      .where(and(eq(applySubmissionEvents.submissionId, s.id), eq(applySubmissionEvents.kind, 'status'), eq(applySubmissionEvents.toValue, s.status)))
      .orderBy(desc(applySubmissionEvents.createdAt)).limit(1);
    const back: Status = ev?.from && OPEN_STAGES.includes(ev.from as Status) ? ev.from as Status : 'shortlisted';
    const [dec] = await t2.select({ id: applyDecisions.id, notifiedAt: applyDecisions.notifiedAt }).from(applyDecisions)
      .where(and(eq(applyDecisions.submissionId, s.id), eq(applyDecisions.status, 'approved'))).orderBy(desc(applyDecisions.decidedAt)).limit(1);
    await move(t2, me, s, back, `Decision undone: ${b.data.reason}`, { quiet: true });
    const cancelled = dec ? await t2.update(applyMessages).set({ status: 'cancelled', lastError: 'Not sent: the decision was undone.', updatedAt: new Date() })
      .where(and(eq(applyMessages.decisionId, dec.id), inArray(applyMessages.status, ['queued']))).returning({ id: applyMessages.id }) : [];
    const team = Array.isArray(s.team) ? s.team.length : 0;
    await audit(tx, me, 'apply.decision.undo', { type: 'apply_submission', id: s.id }, `${s.reference}: ${STATUS_LABEL[s.status]} undone → ${STATUS_LABEL[back]}${team ? ` (team of ${team + 1})` : ''}`, { reason: b.data.reason });
    return { reference: s.reference, from: s.status, to: back, people: 1 + team, emailSentAt: dec?.notifiedAt ?? null, cancelledEmails: cancelled.length };
  });
}

/** Bulk status change. `confirm` must equal the number of applications, so a stale or mistaken selection cannot slip
 *  through; all or none move, and each move is recorded on its application with the reason. */
export async function bulkStatus(db: DB, me: Me, raw: unknown) {
  const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), to: z.enum(APPLICATION_STATUSES), reason: z.string().trim().min(3, 'Give a reason for the record.').max(1000), confirm: z.number().int() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the selection.');
  const ids = [...new Set(b.data.ids)];
  if (b.data.confirm !== ids.length) throw new AppError(422, `Confirm the number of applications (${ids.length}).`);
  return db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const rows = await t2.select().from(applySubmissions).where(inArray(applySubmissions.id, ids)).for('update');
    if (rows.length !== ids.length) throw new AppError(404, 'Some applications no longer exist. Reload and try again.');
    for (const s of rows) await move(t2, me, s, b.data.to, b.data.reason);
    await audit(tx, me, 'apply.submission.bulk_status', { type: 'apply_submission' }, `${rows.length} application(s) → ${STATUS_LABEL[b.data.to]}`, { ids, reason: b.data.reason });
    return { moved: rows.length };
  });
}

// ---------------------------------------------------------------- Eligibility
/** Staff correct the automatic result (never replace it): the override is stored with who, when and why, and can be
 *  removed to go back to the automatic result. Nothing here rejects an applicant. */
export async function setEligibility(db: DB, me: Me, id: string, raw: unknown) {
  const b = z.union([z.object({ result: z.enum(ELIGIBILITY), reason: z.string().trim().min(3, 'Explain the correction.').max(1000) }).strict(), z.object({ clear: z.literal(true) }).strict()]).safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Choose a result and explain it.');
  const s = live(await load(db, id));
  const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, me.id));
  const before = s.eligibility;
  if ('clear' in b.data) {
    await db.update(applySubmissions).set({ eligibility: s.eligibilityAuto.result, eligibilityOverride: null, updatedAt: new Date() }).where(eq(applySubmissions.id, s.id));
    await db.insert(applySubmissionEvents).values({ submissionId: s.id, actorId: me.id, kind: 'eligibility', fromValue: before, toValue: s.eligibilityAuto.result, body: 'Back to the automatic result' });
  } else {
    const o = { result: b.data.result, reason: b.data.reason, by: me.id, byName: u?.name ?? me.email, at: new Date().toISOString() };
    await db.update(applySubmissions).set({ eligibility: b.data.result, eligibilityOverride: o, updatedAt: new Date() }).where(eq(applySubmissions.id, s.id));
    await db.insert(applySubmissionEvents).values({ submissionId: s.id, actorId: me.id, kind: 'eligibility', fromValue: before, toValue: b.data.result, body: b.data.reason });
  }
  await audit(db, me, 'apply.submission.eligibility', { type: 'apply_submission', id: s.id }, `${s.reference}: eligibility ${before} → ${'clear' in b.data ? `${s.eligibilityAuto.result} (automatic)` : b.data.result}`);
  return { ok: true };
}

/** Bulk eligibility: the same staff assessment, with its reason, on every chosen application; all or none, each recorded. */
export async function bulkEligibility(db: DB, me: Me, raw: unknown) {
  const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), result: z.enum(ELIGIBILITY), reason: z.string().trim().min(3, 'Explain the assessment.').max(1000), confirm: z.number().int() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Choose a result and explain it.');
  const ids = [...new Set(b.data.ids)];
  if (b.data.confirm !== ids.length) throw new AppError(422, `Confirm the number of applications (${ids.length}).`);
  const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, me.id));
  return db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const rows = await t2.select().from(applySubmissions).where(inArray(applySubmissions.id, ids)).for('update');
    if (rows.length !== ids.length) throw new AppError(404, 'Some applications no longer exist. Reload and try again.');
    rows.forEach(live);
    const at = new Date();
    const o = { result: b.data.result, reason: b.data.reason, by: me.id, byName: u?.name ?? me.email, at: at.toISOString() };
    for (const s of rows) {
      await t2.update(applySubmissions).set({ eligibility: b.data.result, eligibilityOverride: o, updatedAt: at }).where(eq(applySubmissions.id, s.id));
      await t2.insert(applySubmissionEvents).values({ submissionId: s.id, actorId: me.id, kind: 'eligibility', fromValue: s.eligibility, toValue: b.data.result, body: b.data.reason });
    }
    await audit(tx, me, 'apply.submission.bulk_eligibility', { type: 'apply_submission' }, `${rows.length} application(s): eligibility → ${b.data.result}`, { ids, reason: b.data.reason });
    return { updated: rows.length };
  });
}

export async function addNote(db: DB, me: Me, id: string, raw: unknown) {
  const b = z.object({ body: z.string().trim().min(1).max(5000) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Write the note.');
  const s = live(await load(db, id));
  await db.insert(applySubmissionEvents).values({ submissionId: s.id, actorId: me.id, kind: 'note', body: b.data.body });
  await audit(db, me, 'apply.submission.note', { type: 'apply_submission', id: s.id }, `Note on ${s.reference}`);   // never the note text
  return { ok: true };
}

/** Saving or printing one application as a document is recorded like an export (who, when, with sensitive answers or not). */
export async function recordPrint(db: DB, me: Me, id: string, raw: unknown) {
  const b = z.object({ sensitive: z.boolean() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Say whether sensitive answers are included.');
  const s = await load(db, id);
  await audit(db, me, 'apply.submission.print', { type: 'apply_submission', id: s.id }, `Printed ${s.reference} as a document${b.data.sensitive ? ', with sensitive answers' : ''}`, b.data);
  return { ok: true };
}

// ---------------------------------------------------------------- Correcting the applicant's details
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;
const PHONE_RE = /^\+?[0-9][0-9 ().-]{5,24}$/;
const correctSchema = z.object({ name: z.string().trim().min(2, 'Write the full name.').max(200).optional(), email: z.string().trim().toLowerCase().max(200).optional(),
  phone: z.string().trim().max(40).optional(), reason: z.string().trim().min(3, 'Say why (for the record).').max(1000) }).strict();

/** Staff correct the applicant's name, email or phone (a typo, a changed number). The answer in the application changes
 *  with it, the previous value is kept in the activity, emails still waiting to be sent go to the corrected address, and
 *  the audit log records which details changed (never the values). Not while the application is in the bin. */
export async function correctApplicant(db: DB, me: Me, id: string, raw: unknown) {
  const b = correctSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, 'Some fields need attention.', b.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  if (b.data.email !== undefined && !EMAIL_RE.test(b.data.email)) throw new AppError(422, 'Enter a valid email address.', [{ path: 'email', message: 'Enter a valid email address.' }]);
  if (b.data.phone !== undefined && b.data.phone !== '' && !PHONE_RE.test(b.data.phone)) throw new AppError(422, 'Enter a valid phone number.', [{ path: 'phone', message: 'Enter a valid phone number.' }]);
  const s = live(await load(db, id));
  const [v] = await db.select({ definition: applyFormVersions.definition }).from(applyFormVersions).where(eq(applyFormVersions.id, s.versionId));
  const def = v.definition as unknown as FormDef;
  const answers = { ...(s.answers as Record<string, unknown>) };
  const changes: Record<string, { from: string; to: string }> = {};
  for (const role of ['name', 'email', 'phone'] as const) {
    const to = b.data[role];
    if (to === undefined) continue;
    const f = applicantField(def, role);
    const from = role === 'name' ? s.applicantName : role === 'email' ? s.applicantEmail : f && typeof answers[f.id] === 'string' ? String(answers[f.id]) : '';
    if (from === to) continue;
    if (!f && role === 'phone') throw new AppError(422, 'This form has no phone question to correct.', [{ path: 'phone', message: 'No phone question.' }]);
    if (f) { if (to === '') delete answers[f.id]; else answers[f.id] = to; }
    changes[role] = { from, to };
  }
  const fields = Object.keys(changes);
  if (!fields.length) throw new AppError(422, 'Nothing changed.');
  await db.transaction(async (tx) => {
    await tx.update(applySubmissions).set({ answers, ...(changes.name ? { applicantName: changes.name.to } : {}), ...(changes.email ? { applicantEmail: changes.email.to } : {}), updatedAt: new Date() })
      .where(eq(applySubmissions.id, s.id));
    // an applicant changing their application right now works on a copy: correct it too, or submitting it would bring the
    // old value back (the new revision makes an open window reload first)
    const fixed = Object.keys(changes).map((r) => applicantField(def, r as 'name' | 'email' | 'phone')).filter((f) => !!f);
    if (s.draftId && fixed.length) {
      const [copy] = await tx.select({ id: applyDrafts.id, answers: applyDrafts.answers }).from(applyDrafts).where(and(eq(applyDrafts.id, s.draftId), eq(applyDrafts.status, 'editing'))).for('update');
      if (copy) {
        const next = { ...(copy.answers as Record<string, unknown>) };
        for (const f of fixed) { if (answers[f.id] === undefined) delete next[f.id]; else next[f.id] = answers[f.id]; }
        await tx.update(applyDrafts).set({ answers: next, rev: sql`${applyDrafts.rev} + 1` }).where(eq(applyDrafts.id, copy.id));
      }
    }
    if (changes.email) await tx.update(applyMessages).set({ toEmail: changes.email.to }).where(and(eq(applyMessages.submissionId, s.id), eq(applyMessages.memberKey, ''), eq(applyMessages.status, 'queued')));
    await tx.insert(applySubmissionEvents).values({ submissionId: s.id, actorId: me.id, kind: 'corrected', body: b.data.reason, meta: { changes } });
    await audit(tx, me, 'apply.submission.correct', { type: 'apply_submission', id: s.id }, `Corrected the ${fields.join(', ')} of ${s.reference}`, { fields });   // never the values
  });
  return { ok: true, changed: fields };
}

// ---------------------------------------------------------------- Bin
/** Delete = move to the bin. Nothing is erased: answers, files, reviews, decisions and history stay, and Restore puts the
 *  application back where it was. While in the bin it is left out of lists, counts, reviews and emails, and emails still
 *  waiting to go to this applicant are cancelled (they are not re-queued on restore). */
export async function deleteSubmission(db: DB, me: Me, id: string, raw: unknown) {
  const b = z.object({ reason: z.string().trim().max(1000).default('') }).strict().safeParse(raw ?? {});
  if (!b.success) throw new AppError(422, 'Check the reason.');
  return db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const [s] = await t2.select().from(applySubmissions).where(eq(applySubmissions.id, (await load(t2, id)).id)).for('update');
    if (s.deletedAt) throw new AppError(409, `${s.reference} is already in the bin.`);
    const at = new Date();
    await t2.update(applySubmissions).set({ deletedAt: at, deletedBy: me.id, updatedAt: at }).where(eq(applySubmissions.id, s.id));
    const cancelled = await t2.update(applyMessages).set({ status: 'cancelled', updatedAt: at })
      .where(and(eq(applyMessages.submissionId, s.id), or(eq(applyMessages.status, 'queued'), eq(applyMessages.status, 'failed')))).returning({ id: applyMessages.id });
    await t2.insert(applySubmissionEvents).values({ submissionId: s.id, actorId: me.id, kind: 'deleted', body: b.data.reason, meta: cancelled.length ? { cancelledEmails: cancelled.length } : null });
    await audit(tx, me, 'apply.submission.delete', { type: 'apply_submission', id: s.id }, `${s.reference} moved to the bin`, { reason: b.data.reason || undefined, cancelledEmails: cancelled.length });
    return { ok: true, cancelledEmails: cancelled.length };
  });
}

export async function restoreSubmission(db: DB, me: Me, id: string) {
  return db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const [s] = await t2.select().from(applySubmissions).where(eq(applySubmissions.id, (await load(t2, id)).id)).for('update');
    if (!s.deletedAt) throw new AppError(409, `${s.reference} is not in the bin.`);
    await t2.update(applySubmissions).set({ deletedAt: null, deletedBy: null, updatedAt: new Date() }).where(eq(applySubmissions.id, s.id));
    await t2.insert(applySubmissionEvents).values({ submissionId: s.id, actorId: me.id, kind: 'restored' });
    await audit(tx, me, 'apply.submission.restore', { type: 'apply_submission', id: s.id }, `${s.reference} restored from the bin`);
    return { ok: true };
  });
}
