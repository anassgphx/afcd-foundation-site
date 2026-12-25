// AFCD Apply → a call's report, downloaded from its Analytics as PDF, Word or Excel. One dataset feeds all three: the
// call's figures over exactly the applications the Analytics filter selects (plus an optional date range on the
// submission date), its intake against the target, and every question's statistics. Counts and summaries only, unless
// the person asks to include applicants' answers: that needs the export permission, and is recorded in the audit log
// like any other export. Word and PDF are put together in the browser from this dataset; Excel is built here, with
// native charts.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { publicRef } from '../media/service.ts';
import { applyCalls, applyFormVersions, applySubmissions, media, pillars, projects, users } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { callAnalytics, type QuestionStats } from './analytics.ts';
import { intake } from './monitor.ts';
import { columnsFor, describeFilter, filterSql, node, type Node as FNode } from './responses.ts';
import { answer } from './export.ts';
import { CALL_TYPE_LABEL } from './calls.ts';
import { ELIGIBILITY_STATES, STAGES } from './stages.ts';
import { FIRST_ROW, S as X, workbook, type Cell, type Chart, type Sheet } from './xlsx.ts';
import type { Field, FormDef } from './engine.ts';
import { everyDay, questionRows, QUESTION_KIND, REPORT_SERIES } from './report-shared.ts';

type Me = NonNullable<Actor>;
const SUB = applySubmissions;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const CALL_STATUS: Record<string, string> = { draft: 'Draft', scheduled: 'Scheduled', open: 'Open', paused: 'Paused', closed: 'Closed', archived: 'Archived' };
/** Written answers per question, at most, when answers are included. */
const MAX_TEXT = 300;

const schema = z.object({
  filter: node.optional(),
  from: z.string().regex(DATE).optional(),
  to: z.string().regex(DATE).optional(),
  answers: z.boolean().default(false),
}).strict();
export type ReportOptions = z.infer<typeof schema>;

export type WrittenAnswers = { key: string; label: string; total: number; shown: number; rows: { reference: string; text: string }[] };
export type ApplicantRow = { reference: string; name: string; email: string; submittedAt: string; stage: string; eligibility: string; lang: string; score: number | null; answers: Record<string, string | number> };
export type ReportData = Awaited<ReturnType<typeof reportData>>;

const fmtDate = (d: Date | null, tz: string, time = false) => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'long', ...(time ? { timeStyle: 'short' } : {}) }).format(d) : null);

/** A call's program: its name, and its logo as Studio serves it (signed-in only), or null when it has none. */
export async function programOf(db: DB, projectId: string | null) {
  if (!projectId) return { name: null, logo: null };
  const [p] = await db.select({ name: projects.name, logo: media }).from(projects).leftJoin(media, eq(media.id, projects.logoMediaId)).where(eq(projects.id, projectId));
  const ref = p?.logo ? publicRef(p.logo, '/studio/media-file/') : null;
  return { name: p?.name ?? null, logo: ref && { url: ref.src, w: ref.w, h: ref.h } };
}
/** What the report's cover shows, for the preview in the "Report" pop-up. */
export async function reportCover(db: DB, callId: string) {
  const [call] = z.string().uuid().safeParse(callId).success ? await db.select().from(applyCalls).where(eq(applyCalls.id, callId)) : [];
  if (!call) throw new AppError(404, 'Call not found.');
  const p = await programOf(db, call.projectId);
  return { title: call.title, reference: call.reference, program: p.name, logo: p.logo };
}

