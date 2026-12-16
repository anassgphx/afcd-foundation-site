// AFCD Apply → alumni: the people whose "Selected" decision was approved, linked across calls and programs by their email
// address (lower-cased at submission). Three uses: an application shows the same person's other applications; the
// Alumni page lists everyone ever selected; a call's participants can join the mailing list, but only those who ticked
// the form's newsletter question, with that agreement recorded as their consent. A user limited to some programs never
// sees, or learns about, applications outside them.
import { and, asc, desc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import { audit, type Actor } from '../../audit.ts';
import { applyCalls, applyFormVersions, applySubmissions, newsletterSubscribers, projects, type Consent } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { toCsv } from '../forms/service.ts';
import { EMAIL } from '../mailing/service.ts';
import { applicantField, t, type FormDef } from './engine.ts';
import { within } from './access.ts';

type Me = NonNullable<Actor>;
const S = applySubmissions;
const uuid = z.string().uuid();
const ZONE = 'Africa/Casablanca';
/** The year a cohort is filed under: the call's closing date, else the application's (Morocco time). */
const yearOf = sql<number>`extract(year from coalesce(${applyCalls.closesAt}, ${S.submittedAt}) at time zone ${ZONE})::int`;

/** SQL for list rows: this application's applicant was selected in another call the user can see. */
export function pastParticipant(calls: string[] | null): SQL<boolean> {
  const scope = calls === null ? sql`` : calls.length ? sql` and o.call_id in (${sql.join(calls.map((c) => sql`${c}`), sql`, `)})` : sql` and false`;
  // written out in full: drizzle leaves the table name off columns in a one-table query, which would bind them to "o"
  return sql<boolean>`("apply_submissions"."applicant_email" <> '' and exists (select 1 from apply_submissions o where o.applicant_email = "apply_submissions"."applicant_email"
    and o.call_id <> "apply_submissions"."call_id" and o.status = 'selected' and o.deleted_at is null${scope}))`;
}

// ---------------------------------------------------------------- one person's other applications
export async function related(db: DB, id: string, calls: string[] | null) {
  if (!uuid.safeParse(id).success) throw new AppError(404, 'Application not found.');
  const [s] = await db.select({ id: S.id, email: S.applicantEmail }).from(S).where(eq(S.id, id));
  if (!s) throw new AppError(404, 'Application not found.');
  if (!s.email) return { items: [], selected: 0 };
  const items = await db.select({ id: S.id, reference: S.reference, status: S.status, submittedAt: S.submittedAt, callId: S.callId, callReference: applyCalls.reference, callTitle: applyCalls.title, program: projects.name, year: yearOf })
    .from(S).innerJoin(applyCalls, eq(applyCalls.id, S.callId)).leftJoin(projects, eq(projects.id, applyCalls.projectId))
    .where(and(eq(S.applicantEmail, s.email), ne(S.id, s.id), isNull(S.deletedAt), within(S.callId, calls))).orderBy(desc(S.submittedAt)).limit(50);
  return { items, selected: items.filter((x) => x.status === 'selected').length };
}

// ---------------------------------------------------------------- the Alumni page
const listSchema = z.object({ program: z.string().max(40).optional(), year: z.coerce.number().int().min(2000).max(2100).optional(), q: z.string().trim().max(120).optional(), town: z.string().trim().max(80).optional() });
type Cohort = { submissionId: string; reference: string; callId: string; callReference: string; callTitle: string; programKey: string; program: string; year: number };
export type Alumnus = { email: string; name: string; lang: string; town: string; cohorts: Cohort[]; applications: number; latest: string };
/** A town as people type it: spaces tidied, each word capitalised, so "casablanca " and "Casablanca" are one town. */
const townOf = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr').replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase()).slice(0, 80);

async function alumniRows(db: DB, raw: Record<string, string | undefined>, calls: string[] | null) {
  const p = listSchema.safeParse(raw);
  if (!p.success) throw new AppError(422, 'Check the filters.');
  const f = p.data;
  const where = and(eq(S.status, 'selected'), isNull(S.deletedAt), ne(S.applicantEmail, ''), within(S.callId, calls),
    f.program ? (f.program === 'none' ? isNull(applyCalls.projectId) : uuid.safeParse(f.program).success ? eq(applyCalls.projectId, f.program) : sql`false`) : undefined,
    f.year ? sql`${yearOf} = ${f.year}` : undefined);
  const rows = await db.select({ id: S.id, reference: S.reference, email: S.applicantEmail, name: S.applicantName, lang: S.lang, submittedAt: S.submittedAt, callId: S.callId, versionId: S.versionId, answers: S.answers,
    callReference: applyCalls.reference, callTitle: applyCalls.title, projectId: applyCalls.projectId, program: projects.name, year: yearOf })
    .from(S).innerJoin(applyCalls, eq(applyCalls.id, S.callId)).leftJoin(projects, eq(projects.id, applyCalls.projectId)).where(where).orderBy(asc(S.submittedAt)).limit(20000);
  // the town: each form version's question marked (or recognised) as the applicant's town
  const vids = [...new Set(rows.map((r) => r.versionId))];
  const townQ = new Map((vids.length ? await db.select({ id: applyFormVersions.id, definition: applyFormVersions.definition }).from(applyFormVersions).where(inArray(applyFormVersions.id, vids)) : [])
    .map((v) => [v.id, applicantField(v.definition as FormDef, 'city')]));
  const townIn = (r: (typeof rows)[number]) => { const q = townQ.get(r.versionId); const v = q ? (r.answers as Record<string, unknown>)[q.id] : undefined; if (typeof v !== 'string' || !v.trim()) return '';
    return townOf(q!.type === 'single_choice' ? (q!.config?.options?.find((o) => o.value === v)?.label.en ?? v) : v); };
  const people = new Map<string, Alumnus>();
  for (const r of rows) {
    const a = people.get(r.email) ?? { email: r.email, name: '', lang: r.lang, town: '', cohorts: [], applications: 0, latest: '' };
    people.set(r.email, a);
    // the most recent application gives the name and language (people correct them over time)
    if (r.name) a.name = r.name; a.lang = r.lang; a.latest = r.submittedAt.toISOString();
    const town = townIn(r); if (town) a.town = town;
    a.cohorts.push({ submissionId: r.id, reference: r.reference, callId: r.callId, callReference: r.callReference, callTitle: r.callTitle, programKey: r.projectId ?? 'none', program: r.program ?? 'No program', year: r.year });
  }
  let list = [...people.values()];
  // the towns offered: those of everyone matching the program and year (whatever town or name is searched)
  const towns = [...new Set(list.map((a) => a.town).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
  if (f.town) list = list.filter((a) => a.town === f.town);
  if (f.q) { const q = f.q.toLowerCase(); list = list.filter((a) => a.name.toLowerCase().includes(q) || a.email.includes(q)); }
  // how many applications each person made in all (calls the user can see), to spot people who keep coming back
  if (list.length) {
    const emails = list.map((a) => a.email);
    const counts = new Map<string, number>();
    for (let i = 0; i < emails.length; i += 1000) {
      for (const r of await db.select({ email: S.applicantEmail, n: sql<number>`count(*)::int` }).from(S).where(and(inArray(S.applicantEmail, emails.slice(i, i + 1000)), isNull(S.deletedAt), within(S.callId, calls))).groupBy(S.applicantEmail)) counts.set(r.email, r.n);
    }
    for (const a of list) a.applications = counts.get(a.email) ?? a.cohorts.length;
  }
  list.sort((a, b) => b.latest.localeCompare(a.latest) || a.name.localeCompare(b.name));
  return { list, towns };
}

export async function listAlumni(db: DB, raw: Record<string, string | undefined>, calls: string[] | null) {
  const { list: people, towns } = await alumniRows(db, raw, calls);
  // the filters offered: every program and year that has someone selected (whatever is filtered now)
  const facets = await db.select({ key: sql<string>`coalesce(${applyCalls.projectId}::text, 'none')`, program: projects.name, year: yearOf, n: sql<number>`count(distinct ${S.applicantEmail})::int` })
    .from(S).innerJoin(applyCalls, eq(applyCalls.id, S.callId)).leftJoin(projects, eq(projects.id, applyCalls.projectId))
    .where(and(eq(S.status, 'selected'), isNull(S.deletedAt), ne(S.applicantEmail, ''), within(S.callId, calls))).groupBy(sql`1`, projects.name, sql`3`);
  const programs = new Map<string, { key: string; name: string }>(); const years = new Set<number>();
  for (const r of facets) { programs.set(r.key, { key: r.key, name: r.program ?? 'No program' }); years.add(r.year); }
  return { people, total: people.length, repeat: people.filter((p) => p.cohorts.length > 1).length,
    programs: [...programs.values()].sort((a, b) => a.name.localeCompare(b.name)), years: [...years].sort((a, b) => b - a), towns,
    calls: new Set(people.flatMap((p) => p.cohorts.map((c) => c.callId))).size, since: people.length ? Math.min(...people.flatMap((p) => p.cohorts.map((c) => c.year))) : null };
}

/** The alumni list as CSV: names and emails of people, so it needs exporting rights and is written to the audit log. */
export async function exportAlumni(db: DB, me: Me, raw: Record<string, string | undefined>, calls: string[] | null) {
  const { list: people } = await alumniRows(db, raw, calls);
  const csv = toCsv(['Name', 'Email', 'Language', 'Town', 'Programs', 'Cohorts', 'Times selected', 'Applications'],
    people.map((p) => [p.name, p.email, p.lang, p.town, [...new Set(p.cohorts.map((c) => c.program))].join('; '), p.cohorts.map((c) => `${c.callTitle} (${c.callReference}, ${c.year})`).join('; '), String(p.cohorts.length), String(p.applications)]));
  await audit(db, me, 'apply.alumni.export', { type: 'apply_alumni' }, `Exported the alumni list (${people.length} ${people.length === 1 ? 'person' : 'people'})`, { filters: { program: raw.program ?? null, year: raw.year ?? null, town: raw.town ?? null, q: raw.q ? 'yes' : null } });
  return csv;
}
export async function recordAlumniPrint(db: DB, me: Me, raw: unknown) {
  const b = z.object({ count: z.number().int().min(0).max(20000) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Say what is printed.');
  await audit(db, me, 'apply.alumni.print', { type: 'apply_alumni' }, `Printed the alumni list (${b.data.count} ${b.data.count === 1 ? 'person' : 'people'})`, b.data);
  return { ok: true };
}

// ---------------------------------------------------------------- a call's participants → the mailing list
const NL = newsletterSubscribers;
const tagOf = (ref: string) => ref.toLowerCase().replace(/[^\p{L}\p{N} _-]+/gu, '-').replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 40);

/** Who of the call's selected participants would join the mailing list, and why the others would not. With dryRun false,
 *  adds them: new people are subscribed with their application's agreement as consent; people already on the list only
 *  get the tags; people who unsubscribed are never brought back. Tagged "alumni" and the call's reference. */
export async function participantsToMailing(db: DB, me: Me, callId: string, raw: unknown) {
  const b = z.object({ dryRun: z.boolean().default(true) }).strict().safeParse(raw ?? {});
  if (!b.success || !uuid.safeParse(callId).success) throw new AppError(422, 'Check the request.');
  const [call] = await db.select({ id: applyCalls.id, reference: applyCalls.reference, title: applyCalls.title }).from(applyCalls).where(eq(applyCalls.id, callId));
  if (!call) throw new AppError(404, 'Call not found.');
  const rows = await db.select({ id: S.id, reference: S.reference, email: S.applicantEmail, name: S.applicantName, lang: S.lang, answers: S.answers, submittedAt: S.submittedAt, versionId: S.versionId })
    .from(S).where(and(eq(S.callId, callId), eq(S.status, 'selected'), isNull(S.deletedAt))).orderBy(asc(S.submittedAt));
  const versions = rows.length ? await db.select({ id: applyFormVersions.id, definition: applyFormVersions.definition }).from(applyFormVersions).where(inArray(applyFormVersions.id, [...new Set(rows.map((r) => r.versionId))])) : [];
  const question = new Map(versions.map((v) => [v.id, applicantField(v.definition as FormDef, 'newsletter')]));
  const tags = ['alumni', tagOf(call.reference)].filter(Boolean);
  const report = { participants: rows.length, noQuestion: !versions.some((v) => question.get(v.id)), add: 0, tag: 0, already: 0, declined: 0, unsubscribed: 0, noEmail: 0 };
  const plan: { kind: 'add' | 'tag'; row: (typeof rows)[number]; label: string; sub?: { id: string; tags: string[] } }[] = [];
  const seen = new Set<string>();
  const emails = rows.map((r) => r.email).filter(Boolean);
  const subs = new Map((emails.length ? await db.select({ id: NL.id, email: NL.email, status: NL.status, tags: NL.tags }).from(NL).where(inArray(NL.email, emails)) : []).map((s) => [s.email, s]));
  for (const r of rows) {
    if (!r.email || !EMAIL.test(r.email) || seen.has(r.email)) { if (!r.email || !EMAIL.test(r.email)) report.noEmail++; continue; }
    seen.add(r.email);
    const q = question.get(r.versionId);
    if (!q || (r.answers as Record<string, unknown>)[q.id] !== true) { report.declined++; continue; }
    const s = subs.get(r.email);
    if (s?.status === 'unsubscribed') { report.unsubscribed++; continue; }
    if (s) { if (tags.every((x) => s.tags.includes(x))) { report.already++; continue; } report.tag++; plan.push({ kind: 'tag', row: r, label: t(q.label), sub: s }); continue; }
    report.add++; plan.push({ kind: 'add', row: r, label: t(q.label) });
  }
  if (b.data.dryRun || !plan.length) return { ...report, dryRun: b.data.dryRun, tags };
  const now = new Date();
  await db.transaction(async (tx) => {
    for (const p of plan) {
      if (p.kind === 'tag') { await tx.update(NL).set({ tags: [...new Set([...p.sub!.tags, ...tags])].slice(0, 20), updatedAt: now }).where(eq(NL.id, p.sub!.id)); continue; }
      const r = p.row;
      const consent: Consent = { method: 'application', at: r.submittedAt.toISOString(), form: call.reference, note: r.reference, lang: r.lang, text: p.label, by: me.email };
      await tx.insert(NL).values({ email: r.email, name: r.name.slice(0, 120), lang: ['en', 'fr', 'ar'].includes(r.lang) ? r.lang : 'en', tags, status: 'subscribed', source: 'application',
        consentAt: r.submittedAt, confirmedAt: now, consent, addedBy: me.id }).onConflictDoNothing();
    }
    await audit(tx, me, 'mailing.alumni_add', { type: 'apply_call', id: call.id }, `Added the participants of ${call.reference} to the mailing list: ${report.add} new, ${report.tag} tagged; skipped ${report.declined} who did not agree, ${report.unsubscribed} unsubscribed`, { ...report, tags });
  });
  return { ...report, dryRun: false, tags };
}
