// AFCD Apply → the Export screen of a call's Applicants tab: every application, or those its filter selects, as a designed
// Excel workbook (summary with charts, all applications, one sheet per stage or answer, team members) or as the dataset the
// browser lays out as a PDF. Same filter engine and program guard as the responses table. Questions marked sensitive are
// never exported, and each export is recorded in the audit log.
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyFormVersions, users } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import type { Field, FormDef } from './engine.ts';
import { answer, badge, ELIG, LANG, local, STAGE } from './export.ts';
import * as R from './responses.ts';
import { reportCover, reportLogos } from './report.ts';
import { BAR, ELIGIBILITY_STATES, STAGES, type StageDef } from './stages.ts';
import { FIRST_ROW, S, workbook, type Cell, type Chart, type Sheet } from './xlsx.ts';

type Me = NonNullable<Actor>;
type Row = Awaited<ReturnType<typeof R.selectForExport>>['rows'][number];

/** "Individual" or "Team of 3": a column only the export has. */
const TEAM: R.Column = { key: '$team', label: 'Type', kind: 'choice', system: true, options: [{ value: 'individual', label: 'Individuals' }, { value: 'team', label: 'Teams' }] };
const MAX_LIST = 2000, MAX_FULL = 300, MAX_SPLIT = 40;

const shape = z.object({
  filter: R.node.optional(), q: z.string().max(200).default(''), team: z.enum(['', 'individual', 'team']).default(''),
  sort: z.object({ key: z.string().max(60), dir: z.enum(['asc', 'desc']) }).nullable().default(null),
  keys: z.array(z.string().max(60)).min(1).max(250),
  /** a sheet (or a section of the PDF) for each value of this column */ split: z.string().max(60).default(''),
  members: z.boolean().default(true), layout: z.enum(['list', 'full']).default('list'),
  format: z.enum(['xlsx', 'pdf']).default('xlsx'),
}).strict();

const plain = (c: Cell) => (c !== null && typeof c === 'object' && !(c instanceof Date) ? c.v : c);
const teamOf = (s: Row) => s.team ?? [];
const plural = (n: number, one: string) => `${n.toLocaleString('en-GB')} ${one}${n === 1 ? '' : 's'}`;