/** The dataset of a call's report. `canExport` is whether this person may take applicants' answers out of Studio. */
export async function reportData(db: DB, me: Me, callId: string, raw: unknown, canExport: boolean) {
  if (!z.string().uuid().safeParse(callId).success) throw new AppError(404, 'Call not found.');
  const b = schema.safeParse(raw ?? {});
  if (!b.success) throw new AppError(422, 'Check the report options: dates are written YYYY-MM-DD.');
  const o = b.data;
  if (o.from && o.to && o.from > o.to) throw new AppError(422, 'The start date is after the end date.');
  if (o.answers && !canExport) throw new AppError(422, 'Including applicants’ answers needs the permission to export applications.');
  const [call] = await db.select().from(applyCalls).where(eq(applyCalls.id, callId));
  if (!call) throw new AppError(404, 'Call not found.');

  // the Analytics filter, narrowed to the date range on the submission date
  const base = (o.filter ?? { all: [] }) as FNode;
  const range: FNode[] = o.from || o.to ? [{ key: '$submitted', op: 'between', value: o.from ?? '2000-01-01', value2: o.to ?? '2999-12-31' } as FNode] : [];
  const filter: FNode = range.length ? { all: [base, ...range] } : base;
  const a = await callAnalytics(db, callId, { filter });
  const cols = await columnsFor(db, callId);
  const said = describeFilter(base, cols);
  const program = await programOf(db, call.projectId);
  const [pillar] = call.pillarId ? await db.select({ name: pillars.name }).from(pillars).where(eq(pillars.id, call.pillarId)) : [];
  const [who] = await db.select({ name: users.name }).from(users).where(eq(users.id, me.id));
  const flow = await intake(db, call);
  const tz = call.timeZone;
  const where = and(eq(SUB.callId, callId), isNull(SUB.deletedAt), filterSql(filter, cols, tz));

  // written answers (text questions): how many applications wrote one; the answers themselves only when asked
  const textQs = a.questions.filter((q) => q.kind === 'text' && (q.chart === 'count' || q.chart === 'top') && q.type !== 'file');
  const written: WrittenAnswers[] = [];
  if (o.answers) for (const q of textQs) {
    const T = sql`trim(${SUB.answers} ->> ${q.key})`;
    const rows = await db.select({ reference: SUB.reference, text: sql<string>`${T}` }).from(SUB).where(and(where, sql`${T} <> ''`)).orderBy(SUB.submittedAt).limit(MAX_TEXT);
    written.push({ key: q.key, label: q.label, total: q.answered, shown: rows.length, rows });
  }
  // one row per application, one column per question: personal data, only when asked and allowed
  let applicants: ApplicantRow[] = [];
  if (o.answers) {
    const subs = await db.select().from(SUB).where(where).orderBy(SUB.submittedAt).limit(5001);
    if (subs.length > 5000) throw new AppError(422, 'More than 5,000 applications match. Narrow the filter or the dates to include answers.');
    const versions = subs.length ? await db.select({ id: applyFormVersions.id, definition: applyFormVersions.definition }).from(applyFormVersions).where(inArray(applyFormVersions.id, [...new Set(subs.map((s) => s.versionId))])) : [];
    const fieldOf = new Map(versions.map((v) => [v.id, new Map((v.definition as FormDef).pages.flatMap((p) => p.fields).map((f) => [f.id, f]))]));
    const qcols = cols.filter((c) => !c.system && !c.sensitive);
    applicants = subs.map((s) => ({
      reference: s.reference, name: s.applicantName, email: s.applicantEmail, submittedAt: s.submittedAt.toISOString(),
      stage: STAGES[s.status as keyof typeof STAGES]?.label ?? s.status, eligibility: ELIGIBILITY_STATES[s.eligibility as keyof typeof ELIGIBILITY_STATES]?.label ?? s.eligibility,
      lang: LANG[s.lang] ?? s.lang, score: s.scoreBp === null ? null : s.scoreBp / 100,
      answers: Object.fromEntries(qcols.map((c) => {
        const f = fieldOf.get(s.versionId)?.get(c.key) ?? ({ id: c.key, type: c.type ?? 'short_text', label: { en: c.label } } as Field);
        const v = answer(f, (s.answers as Record<string, unknown>)[c.key]);
        const p = v !== null && typeof v === 'object' && !(v instanceof Date) ? v.v : v;
        return [c.key, typeof p === 'number' ? p : p instanceof Date ? p.toISOString() : String(p ?? '')];
      })),
    }));
  }
  const now = new Date();
  return {
    call: { id: call.id, title: call.title, reference: call.reference, status: CALL_STATUS[call.status] ?? call.status, type: CALL_TYPE_LABEL[call.callType as keyof typeof CALL_TYPE_LABEL] ?? call.callType,
      program: program.name, programLogo: program.logo, pillar: pillar?.name ?? null, opens: fmtDate(call.opensAt, tz, true), closes: fmtDate(call.closesAt, tz, true), places: call.places, timeZone: tz },
    generated: { at: now.toISOString(), label: fmtDate(now, tz, true)!, by: who?.name || me.email },
    scope: { filter: said, from: o.from ?? null, to: o.to ?? null, answers: o.answers },
    intake: { total: flow.total, drafts: flow.drafts, week: flow.week, pace: flow.pace, open: flow.open, daysLeft: flow.daysLeft, forecast: flow.forecast, target: flow.target,
      neededPerDay: flow.neededPerDay, state: flow.state, suggested: flow.suggested },
    analytics: a,
    questionColumns: cols.filter((c) => !c.system && !c.sensitive).map((c) => ({ key: c.key, label: c.label, removed: !!c.removed })),
    written, applicants,
  };
}

