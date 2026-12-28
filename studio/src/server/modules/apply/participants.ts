// AFCD Apply → a call's participants: the applicants whose "Selected" decision was approved, taken straight from their
// applications (nothing typed again), optionally with the waiting list. Studio shows them as a list to export or print;
// answers are written with the labels of the form version each person answered. Sensitive answers and files are left out.
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Actor } from '../../audit.ts';
import { audit } from '../../audit.ts';
import { applyAttendees, applyCalls, applyDecisions, applyFormVersions, applyGroups, applySubmissions } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { applicantField, type Field, type FormDef } from './engine.ts';
import { answer } from './export.ts';
import { columnsFor } from './responses.ts';
import { programOf } from './report.ts';

type Me = NonNullable<Actor>;
const S = applySubmissions;
const uuid = z.string().uuid();

export async function participants(db: DB, callId: string) {
  if (!uuid.safeParse(callId).success) throw new AppError(404, 'Call not found.');
  const [call] = await db.select({ id: applyCalls.id, reference: applyCalls.reference, title: applyCalls.title, timeZone: applyCalls.timeZone, places: applyCalls.places, location: applyCalls.location, projectId: applyCalls.projectId })
    .from(applyCalls).where(eq(applyCalls.id, callId));
  if (!call) throw new AppError(404, 'Call not found.');
  const { projectId, ...callOut } = call;
  const program = await programOf(db, projectId);   // its name and logo, for the printed sheet
  const columns = (await columnsFor(db, callId)).filter((c) => !c.system && !c.sensitive && c.kind !== 'file');
  const rows = await db.select().from(S).where(and(eq(S.callId, callId), isNull(S.deletedAt), inArray(S.status, ['selected', 'waitlisted']))).orderBy(asc(S.applicantName), asc(S.reference));
  // when each one's decision email went out (empty while not sent), so undoing a decision can warn about it first
  const mailed = new Map((rows.length ? await db.select({ sub: applyDecisions.submissionId, at: applyDecisions.notifiedAt }).from(applyDecisions)
    .where(and(inArray(applyDecisions.submissionId, rows.map((r) => r.id)), eq(applyDecisions.status, 'approved'))) : []).filter((x) => x.at).map((x) => [x.sub, x.at!.toISOString()]));
  const versions = rows.length ? await db.select({ id: applyFormVersions.id, definition: applyFormVersions.definition }).from(applyFormVersions).where(inArray(applyFormVersions.id, [...new Set(rows.map((r) => r.versionId))])) : [];
  const fieldOf = new Map(versions.map((v) => [v.id, new Map((v.definition as FormDef).pages.flatMap((p) => p.fields).map((f) => [f.id, f]))]));
  const out = rows.map((s) => {
    const fields = fieldOf.get(s.versionId);
    const values: Record<string, string> = {}, lists: Record<string, string[]> = {};   // lists: the answers of a tick-box question one by one, for the list's filter
    for (const c of columns) {
      const f = fields?.get(c.key) ?? ({ id: c.key, type: c.type ?? 'short_text', label: { en: c.label } } as Field);
      const raw = (s.answers as Record<string, unknown>)[c.key], v = answer(f, raw);
      if (c.kind === 'multi' && Array.isArray(raw) && raw.length) lists[c.key] = raw.map((x) => String(answer(f, [x])));
      values[c.key] = v instanceof Date ? v.toISOString().slice(0, 10) : v && typeof v === 'object' ? String(v.v ?? '') : String(v ?? '');
    }
    return { id: s.id, reference: s.reference, name: s.applicantName, email: s.applicantEmail, status: s.status as 'selected' | 'waitlisted', lang: s.lang, values, lists,
      scoreBp: s.scoreBp, scoreReviews: s.scoreReviews, decisionEmailAt: mailed.get(s.id) ?? null,   // the evaluation score (0–10000 = 0–100), from final reviews
      team: (s.team ?? []).map((m) => ({ key: m.key, name: m.name, email: m.email, phone: m.phone, age: m.age })) };
  });
  const [latest] = await db.select({ definition: applyFormVersions.definition }).from(applyFormVersions).where(eq(applyFormVersions.callId, callId)).orderBy(desc(applyFormVersions.number)).limit(1);
  const phone = latest ? applicantField(latest.definition as FormDef, 'phone') : undefined;
  // the Follow-up groups, to write to one of them: "<application>:<team member key>" → its group
  const groups = await db.select({ id: applyGroups.id, name: applyGroups.name }).from(applyGroups).where(and(eq(applyGroups.callId, callId), isNull(applyGroups.deletedAt))).orderBy(asc(applyGroups.position));
  const placed = groups.length ? await db.select({ sub: applyAttendees.submissionId, member: applyAttendees.memberKey, group: applyAttendees.groupId }).from(applyAttendees).where(and(eq(applyAttendees.callId, callId), inArray(applyAttendees.groupId, groups.map((g) => g.id)))) : [];
  return { groups, groupOf: Object.fromEntries(placed.filter((x) => x.sub).map((x) => [`${x.sub}:${x.member}`, x.group!])), call: callOut, program, phoneKey: phone && columns.some((c) => c.key === phone.id) ? phone.id : null, columns: columns.map(({ key, label, type, kind, options, page, removed }) => ({ key, label, type, kind, options: options?.map((o) => o.label.replace(/ \(old option\)$/, '')), page, removed: !!removed })),
    selected: out.filter((r) => r.status === 'selected'), waitlisted: out.filter((r) => r.status === 'waitlisted') };
}

/** Printing a list of named people is recorded like an export (who, when, how many, which columns). */
export async function recordPrint(db: DB, me: Me, callId: string, raw: unknown) {
  const b = z.object({ count: z.number().int().min(0).max(5000), columns: z.array(z.string().max(160)).max(60), waitlist: z.boolean() }).strict().safeParse(raw);
  if (!b.success || !uuid.safeParse(callId).success) throw new AppError(422, 'Say what is printed.');
  const [c] = await db.select({ reference: applyCalls.reference }).from(applyCalls).where(eq(applyCalls.id, callId));
  if (!c) throw new AppError(404, 'Call not found.');
  await audit(db, me, 'apply.participants.print', { type: 'apply_call', id: callId }, `Printed the participant list of ${c.reference} (${b.data.count} ${b.data.count === 1 ? 'person' : 'people'}${b.data.waitlist ? ', with the waiting list' : ''})`, b.data);
  return { ok: true };
}
