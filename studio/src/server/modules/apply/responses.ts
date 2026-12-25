// AFCD Apply → a call's responses table (the spreadsheet view): every question of the call's form is a column, found
// from ALL its published versions by the question's stable ID, so a renamed question keeps its answers, a removed one
// stays visible (marked removed) and old answer options stay filterable. Filters are nested AND/OR groups compiled to
// SQL over the stored answers, on the server, with operators chosen by the question's type. Saved views keep a filter,
// the columns and the sort, personal or shared. Nothing here changes an application.
import { and, asc, count, desc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import { APPLICATION_STATUSES, ELIGIBILITY, applyCalls, applyFormVersions, applySavedViews, applySubmissions, type ResponsesView } from '../../db/schema.ts';
import { HTTPException } from 'hono/http-exception';
import { pastParticipant } from './alumni.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { asChoices, choiceList, FIELD_TYPES, kindOf, t, type FieldType, type FormDef } from './engine.ts';
import { isPersonal } from './personal.ts';
import { eligibilityLabel, stageLabel } from './stages.ts';

type Me = NonNullable<Actor>;
/** How a column can be filtered and sorted. */
export type ColKind = 'text' | 'number' | 'date' | 'choice' | 'multi' | 'bool' | 'file';
export type Column = { key: string; label: string; kind: ColKind; system: boolean; type?: FieldType; options?: { value: string; label: string }[];
  page?: string; sensitive?: boolean; removed?: boolean; half?: boolean;
  /** a name, email or phone question: its answers are never charted or sent to the Analytics tab */ personal?: boolean };

/** Columns every call has, from the application itself rather than its answers. Keys start with "$". */
const SYSTEM: Column[] = [
  { key: '$reference', label: 'Reference', kind: 'text', system: true },
  { key: '$name', label: 'Applicant', kind: 'text', system: true },
  { key: '$email', label: 'Email', kind: 'text', system: true },
  { key: '$status', label: 'Stage', kind: 'choice', system: true, options: APPLICATION_STATUSES.map((v) => ({ value: v, label: stageLabel(v) })) },
  { key: '$eligibility', label: 'Eligibility', kind: 'choice', system: true, options: ELIGIBILITY.map((v) => ({ value: v, label: eligibilityLabel(v) })) },
  { key: '$score', label: 'Score', kind: 'number', system: true },
  { key: '$submitted', label: 'Submitted', kind: 'date', system: true },
  { key: '$lang', label: 'Language', kind: 'choice', system: true, options: [{ value: 'en', label: 'English' }, { value: 'fr', label: 'French' }, { value: 'ar', label: 'Arabic' }] },
];
const KIND: Partial<Record<string, ColKind>> = { text: 'text', number: 'number', date: 'date', choice: 'choice', multi: 'multi', bool: 'bool', file: 'file' };

/** The table's columns for a call: system columns, then every question in the latest version's order, then questions
 *  that only older versions had. Labels and options come from the newest version that has the question. */
export async function columnsFor(db: DB, callId: string): Promise<Column[]> {
  const versions = await db.select({ number: applyFormVersions.number, definition: applyFormVersions.definition }).from(applyFormVersions)
    .where(eq(applyFormVersions.callId, callId)).orderBy(desc(applyFormVersions.number));
  const out: Column[] = []; const seen = new Map<string, Column>();
  versions.forEach((v, i) => {
    const def = v.definition as unknown as FormDef;
    for (const p of def.pages ?? []) for (const f of p.fields ?? []) {
      const kind = KIND[kindOf(f.type)];
      if (!kind || !FIELD_TYPES[f.type]?.input) continue;               // layout blocks have no answers
      const opts = choiceList(f).map((o) => ({ value: o.value, label: o.label || o.value }));
      const had = seen.get(f.id);
      const personal = isPersonal(f, def);
      if (had) {
        if (personal) had.personal = true;                                                          // an older version: keep its old options filterable
        if (had.options) for (const o of opts) if (!had.options.some((x) => x.value === o.value)) had.options.push({ ...o, label: `${o.label} (old option)` });
        continue;
      }
      const col: Column = { key: f.id, label: t(f.label) || f.id, kind, system: false, type: f.type, page: t(p.title), ...(opts.length ? { options: opts } : {}),
        ...(f.private ? { sensitive: true } : {}), ...(personal ? { personal: true } : {}), ...(i > 0 ? { removed: true } : {}) };
      seen.set(f.id, col); out.push(col);
    }
  });
  return [...SYSTEM, ...out];
}

// ---------------------------------------------------------------- filters
export const OPS: Record<ColKind, readonly string[]> = {
  text: ['is', 'is_not', 'contains', 'not_contains', 'starts', 'ends', 'empty', 'not_empty'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'not_empty'],
  date: ['on', 'before', 'after', 'between', 'empty', 'not_empty'],
  choice: ['is_any', 'is_none', 'empty', 'not_empty'],
  multi: ['includes_any', 'includes_all', 'includes_none', 'empty', 'not_empty'],
  bool: ['is_true', 'is_false', 'empty'],
  file: ['empty', 'not_empty'],
};
export type Leaf = { key: string; op: string; value?: string | number | string[]; value2?: string | number };
export type Group = { all: Node[] } | { any: Node[] };
export type Node = Leaf | Group;
const LIMIT = { depth: 4, leaves: 40, values: 100 };
const scalar = z.union([z.string().max(200), z.number().finite()]);
const leaf = z.object({ key: z.string().max(60), op: z.string().max(20), value: z.union([scalar, z.array(z.string().max(200)).max(LIMIT.values)]).optional(), value2: scalar.optional() }).strict();
/** A filter: nested AND/OR groups of conditions (also used by the Analytics tab). */
export const node: z.ZodType<Node> = z.lazy(() => z.union([leaf, z.object({ all: z.array(node).max(LIMIT.leaves) }).strict(), z.object({ any: z.array(node).max(LIMIT.leaves) }).strict()]));
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The export screen puts its quick filters around the person's own filter, so it needs one level more. */
export const EXPORT_DEPTH = LIMIT.depth + 1;
/** Checks a filter against the call's columns; returns problems as plain sentences (empty when it can run). */
export function checkFilter(f: Node, cols: Column[], maxDepth = LIMIT.depth) {
  const by = new Map(cols.map((c) => [c.key, c])); const out: string[] = []; let leaves = 0;
  const walk = (n: Node, depth: number) => {
    if (depth > maxDepth) { out.push('Filters can be nested 3 levels deep at most.'); return; }
    if ('all' in n || 'any' in n) { for (const c of 'all' in n ? n.all : n.any) walk(c, depth + 1); return; }
    if (++leaves > LIMIT.leaves) { out.push(`At most ${LIMIT.leaves} conditions.`); return; }
    const c = by.get(n.key);
    if (!c) { out.push(`Unknown column “${n.key}”.`); return; }
    if (!OPS[c.kind].includes(n.op)) { out.push(`“${c.label}” cannot be filtered with “${n.op}”.`); return; }
    if (['empty', 'not_empty', 'is_true', 'is_false'].includes(n.op)) return;
    const v = n.value, many = ['is_any', 'is_none', 'includes_any', 'includes_all', 'includes_none'].includes(n.op);
    if (many) { if (!Array.isArray(v) || !v.length) out.push(`Choose at least one value for “${c.label}”.`); return; }
    if (v === undefined || v === '' || Array.isArray(v)) { out.push(`Give a value for “${c.label}”.`); return; }
    if (c.kind === 'number' && (typeof v !== 'number' || (n.op === 'between' && typeof n.value2 !== 'number'))) out.push(`“${c.label}” needs a number.`);
    if (c.kind === 'date' && (!DATE.test(String(v)) || (n.op === 'between' && !DATE.test(String(n.value2 ?? ''))))) out.push(`“${c.label}” needs a date (YYYY-MM-DD).`);
  };
  walk(f, 1);
  return out;
}

const S = applySubmissions;
const esc = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
const jsonOf = (key: string, v: unknown) => sql`${S.answers} @> ${JSON.stringify({ [key]: v })}::jsonb`;

/** One condition as SQL. Missing answers never match a positive condition ("is", "contains", "greater than"). */
function leafSql(n: Leaf, c: Column, tz: string): SQL {
  const many = Array.isArray(n.value) ? n.value : [];
  const v = n.value as string | number, v2 = n.value2 as string | number;
  if (c.system) {
    const col = c.key === '$reference' ? S.reference : c.key === '$name' ? S.applicantName : c.key === '$email' ? S.applicantEmail : c.key === '$status' ? S.status
      : c.key === '$eligibility' ? S.eligibility : c.key === '$lang' ? S.lang : null;
    if (c.key === '$score') {
      const N = sql`(${S.scoreBp}::numeric / 100)`;
      return numberOps(n.op, N, Number(v), Number(v2));
    }
    if (c.key === '$submitted') {
      const D = sql`to_char(${S.submittedAt} at time zone ${tz}, 'YYYY-MM-DD')`;
      return dateOps(n.op, D, String(v), String(v2));
    }
    if (c.kind === 'choice') {
      if (n.op === 'is_any') return inArray(col!, many as never[]);
      if (n.op === 'is_none') return sql`not ${inArray(col!, many as never[])}`;
      return n.op === 'empty' ? sql`false` : sql`true`;
    }
    return textOps(n.op, sql`${col}`, String(v ?? ''));
  }
  const A = sql`(${S.answers} -> ${n.key})`, T = sql`(${S.answers} ->> ${n.key})`;
  const empty = sql`(${A} is null or ${A} = 'null'::jsonb or ${T} = '' or ${A} = '[]'::jsonb)`;
  if (n.op === 'empty') return empty;
  if (n.op === 'not_empty') return sql`not ${empty}`;
  switch (c.kind) {
    case 'text': return textOps(n.op, T, String(v));
    case 'number': return numberOps(n.op, sql`(case when jsonb_typeof(${A}) = 'number' then (${T})::numeric end)`, Number(v), Number(v2));
    case 'date': return dateOps(n.op, sql`(case when ${T} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then ${T} end)`, String(v), String(v2));
    case 'choice': {
      const any = or(...many.map((x) => jsonOf(n.key, x)))!;
      return n.op === 'is_any' ? sql`(${any})` : sql`not (${any})`;
    }
    case 'multi': {
      // an answer given while the question took one choice is a string: it matches when it is that choice
      if (n.op === 'includes_all') return many.length === 1 ? sql`(${jsonOf(n.key, many)} or ${jsonOf(n.key, many[0])})` : jsonOf(n.key, many);
      const any = or(...many.flatMap((x) => [jsonOf(n.key, [x]), jsonOf(n.key, x)]))!;
      return n.op === 'includes_any' ? sql`(${any})` : sql`not (${any})`;
    }
    case 'bool': return jsonOf(n.key, n.op === 'is_true');
    default: return sql`true`;
  }
}
function textOps(op: string, X: SQL, v: string): SQL {
  const L = sql`lower(coalesce(${X}, ''))`, low = v.toLowerCase();
  switch (op) {
    case 'is': return sql`${L} = ${low}`;
    case 'is_not': return sql`${L} <> ${low}`;
    case 'contains': return sql`${L} like ${`%${esc(low)}%`}`;
    case 'not_contains': return sql`${L} not like ${`%${esc(low)}%`}`;
    case 'starts': return sql`${L} like ${`${esc(low)}%`}`;
    case 'ends': return sql`${L} like ${`%${esc(low)}`}`;
    case 'empty': return sql`${L} = ''`;
    default: return sql`${L} <> ''`;
  }
}
function numberOps(op: string, N: SQL, v: number, v2: number): SQL {
  switch (op) {
    case 'eq': return sql`${N} = ${v}`;
    case 'neq': return sql`(${N} is null or ${N} <> ${v})`;
    case 'gt': return sql`${N} > ${v}`;
    case 'gte': return sql`${N} >= ${v}`;
    case 'lt': return sql`${N} < ${v}`;
    case 'lte': return sql`${N} <= ${v}`;
    case 'between': return sql`${N} between ${Math.min(v, v2)} and ${Math.max(v, v2)}`;
    case 'empty': return sql`${N} is null`;
    default: return sql`${N} is not null`;
  }
}
function dateOps(op: string, D: SQL, v: string, v2: string): SQL {
  switch (op) {
    case 'on': return sql`${D} = ${v}`;
    case 'before': return sql`${D} < ${v}`;
    case 'after': return sql`${D} > ${v}`;
    case 'between': return sql`${D} between ${v < v2 ? v : v2} and ${v < v2 ? v2 : v}`;
    case 'empty': return sql`${D} is null`;
    default: return sql`${D} is not null`;
  }
}
/** The whole filter as SQL (an empty group matches everything). */
export function filterSql(f: Node, cols: Column[], tz: string): SQL {
  const by = new Map(cols.map((c) => [c.key, c]));
  const build = (n: Node): SQL => {
    if ('all' in n || 'any' in n) {
      const parts = ('all' in n ? n.all : n.any).map(build);
      if (!parts.length) return sql`true`;
      return sql`(${sql.join(parts, sql.raw('all' in n ? ' and ' : ' or '))})`;
    }
    return leafSql(n, by.get(n.key)!, tz);
  };
  return build(f);
}

// ---------------------------------------------------------------- query
const querySchema = z.object({
  filter: node.default({ all: [] }), q: z.string().trim().max(200).default(''), statuses: z.array(z.enum(APPLICATION_STATUSES)).max(9).default([]),
  sort: z.object({ key: z.string().max(60), dir: z.enum(['asc', 'desc']) }).nullable().default(null),
  offset: z.number().int().min(0).max(1_000_000).default(0), limit: z.number().int().min(1).max(200).default(100),
  keys: z.array(z.string().max(60)).max(250).optional(),
  team: z.enum(['', 'individual', 'team']).default(''),
}).strict();

const teamSql = (t: 'individual' | 'team') => (t === 'team' ? sql`jsonb_array_length(${S.team}) > 0` : sql`jsonb_array_length(${S.team}) = 0`);
async function context(db: DB, callId: string, raw: unknown, maxDepth = LIMIT.depth) {
  if (!z.string().uuid().safeParse(callId).success) throw new AppError(404, 'Call not found.');
  const [call] = await db.select({ id: applyCalls.id, timeZone: applyCalls.timeZone }).from(applyCalls).where(eq(applyCalls.id, callId));
  if (!call) throw new AppError(404, 'Call not found.');
  const b = querySchema.safeParse(raw ?? {});
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the filter.');
  const cols = await columnsFor(db, callId);
  const problems = checkFilter(b.data.filter, cols, maxDepth);
  if (problems.length) throw new AppError(422, problems[0], problems.map((message) => ({ path: 'filter', message })));
  const base: SQL[] = [eq(S.callId, callId), isNull(S.deletedAt), filterSql(b.data.filter, cols, call.timeZone)];
  if (b.data.q) {
    const like = `%${esc(b.data.q.toLowerCase())}%`;
    base.push(sql`(lower(${S.reference}) like ${like} or lower(${S.applicantName}) like ${like} or lower(${S.applicantEmail}) like ${like} or exists (select 1 from jsonb_each_text(${S.answers}) e where lower(e.value) like ${like}))`);
  }
  if (b.data.team) base.push(teamSql(b.data.team));
  return { call, cols, opts: b.data, base };
}

/** The table's sort as SQL: by the chosen column (missing answers last), then newest first. */
function orderOf(cols: Column[], sort: { key: string; dir: 'asc' | 'desc' } | null): SQL[] {
  const opts = { sort };
  const col = opts.sort ? cols.find((c) => c.key === opts.sort!.key) : undefined;
  const dir = opts.sort?.dir === 'asc' ? asc : desc;
  const order: SQL[] = [];
  if (col) {
    const nulls = sql.raw(opts.sort!.dir === 'asc' ? 'asc nulls last' : 'desc nulls last');
    const expr = col.key === '$reference' ? sql`${S.reference}` : col.key === '$name' ? sql`lower(${S.applicantName})` : col.key === '$email' ? sql`lower(${S.applicantEmail})`
      : col.key === '$status' ? sql`${S.status}` : col.key === '$eligibility' ? sql`${S.eligibility}` : col.key === '$score' ? sql`${S.scoreBp}` : col.key === '$submitted' ? sql`${S.submittedAt}`
      : col.key === '$lang' ? sql`${S.lang}`
      : col.kind === 'number' ? sql`(case when jsonb_typeof(${S.answers} -> ${col.key}) = 'number' then (${S.answers} ->> ${col.key})::numeric end)`
      : sql`lower(nullif(${S.answers} ->> ${col.key}, ''))`;
    order.push(sql`${expr} ${nulls}`);
  }
  order.push(dir === asc && !col ? asc(S.submittedAt) : desc(S.submittedAt), desc(S.id));
  return order;
}

/** One page of the table: rows with the requested answer columns, the total and the count per stage (for the quick views). */
export async function queryResponses(db: DB, callId: string, raw: unknown, calls: string[] | null = null) {
  const { call, cols, opts, base } = await context(db, callId, raw);
  const where = and(...base, opts.statuses.length ? inArray(S.status, opts.statuses) : undefined);
  const order = orderOf(cols, opts.sort);
  const want = new Set(opts.keys ?? cols.filter((c) => !c.system && !c.sensitive).map((c) => c.key));
  const multi = new Set(cols.filter((c) => c.kind === 'multi').map((c) => c.key));   // checkboxes: an older single answer shows as one chip
  const rows = await db.select({ id: S.id, reference: S.reference, name: S.applicantName, email: S.applicantEmail, status: S.status, eligibility: S.eligibility,
    scoreBp: S.scoreBp, submittedAt: S.submittedAt, lang: S.lang, answers: S.answers, past: pastParticipant(calls) }).from(S).where(where).orderBy(...order).limit(opts.limit).offset(opts.offset);
  const [{ total }] = await db.select({ total: count() }).from(S).where(where);
  const byStatus = Object.fromEntries((await db.select({ s: S.status, n: count() }).from(S).where(and(...base)).groupBy(S.status)).map((r) => [r.s, r.n]));
  return {
    total, byStatus, offset: opts.offset, timeZone: call.timeZone,
    rows: rows.map((r) => ({ ...r, answers: Object.fromEntries(Object.entries(r.answers).filter(([k]) => want.has(k)).map(([k, v]) =>
      // files: names only in the table (downloads stay in the application, where each one is recorded)
      [k, Array.isArray(v) && v.length && typeof v[0] === 'object' ? (v as { name: string }[]).map((x) => x.name) : multi.has(k) ? asChoices(v) : v])) })),
  };
}

/** Just the number of matching applications (live count while a filter is being built). */
export async function countResponses(db: DB, callId: string, raw: unknown) {
  const { opts, base } = await context(db, callId, raw);
  const [{ total }] = await db.select({ total: count() }).from(S).where(and(...base, opts.statuses.length ? inArray(S.status, opts.statuses) : undefined));
  return { total };
}

/** Every matching application's id, for "select all matching" (bulk actions and the composer act on them). */
export async function matchingIds(db: DB, callId: string, raw: unknown) {
  const { opts, base } = await context(db, callId, raw);
  const rows = await db.select({ id: S.id, reference: S.reference, applicantName: S.applicantName, applicantEmail: S.applicantEmail, status: S.status, eligibility: S.eligibility })
    .from(S).where(and(...base, opts.statuses.length ? inArray(S.status, opts.statuses) : undefined)).orderBy(desc(S.submittedAt)).limit(5001);
  if (rows.length > 5000) throw new AppError(422, 'More than 5,000 applications match. Narrow the filter first.');
  // what the bulk actions need to say which ones they can change
  return { ids: rows.map((r) => r.id), rows };
}

const exportSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(5000).optional() }).passthrough();
/** The applications an export takes, in the table's order: the chosen ones, or every one the filter selects (at most 5,000). */
export async function selectForExport(db: DB, callId: string, raw: unknown, maxDepth = LIMIT.depth) {
  const sel = exportSchema.safeParse(raw ?? {});
  if (!sel.success) throw new AppError(422, 'Choose the applications to export.');
  const { ids, ...rest } = sel.data as { ids?: string[] } & Record<string, unknown>;
  const { call, cols, opts, base } = await context(db, callId, { ...(rest as object), offset: 0, limit: 1 }, maxDepth);
  const where = ids ? and(eq(S.callId, callId), isNull(S.deletedAt), inArray(S.id, [...new Set(ids)])) : and(...base, opts.statuses.length ? inArray(S.status, opts.statuses) : undefined);
  const rows = await db.select().from(S).where(where).orderBy(...orderOf(cols, opts.sort)).limit(5001);
  if (rows.length > 5000) throw new AppError(422, 'More than 5,000 applications match. Narrow the filter first.');
  if (ids && rows.length !== new Set(ids).size) throw new AppError(404, 'Some applications are not in this call any more. Reload and try again.');
  return { call, cols, rows, filter: ids ? null : opts.filter, q: opts.q, statuses: opts.statuses, team: opts.team };
}