/** What every format needs: the chosen applications, the columns to write (sensitive ones removed) and each cell's value. */
async function load(db: DB, callId: string, raw: unknown) {
  const p = shape.safeParse(raw ?? {});
  if (!p.success) throw new AppError(422, 'Choose the format and the columns to export.');
  const o = p.data;
  const { call: c0, cols: base, rows, filter } = await R.selectForExport(db, callId, { ...(o.filter ? { filter: o.filter } : {}), q: o.q, team: o.team, sort: o.sort }, R.EXPORT_DEPTH);
  const [call] = await db.select().from(applyCalls).where(eq(applyCalls.id, c0.id));
  const cols = [...base, TEAM], by = new Map(cols.map((c) => [c.key, c]));
  const known = [...new Set(o.keys)].filter((k) => by.has(k));
  const take = known.map((k) => by.get(k)!).filter((c) => !c.sensitive), leftOut = known.filter((k) => by.get(k)!.sensitive);
  if (!take.length) throw new AppError(422, 'Choose at least one column that can be exported.');
  const ids = [...new Set(rows.map((r) => r.versionId))];
  const versions = ids.length ? await db.select({ id: applyFormVersions.id, definition: applyFormVersions.definition }).from(applyFormVersions).where(inArray(applyFormVersions.id, ids)) : [];
  const fieldOf = new Map(versions.map((v) => [v.id, new Map((v.definition as FormDef).pages.flatMap((x) => x.fields).map((f) => [f.id, f]))]));
  const value = (c: R.Column, s: Row): Cell => {
    switch (c.key) {
      case '$reference': return s.reference;
      case '$name': return s.applicantName;
      case '$email': return s.applicantEmail;
      case '$team': return teamOf(s).length ? `Team of ${teamOf(s).length + 1}` : 'Individual';
      case '$status': return badge(STAGE[s.status] ?? [s.status, 'grey']);
      case '$eligibility': return badge(ELIG[s.eligibility] ?? [s.eligibility, 'grey']);
      case '$score': return s.scoreBp === null ? '' : s.scoreBp / 100;
      case '$submitted': return local(s.submittedAt, call.timeZone);
      case '$lang': return LANG[s.lang] ?? s.lang;
    }
    // each answer in the words of the form it was given in; an older form may have marked the question sensitive
    const f = fieldOf.get(s.versionId)?.get(c.key) ?? { id: c.key, type: c.type ?? 'short_text', label: { en: c.label } } as Field;
    return f.private ? '' : answer(f, (s.answers as Record<string, unknown>)[c.key]);
  };
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const text = (c: R.Column, s: Row) => { const v = plain(value(c, s)); return v === null || v === undefined ? '' : v instanceof Date ? day.format(v) : typeof v === 'number' ? String(Math.round(v * 100) / 100) : String(v); };
  const said = [filter ? R.describeFilter(filter, cols) : '', o.team ? (o.team === 'team' ? 'teams only' : 'individuals only') : '', o.q ? `matching “${o.q}”` : ''].filter(Boolean).join(', ');

  // one group per value of the chosen column, in the order its options have (then "No answer")
  let groups: { label: string; rows: Row[] }[] = [];
  if (o.split) {
    const c = by.get(o.split);
    if (!c || c.sensitive || !(c.kind === 'choice' || c.kind === 'bool')) throw new AppError(422, 'Choose a question with a single choice to split by.');
    const m = new Map<string, Row[]>();
    for (const s of rows) { const k = c.key === '$team' ? (teamOf(s).length ? 'Teams' : 'Individuals') : text(c, s) || 'No answer'; m.set(k, [...(m.get(k) ?? []), s]); }
    const order = (c.options ?? []).map((x) => x.label.replace(/ \(old option\)$/, ''));
    const at = (l: string) => (l === 'No answer' ? 1e6 : order.includes(l) ? order.indexOf(l) : 1e5);
    groups = [...m].map(([label, r]) => ({ label, rows: r })).sort((a, b) => at(a.label) - at(b.label) || a.label.localeCompare(b.label));
    if (groups.length > MAX_SPLIT) throw new AppError(422, `“${c.label}” has ${groups.length} different answers. Choose one with at most ${MAX_SPLIT}.`);
  }
  return { o, call, cols, rows, take, leftOut, value, text, said, groups, people: rows.reduce((n, s) => n + teamOf(s).length + 1, 0) };
}
type Loaded = Awaited<ReturnType<typeof load>>;

/** The screen's live preview: the counts beside each quick filter, and the first rows as they will be written. */
export async function exportPreview(db: DB, callId: string, raw: unknown) {
  const d = await load(db, callId, raw);
  const facets = await R.exportFacets(db, callId, { ...(d.o.filter ? { filter: d.o.filter } : {}), q: d.o.q, team: d.o.team });
  return { ...facets, people: d.people, groups: d.groups.map((g) => ({ label: g.label, n: g.rows.length })),
    columns: d.take.map((c) => ({ key: c.key, label: c.label })),
    rows: d.rows.slice(0, 12).map((s) => ({ id: s.id, status: s.status, eligibility: s.eligibility, cells: d.take.map((c) => d.text(c, s).slice(0, 140)) })) };
}

const width = (c: R.Column) => (c.key === '$email' ? 30 : c.key === '$name' ? 26 : c.key === '$reference' ? 20 : c.key === '$submitted' ? 20 : c.key === '$score' ? 12 : c.key === '$lang' ? 11 : c.key === '$team' ? 13
  : c.system ? 20 : c.type === 'long_text' ? 52 : c.kind === 'multi' || c.kind === 'file' ? 32 : c.kind === 'number' || c.kind === 'bool' ? 13 : 24);