/** Records the report in the audit log: always when answers are in it (an export of personal data), as a plain
 *  report line otherwise. */
export async function recordReport(db: DB, me: Me, d: ReportData, format: 'pdf' | 'docx' | 'xlsx') {
  const name = { pdf: 'PDF', docx: 'Word', xlsx: 'Excel' }[format];
  const what = `${d.analytics.total} application${d.analytics.total === 1 ? '' : 's'}${d.scope.filter ? ` where ${d.scope.filter}` : ''}${d.scope.from || d.scope.to ? ` submitted ${d.scope.from ?? '…'} to ${d.scope.to ?? '…'}` : ''}`;
  await audit(db, me, d.scope.answers ? 'apply.submission.export' : 'apply.report', { type: 'apply_call', id: d.call.id },
    d.scope.answers ? `Exported the ${name} report with applicants’ answers (${what})` : `Downloaded the ${name} report (${what})`,
    { format, count: d.analytics.total, filter: d.scope.filter || null, from: d.scope.from, to: d.scope.to, answers: d.scope.answers });
}

// ---------------------------------------------------------------- Excel
const pct = (n: number, of: number) => (of ? n / of : null);
type Logo = { png: Buffer; w: number; h: number; alt: string };
/** The AFCD logo and the program's, as PNG pictures for the Excel file. One that cannot be read is left out. */
export async function reportLogos(cfg: Config, d: { call: Pick<ReportData['call'], 'title' | 'program' | 'programLogo'> }): Promise<Logo[]> {
  const read = async (path: string, alt: string, w: number, h: number): Promise<Logo[]> => {
    try {
      const { data, info } = await sharp(readFileSync(path)).resize(w * 2, h * 2, { fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
      return [{ png: data, w: Math.round(info.width / 2), h: Math.round(info.height / 2), alt }];
    } catch { return []; }
  };
  const p = d.call.programLogo;
  return [...await read(resolve(cfg.siteRoot, 'assets/brand/afcd-logo.png'), 'AFCD Foundation', 250, 52),
    ...(p ? await read(resolve(cfg.mediaDir, p.url.split('/').pop()!), `${d.call.program ?? d.call.title} logo`, 150, 72) : [])];
}
export function reportXlsx(d: ReportData, logos: Logo[] = []) {
  const a = d.analytics, c = d.call, total = a.total;
  const note = `${c.reference} · generated ${d.generated.label} by ${d.generated.by}${d.scope.filter ? ` · filtered: ${d.scope.filter}` : ''}${d.scope.from || d.scope.to ? ` · submitted ${d.scope.from ?? 'from the start'} to ${d.scope.to ?? 'today'}` : ''}`;
  const sheets: Sheet[] = [];
  const kpi = (label: string, v: Cell, help = ''): Cell[] => [{ v: label, s: X.bold }, v, { v: help, s: X.wrap }];
  const head = (label: string): Cell[] => [{ v: label, s: X.h2 }, null, null];
  const decided = a.decided;
  sheets.push({ name: 'Summary', title: `${c.title}: applications report`, note, noFilter: true,
    ...(logos.length ? { top: 92, images: logos.map((m, i) => ({ png: m.png, alt: m.alt, w: m.w, h: m.h, x: i ? logos[0].w + 44 : 8, y: Math.round(44 - m.h / 2) })) } : {}),
    columns: [{ header: 'Indicator', width: 34 }, { header: 'Value', width: 22 }, { header: 'Note', width: 70 }], rows: [
    head('The call'),
    kpi('Reference', c.reference), kpi('Status', c.status), kpi('Type', c.type), kpi('Program', c.program ?? '—'), kpi('Pillar', c.pillar ?? '—'),
    kpi('Opens', c.opens ?? 'Not set'), kpi('Deadline', c.closes ?? 'Not set'), kpi('Places', c.places ?? 'Not stated'),
    [null, null, null], head('Applications'),
    kpi('Applications in this report', total, d.scope.filter || d.scope.from || d.scope.to ? `Of ${a.everyone} in the call` : 'Submitted applications'),
    kpi('Started, not submitted', a.drafts, 'Forms begun and not sent yet (whole call)'),
    kpi('Selected', a.byStatus.selected ?? 0, c.places ? `Of ${c.places} places` : ''),
    kpi('Shortlisted (incl. interview)', (a.byStatus.shortlisted ?? 0) + (a.byStatus.interview ?? 0)),
    kpi('Decided', decided, 'Selected, waitlisted or not selected'),
    kpi('Acceptance rate', a.acceptance === null ? '—' : { v: a.acceptance, s: X.pct }, 'Selected out of decided'),
    kpi('Eligible', a.byEligibility.eligible ?? 0, total ? `${Math.round(((a.byEligibility.eligible ?? 0) / total) * 100)}% of applications` : ''),
    kpi('Average score', a.score.mean === null ? '—' : { v: Math.round(a.score.mean * 10) / 10, s: X.num1 }, a.score.n ? `${a.score.n} reviewed, out of 100` : 'No final review yet'),
    [null, null, null], head('Intake (whole call)'),
    kpi('Last 7 days', d.intake.week), kpi('Pace', { v: d.intake.pace, s: X.num1 }, 'Applications per day over the last 7 days'),
    kpi('Days left', d.intake.daysLeft ?? '—'), kpi('Forecast at the deadline', d.intake.forecast ?? '—', 'At the current pace'),
    kpi('Target', d.intake.target ?? 'Not set', d.intake.target ? { reached: 'Reached', on_track: 'On track', behind: 'Behind', closed: 'Closed before reaching it', none: '' }[d.intake.state] : d.intake.suggested ? `Suggested: ${d.intake.suggested} (three per place)` : ''),
    kpi('Needed per day', d.intake.neededPerDay ?? '—', 'To reach the target by the deadline'),
  ] });

  // a sheet per breakdown: label, count, share, with its chart beside the table
  const breakdown = (name: string, title: string, rows: { label: string; n: number }[], of: number, kind: Chart['kind'], extra = '') => {
    const r: Cell[][] = rows.map((x) => [x.label, x.n, pct(x.n, of) === null ? null : { v: pct(x.n, of)!, s: X.pct }]);
    const charts: Chart[] = of && rows.length ? [{ kind, title, series: 'Applications', cat: 0, val: 1, from: 0, to: rows.length - 1, colour: '#0A0A0A', colours: REPORT_SERIES,
      at: { col: 4, row: FIRST_ROW - 2, cols: 8, rows: Math.max(14, Math.min(40, rows.length * 2 + 4)) } }] : [];
    sheets.push({ name, title, note: `${note}${extra ? ` · ${extra}` : ''}${!of ? ' · No application in this report yet.' : ''}`, noFilter: true, charts,
      columns: [{ header: 'Answer', width: 40 }, { header: 'Count', width: 10 }, { header: 'Share', width: 10 }], rows: r });
  };
  const days = everyDay(a.perDay); let cum = 0;
  sheets.push({ name: 'Daily intake', title: 'Applications per day', note: `${note} · days in ${c.timeZone}${!days.length ? ' · No application in this report yet.' : ''}`, noFilter: true,
    columns: [{ header: 'Day', width: 16 }, { header: 'Applications', width: 14 }, { header: 'Running total', width: 14 }],
    rows: days.map((x) => [{ v: new Date(`${x.day}T00:00:00Z`), s: X.day }, x.n, (cum += x.n)]),
    charts: days.length ? [
      { kind: 'column', title: 'Applications per day', series: 'Applications', cat: 0, val: 1, from: 0, to: days.length - 1, dates: true, colour: '#0A0A0A', at: { col: 4, row: 2, cols: 10, rows: 16 } },
      { kind: 'line', title: 'Running total', series: 'Running total', cat: 0, val: 2, from: 0, to: days.length - 1, dates: true, colour: '#257DE0', at: { col: 4, row: 19, cols: 10, rows: 16 } }] : [] });
  breakdown('Stage', 'Where applications are', Object.entries(STAGES).map(([k, s]) => ({ label: s.label, n: a.byStatus[k] ?? 0 })), total, 'bar');
  breakdown('Eligibility', 'Eligibility', Object.entries(ELIGIBILITY_STATES).map(([k, s]) => ({ label: s.label, n: a.byEligibility[k] ?? 0 })), total, 'pie');
  breakdown('Language', 'Language of the form', ['en', 'fr', 'ar'].map((k) => ({ label: LANG[k], n: a.byLang[k] ?? 0 })), total, 'pie');

  // every question in one overview, then a sheet per question that has a chart
  sheets.push({ name: 'Questions', title: 'Questions overview', note, columns: [{ header: '#', width: 6 }, { header: 'Question', width: 56 }, { header: 'Kind', width: 16 }, { header: 'Answered', width: 11 }, { header: 'No answer', width: 11 }, { header: 'Response rate', width: 13 }, { header: 'Note', width: 44 }],
    rows: a.questions.map((q, i) => [i + 1, { v: q.label, s: X.wrap }, QUESTION_KIND[q.chart], q.answered, q.missing, pct(q.answered, total) === null ? null : { v: pct(q.answered, total)!, s: X.pct },
      [q.removed ? 'Removed from the form (earlier answers kept)' : '', q.chart === 'bars' && q.multi ? 'Several answers possible' : '', q.chart === 'histogram' && q.mean !== null ? `Average ${q.mean.toFixed(1)}, median ${q.median}, ${q.min} to ${q.max}` : '', q.chart === 'top' ? `${q.distinct} different answers` : ''].filter(Boolean).join(' · ')]) });
  a.questions.forEach((q, i) => {
    const rows = questionRows(q); if (!rows.length) return;
    const many = q.chart === 'bars' && q.multi;
    const pie = q.chart === 'bars' && !q.multi && rows.length <= 6;
    breakdown(`Q${String(i + 1).padStart(2, '0')} ${q.label}`, q.label, rows, q.answered, pie ? 'pie' : q.chart === 'histogram' || q.chart === 'months' ? 'column' : 'bar',
      [`${q.answered} answered, ${q.missing} without an answer`, many ? 'several answers possible: shares can add up to more than 100%' : '', q.removed ? 'removed from the form' : '',
        q.chart === 'top' && q.distinct > q.top.length ? `${q.distinct} different answers, the ${q.top.length} most frequent shown` : ''].filter(Boolean).join(' · '));
  });
  if (d.scope.answers) {
    const qs = d.questionColumns;
    sheets.push({ name: 'Applications', title: 'Applications, one row each', note: `${note} · personal data: keep it private and delete it when no longer needed. Sensitive questions are never included.`,
      columns: [{ header: 'Reference', width: 18 }, { header: 'Applicant', width: 24 }, { header: 'Email', width: 28 }, { header: 'Submitted', width: 18 }, { header: 'Stage', width: 16 }, { header: 'Eligibility', width: 14 }, { header: 'Language', width: 10 }, { header: 'Score', width: 8 },
        ...qs.map((q) => ({ header: q.removed ? `${q.label} (removed)` : q.label, width: 24 }))],
      rows: d.applicants.map((s) => [{ v: s.reference, s: X.ref }, { v: s.name, s: X.bold }, s.email, local(new Date(s.submittedAt), c.timeZone), s.stage, s.eligibility, s.lang, s.score === null ? null : { v: s.score, s: X.num1 },
        ...qs.map((q) => { const v = s.answers[q.key]; return typeof v === 'string' && v.length > 40 ? { v, s: X.wrap } : v; })]) });
    for (const w of d.written) if (w.rows.length) sheets.push({ name: `Text ${w.label}`, title: w.label, note: `${note} · ${w.total} written answers${w.shown < w.total ? `, the first ${w.shown} shown` : ''}`,
      columns: [{ header: 'Reference', width: 18 }, { header: 'Answer', width: 100 }], rows: w.rows.map((r) => [{ v: r.reference, s: X.ref }, { v: r.text, s: X.wrap }]) });
  }
  sheets.push({ name: 'About', title: 'How this report is made', note, noFilter: true, columns: [{ header: 'Note', width: 120 }], rows: METHOD(d).map((t) => [{ v: t, s: X.wrap }]) });
  return { bytes: workbook(sheets, { title: `${c.reference} report`, author: d.generated.by }), filename: `${c.reference}-report-${d.generated.at.slice(0, 10)}.xlsx` };
}

/** The methodology notes, shared by every format. */
export function METHOD(d: ReportData): string[] {
  return [
    `Generated from AFCD Studio on ${d.generated.label} by ${d.generated.by}. Figures are those of that moment.`,
    `Applications are submitted applications that are not deleted. "Started, not submitted" counts forms begun and not sent yet, for the whole call.`,
    d.scope.filter || d.scope.from || d.scope.to ? `This report covers only applications where ${[d.scope.filter, d.scope.from || d.scope.to ? `the submission date is from ${d.scope.from ?? 'the start'} to ${d.scope.to ?? 'today'}` : ''].filter(Boolean).join(' and ')}.` : 'This report covers every application of the call.',
    `Days and times are in ${d.call.timeZone}. Intake figures (pace, forecast, target) are always for the whole call.`,
    'Shares are out of the applications that answered the question. Where several answers were possible, shares can add up to more than 100%.',
    'Questions removed from the form are kept with the answers given before they were removed, and are marked as removed.',
    'Names, emails, phone numbers, consents and sensitive questions are never charted.',
    d.scope.answers ? 'This file contains applicants’ answers: personal data. Keep it private and delete it when it is no longer needed. Its download is recorded in the audit log.' : 'Counts and summaries only: no applicant is named in this report.',
  ];
}
function local(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute));
}