/** The export screen's live numbers: how many applications match, and for each quick filter how many every choice would
 *  give with the other conditions kept (its own top-level condition is left out, so its other choices stay visible). */
export async function exportFacets(db: DB, callId: string, raw: unknown) {
  const { call, cols, opts, base } = await context(db, callId, raw, EXPORT_DEPTH);
  const [{ total }] = await db.select({ total: count() }).from(S).where(and(...base));
  const [{ everyone }] = await db.select({ everyone: count() }).from(S).where(and(eq(S.callId, callId), isNull(S.deletedAt)));
  const top = 'all' in opts.filter ? opts.filter.all : null;
  const without = async (key: string, team = opts.team) => {
    const filter = top ? { all: top.filter((n) => !('key' in n && n.key === key)) } : opts.filter;
    return and(...(await context(db, callId, { q: opts.q, filter, team }, EXPORT_DEPTH)).base);
  };
  const by = async (col: typeof S.status | typeof S.eligibility | typeof S.lang, key: string) =>
    Object.fromEntries((await db.select({ k: col, n: count() }).from(S).where(await without(key)).groupBy(col)).map((r) => [r.k, r.n])) as Record<string, number>;
  const [t] = await db.select({ team: sql<number>`count(*) filter (where jsonb_array_length(${S.team}) > 0)::int`, individual: sql<number>`count(*) filter (where jsonb_array_length(${S.team}) = 0)::int` }).from(S).where(await without('', ''));
  return { total, everyone, timeZone: call.timeZone, columns: cols.length, status: await by(S.status, '$status'), eligibility: await by(S.eligibility, '$eligibility'), lang: await by(S.lang, '$lang'), team: t };
}

