// AFCD Apply → the deeper reading of a call, for its Analytics tab and its report: who applied against who was selected,
// scores, when people apply, how long a decision takes, and how many people stand behind the applications. Counts and
// averages only, over the applications the filter selects; name, email, phone and sensitive answers are never read
// (the same rule as analytics.ts), and no reviewer is named.
import { and, count, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import { applyAssignments, applyCalls, applyDecisions, applyReviews, applyRubricVersions, applySubmissions } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { checkFilter, columnsFor, filterSql, node, type Column, type Node as FNode } from './responses.ts';
import { OTHER_PERSON, profileOf, type Profile } from './report-shared.ts';

const S = applySubmissions;
const body = z.object({ filter: node.optional() }).strict();
/** A question with more values than this (a list of towns, say) is not compared value by value. */
const MAX_VALUES = 14;
/** Age groups, for a question that asks the age as a number or a date of birth. */
const AGES: [string, number, number][] = [['Under 18', 0, 17], ['18 to 20', 18, 20], ['21 to 24', 21, 24], ['25 to 29', 25, 29], ['30 to 35', 30, 35], ['Over 35', 36, 200]];

export type SplitRow = { value: string; label: string; applied: number; selected: number };
export type Split = { key: string; label: string; page?: string; multi: boolean; profile: Profile | null; /** answered, among all and among the selected */ applied: number; selected: number; rows: SplitRow[] };
export type Depth = Awaited<ReturnType<typeof callDepth>>;

export async function callDepth(db: DB, callId: string, raw: unknown) {
  if (!z.string().uuid().safeParse(callId).success) throw new AppError(404, 'Call not found.');
  const [call] = await db.select().from(applyCalls).where(eq(applyCalls.id, callId));
  if (!call) throw new AppError(404, 'Call not found.');
  const b = body.safeParse(raw ?? {});
  if (!b.success) throw new AppError(422, 'Check the filter.');
  const cols = await columnsFor(db, callId), filter = (b.data.filter ?? { all: [] }) as FNode;
  const problems = checkFilter(filter, cols);
  if (problems.length) throw new AppError(422, problems[0]);
  const where = and(eq(S.callId, callId), isNull(S.deletedAt), filterSql(filter, cols, call.timeZone))!;
  const SEL = sql`${S.status} = 'selected'`;

  const [sum] = await db.select({ total: count(), selected: sql<number>`count(*) filter (where ${SEL})::int`, reviewed: sql<number>`count(${S.scoreBp})::int`, disagreement: sql<number>`count(*) filter (where ${S.disagreement})::int`,
    teams: sql<number>`count(*) filter (where jsonb_array_length(${S.team}) > 0)::int`, members: sql<number>`coalesce(sum(jsonb_array_length(${S.team})), 0)::int`,
    selMembers: sql<number>`coalesce(sum(jsonb_array_length(${S.team})) filter (where ${SEL}), 0)::int`,
    meanSelected: sql<number | null>`(avg(${S.scoreBp}) filter (where ${SEL}))::float / 100`, meanOthers: sql<number | null>`(avg(${S.scoreBp}) filter (where not ${SEL}))::float / 100`,
    lowSelected: sql<number | null>`(min(${S.scoreBp}) filter (where ${SEL}))::float / 100` }).from(S).where(where);

  // ---- each question's answers, among everyone and among the selected
  const splits: Split[] = [], seen = new Set<Profile>();
  // a second participant's details are not the applicant's
  for (const c of cols.filter((x) => !OTHER_PERSON.test(x.label) && !x.system && !x.sensitive && !x.personal && !x.removed && x.type !== 'consent')) {
    const p = profileOf(c.label, c.key), profile = p && !seen.has(p) ? p : null;
    const rows = c.kind === 'choice' || c.kind === 'multi' || c.kind === 'bool' ? await byValue(db, where, SEL, c) : profile === 'age' && (c.kind === 'number' || c.kind === 'date') ? await byAge(db, where, SEL, c) : null;
    if (profile && (rows || c.kind === 'text')) seen.add(profile);
    if (!rows || rows.rows.filter((r) => r.applied).length < 2 || rows.rows.length > MAX_VALUES) continue;
    splits.push({ key: c.key, label: c.label, page: c.page, multi: c.kind === 'multi', profile, ...rows });
  }

  // ---- scores in steps of ten, and the average of each criterion
  const bin = sql<number>`least(9, ${S.scoreBp} / 1000)::int`;
  const bins = await db.select({ i: bin, n: count(), selected: sql<number>`count(*) filter (where ${SEL})::int` }).from(S).where(and(where, sql`${S.scoreBp} is not null`)).groupBy(sql`1`);
  const scores = Array.from({ length: 10 }, (_, i) => { const r = bins.find((x) => x.i === i); return { from: i * 10, to: i === 9 ? 100 : i * 10 + 9, n: r?.n ?? 0, selected: r?.selected ?? 0 }; });
  const finals = await db.select({ scores: applyReviews.scores, version: applyAssignments.rubricVersionId, reviewer: applyAssignments.reviewerId, status: S.status }).from(applyReviews)
    .innerJoin(applyAssignments, eq(applyAssignments.id, applyReviews.assignmentId)).innerJoin(S, eq(S.id, applyAssignments.submissionId)).where(and(where, eq(applyReviews.status, 'final')));
  const versions = finals.length ? await db.select({ id: applyRubricVersions.id, criteria: applyRubricVersions.criteria }).from(applyRubricVersions).where(inArray(applyRubricVersions.id, [...new Set(finals.map((f) => f.version))])) : [];
  const crit = new Map<string, { label: string; weight: number; all: number[]; selected: number[] }>();
  for (const f of finals) for (const k of versions.find((v) => v.id === f.version)?.criteria ?? []) {
    const v = f.scores[k.id]; if (typeof v !== 'number') continue;
    const e = crit.get(k.id) ?? { label: k.label, weight: k.weight, all: [], selected: [] }; crit.set(k.id, e); e.label = k.label;
    const share = ((v - k.min) / (k.max - k.min)) * 100; e.all.push(share); if (f.status === 'selected') e.selected.push(share);
  }
  const mean = (x: number[]) => (x.length ? x.reduce((a, y) => a + y, 0) / x.length : null);

  // ---- when people send their application: weekday (Monday first) by blocks of three hours, in the call's time
  const at = sql`(${S.submittedAt} at time zone ${call.timeZone})`;
  const cells = await db.select({ d: sql<number>`extract(isodow from ${at})::int`, h: sql<number>`floor(extract(hour from ${at}) / 3)::int`, n: count() }).from(S).where(where).groupBy(sql`1`, sql`2`);
  const grid = Array.from({ length: 7 }, (_, d) => Array.from({ length: 8 }, (_, h) => cells.find((c) => c.d === d + 1 && c.h === h)?.n ?? 0));
  const over = call.closesAt && call.closesAt.getTime() <= Date.now() ? call.closesAt : null;
  const lastDays = over ? (await db.select({ n: count() }).from(S).where(and(where, sql`${S.submittedAt} >= ${new Date(over.getTime() - 3 * 864e5).toISOString()}::timestamptz`)))[0].n : null;

  // ---- decisions: how long an applicant waited for one
  const [wait] = await db.select({ n: count(), days: sql<number | null>`percentile_cont(0.5) within group (order by extract(epoch from ${applyDecisions.decidedAt} - ${S.submittedAt}))::float / 86400` })
    .from(applyDecisions).innerJoin(S, eq(S.id, applyDecisions.submissionId)).where(and(where, eq(applyDecisions.status, 'approved'), sql`${applyDecisions.decidedAt} is not null`));

  return {
    total: sum.total, selected: sum.selected, places: call.places, splits,
    people: { teams: sum.teams, all: sum.total + sum.members, selected: sum.selected + sum.selMembers },
    scores: { reviewed: sum.reviewed, reviews: finals.length, reviewers: new Set(finals.map((f) => f.reviewer)).size, disagreement: sum.disagreement, bins: scores,
      selected: sum.meanSelected, others: sum.meanOthers, lowest: sum.lowSelected, criteria: [...crit.values()].map((c) => ({ label: c.label, weight: c.weight, all: mean(c.all), selected: mean(c.selected) })) },
    when: { grid, lastDays, timeZone: call.timeZone },
    decisions: { n: wait.n, medianDays: wait.days },
  };
}

type Counted = { applied: number; selected: number; rows: SplitRow[] };
async function byValue(db: DB, where: SQL, SEL: SQL, c: Column): Promise<Counted> {
  const A = sql`(${S.answers} -> ${c.key})`, T = sql`(${S.answers} ->> ${c.key})`;
  const list = sql`case when jsonb_typeof(${A}) = 'array' then ${A} when ${A} is null or ${A} = 'null'::jsonb or ${T} = '' then '[]'::jsonb else jsonb_build_array(${A}) end`;
  const [n] = await db.select({ applied: sql<number>`count(*) filter (where jsonb_array_length(${list}) > 0)::int`, selected: sql<number>`count(*) filter (where ${SEL} and jsonb_array_length(${list}) > 0)::int` }).from(S).where(where);
  const got = await db.select({ v: sql<string>`x.v`, applied: sql<number>`count(*)::int`, selected: sql<number>`count(*) filter (where ${SEL})::int` }).from(sql`${S}, lateral jsonb_array_elements_text(${list}) as x(v)`).where(where).groupBy(sql`x.v`);
  const opts = c.kind === 'bool' ? [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] : (c.options ?? []);
  const rows = opts.map((o) => { const g = got.find((x) => x.v === o.value); return { value: o.value, label: o.label.replace(/ \(old option\)$/, '').trim(), applied: g?.applied ?? 0, selected: g?.selected ?? 0 }; });
  // answers written under "Other" are one row, never quoted
  const rest = got.filter((g) => !opts.some((o) => o.value === g.v));
  if (rest.length) rows.push({ value: '$other', label: 'Written under “Other”', applied: rest.reduce((a, g) => a + g.applied, 0), selected: rest.reduce((a, g) => a + g.selected, 0) });
  return { ...n, rows };
}
async function byAge(db: DB, where: SQL, SEL: SQL, c: Column): Promise<Counted> {
  const T = sql`(${S.answers} ->> ${c.key})`;
  // the date is compared as text: a wrong one (31 February) must not stop the page
  const age = c.kind === 'date' ? sql`(case when ${T} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then extract(year from ${S.submittedAt})::int - substr(${T}, 1, 4)::int - (case when to_char(${S.submittedAt}, 'MM-DD') < substr(${T}, 6, 5) then 1 else 0 end) end)` : sql`(case when jsonb_typeof(${S.answers} -> ${c.key}) = 'number' then floor((${T})::numeric) end)`;
  const got = await db.select({ a: sql<number>`${age}::int`, applied: sql<number>`count(*)::int`, selected: sql<number>`count(*) filter (where ${SEL})::int` }).from(S).where(and(where, sql`${age} is not null`)).groupBy(sql`1`);
  const rows = AGES.map(([label, from, to]) => { const g = got.filter((x) => x.a >= from && x.a <= to); return { value: `${from}-${to}`, label, applied: g.reduce((s, x) => s + x.applied, 0), selected: g.reduce((s, x) => s + x.selected, 0) }; }).filter((r) => r.applied);
  return { applied: rows.reduce((s, r) => s + r.applied, 0), selected: rows.reduce((s, r) => s + r.selected, 0), rows };
}