const EMAIL = /^[^\s@<>"?&]+@[^\s@<>"?&]+\.[^\s@<>"?&]+$/;

/** One row per application: grouped headings, coloured stages, a link to open each one in Studio. */
function table(cfg: Config, d: Loaded, name: string, title: string, note: string, rows: Row[]): Sheet {
  const w = d.take.map(width), wrapAt = (t: string, i: number) => Math.ceil(t.length / Math.max(8, w[i] * 1.05));
  const bands: NonNullable<Sheet['bands']> = [];
  d.take.forEach((c, i) => { const label = c.system ? 'Application' : c.removed ? 'Earlier questions' : c.page || 'Form'; const last = bands[bands.length - 1]; if (last?.label === label) last.to = i; else bands.push({ label, from: i, to: i }); });
  const links: NonNullable<Sheet['links']> = [], heights: number[] = [];
  const cells = rows.map((s, r) => {
    let lines = 1;
    const out = d.take.map((c, i): Cell => {
      const v = d.value(c, s);
      if (c.key === '$reference') { links.push({ row: r, col: i, url: `${cfg.origin}/studio/apply/calls/${d.call.id}/applicants?app=${s.id}` }); return { v: s.reference, s: S.link }; }
      if (c.key === '$email') { if (!EMAIL.test(s.applicantEmail)) return s.applicantEmail; links.push({ row: r, col: i, url: `mailto:${s.applicantEmail}` }); return { v: s.applicantEmail, s: S.link }; }
      if (c.key === '$name') return { v: s.applicantName, s: S.bold };
      if (c.key === '$score') return typeof v === 'number' ? { v, s: S.num1 } : v;
      if (typeof v === 'string' && (v.length > w[i] || v.includes('\n'))) { lines = Math.max(lines, v.split('\n').reduce((n, x) => n + Math.max(1, wrapAt(x, i)), 0)); return { v, s: S.wrap }; }
      return v;
    });
    heights.push(Math.min(8, lines) * 15 + 5);          // long answers keep their whole text; the row shows the first lines
    return out;
  });
  const score = d.take.findIndex((c) => c.key === '$score');
  return { name, title, note, rows: cells, heights, links, bands, print: true, freeze: d.take[0]?.key === '$reference' && d.take[1]?.key === '$name' ? 2 : d.take[0]?.system ? 1 : 0,
    headHeight: Math.min(4, Math.max(2, ...d.take.map((c, i) => wrapAt(c.label, i)))) * 15 + 4, ...(score >= 0 ? { bars: [score] } : {}),
    columns: d.take.map((c, i) => ({ header: c.removed ? `${c.label} (removed)` : c.label, width: w[i] })) };
}

async function toXlsx(db: DB, cfg: Config, d: Loaded, by: string, when: string) {
  const { call, rows } = d, n = rows.length, cover = await reportCover(db, call.id);
  const scope = `${plural(n, 'application')}${d.said ? ` · ${d.said}` : ' · no filter'}`;
  const note = `${call.reference} · ${scope} · created ${when} by ${by} · times in ${call.timeZone}`;
  const lists: Sheet[] = [table(cfg, d, 'Applications', `Applications · ${call.title}`, note, rows)];
  const used = new Set(['summary', 'applications', 'team members']);
  const free = (s: string) => { const b = s.replace(/[[\]:*?/\\']/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 28) || 'Group'; let x = b, i = 2; while (used.has(x.toLowerCase())) x = `${b.slice(0, 25)} ${i++}`; used.add(x.toLowerCase()); return x; };
  for (const g of d.groups) lists.push(table(cfg, d, free(g.label), `${g.label} · ${call.title}`, `${plural(g.rows.length, 'application')} of ${n} in this file · created ${when} by ${by}`, g.rows));
  const teams = rows.filter((s) => teamOf(s).length);
  if (d.o.members && teams.length) {
    const people = teams.flatMap((s): Cell[][] => [[s.reference, 'Lead', { v: s.applicantName, s: S.bold }, s.applicantEmail, '', '', badge(STAGE[s.status] ?? [s.status, 'grey'])],
      ...teamOf(s).map((m): Cell[] => [s.reference, 'Member', m.name, m.email || 'No email', m.phone, m.age, badge(STAGE[s.status] ?? [s.status, 'grey'])])]);
    lists.push({ name: 'Team members', title: `Team members · ${call.title}`, note: `${plural(teams.length, 'team')} · ${people.length} people · the lead is the person who applied`, print: true, freeze: 3, rows: people,
      columns: [{ header: 'Reference', width: 20 }, { header: 'Role', width: 10 }, { header: 'Name', width: 26 }, { header: 'Email', width: 30 }, { header: 'Phone', width: 18 }, { header: 'Age', width: 10 }, { header: 'Stage', width: 20 }] });
  }

  // the first sheet: what is in the file, with links, and the main numbers as charts
  const out: Cell[][] = [], links: NonNullable<Sheet['links']> = [], charts: Chart[] = [];
  const head = (t: string) => { if (out.length) out.push([null, null, null]); out.push([{ v: t, s: S.h2 }, null, null]); };
  const share = (x: number): Cell => (n ? { v: x / n, s: S.pct } : null);
  head('In this file');
  lists.forEach((s, i) => { links.push({ row: out.length, col: 0, sheet: i + 1 }); out.push([{ v: s.name, s: S.link }, s.rows.length, null]); });
  const place = (i: number, h: number) => ({ col: 4 + (i % 2) * 7, row: FIRST_ROW - 1 + Math.floor(i / 2) * 18, cols: 7 - (i % 2 ? 0 : 1), rows: h });
  const counts = (title: string, list: [string, Cell, number, string][], kind: Chart['kind']) => {
    const live = list.filter((x) => x[2]); if (!live.length) return;
    head(title); const from = out.length;
    live.forEach(([, c, k]) => out.push([c, k, share(k)]));
    charts.push({ kind, title, series: 'Applications', cat: 0, val: 1, from, to: out.length - 1, colour: '#1D4ED8', colours: live.map((x) => x[3]), at: place(charts.length, 16) });
  };
  const states = (set: Record<string, StageDef>, look: typeof STAGE, k: 'status' | 'eligibility') => Object.entries(set).map(([key, def]): [string, Cell, number, string] => [key, badge(look[key]), rows.filter((s) => s[k] === key).length, BAR[def.tone]]);
  counts('Stage', states(STAGES, STAGE, 'status'), 'bar');
  counts('Eligibility', states(ELIGIBILITY_STATES, ELIG, 'eligibility'), 'pie');
  counts('Language', Object.entries(LANG).map(([k, l], i) => [k, l, rows.filter((s) => s.lang === k).length, ['#1D4ED8', '#0D9488', '#D97706'][i]]), 'pie');
  if (teams.length) counts('Individuals and teams', [['individual', 'Individuals', n - teams.length, '#1D4ED8'], ['team', 'Teams', teams.length, '#7C3AED']], 'pie');
  const days = new Map<string, number>();
  for (const s of rows) { const k = local(s.submittedAt, call.timeZone).toISOString().slice(0, 10); days.set(k, (days.get(k) ?? 0) + 1); }
  if (days.size > 1) {
    head('Submitted per day'); const from = out.length;
    [...days].sort().forEach(([k, x]) => out.push([{ v: new Date(`${k}T00:00:00Z`), s: S.day }, x, share(x)]));
    charts.push({ kind: 'column', title: 'Submitted per day', series: 'Applications', cat: 0, val: 1, from, to: out.length - 1, dates: true, colour: '#0F766E', at: place(charts.length, 16) });
  }
  head('Good to know');
  for (const t of ['Personal data: keep this file private and delete it when it is no longer needed.', ...(d.leftOut.length ? ['Answers marked sensitive in the form are never exported.'] : []), 'Click a reference to open the application in Studio.', 'An empty cell means the question was not answered, or not asked.']) out.push([{ v: t, s: S.note }, null, null]);
  const logos = await reportLogos(cfg, { call: { title: cover.title, program: cover.program, programLogo: cover.logo } });
  const first: Sheet = { name: 'Summary', title: call.title, note, noFilter: true, print: true, rows: out, links, charts, columns: [{ header: 'Summary', width: 32 }, { header: 'Applications', width: 14 }, { header: 'Share', width: 10 }],
    ...(logos.length ? { top: 92, images: logos.map((m, i) => ({ png: m.png, alt: m.alt, w: m.w, h: m.h, x: i ? logos[0].w + 44 : 8, y: Math.round(44 - m.h / 2) })) } : {}) };
  return workbook([first, ...lists], { title: `Applications · ${call.title}`, author: by });
}

/** The PDF's content, laid out by the browser (admin/apply/exportPdf.ts): text only, already in the reader's words. */
function toPdf(d: Loaded, cover: Awaited<ReturnType<typeof reportCover>>, by: string, when: string) {
  const at = new Map(d.rows.map((s, i) => [s.id, i]));
  return {
    call: { title: cover.title, reference: cover.reference, program: cover.program, programLogo: cover.logo, timeZone: d.call.timeZone },
    by, when, total: d.rows.length, people: d.people, said: d.said, layout: d.o.layout, sensitiveLeftOut: d.leftOut.length > 0,
    columns: d.take.map((c) => ({ key: c.key, label: c.label, page: c.system ? '' : c.page || 'Form', long: c.type === 'long_text' })),
    byStatus: Object.fromEntries(Object.keys(STAGES).map((k) => [k, d.rows.filter((s) => s.status === k).length])),
    groups: d.groups.map((g) => ({ label: g.label, rows: g.rows.map((s) => at.get(s.id)!) })),
    rows: d.rows.map((s) => ({ reference: s.reference, name: s.applicantName, status: s.status, eligibility: s.eligibility, submitted: d.text({ key: '$submitted' } as R.Column, s), cells: d.take.map((c) => d.text(c, s)),
      members: d.o.members ? teamOf(s).map((m) => [m.name, m.email, m.phone, m.age].filter(Boolean).join(' · ')) : [] })),
  };
}
export type ExportPdf = ReturnType<typeof toPdf>;

export async function exportCall(db: DB, cfg: Config, me: Me, callId: string, raw: unknown) {
  const d = await load(db, callId, raw), n = d.rows.length;
  if (!n) throw new AppError(422, 'No application matches: nothing to export.');
  const max = d.o.layout === 'full' ? MAX_FULL : MAX_LIST;
  if (d.o.format === 'pdf' && n > max) throw new AppError(422, `A PDF holds at most ${max.toLocaleString('en-GB')} ${d.o.layout === 'full' ? 'full applications' : 'applications'}. Narrow the filter, or choose Excel.`);
  const [who] = await db.select({ name: users.name }).from(users).where(eq(users.id, me.id));
  const by = who?.name || me.email;
  const when = new Intl.DateTimeFormat('en-GB', { timeZone: d.call.timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
  const name = `${d.call.reference}-applications-${new Date().toISOString().slice(0, 10)}`;
  const file = d.o.format === 'xlsx' ? { bytes: await toXlsx(db, cfg, d, by, when), filename: `${name}.xlsx` } : { pdf: { ...toPdf(d, await reportCover(db, d.call.id), by, when), filename: name } };
  await audit(db, me, 'apply.submission.export', { type: 'apply_call', id: d.call.id }, `Exported ${plural(n, 'application')}${d.said ? ` where ${d.said}` : ''} to ${d.o.format === 'xlsx' ? 'Excel' : 'PDF'}`,
    { format: d.o.format, layout: d.o.format === 'pdf' ? d.o.layout : null, count: n, people: d.people, columns: d.take.map((c) => c.key), filter: d.said || null, split: d.o.split || null, sensitiveLeftOut: d.leftOut });
  return file;
}