/** A filter in words, for the note at the top of an export ("Town or city is Marrakech and Age between 18 and 30"). */
const OP_WORDS: Record<string, string> = { gte: 'at least', lte: 'at most', gt: 'more than', lt: 'less than', eq: 'is', neq: 'is not', is_any: 'is', is_none: 'is not', includes_any: 'includes', includes_none: 'does not include', is_true: 'is Yes', is_false: 'is No' };
export function describeFilter(f: Node, cols: Column[]): string {
  const by = new Map(cols.map((c) => [c.key, c]));
  const say = (n: Node): string => {
    if ('all' in n || 'any' in n) { const parts = ('all' in n ? n.all : n.any).map(say).filter(Boolean); return parts.length > 1 ? `(${parts.join('all' in n ? ' and ' : ' or ')})` : parts[0] ?? ''; }
    const c = by.get(n.key); const lab = (v: string) => c?.options?.find((o) => o.value === v)?.label.replace(/ \(old option\)$/, '') ?? v;
    const v = Array.isArray(n.value) ? n.value.map(lab).join(', ') : n.value === undefined ? '' : String(n.value);
    return `${c?.label ?? n.key} ${OP_WORDS[n.op] ?? n.op.replace(/_/g, ' ')}${v ? ` ${v}` : ''}${n.op === 'between' ? ` and ${n.value2}` : ''}`;
  };
  return say(f).replace(/^\((.*)\)$/, '$1');
}

