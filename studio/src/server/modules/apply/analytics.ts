// AFCD Apply → a call's Analytics tab: statistics for every question of its form, computed on the server over exactly
// the applications the filter selects (the same filter format and compiler as the responses table). Clicking a value in
// the admin adds a condition to that filter, so every chart updates together (cross-filtering). Only counts and
// summaries leave the server here: never the answers to a name, email or phone question (personal.ts). callAnswers (below)
// lists the written answers to one other question, without names, for people allowed to read applications.
import { and, count, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import { APPLICATION_STATUSES, applyCalls, applyDrafts, applyForms, applyFormVersions, applySubmissions, projects } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { checkFilter, columnsFor, filterSql, node, type Column, type Node as FNode } from './responses.ts';
import { PERSONAL_VALUE } from './personal.ts';
import { within } from './access.ts';
import { applicantField, type FormDef } from './engine.ts';

const S = applySubmissions;
const body = z.object({ filter: node.optional(), q: z.string().trim().max(200).default(''), statuses: z.array(z.enum(APPLICATION_STATUSES)).max(9).default([]),
  /** For the Analytics tab: a question that is itself filtered is counted without its own condition, so its other values
   *  keep their numbers; and short answers and number ranges follow the whole call, so charts line up with and without a filter. */
  facets: z.boolean().default(false) }).strict();
type Bucket = { value: string; label: string; n: number };
export type QuestionStats = { key: string; label: string; kind: Column['kind']; type?: string; page?: string; removed?: boolean; answered: number; missing: number } & (
  | { chart: 'bars'; multi: boolean; buckets: Bucket[]; other: number }
  | { chart: 'histogram'; min: number | null; max: number | null; mean: number | null; median: number | null; bins: { from: number; to: number; n: number }[] }
  | { chart: 'months'; months: { month: string; n: number }[] }
  | { chart: 'top'; top: { value: string; n: number }[]; distinct: number }
  | { chart: 'count' });

/** Stages before a decision. */
export const UNDECIDED = ['submitted', 'eligibility_review', 'under_evaluation', 'shortlisted', 'interview'] as const;
const DECIDED = ['selected', 'waitlisted', 'not_selected'];

export async function callAnalytics(db: DB, callId: string, raw: unknown) {
  if (!z.string().uuid().safeParse(callId).success) throw new AppError(404, 'Call not found.');
  const [call] = await db.select({ id: applyCalls.id, timeZone: applyCalls.timeZone }).from(applyCalls).where(eq(applyCalls.id, callId));
  if (!call) throw new AppError(404, 'Call not found.');
  const b = body.safeParse(raw ?? {});
  if (!b.success) throw new AppError(422, 'Check the filter.');
  const cols = await columnsFor(db, callId);
  const filter = (b.data.filter ?? { all: [] }) as FNode;
  const problems = checkFilter(filter, cols);
  if (problems.length) throw new AppError(422, problems[0], problems.map((message) => ({ path: 'filter', message })));
  const here = and(eq(S.callId, callId), isNull(S.deletedAt))!;
  const scope: SQL[] = [eq(S.callId, callId), isNull(S.deletedAt)];
  if (b.data.q) { const like = `%${b.data.q.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`; scope.push(sql`(lower(${S.applicantName}) like ${like} or lower(${S.reference}) like ${like} or exists (select 1 from jsonb_each_text(${S.answers}) e where lower(e.value) like ${like}))`); }
  if (b.data.statuses.length) scope.push(inArray(S.status, b.data.statuses));
  const facets = b.data.facets;
  const where = and(...scope, filterSql(filter, cols, call.timeZone))!;
  /** The applications one question is counted over: all that match the filter, or (facets) all that match its other conditions. */
  const over = (key: string): SQL => {
    if (!facets || !('all' in filter) || !filter.all.some((n) => 'key' in n && n.key === key)) return where;
    return and(...scope, filterSql({ all: filter.all.filter((n) => !('key' in n) || n.key !== key) }, cols, call.timeZone))!;
  };

  // ---- the whole call
  const [{ n: total }] = await db.select({ n: count() }).from(S).where(where);
  const [{ n: everyone }] = await db.select({ n: count() }).from(S).where(and(eq(S.callId, callId), isNull(S.deletedAt)));
  const [{ n: drafts }] = await db.select({ n: count() }).from(applyDrafts).where(and(eq(applyDrafts.callId, callId), eq(applyDrafts.status, 'active'), sql`${applyDrafts.answers} <> '{}'::jsonb`));   // not those who only looked
  const byStatus = Object.fromEntries((await db.select({ s: S.status, n: count() }).from(S).where(over('$status')).groupBy(S.status)).map((r) => [r.s, r.n]));
  const byEligibility = Object.fromEntries((await db.select({ s: S.eligibility, n: count() }).from(S).where(over('$eligibility')).groupBy(S.eligibility)).map((r) => [r.s, r.n]));
  const byLang = Object.fromEntries((await db.select({ s: S.lang, n: count() }).from(S).where(over('$lang')).groupBy(S.lang)).map((r) => [r.s, r.n]));
  const dayExpr = sql<string>`to_char(${S.submittedAt} at time zone ${call.timeZone}, 'YYYY-MM-DD')`;
  const perDay = (await db.select({ day: dayExpr, n: count() }).from(S).where(over('$submitted')).groupBy(sql`1`).orderBy(sql`1`)).map((r) => ({ day: r.day, n: r.n }));
  // what is left to check, whatever the filter: applications not decided yet, by eligibility
  const todo = Object.fromEntries((await db.select({ s: S.eligibility, n: count() }).from(S).where(and(here, inArray(S.status, [...UNDECIDED]))).groupBy(S.eligibility)).map((r) => [r.s, r.n]));
  const decided = DECIDED.reduce((s, k) => s + (byStatus[k] ?? 0), 0);
  const [score] = await db.select({ mean: sql<number | null>`avg(${S.scoreBp})::float / 100`, n: sql<number>`count(${S.scoreBp})::int` }).from(S).where(where);

  // ---- one block per question
  const questions: QuestionStats[] = [];
  // name, email and phone questions are listed by their wording only; required consents say nothing about the group
  const personal = cols.filter((x) => x.personal && !x.sensitive).map((c) => ({ key: c.key, label: c.label, page: c.page, ...(c.removed ? { removed: true } : {}) }));
  for (const c of cols.filter((x) => !x.system && !x.sensitive && !x.personal && x.type !== 'consent')) {
    const where = over(c.key);
    const A = sql`(${S.answers} -> ${c.key})`, T = sql`(${S.answers} ->> ${c.key})`;
    const answeredExpr = sql`not (${A} is null or ${A} = 'null'::jsonb or ${T} = '' or ${A} = '[]'::jsonb)`;
    const [{ answered, of }] = await db.select({ answered: sql<number>`count(*) filter (where ${answeredExpr})::int`, of: count() }).from(S).where(where);
    const base = { key: c.key, label: c.label, kind: c.kind, type: c.type, page: c.page, ...(c.removed ? { removed: true } : {}), answered, missing: of - answered };
    const label = (v: string) => c.options?.find((o) => o.value === v)?.label.replace(/ \(old option\)$/, '') ?? v;
    if (c.kind === 'choice' || c.kind === 'multi' || c.kind === 'bool') {
      const rows = c.kind === 'multi'
        ? await db.select({ v: sql<string>`x.v`, n: sql<number>`count(*)::int` }).from(sql`${S}, lateral jsonb_array_elements_text(case when jsonb_typeof(${A}) = 'array' then ${A} when jsonb_typeof(${A}) = 'string' and ${T} <> '' then jsonb_build_array(${A}) else '[]'::jsonb end) as x(v)`).where(where).groupBy(sql`x.v`)
        : await db.select({ v: sql<string>`${T}`, n: sql<number>`count(*)::int` }).from(S).where(and(where, answeredExpr)).groupBy(sql`1`);
      const counted = new Map(rows.map((r) => [String(r.v), r.n]));
      // every option shows, in the form's order, even with no answer; then answers that are not an option ("Other")
      const opts = c.kind === 'bool' ? [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] : (c.options ?? []);
      const buckets: Bucket[] = opts.map((o) => ({ value: o.value, label: c.kind === 'bool' ? o.label : label(o.value), n: counted.get(o.value) ?? 0 }));
      const reach = new RegExp(PERSONAL_VALUE);   // an “Other” answer that is an email address or a phone number is counted, not shown
      const hidden = [...counted].filter(([v]) => !opts.some((o) => o.value === v) && reach.test(v.trim())).reduce((x, [, n]) => x + n, 0);
      const others = [...counted].filter(([v]) => !opts.some((o) => o.value === v) && !reach.test(v.trim())).sort((x, y) => y[1] - x[1]);
      for (const [v, n] of others.slice(0, 12)) buckets.push({ value: v, label: v, n });
      questions.push({ ...base, chart: 'bars', multi: c.kind === 'multi', buckets, other: others.slice(12).reduce((s, [, n]) => s + n, hidden) });
    } else if (c.kind === 'number') {
      const N = sql`(case when jsonb_typeof(${A}) = 'number' then (${T})::numeric end)`;
      const [st] = await db.select({ min: sql<number | null>`min(${N})::float`, max: sql<number | null>`max(${N})::float`, mean: sql<number | null>`avg(${N})::float`,
        median: sql<number | null>`percentile_cont(0.5) within group (order by ${N})::float` }).from(S).where(and(where, sql`${N} is not null`));
      const bins: { from: number; to: number; n: number }[] = [];
      const inRange = facets ? here : where;
      const [range] = facets ? await db.select({ min: sql<number | null>`min(${N})::float`, max: sql<number | null>`max(${N})::float` }).from(S).where(and(here, sql`${N} is not null`)) : [st];
      if (range.min !== null && range.max !== null) {
        const ints = await db.select({ ok: sql<boolean>`bool_and(${N} = trunc(${N}))` }).from(S).where(and(inRange, sql`${N} is not null`));
        const lo = range.min, span = range.max - lo;
        // whole numbers over a small range get one bar per value (ages); otherwise ten equal bins
        const step = ints[0].ok && span <= 30 ? 1 : span === 0 ? 1 : span / 10;
        const nb = ints[0].ok && span <= 30 ? span + 1 : span === 0 ? 1 : 10;
        const idx = sql`least(${nb - 1}, floor((${N} - ${lo}) / ${step})::int)`;
        const rows = await db.select({ i: sql<number>`${idx}`, n: sql<number>`count(*)::int` }).from(S).where(and(where, sql`${N} is not null`)).groupBy(sql`1`);
        for (let i = 0; i < nb; i++) bins.push({ from: +(lo + i * step).toFixed(4), to: +(ints[0].ok && span <= 30 ? lo + i : lo + (i + 1) * step).toFixed(4), n: rows.find((r) => r.i === i)?.n ?? 0 });
      }
      questions.push({ ...base, chart: 'histogram', ...st, bins });
    } else if (c.kind === 'date') {
      const M = sql<string>`substr(${T}, 1, 7)`;
      const rows = await db.select({ m: M, n: sql<number>`count(*)::int` }).from(S).where(and(where, sql`${T} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`)).groupBy(sql`1`).orderBy(sql`1`);
      questions.push({ ...base, chart: 'months', months: rows.map((r) => ({ month: r.m, n: r.n })) });
    } else if (c.kind === 'text' && c.type !== 'long_text') {
      // short answers such as a city: the most frequent ones (case and spaces ignored), never an address or a number to reach someone
      const V = sql<string>`initcap(lower(trim(${T})))`;
      const shown = and(answeredExpr, sql`trim(${T}) !~ ${PERSONAL_VALUE}`);
      const rows = await db.select({ v: V, n: sql<number>`count(*)::int` }).from(S).where(and(facets ? here : where, shown)).groupBy(sql`1`).orderBy(sql`count(*) desc`, sql`1`).limit(12);
      const now = new Map(facets && rows.length ? (await db.select({ v: V, n: sql<number>`count(*)::int` }).from(S).where(and(where, shown, inArray(V, rows.map((r) => r.v)))).groupBy(sql`1`)).map((r) => [r.v, r.n] as const) : []);
      const [{ d }] = await db.select({ d: sql<number>`count(distinct lower(trim(${T})))::int` }).from(S).where(and(facets ? here : where, shown));
      questions.push({ ...base, chart: 'top', top: rows.map((r) => ({ value: r.v, n: facets ? now.get(r.v) ?? 0 : r.n })), distinct: d });
    } else questions.push({ ...base, chart: 'count' });
  }
  return { total, everyone, drafts, byStatus, byEligibility, byLang, perDay, decided, acceptance: decided ? (byStatus.selected ?? 0) / decided : null,
    score: { mean: score.mean, n: score.n }, timeZone: call.timeZone, todo, personal, questions };
}

// ---------------------------------------------------------------- Applications overview (all calls)
const ZONE = 'Africa/Casablanca';
/** The Overview page's trends: applications per day over the last 30 days (Morocco time) against the 30 before, and
 *  applications per call with how many are selected and still to review. Counts only, no personal data. */
export async function overviewTrends(db: DB, now = new Date(), scope: string[] | null = null) {
  const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const today = day(now);
  const back = (n: number) => { const t = new Date(`${today}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - n); return t.toISOString().slice(0, 10); };
  const from = back(29), prevFrom = back(59);
  const dayExpr = sql<string>`to_char(${S.submittedAt} at time zone ${ZONE}, 'YYYY-MM-DD')`;
  const rows = await db.select({ day: dayExpr, n: count() }).from(S)
    .where(and(isNull(S.deletedAt), within(S.callId, scope), sql`${S.submittedAt} >= (${prevFrom}::date)::timestamp at time zone ${ZONE}`)).groupBy(sql`1`).orderBy(sql`1`);
  const by = new Map(rows.map((r) => [r.day, r.n]));
  const days: { day: string; n: number }[] = [];
  for (let i = 29; i >= 0; i--) { const k = back(i); days.push({ day: k, n: by.get(k) ?? 0 }); }
  const last30 = days.reduce((s, d) => s + d.n, 0);
  const prev30 = rows.filter((r) => r.day >= prevFrom && r.day < from).reduce((s, r) => s + r.n, 0);
  const per = await db.select({ id: applyCalls.id, k: S.status, n: count() }).from(S).innerJoin(applyCalls, eq(applyCalls.id, S.callId))
    .where(and(isNull(S.deletedAt), within(S.callId, scope))).groupBy(applyCalls.id, S.status);
  const tally = new Map<string, Record<string, number>>();
  for (const r of per) (tally.get(r.id) ?? tally.set(r.id, {}).get(r.id)!)[r.k] = r.n;
  const calls = tally.size ? await db.select({ id: applyCalls.id, reference: applyCalls.reference, title: applyCalls.title, status: applyCalls.status, project: projects.name })
    .from(applyCalls).leftJoin(projects, eq(projects.id, applyCalls.projectId)).where(inArray(applyCalls.id, [...tally.keys()])) : [];
  const PENDING = ['submitted', 'eligibility_review', 'under_evaluation'];
  const byCall = calls.map((c) => {
    const st = tally.get(c.id)!; const total = Object.values(st).reduce((a, b) => a + b, 0);
    return { ...c, total, selected: st.selected ?? 0, pending: PENDING.reduce((s, k) => s + (st[k] ?? 0), 0) };
  }).sort((a, b) => b.total - a.total || a.reference.localeCompare(b.reference)).slice(0, 8);
  return { days, last30, prev30, byCall, timeZone: ZONE };
}

// ---------------------------------------------------------------- Across programs
const PERIOD = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), archived: z.enum(['0', '1']).optional() });
/** Every call's applications side by side, grouped by program (the call's project): how many applied, were eligible,
 *  were selected, the acceptance rate and mean score; applications per month; people who applied more than once; the
 *  most frequent towns (the question marked as the applicant's town) and form languages. Counts only. `calls` limits
 *  it to the calls a user may see (program-level access). */
export async function programAnalytics(db: DB, raw: Record<string, string | undefined>, calls: string[] | null = null) {
  const q = PERIOD.safeParse(raw);
  if (!q.success) throw new AppError(422, 'Use dates like 2026-01-31.');
  const { from, to, archived } = q.data;
  const callRows = await db.select({ id: applyCalls.id, reference: applyCalls.reference, title: applyCalls.title, status: applyCalls.status, places: applyCalls.places,
    projectId: applyCalls.projectId, project: projects.name }).from(applyCalls).leftJoin(projects, eq(projects.id, applyCalls.projectId))
    .where(and(archived === '1' ? undefined : sql`${applyCalls.status} <> 'archived'`, within(applyCalls.id, calls)));
  const ids = callRows.map((c) => c.id);
  const when = and(isNull(S.deletedAt), ids.length ? inArray(S.callId, ids) : sql`false`,
    from ? sql`${S.submittedAt} >= (${from}::date)::timestamp at time zone ${ZONE}` : undefined,
    to ? sql`${S.submittedAt} < ((${to}::date) + 1)::timestamp at time zone ${ZONE}` : undefined);
  const per = await db.select({ call: S.callId, status: S.status, elig: S.eligibility, n: count(), score: sql<number | null>`avg(${S.scoreBp})::float`, scored: sql<number>`count(${S.scoreBp})::int` })
    .from(S).where(when).groupBy(S.callId, S.status, S.eligibility);
  type Agg = { applications: number; eligible: number; selected: number; decided: number; scoreSum: number; scored: number };
  const blank = (): Agg => ({ applications: 0, eligible: 0, selected: 0, decided: 0, scoreSum: 0, scored: 0 });
  const byCall = new Map<string, Agg>();
  for (const r of per) {
    const a = byCall.get(r.call) ?? blank(); byCall.set(r.call, a);
    a.applications += r.n; if (r.elig === 'eligible') a.eligible += r.n;
    if (r.status === 'selected') a.selected += r.n;
    if (['selected', 'waitlisted', 'not_selected'].includes(r.status)) a.decided += r.n;
    if (r.score !== null) { a.scoreSum += r.score * r.scored; a.scored += r.scored; }
  }
  const progs = new Map<string, { key: string; name: string; calls: { id: string; reference: string; title: string; status: string; places: number | null; applications: number; selected: number }[] } & Agg & { places: number }>();
  for (const c of callRows) {
    const key = c.projectId ?? 'none';
    const p = progs.get(key) ?? { key, name: c.project ?? 'No program', calls: [], places: 0, ...blank() }; progs.set(key, p);
    const a = byCall.get(c.id) ?? blank();
    p.calls.push({ id: c.id, reference: c.reference, title: c.title, status: c.status, places: c.places, applications: a.applications, selected: a.selected });
    p.places += c.places ?? 0;
    for (const k of ['applications', 'eligible', 'selected', 'decided', 'scoreSum', 'scored'] as const) p[k] += a[k];
  }
  const shape = (a: Agg) => ({ applications: a.applications, eligible: a.eligible, selected: a.selected, decided: a.decided,
    acceptance: a.decided ? a.selected / a.decided : null, meanScore: a.scored ? a.scoreSum / a.scored / 100 : null });
  const programs = [...progs.values()].map((p) => ({ key: p.key, name: p.name, places: p.places, calls: p.calls.sort((x, y) => y.applications - x.applications), ...shape(p) }))
    .sort((a, b) => b.applications - a.applications || a.name.localeCompare(b.name));
  const total = blank(); for (const p of progs.values()) for (const k of ['applications', 'eligible', 'selected', 'decided', 'scoreSum', 'scored'] as const) total[k] += p[k];

  // people: by email (lower-cased at submission), never returned, only counted
  const [people] = await db.select({ unique: sql<number>`count(distinct ${S.applicantEmail}) filter (where ${S.applicantEmail} <> '')::int`,
    repeat: sql<number>`(select count(*)::int from (select ${S.applicantEmail} from ${S} where ${when} and ${S.applicantEmail} <> '' group by 1 having count(distinct ${S.callId}) > 1) x)` }).from(S).where(when);
  const month = sql<string>`to_char(${S.submittedAt} at time zone ${ZONE}, 'YYYY-MM')`;
  const months = (await db.select({ month, call: S.callId, n: count() }).from(S).where(when).groupBy(sql`1`, S.callId).orderBy(sql`1`));
  const progOf = new Map(callRows.map((c) => [c.id, c.projectId ?? 'none']));
  const perMonth = new Map<string, Record<string, number>>();
  for (const r of months) { const m = perMonth.get(r.month) ?? {}; perMonth.set(r.month, m); const k = progOf.get(r.call)!; m[k] = (m[k] ?? 0) + r.n; }
  const byLang = Object.fromEntries((await db.select({ k: S.lang, n: count() }).from(S).where(when).groupBy(S.lang)).map((r) => [r.k, r.n]));
  // towns: each form version's question marked (or recognised) as the applicant's town
  const versions = ids.length ? await db.select({ id: applyFormVersions.id, definition: applyFormVersions.definition }).from(applyFormVersions).where(inArray(applyFormVersions.callId, ids)) : [];
  const towns = new Map<string, number>();
  for (const v of versions) {
    const f = applicantField(v.definition as unknown as FormDef, 'city');
    if (!f) continue;
    const rows = await db.select({ town: sql<string>`trim(${S.answers} ->> ${f.id})`, n: count() }).from(S).where(and(when, eq(S.versionId, v.id))).groupBy(sql`1`);
    for (const r of rows) {
      if (!r.town) continue;
      const label = f.type === 'single_choice' ? (f.config?.options?.find((o) => o.value === r.town)?.label.en ?? r.town) : r.town.replace(/\s+/g, ' ');
      const key = label.toLocaleLowerCase('fr');
      towns.set(key, (towns.get(key) ?? 0) + r.n);
    }
  }
  const nice = (s: string) => s.replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase());
  return {
    period: { from: from ?? null, to: to ?? null }, timeZone: ZONE,
    totals: { calls: callRows.length, ...shape(total), uniqueApplicants: people?.unique ?? 0, repeatApplicants: people?.repeat ?? 0 },
    programs, months: [...perMonth.entries()].map(([m, byProgram]) => ({ month: m, byProgram })),
    byLang, towns: [...towns.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => ({ town: nice(k), n })),
  };
}

// ---------------------------------------------------------------- one card's extras: split by a question, written answers
async function scoped(db: DB, callId: string, raw: Record<string, unknown>) {
  if (!z.string().uuid().safeParse(callId).success) throw new AppError(404, 'Call not found.');
  const [call] = await db.select({ id: applyCalls.id, timeZone: applyCalls.timeZone }).from(applyCalls).where(eq(applyCalls.id, callId));
  if (!call) throw new AppError(404, 'Call not found.');
  const { filter: f, q, statuses } = raw;
  const b = body.safeParse({ filter: f, q, statuses });
  if (!b.success) throw new AppError(422, 'Check the filter.');
  const cols = await columnsFor(db, callId);
  const filter = (b.data.filter ?? { all: [] }) as FNode;
  const problems = checkFilter(filter, cols);
  if (problems.length) throw new AppError(422, problems[0]);
  const scope: SQL[] = [eq(S.callId, callId), isNull(S.deletedAt), filterSql(filter, cols, call.timeZone)];
  if (b.data.q) { const like = `%${b.data.q.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`; scope.push(sql`(lower(${S.applicantName}) like ${like} or lower(${S.reference}) like ${like} or exists (select 1 from jsonb_each_text(${S.answers}) e where lower(e.value) like ${like}))`); }
  if (b.data.statuses.length) scope.push(inArray(S.status, b.data.statuses));
  return { cols, where: and(...scope)! };
}
const splittable = (c: Column) => !c.system && !c.sensitive && !c.personal && (c.kind === 'choice' || c.kind === 'multi' || c.kind === 'bool');
/** Each answer of one question as a row: a one-answer question gives one, several answers give several, none gives none. */
const each = (key: string) => { const A = sql`(${S.answers} -> ${key})`; return sql`jsonb_array_elements_text(case when jsonb_typeof(${A}) = 'array' then ${A} when ${A} is null or ${A} = 'null'::jsonb or ${A} = '""'::jsonb then '[]'::jsonb else jsonb_build_array(${A}) end)`; };
const valuesOf = (c: Column) => (c.kind === 'bool' ? [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] : (c.options ?? []).map((o) => ({ value: o.value, label: o.label.replace(/ \(old option\)$/, '') })));

/** How the answers to one question split by another (counts only), over the applications the filter selects. */
export async function callCross(db: DB, callId: string, raw: unknown) {
  const r = z.object({ a: z.string().max(120), b: z.string().max(120) }).passthrough().safeParse(raw ?? {});
  if (!r.success) throw new AppError(422, 'Choose two questions.');
  const { cols, where } = await scoped(db, callId, r.data as Record<string, unknown>);
  const A = cols.find((c) => c.key === r.data.a), B = cols.find((c) => c.key === r.data.b);
  if (!A || !B || A.key === B.key || !splittable(A) || !splittable(B)) throw new AppError(422, 'Split a choice question by another choice or yes/no question.');
  const rows = await db.select({ a: sql<string>`x.v`, b: sql<string>`y.v`, n: sql<number>`count(*)::int` })
    .from(sql`${S}, lateral ${each(A.key)} as x(v), lateral ${each(B.key)} as y(v)`).where(where).groupBy(sql`1`, sql`2`);
  const extend = (c: Column, seen: string[]) => { const vs = valuesOf(c); for (const v of [...new Set(seen)]) if (!vs.some((x) => x.value === v)) vs.push({ value: v, label: v }); return vs.slice(0, 24); };
  return { a: { key: A.key, label: A.label, values: extend(A, rows.map((x) => x.a)) }, b: { key: B.key, label: B.label, values: extend(B, rows.map((x) => x.b)) }, cells: rows };
}

/** A page of written answers to one question (newest first), over the applications the filter selects; never sensitive or personal ones,
 *  and never whose they are: the reference opens the application. */
export async function callAnswers(db: DB, callId: string, raw: unknown) {
  const r = z.object({ key: z.string().max(120), offset: z.number().int().min(0).max(100000).default(0), search: z.string().trim().max(200).default('') }).passthrough().safeParse(raw ?? {});
  if (!r.success) throw new AppError(422, 'Choose a question.');
  const { cols, where } = await scoped(db, callId, r.data as Record<string, unknown>);
  const c = cols.find((x) => x.key === r.data.key);
  if (!c || c.system || c.sensitive || c.personal || c.kind !== 'text') throw new AppError(422, 'Only written answers can be read here.');
  const T = sql`trim(${S.answers} ->> ${c.key})`;
  const like = r.data.search ? `%${r.data.search.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
  const w = and(where, sql`${T} <> ''`, like ? sql`lower(${T}) like ${like}` : undefined);
  const [{ n }] = await db.select({ n: count() }).from(S).where(w);
  const rows = await db.select({ id: S.id, reference: S.reference, lang: S.lang, text: sql<string>`${T}`, submittedAt: S.submittedAt }).from(S).where(w)
    .orderBy(sql`${S.submittedAt} desc`, S.id).limit(50).offset(r.data.offset);
  return { key: c.key, label: c.label, total: n, offset: r.data.offset, rows };
}

// ---------------------------------------------------------------- Where applicants stop
/** The form's pages in order, and how many people reached each one: every submitted application went through all of
 *  them; a draft has reached the page it was last saved on (its first page until it saves one) and every page before.
 *  "here" counts the drafts whose last saved page is this one. Counts only; all drafts and applications of the call,
 *  whatever the Analytics filter. Drafts without a single answer only looked: counted apart (`looked`), not as started. A draft saved on a page the current form no longer has counts on the first page. */
export async function callFunnel(db: DB, callId: string) {
  if (!z.string().uuid().safeParse(callId).success) throw new AppError(404, 'Call not found.');
  const [call] = await db.select({ id: applyCalls.id }).from(applyCalls).where(eq(applyCalls.id, callId));
  if (!call) throw new AppError(404, 'Call not found.');
  const [form] = await db.select({ v: applyForms.publishedVersionId, def: applyForms.definition }).from(applyForms).where(eq(applyForms.callId, callId));
  let def = (form?.def ?? null) as FormDef | null;
  if (form?.v) { const [v] = await db.select({ def: applyFormVersions.definition }).from(applyFormVersions).where(eq(applyFormVersions.id, form.v)); if (v) def = v.def as unknown as FormDef; }
  const pages = (def?.pages ?? []).map((p) => ({ key: p.id, label: (p.title?.en || p.id).trim() }));
  const [{ n: submitted }] = await db.select({ n: count() }).from(S).where(and(eq(S.callId, callId), isNull(S.deletedAt)));
  const active = and(eq(applyDrafts.callId, callId), eq(applyDrafts.status, 'active'));
  const rows = await db.select({ page: applyDrafts.page, n: count() }).from(applyDrafts).where(and(active, sql`${applyDrafts.answers} <> '{}'::jsonb`)).groupBy(applyDrafts.page);
  const [{ n: looked }] = await db.select({ n: count() }).from(applyDrafts).where(and(active, sql`${applyDrafts.answers} = '{}'::jsonb`));
  const steps = [...pages, { key: 'review', label: 'Review & submit' }];
  const at = (page: string | null) => { const i = page ? steps.findIndex((s) => s.key === page) : -1; return i < 0 ? 0 : i; };
  const here = steps.map(() => 0);
  for (const r of rows) here[at(r.page)] += r.n;
  const drafts = here.reduce((a, b) => a + b, 0);
  let after = submitted;
  const reached = steps.map(() => 0);
  for (let i = steps.length - 1; i >= 0; i--) { after += here[i]; reached[i] = after; }
  return { started: drafts + submitted, looked, drafts, submitted, steps: steps.map((s, i) => ({ ...s, reached: reached[i], here: here[i] })) };
}