export async function listColumns(db: DB, callId: string) {
  if (!z.string().uuid().safeParse(callId).success) throw new AppError(404, 'Call not found.');
  return { columns: await columnsFor(db, callId), ops: OPS };
}

// ---------------------------------------------------------------- saved views
const viewConfig = z.object({
  filter: node, stage: z.string().max(30).default('all'), density: z.enum(['comfortable', 'compact']).default('comfortable'),
  columns: z.object({ order: z.array(z.string().max(60)).max(300), hidden: z.array(z.string().max(60)).max(300), widths: z.record(z.string().max(60), z.number().int().min(60).max(900)), frozen: z.number().int().min(0).max(4) }).strict(),
  sort: z.object({ key: z.string().max(60), dir: z.enum(['asc', 'desc']) }).nullable(),
}).strict();
const viewBody = z.object({ name: z.string().trim().min(1).max(60), shared: z.boolean().default(false), config: viewConfig }).strict();

export async function listViews(db: DB, me: Me, callId: string) {
  if (!z.string().uuid().safeParse(callId).success) throw new AppError(404, 'Call not found.');
  return db.select({ id: applySavedViews.id, name: applySavedViews.name, shared: applySavedViews.shared, config: applySavedViews.config, mine: sql<boolean>`${applySavedViews.ownerId} = ${me.id}`, updatedAt: applySavedViews.updatedAt })
    .from(applySavedViews).where(and(eq(applySavedViews.callId, callId), or(eq(applySavedViews.ownerId, me.id), eq(applySavedViews.shared, true)))).orderBy(asc(applySavedViews.name));
}
export async function saveView(db: DB, me: Me, callId: string, raw: unknown, canShare: boolean, viewId?: string) {
  const b = viewBody.safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the view.');
  if (b.data.shared && !canShare) throw new HTTPException(403, { message: 'Only application managers can share a view.' });
  const cols = await columnsFor(db, callId);
  const problems = checkFilter(b.data.config.filter as Node, cols);
  if (problems.length) throw new AppError(422, problems[0]);
  if (viewId) {
    if (!z.string().uuid().safeParse(viewId).success) throw new AppError(404, 'View not found.');
    const [cur] = await db.select().from(applySavedViews).where(and(eq(applySavedViews.id, viewId), eq(applySavedViews.callId, callId)));
    if (!cur) throw new AppError(404, 'View not found.');
    if (cur.ownerId !== me.id && !(cur.shared && canShare)) throw new HTTPException(403, { message: 'Only its owner can change this view.' });
    const [u] = await db.update(applySavedViews).set({ name: b.data.name, shared: b.data.shared, config: b.data.config as ResponsesView, updatedAt: new Date() }).where(eq(applySavedViews.id, viewId)).returning();
    if (u.shared) await audit(db, me, 'apply.view.save', { type: 'apply_call', id: callId }, `Updated the shared view “${u.name}”`);
    return u;
  }
  const [v] = await db.insert(applySavedViews).values({ callId, ownerId: me.id, shared: b.data.shared, name: b.data.name, config: b.data.config as ResponsesView }).returning();
  if (v.shared) await audit(db, me, 'apply.view.save', { type: 'apply_call', id: callId }, `Shared a view of the applications: “${v.name}”`);
  return v;
}
export async function deleteView(db: DB, me: Me, callId: string, viewId: string, canShare: boolean) {
  if (!z.string().uuid().safeParse(viewId).success) throw new AppError(404, 'View not found.');
  const [cur] = await db.select().from(applySavedViews).where(and(eq(applySavedViews.id, viewId), eq(applySavedViews.callId, callId)));
  if (!cur) throw new AppError(404, 'View not found.');
  if (cur.ownerId !== me.id && !(cur.shared && canShare)) throw new HTTPException(403, { message: 'Only its owner can delete this view.' });
  await db.delete(applySavedViews).where(eq(applySavedViews.id, viewId));
  if (cur.shared) await audit(db, me, 'apply.view.delete', { type: 'apply_call', id: callId }, `Deleted the shared view “${cur.name}”`);
  return { ok: true };
}

