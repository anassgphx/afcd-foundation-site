// AFCD Apply → a call's report as PDF (the browser's "Save as PDF") or Word (.docx), put together in the browser from
// the dataset the server gives (POST /apply/calls/:id/report). One outline feeds both: a cover with the AFCD logo and the program's, contents, an executive
// summary, intake over time, stages, eligibility and language, every question with its chart and table, written
// answers, and how the report is made. Charts are SVG, drawn here; Word gets them as PNG images. Excel is built on the
// server with native charts.
import type { ReportData } from '../../server/modules/apply/report.ts';
import { everyDay, questionRows, QUESTION_KIND, REPORT_SERIES } from '../../server/modules/apply/report-shared.ts';
import { ELIGIBILITY_STATES, STAGES } from '../../server/modules/apply/stages.ts';

export type Report = ReportData & { method: string[] };
type Row = { label: string; n: number };
type Svg = { svg: string; w: number; h: number; alt: string };
type Block =
  | { t: 'h1' | 'h2'; text: string; id: string }
  | { t: 'p'; text: string; muted?: boolean }
  | { t: 'kpis'; items: { label: string; value: string; sub?: string }[] }
  | { t: 'chart'; chart: Svg }
  | { t: 'table'; head: string[]; rows: string[][]; num: number[]; widths?: number[] }
  | { t: 'list' | 'lead'; items: string[] };

// ---------------------------------------------------------------- formatting
const INK = '#0A0A0A', MUTED = '#52525B', GRID = '#E4E4E7', AXIS = '#A1A1AA', BLUE = REPORT_SERIES[0], TRACK = '#F4F4F5';
export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Text inside a CSS string (page headers): no quotes, backslashes or line breaks can end it. */
export const cssStr = (s: string) => s.replace(/[\\"\n\r]/g, ' ').replace(/</g, '\\3C ');
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '—');
const num = (n: number) => n.toLocaleString('en-GB');
const day = (k: string, year = false) => new Date(`${k}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const FONT = 'font-family="Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"';
const svgDoc = (w: number, h: number, body: string, alt: string): Svg => ({ w, h, alt,
  svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" ${FONT}><title>${esc(alt)}</title><rect width="${w}" height="${h}" fill="#fff"/>${body}</svg>` });
const T = (x: number, y: number, s: string, o: { size?: number; fill?: string; anchor?: string; weight?: number } = {}) =>
  `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${o.size ?? 12}" fill="${o.fill ?? INK}"${o.anchor ? ` text-anchor="${o.anchor}"` : ''}${o.weight ? ` font-weight="${o.weight}"` : ''}>${esc(s)}</text>`;
/** A bar whose data end (right or top) is rounded and whose base sits square on the axis. */
const barH = (x: number, y: number, w: number, h: number, c: string) => { if (w <= 0) return ''; const r = Math.min(4, w / 2, h / 2); return `<path d="M${x},${y}h${w - r}a${r},${r} 0 0 1 ${r},${r}v${h - 2 * r}a${r},${r} 0 0 1 -${r},${r}h-${w - r}z" fill="${c}"/>`; };
const barV = (x: number, base: number, w: number, h: number, c: string) => { if (h <= 0) return ''; const r = Math.min(4, w / 2, h / 2); return `<path d="M${x},${base}v-${h - r}a${r},${r} 0 0 1 ${r},-${r}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h - r}z" fill="${c}"/>`; };
/** The top of an axis with four even, round steps. */
const nice = (m: number) => { for (let p = 1; ; p *= 10) for (const k of [1, 2, 3, 4, 5, 6, 8]) if (k * p * 4 >= m) return k * p * 4; };

// ---------------------------------------------------------------- charts
/** Horizontal bars, one per answer, with the count and share at the end of each bar. */
function hbars(rows: Row[], of: number, alt: string): Svg {
  const W = 640, L = 220, R = 92, row = 28, top = 4, bh = 12, span = W - L - R;
  const max = Math.max(1, ...rows.map((r) => r.n)); const h = top * 2 + rows.length * row;
  let b = '';
  rows.forEach((r, i) => {
    const y = top + i * row, w = r.n ? Math.max(6, (span * r.n) / max) : 0;
    const pill = (pw: number, c: string) => `<rect x="${L}" y="${y + (row - bh) / 2}" width="${pw.toFixed(1)}" height="${bh}" rx="${Math.min(bh, pw) / 2}" fill="${c}"/>`;
    b += T(0, y + row / 2 + 4, clip(r.label, 34)) + pill(span, TRACK) + (w ? pill(w, INK) : '')
      + T(W - 46, y + row / 2 + 4, num(r.n), { anchor: 'end', weight: 600 }) + T(W, y + row / 2 + 4, pct(r.n, of), { size: 11, fill: MUTED, anchor: 'end' });
  });
  return svgDoc(W, h, b, alt);
}
/** Columns over an ordered axis (days, months, number ranges), with a light grid; labels thinned to fit. */
function columns(rows: Row[], alt: string, colour = INK): Svg {
  const W = 640, H = 200, L = 40, R = 10, top = 14, bottom = 30, ph = H - top - bottom, pw = W - L - R;
  const max = nice(Math.max(1, ...rows.map((r) => r.n))); const slot = pw / Math.max(1, rows.length); const bw = Math.max(1, Math.min(48, slot * 0.6));
  let b = '';
  for (let k = 0; k <= 4; k++) { const v = (max / 4) * k, y = top + ph - (ph * v) / max; b += `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" stroke="${k ? GRID : AXIS}" stroke-width="1"/>` + T(L - 6, y + 4, num(Math.round(v)), { size: 10, fill: MUTED, anchor: 'end' }); }
  const every = Math.ceil(rows.length / 12);
  rows.forEach((r, i) => {
    const x = L + i * slot + (slot - bw) / 2, h = (ph * r.n) / max;
    b += barV(x, top + ph, bw, h, colour);
    if (rows.length <= 16 && r.n) b += T(x + bw / 2, top + ph - h - 4, num(r.n), { size: 10, fill: MUTED, anchor: 'middle' });
    if (i % every === 0) b += T(x + bw / 2, H - bottom + 16, clip(r.label, 12), { size: 10, fill: MUTED, anchor: 'middle' });
  });
  return svgDoc(W, H, b, alt);
}
/** A running total as a 2px line, its last value labelled. */
function line(rows: Row[], alt: string): Svg {
  const W = 640, H = 170, L = 40, R = 40, top = 14, bottom = 30, ph = H - top - bottom, pw = W - L - R;
  const max = nice(Math.max(1, ...rows.map((r) => r.n))); const c = BLUE;
  let b = '';
  for (let k = 0; k <= 4; k++) { const v = (max / 4) * k, y = top + ph - (ph * v) / max; b += `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" stroke="${k ? GRID : AXIS}" stroke-width="1"/>` + T(L - 6, y + 4, num(Math.round(v)), { size: 10, fill: MUTED, anchor: 'end' }); }
  const xy = rows.map((r, i) => [L + (rows.length > 1 ? (pw * i) / (rows.length - 1) : pw / 2), top + ph - (ph * r.n) / max] as const);
  b += `<polyline points="${xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  const [lx, ly] = xy[xy.length - 1]; b += `<circle cx="${lx}" cy="${ly}" r="4" fill="${c}" stroke="#fff" stroke-width="2"/>` + T(lx + 8, ly + 4, num(rows[rows.length - 1].n), { size: 11, weight: 600 });
  const every = Math.ceil(rows.length / 10);
  rows.forEach((r, i) => { if (i % every === 0 || i === rows.length - 1) b += T(xy[i][0], H - bottom + 16, r.label, { size: 10, fill: MUTED, anchor: 'middle' }); });
  return svgDoc(W, H, b, alt);
}
/** A pie for one-answer questions with few options; the legend names every slice with its count and share. */
function pie(rows: Row[], of: number, alt: string): Svg {
  const W = 640, r = 88, cx = 104, lh = 26, H = Math.max(2 * r + 20, rows.length * lh + 20), cy = H / 2;
  const total = rows.reduce((s, x) => s + x.n, 0) || 1; let a = -Math.PI / 2; let b = '';
  const live = rows.filter((x) => x.n);
  rows.forEach((x, i) => {
    if (!x.n) return; const c = REPORT_SERIES[i % REPORT_SERIES.length];
    if (live.length === 1) { b += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c}"/>`; return; }
    const a1 = a + (2 * Math.PI * x.n) / total, big = a1 - a > Math.PI ? 1 : 0;
    b += `<path d="M${cx},${cy}L${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}A${r},${r} 0 ${big} 1 ${(cx + r * Math.cos(a1)).toFixed(2)},${(cy + r * Math.sin(a1)).toFixed(2)}Z" fill="${c}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>`;
    a = a1;
  });
  b += `<circle cx="${cx}" cy="${cy}" r="${r * 0.62}" fill="#fff"/>` + T(cx, cy + 4, num(total), { size: 26, weight: 700, anchor: 'middle' }) + T(cx, cy + 22, total === 1 ? 'answer' : 'total', { size: 11, fill: MUTED, anchor: 'middle' });
  const y0 = cy - (rows.length * lh) / 2 + lh / 2;
  rows.forEach((x, i) => { const y = y0 + i * lh; b += `<rect x="240" y="${y - 9}" width="12" height="12" rx="3" fill="${REPORT_SERIES[i % REPORT_SERIES.length]}"/>` + T(262, y + 2, clip(x.label, 40)) + T(W - 10, y + 2, `${num(x.n)} · ${pct(x.n, of)}`, { size: 11, fill: MUTED, anchor: 'end' }); });
  return svgDoc(W, H, b, alt);
}

// ---------------------------------------------------------------- the outline
type Q = Report['analytics']['questions'][number];
const STAGE_LIST = Object.entries(STAGES) as [string, { label: string }][];
const ELIG_LIST = Object.entries(ELIGIBILITY_STATES) as [string, { label: string }][];
const LANG: [string, string][] = [['en', 'English'], ['fr', 'French'], ['ar', 'Arabic']];

/** A breakdown as chart + table. Pies for one answer among few options, bars otherwise. */
function breakdown(out: Block[], rows: Row[], of: number, alt: string, head: string, kind: 'auto' | 'bars' | 'columns' = 'auto') {
  if (!of) { out.push({ t: 'p', text: 'No answer in this report yet.', muted: true }); return; }
  out.push({ t: 'chart', chart: kind === 'columns' ? columns(rows, alt) : kind === 'auto' && rows.length <= 6 ? pie(rows, of, alt) : hbars(rows, of, alt) });
  // bars and rings already show every label, count and share: the table is added only when some are cut or missing
  if (kind === 'columns' ? rows.length <= 12 && rows.every((r) => r.label.length <= 12) : rows.every((r) => r.label.length <= 34)) return;
  out.push({ t: 'table', head: [head, 'Count', 'Share'], rows: rows.map((r) => [r.label, num(r.n), pct(r.n, of)]), num: [1, 2], widths: [70, 15, 15] });
}

export function outline(d: Report): Block[] {
  const a = d.analytics, total = a.total, out: Block[] = [];
  const scoped = !!(d.scope.filter || d.scope.from || d.scope.to);
  let n1 = 0, n2 = 0;
  const h1 = (text: string) => { n1++; n2 = 0; out.push({ t: 'h1', text: `${n1}. ${text}`, id: `s${n1}` }); };
  const h2 = (text: string) => { n2++; out.push({ t: 'h2', text: `${n1}.${n2} ${text}`, id: `s${n1}-${n2}` }); };
  const days = everyDay(a.perDay);
  const busiest = a.perDay.length ? a.perDay.reduce((x, y) => (y.n > x.n ? y : x)) : null;
  const selected = a.byStatus.selected ?? 0, short = (a.byStatus.shortlisted ?? 0) + (a.byStatus.interview ?? 0), eligible = a.byEligibility.eligible ?? 0;
  const I = d.intake;

  // 1. executive summary
  h1('Executive summary');
  if (scoped) out.push({ t: 'p', text: `This report covers ${plural(total, 'application')} out of ${num(a.everyone)} in the call: ${[d.scope.filter, d.scope.from || d.scope.to ? `submitted from ${d.scope.from ? day(d.scope.from, true) : 'the start'} to ${d.scope.to ? day(d.scope.to, true) : 'today'}` : ''].filter(Boolean).join('; ')}.`, muted: true });
  const said: string[] = [];
  if (!total) said.push(`No application has been submitted${scoped ? ' in this selection' : ''} yet.`);
  else {
    said.push(`${plural(total, 'application')} ${total === 1 ? 'was' : 'were'} submitted${a.perDay.length ? ` between ${day(a.perDay[0].day, true)} and ${day(a.perDay[a.perDay.length - 1].day, true)}` : ''}${busiest && a.perDay.length > 1 ? `, with the busiest day on ${day(busiest.day)} (${num(busiest.n)})` : ''}.`);
    said.push(`${pct(eligible, total)} are marked eligible. ${selected ? `${plural(selected, 'applicant')} ${selected === 1 ? 'is' : 'are'} selected${d.call.places ? ` for ${num(d.call.places)} places` : ''}` : 'No applicant is selected yet'}${short ? `, and ${num(short)} ${short === 1 ? 'is' : 'are'} shortlisted` : ''}.`);
    if (a.score.mean !== null) said.push(`The average final score is ${a.score.mean.toFixed(1)} out of 100, over ${plural(a.score.n, 'reviewed application')}.`);
  }
  if (a.drafts) said.push(`${plural(a.drafts, 'more person', 'more people')} started the form without submitting it yet.`);
  if (I.open && I.forecast !== null) said.push(`At the current pace of ${I.pace} a day, the call should reach about ${num(I.forecast)} applications by the deadline${I.daysLeft !== null ? ` (${I.daysLeft} days left)` : ''}${I.target ? `, against a target of ${num(I.target)}: ${({ reached: 'already reached', on_track: 'on track', behind: `behind${I.neededPerDay ? `, ${I.neededPerDay} a day are needed` : ''}`, closed: 'not reached', none: '' } as Record<string, string>)[I.state]}` : ''}.`);
  out.push({ t: 'lead', items: said });
  out.push({ t: 'kpis', items: [
    { label: 'Applications', value: num(total), sub: scoped ? `of ${num(a.everyone)} in the call` : 'submitted' },
    { label: 'Started, not submitted', value: num(a.drafts), sub: 'whole call' },
    { label: 'Selected', value: num(selected), sub: d.call.places ? `of ${num(d.call.places)} places` : a.acceptance === null ? 'no decision yet' : `${Math.round(a.acceptance * 100)}% of ${num(a.decided)} decided` },
    { label: 'Shortlisted', value: num(short), sub: a.byStatus.interview ? `${num(a.byStatus.interview)} at interview` : 'including interviews' },
    { label: 'Eligible', value: pct(eligible, total), sub: `${num(eligible)} of ${num(total)}` },
    { label: 'Average score', value: a.score.mean === null ? '—' : a.score.mean.toFixed(1), sub: a.score.n ? `${num(a.score.n)} reviewed, out of 100` : 'no final review yet' },
    { label: 'Pace', value: `${I.pace}/day`, sub: `${num(I.week)} in the last 7 days` },
    { label: I.target ? 'Forecast vs target' : 'Forecast', value: I.forecast === null ? '—' : num(I.forecast), sub: I.target ? `target ${num(I.target)}` : I.open ? 'at the deadline' : 'call not open' },
  ] });

  // 2. intake
  h1('Intake over time');
  if (!days.length) out.push({ t: 'p', text: 'No application yet: the daily intake appears here once the first one is submitted.', muted: true });
  else {
    h2('Applications per day');
    out.push({ t: 'chart', chart: columns(days.map((x) => ({ label: day(x.day), n: x.n })), 'Applications per day') });
    let cum = 0; const run = days.map((x) => ({ label: day(x.day), n: (cum += x.n) }));
    h2('Running total');
    out.push({ t: 'chart', chart: line(run, 'Running total of applications') });
    out.push({ t: 'table', head: ['Measure', 'Value'], num: [1], widths: [70, 30], rows: [
      ['First application', day(a.perDay[0].day, true)], ['Latest application', day(a.perDay[a.perDay.length - 1].day, true)],
      ['Days with at least one application', `${num(a.perDay.length)} of ${num(days.length)}`], ['Busiest day', busiest ? `${day(busiest.day, true)} (${num(busiest.n)})` : '—'],
      ['Average per day', (total / days.length).toFixed(1)]] });
  }
  h2('Against the target (whole call)');
  out.push({ t: 'table', head: ['Measure', 'Value'], num: [1], widths: [70, 30], rows: [
    ['Applications so far', num(I.total)], ['Last 7 days', num(I.week)], ['Pace (a day, last 7 days)', String(I.pace)], ['Days left', I.daysLeft === null ? '—' : String(I.daysLeft)],
    ['Forecast at the deadline', I.forecast === null ? '—' : num(I.forecast)], ['Target', I.target ? num(I.target) : `Not set${I.suggested ? ` (suggested: ${num(I.suggested)}, three per place)` : ''}`],
    ['Needed a day to reach it', I.neededPerDay === null ? '—' : String(I.neededPerDay)]] });

  // 3. stages
  h1('Where applications are');
  breakdown(out, STAGE_LIST.map(([k, s]) => ({ label: s.label, n: a.byStatus[k] ?? 0 })), total, 'Applications by stage', 'Stage', 'bars');
  if (total) out.push({ t: 'p', text: a.acceptance === null ? 'No final decision yet.' : `${num(a.decided)} decided: ${Math.round(a.acceptance * 100)}% of them selected.`, muted: true });

  // 4. eligibility and language
  h1('Eligibility and language');
  h2('Eligibility'); breakdown(out, ELIG_LIST.map(([k, s]) => ({ label: s.label, n: a.byEligibility[k] ?? 0 })), total, 'Eligibility', 'Eligibility');
  h2('Language of the form'); breakdown(out, LANG.map(([k, l]) => ({ label: l, n: a.byLang[k] ?? 0 })), total, 'Language of the form', 'Language');

  // 5. questions
  h1('Answers, question by question');
  if (!a.questions.length) out.push({ t: 'p', text: 'This call’s form has no published questions yet.', muted: true });
  else out.push({ t: 'table', head: ['#', 'Question', 'Kind', 'Answered', 'Rate'], num: [3, 4], widths: [6, 56, 16, 11, 11],
    rows: a.questions.map((q, i) => [String(i + 1), `${q.label}${q.removed ? ' (removed from the form)' : ''}`, QUESTION_KIND[q.chart], num(q.answered), pct(q.answered, total)]) });
  a.questions.forEach((q: Q) => {
    h2(`${q.label}${q.removed ? ' (removed from the form)' : ''}`);
    const meta = [`${plural(q.answered, 'answer')}`, q.missing ? `${num(q.missing)} without an answer` : '', q.page ? `page “${q.page}”` : ''].filter(Boolean).join(' · ');
    out.push({ t: 'p', text: meta, muted: true });
    const rows = questionRows(q);
    if (q.chart === 'bars') {
      breakdown(out, rows, q.answered, q.label, 'Answer', q.multi ? 'bars' : 'auto');
      if (q.multi && q.answered) out.push({ t: 'p', text: 'Several answers were possible, so the shares add up to more than 100%.', muted: true });
    } else if (q.chart === 'histogram') {
      if (!q.answered) out.push({ t: 'p', text: 'No number given yet.', muted: true });
      else {
        out.push({ t: 'kpis', items: [{ label: 'Lowest', value: String(q.min) }, { label: 'Median', value: String(q.median) }, { label: 'Average', value: q.mean === null ? '—' : q.mean.toFixed(1) }, { label: 'Highest', value: String(q.max) }] });
        breakdown(out, rows, q.answered, q.label, 'Value', 'columns');
      }
    } else if (q.chart === 'months') breakdown(out, rows, q.answered, q.label, 'Month', 'columns');
    else if (q.chart === 'top') {
      breakdown(out, rows, q.answered, q.label, 'Answer', 'bars');
      if (q.distinct > q.top.length) out.push({ t: 'p', text: `${num(q.distinct)} different answers; the ${q.top.length} most frequent are shown.`, muted: true });
    } else out.push({ t: 'p', text: q.type === 'file' ? `${pct(q.answered, total)} of applications sent a file. Files open from each application in Studio.` : `${pct(q.answered, total)} of applications wrote an answer. ${d.scope.answers ? 'The answers are listed under “Written answers”.' : 'Written answers are read in Studio, or included in this report with the “applicants’ answers” option.'}`, muted: true });
  });

  // 6. written answers
  const textQs = a.questions.filter((q) => q.kind === 'text' && (q.chart === 'count' || q.chart === 'top') && q.type !== 'file');
  if (textQs.length) {
    h1('Written answers');
    out.push({ t: 'table', head: ['Question', 'Answered', 'No answer', 'Rate'], num: [1, 2, 3], widths: [58, 14, 14, 14], rows: textQs.map((q) => [q.label, num(q.answered), num(q.missing), pct(q.answered, total)]) });
    if (d.scope.answers) for (const w of d.written) {
      h2(w.label);
      if (!w.rows.length) { out.push({ t: 'p', text: 'No written answer.', muted: true }); continue; }
      if (w.shown < w.total) out.push({ t: 'p', text: `The first ${w.shown} of ${w.total} answers, oldest first.`, muted: true });
      out.push({ t: 'table', head: ['Application', 'Answer'], num: [], widths: [20, 80], rows: w.rows.map((r) => [r.reference, r.text]) });
    }
    else out.push({ t: 'p', text: 'Counts only. The answers themselves are included when the report is made with the “applicants’ answers” option.', muted: true });
  }
  // 7. method
  h1('About this report'); out.push({ t: 'list', items: d.method });
  return out;
}
const coverRows = (d: Report): [string, string][] => [
  ['Reference', d.call.reference], ['Status', d.call.status], ['Type', d.call.type], ...(d.call.program ? [['Program', d.call.program] as [string, string]] : []),
  ...(d.call.pillar ? [['Pillar', d.call.pillar] as [string, string]] : []), ['Opens', d.call.opens ?? 'Not set'], ['Deadline', d.call.closes ?? 'Not set'],
  ['Places', d.call.places ? num(d.call.places) : 'Not stated'],
  ['Covers', [d.scope.filter ? `Applications where ${d.scope.filter}` : 'Every application', d.scope.from || d.scope.to ? `submitted ${d.scope.from ?? '…'} to ${d.scope.to ?? '…'}` : ''].filter(Boolean).join(', ')],
  ['Generated', `${d.generated.label} by ${d.generated.by}`]];

/** The line under the report's title: its program (when the title does not say it already) and its pillar. */
const subtitle = (d: Report) => [d.call.program && d.call.program !== d.call.title ? d.call.program : '', d.call.pillar ?? ''].filter(Boolean).join(' · ');

// ---------------------------------------------------------------- logos
type Pic = { url: string; bytes: Uint8Array; w: number; h: number };
export type Brand = { afcd: Pic | null; program: Pic | null };
const NO_BRAND: Brand = { afcd: null, program: null };
/** A picture from Studio as PNG (Word reads no WebP). Null when it cannot be read: the report then shows the name instead. */
async function pic(url: string): Promise<Pic | null> {
  try {
    const res = await fetch(url, { credentials: 'same-origin' }); if (!res.ok) return null;
    const img = await createImageBitmap(await res.blob());
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; c.getContext('2d')!.drawImage(img, 0, 0);
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/png')); if (!blob) return null;
    return { url: c.toDataURL('image/png'), bytes: new Uint8Array(await blob.arrayBuffer()), w: img.width, h: img.height };
  } catch { return null; }
}
export async function loadBrand(d: { call: Pick<Report['call'], 'programLogo'> }): Promise<Brand> {
  const [afcd, program] = await Promise.all([pic('/studio/brand/afcd-logo.png'), d.call.programLogo ? pic(d.call.programLogo.url) : null]);
  return { afcd, program };
}

// ---------------------------------------------------------------- PDF (print)
const SANS = 'Inter, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
const css = (d: Report) => `@page { size: A4; margin: 20mm 16mm 18mm; @bottom-right { content: counter(page) " / " counter(pages); font: 8pt ${SANS}; color: #71717a; } @bottom-left { content: "AFCD Foundation"; font: 8pt ${SANS}; color: #71717a; }
    @top-left { content: "${cssStr(clip(d.call.title, 70))}"; font: 600 8pt ${SANS}; color: ${INK}; } @top-right { content: "Applications report"; font: 8pt ${SANS}; color: #71717a; } }
  @page :first { margin: 14mm 14mm 12mm; @bottom-left { content: none; } @bottom-right { content: none; } @top-left { content: none; } @top-right { content: none; } }
  * { box-sizing: border-box; } body { font: 10pt/1.5 ${SANS}; color: ${INK}; margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .cover { height: 268mm; display: flex; flex-direction: column; gap: 9mm; break-after: page; }
  .logos { display: flex; align-items: center; justify-content: space-between; min-height: 20mm; } .logos img { display: block; } .logos .l-afcd { height: 15mm; } .logos .l-prog { max-height: 20mm; max-width: 52mm; } .logos b { font-size: 13pt; }
  .hero { flex: 1; display: flex; flex-direction: column; justify-content: space-between; padding: 12mm; border-radius: 5mm; background: #0A0A0A; color: #fff; }
  .hero .kind { font-size: 12pt; color: #D4D4D8; } .hero h1 { font-size: 44pt; line-height: 1.04; letter-spacing: -.025em; font-weight: 700; margin: 0; text-wrap: balance; overflow-wrap: anywhere; } .hero h1.long { font-size: 30pt; } .hero p { margin: 5mm 0 0; font-size: 12pt; color: #D4D4D8; }
  .nums { display: grid; grid-template-columns: repeat(4, 1fr); } .nums div { padding: 0 5mm; border-left: 1px solid ${GRID}; } .nums div:first-child { padding-left: 0; border: 0; } .nums b { display: block; font-size: 25pt; line-height: 1.1; letter-spacing: -.02em; } .nums span { font-size: 9pt; color: ${MUTED}; }
  .facts { display: grid; grid-template-columns: 1fr 1fr; gap: 0 10mm; margin: 0; border-top: 1px solid ${INK}; padding-top: 3mm; font-size: 9pt; } .facts div { display: grid; grid-template-columns: 24mm 1fr; padding: 1.1mm 0; } .facts div.wide { grid-column: 1 / -1; } .facts dt { color: ${MUTED}; } .facts dd { margin: 0; }
  .keep { padding: 2.6mm 4mm; border-radius: 2mm; background: #FEF3C7; color: #713F12; font-size: 9pt; font-weight: 600; }
  .toc { break-after: page; } .toc h2 { font-size: 26pt; letter-spacing: -.02em; margin: 0 0 8mm; } .toc ol { list-style: none; padding: 0; margin: 0; } .toc li.l1 { display: grid; grid-template-columns: 12mm 1fr; font-size: 12pt; font-weight: 600; padding: 3mm 0 1mm; border-top: 1px solid ${GRID}; margin-top: 2mm; break-after: avoid; }
  .toc li.l2 { display: grid; grid-template-columns: 12mm 1fr; padding: .6mm 0; font-size: 9pt; color: ${MUTED}; } .toc li.l1 i { color: ${MUTED}; font-style: normal; font-weight: 400; } .toc li i { font-style: normal; } .toc a { color: inherit; text-decoration: none; } .toc .note { margin-top: 8mm; }
  h1.s { font-size: 22pt; line-height: 1.15; letter-spacing: -.02em; margin: 0 0 6mm; break-before: page; break-after: avoid; display: flex; gap: 5mm; align-items: baseline; } h1.s i { font-style: normal; font-weight: 400; color: #A1A1AA; } h1.s.flow { break-before: auto; margin-top: 12mm; }
  h2.s { font-size: 12pt; line-height: 1.3; margin: 0 0 1mm; break-after: avoid; } h2.s i { font-style: normal; font-weight: 400; color: #A1A1AA; margin-right: 2mm; }
  .grp { break-inside: avoid; padding: 4mm 0; border-top: 1px solid ${GRID}; } p { margin: 4px 0; } .muted { color: ${MUTED}; font-size: 9pt; }
  .lead { margin: 0 0 8mm; } .lead p { margin: 0 0 2mm; } .lead p:first-child { font-size: 15pt; line-height: 1.35; font-weight: 600; letter-spacing: -.01em; margin-bottom: 4mm; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); margin: 4mm 0; border-top: 1px solid ${INK}; break-inside: avoid; } .kpi { padding: 4mm 3mm 4mm 0; border-bottom: 1px solid ${GRID}; } .kpi span { display: block; font-size: 8.5pt; color: ${MUTED}; } .kpi b { display: block; font-size: 21pt; line-height: 1.25; letter-spacing: -.02em; } .kpi small { color: ${MUTED}; font-size: 8pt; }
  figure { margin: 3mm 0 1mm; break-inside: avoid; } figure svg { width: 100%; height: auto; display: block; }
  table.t { width: 100%; border-collapse: collapse; margin: 3mm 0 4mm; font-size: 9pt; } table.t th { text-align: left; font-weight: 600; border-bottom: 1px solid ${INK}; padding: 5px 8px 5px 0; }
  table.t td { padding: 5px 8px 5px 0; border-bottom: 1px solid ${GRID}; vertical-align: top; } table.t :is(td, th):last-child { padding-right: 0; } table.t .n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; } table.t tr { break-inside: avoid; }
  ul.m { padding-left: 18px; } ul.m li { margin: 5px 0; }`;

/** Short sections that may share a page with the one before. */
const FLOW = /Where applications are$|Eligibility and language$|Written answers$|About this report$/;
function html(d: Report, blocks: Block[], brand: Brand) {
  // "5.3 Question" → its number in grey, then the text
  const split = (s: string) => { const i = s.indexOf(' '); return `<i>${esc(s.slice(0, i).replace(/\.$/, ''))}</i><span>${esc(s.slice(i + 1))}</span>`; };
  const h = (b: Block): string => {
    switch (b.t) {
      case 'h1': return `<h1 class="s${FLOW.test(b.text) ? ' flow' : ''}" id="${b.id}">${split(b.text)}</h1>`;
      case 'h2': return `<h2 class="s" id="${b.id}">${split(b.text)}</h2>`;
      case 'p': return `<p${b.muted ? ' class="muted"' : ''}>${esc(b.text)}</p>`;
      case 'lead': return `<div class="lead">${b.items.map((x) => `<p>${esc(x)}</p>`).join('')}</div>`;
      case 'kpis': return `<div class="kpis">${b.items.map((k) => `<div class="kpi"><span>${esc(k.label)}</span><b>${esc(k.value)}</b>${k.sub ? `<small>${esc(k.sub)}</small>` : ''}</div>`).join('')}</div>`;
      case 'chart': return `<figure>${b.chart.svg}</figure>`;
      case 'table': return `<table class="t">${b.widths ? `<colgroup>${b.widths.map((w) => `<col style="width:${w}%">`).join('')}</colgroup>` : ''}<thead><tr>${b.head.map((x, i) => `<th${b.num.includes(i) ? ' class="n"' : ''}>${esc(x)}</th>`).join('')}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((x, i) => `<td${b.num.includes(i) ? ' class="n"' : ''}>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      case 'list': return `<ul class="m">${b.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
    }
  };
  // a heading 2 and what follows it stay together on a page when they fit
  let body = '', open = false;
  for (const b of blocks) {
    if (b.t === 'h1' || b.t === 'h2') { if (open) body += '</div>'; open = false; }
    if (b.t === 'h2') { body += '<div class="grp">'; open = true; }
    body += h(b);
  }
  if (open) body += '</div>';
  const toc = blocks.filter((b): b is Extract<Block, { t: 'h1' | 'h2' }> => b.t === 'h1' || b.t === 'h2')
    .map((b) => `<li class="${b.t === 'h1' ? 'l1' : 'l2'}">${split(b.text).replace('<span>', `<a href="#${b.id}">`).replace('</span>', '</a>')}</li>`).join('');
  const a = d.analytics, logo = (p: Pic | null, cls: string, name: string) => (p ? `<img class="${cls}" src="${p.url}" alt="${esc(name)}">` : `<b>${esc(name)}</b>`);
  const nums: [string, string][] = [[num(a.total), a.total === 1 ? 'application' : 'applications'], [pct(a.byEligibility.eligible ?? 0, a.total), 'eligible'], [num(a.byStatus.selected ?? 0), d.call.places ? `selected of ${num(d.call.places)} places` : 'selected'],
    d.intake.daysLeft !== null ? [num(d.intake.daysLeft), d.intake.daysLeft === 1 ? 'day left' : 'days left'] : [num(a.drafts), 'not submitted yet']];
  const program = d.call.program ?? '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(`${d.call.reference} report`)}</title><style>${css(d)}</style></head><body>
<section class="cover"><div class="logos">${logo(brand.afcd, 'l-afcd', 'AFCD Foundation')}${brand.program || program ? logo(brand.program, 'l-prog', program) : ''}</div>
<div class="hero"><div class="kind">Applications report</div><div><h1${d.call.title.length > 34 ? ' class="long"' : ''}>${esc(d.call.title)}</h1>${subtitle(d) ? `<p>${esc(subtitle(d))}</p>` : ''}</div></div>
<div class="nums">${nums.map(([v, l]) => `<div><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('')}</div>
<dl class="facts">${coverRows(d).filter(([k]) => !['Program', 'Pillar', 'Type'].includes(k)).map(([k, v]) => `<div${k === 'Covers' || k === 'Generated' ? ' class="wide"' : ''}><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
${d.scope.answers ? '<div class="keep">Private: this report contains applicants’ answers. Do not share it outside AFCD.</div>' : ''}</section>
<nav class="toc"><h2>Contents</h2><ol>${toc}</ol><p class="muted note">${esc(d.scope.answers ? 'This report contains applicants’ answers: personal data. Keep it private.' : 'Counts and summaries only: no applicant is named in this report.')}</p></nav>
${body}</body></html>`;
}

/** Opens the print dialog on the report (choose "Save as PDF"). */
export async function printReport(d: Report) {
  await printHtml(html(d, outline(d), await loadBrand(d)));
}
/** Opens the print dialog on a whole document, in a hidden frame. */
export async function printHtml(page: string) {
  document.getElementById('report-print')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'report-print'; frame.title = 'Report for printing'; frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const w = frame.contentWindow!, doc = frame.contentDocument!;
  doc.open(); doc.write(page); doc.close();
  w.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500));
  await Promise.all([...doc.images].map((i) => i.decode().catch(() => {})));
  setTimeout(() => { w.focus(); w.print(); }, 250);
}
/** The report as an HTML document (for checks and previews). */
export const reportHtml = (d: Report, brand: Brand = NO_BRAND) => html(d, outline(d), brand);

// ---------------------------------------------------------------- Word (.docx)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b: Uint8Array) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** A zip with stored (uncompressed) entries: enough for a .docx, whose images are already compressed. */
function zip(files: { name: string; data: Uint8Array }[]) {
  const enc = new TextEncoder(); const parts: Uint8Array[] = [], central: Uint8Array[] = []; let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data);
    const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint32(14, crc, true); lh.setUint32(18, f.data.length, true); lh.setUint32(22, f.data.length, true); lh.setUint16(26, name.length, true);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint32(16, crc, true); ch.setUint32(20, f.data.length, true); ch.setUint32(24, f.data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data); central.push(new Uint8Array(ch.buffer), name); off += 30 + name.length + f.data.length;
  }
  const size = central.reduce((s, x) => s + x.length, 0);
  const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
/** An SVG chart as PNG bytes, drawn at twice its size for sharp print. */
async function png(s: Svg): Promise<Uint8Array> {
  const img = new Image(); img.decoding = 'sync';
  await new Promise<void>((ok, bad) => { img.onload = () => ok(); img.onerror = () => bad(new Error('A chart could not be drawn.')); img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s.svg)}`; });
  const c = document.createElement('canvas'); c.width = s.w * 2; c.height = s.h * 2;
  const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise<Blob>((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('A chart could not be drawn.'))), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
const xe = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const run = (t: string, o: { b?: boolean; sz?: number; color?: string; caps?: boolean } = {}) => `<w:r>${o.b || o.sz || o.color || o.caps ? `<w:rPr>${o.b ? '<w:b/>' : ''}${o.caps ? '<w:caps/>' : ''}${o.color ? `<w:color w:val="${o.color}"/>` : ''}${o.sz ? `<w:sz w:val="${o.sz}"/><w:szCs w:val="${o.sz}"/>` : ''}</w:rPr>` : ''}<w:t xml:space="preserve">${xe(t)}</w:t></w:r>`;
const para = (inner: string, style?: string, extra = '') => `<w:p>${style || extra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>` : ''}${inner}</w:p>`;
const PAGE_W = 9638; // twips between the margins of A4 with 2 cm margins
const cellXml = (inner: string, w: number, o: { fill?: string; right?: boolean; borders?: string } = {}) =>
  `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${o.borders ?? ''}${o.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.fill}"/>` : ''}</w:tcPr>${inner.startsWith('<w:p>') ? inner : para(inner, undefined, o.right ? '<w:jc w:val="right"/>' : '')}</w:tc>`;

/** A picture in the text: its relationship, a number of its own, what it shows, and its size in EMU. */
const picture = (rel: string, id: number, alt: string, [cx, cy]: [number, number]) => `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Picture ${id}" descr="${xe(alt)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${rel}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
/** A logo's size in EMU, as large as fits in the box. */
const fit = (p: Pic, w: number, h: number): [number, number] => { const k = Math.min(w / p.w, h / p.h); return [Math.round(p.w * k), Math.round(p.h * k)]; };

function docxBody(d: Report, blocks: Block[], pics: Map<Svg, string>, brand: Brand) {
  let n = 900, out = '';
  // cover
  const bare = '<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders><w:tblLayout w:type="fixed"/>';
  const half = PAGE_W / 2, left0 = '<w:spacing w:after="0"/>', right0 = '<w:spacing w:after="0"/><w:jc w:val="right"/>';
  out += `<w:tbl><w:tblPr><w:tblW w:w="${PAGE_W}" w:type="dxa"/>${bare}</w:tblPr><w:tblGrid><w:gridCol w:w="${half}"/><w:gridCol w:w="${half}"/></w:tblGrid><w:tr>`
    + [para(brand.afcd ? picture('rIdAfcd', 801, 'AFCD Foundation', fit(brand.afcd, 2400000, 504000)) : run('AFCD Foundation', { b: true, sz: 26 }), undefined, left0),
      para(brand.program ? picture('rIdProgram', 802, `${d.call.program ?? d.call.title} logo`, fit(brand.program, 1800000, 756000)) : run(d.call.program ?? '', { b: true, sz: 24 }), undefined, right0)]
      .map((x) => `<w:tc><w:tcPr><w:tcW w:w="${half}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${x}</w:tc>`).join('') + '</w:tr></w:tbl>' + para('', undefined, '<w:spacing w:after="120"/>');
  out += `<w:tbl><w:tblPr><w:tblW w:w="${PAGE_W}" w:type="dxa"/>${bare}<w:tblCellMar><w:left w:w="560" w:type="dxa"/><w:bottom w:w="480" w:type="dxa"/><w:right w:w="560" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${PAGE_W}"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="6600" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${PAGE_W}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="0A0A0A"/><w:vAlign w:val="bottom"/></w:tcPr>`
    + para(run('Applications report', { color: 'A1A1AA', sz: 26 }), undefined, '<w:spacing w:after="120"/>') + para(run(d.call.title, { b: true, color: 'FFFFFF', sz: 76 }), undefined, '<w:spacing w:after="160" w:line="240" w:lineRule="auto"/>')
    + (subtitle(d) ? para(run(subtitle(d), { color: 'D4D4D8', sz: 24 }), undefined, left0) : '') + '</w:tc></w:tr></w:tbl>' + para('', undefined, '<w:spacing w:after="160"/>');
  out += `<w:tbl><w:tblPr><w:tblW w:w="${PAGE_W}" w:type="dxa"/><w:tblBorders><w:bottom w:val="single" w:sz="4" w:color="E4E4E7"/><w:insideH w:val="single" w:sz="4" w:color="E4E4E7"/></w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2600"/><w:gridCol w:w="${PAGE_W - 2600}"/></w:tblGrid>`
    + coverRows(d).map(([k, v]) => `<w:tr>${cellXml(para(run(k, { color: '52525B', sz: 19 }), undefined, left0), 2600)}${cellXml(para(run(v, { sz: 19 }), undefined, left0), PAGE_W - 2600)}</w:tr>`).join('') + '</w:tbl>';
  out += para('<w:r><w:br w:type="page"/></w:r>');
  // contents: Word fills in the page numbers when it opens the file (it asks to update the fields)
  out += para(run('Contents'), 'TOCHeading');
  const heads = blocks.filter((b): b is Extract<Block, { t: 'h1' | 'h2' }> => b.t === 'h1' || b.t === 'h2');
  heads.forEach((b, i) => {
    const start = i === 0 ? '<w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-2" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' : '';
    const end = i === heads.length - 1 ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : '';
    out += para(`${start}<w:hyperlink w:anchor="${b.id}" w:history="1">${run(b.text)}</w:hyperlink>${end}`, b.t === 'h1' ? 'TOC1' : 'TOC2');
  });
  out += para(run(d.scope.answers ? 'This report contains applicants’ answers: personal data. Keep it private.' : 'Counts and summaries only: no applicant is named in this report.', { color: '52525B', sz: 18 }), undefined, '<w:spacing w:before="240"/>');
  for (const b of blocks) {
    switch (b.t) {
      case 'h1': case 'h2': { n++; out += para(`<w:bookmarkStart w:id="${n}" w:name="${b.id}"/>${run(b.text)}<w:bookmarkEnd w:id="${n}"/>`, b.t === 'h1' ? 'Heading1' : 'Heading2', FLOW.test(b.text) && b.t === 'h1' ? '<w:pageBreakBefore w:val="0"/><w:spacing w:before="480" w:after="200"/>' : ''); break; }
      case 'p': out += para(run(b.text, b.muted ? { color: '52525B', sz: 19 } : {})); break;
      case 'lead': out += b.items.map((x, i) => para(run(x, i ? {} : { b: true, sz: 26 }), undefined, '<w:spacing w:after="100"/>')).join(''); break;
      case 'list': out += b.items.map((x) => para(run(`•  ${x}`), undefined, '<w:ind w:left="360" w:hanging="240"/>')).join(''); break;
      case 'chart': {
        const id = pics.get(b.chart)!; const cx = 6120000, cy = Math.round((cx * b.chart.h) / b.chart.w); n++;
        out += para(picture(id, n, b.chart.alt, [cx, cy]), undefined, '<w:keepNext/><w:spacing w:before="120" w:after="120"/>');
        break;
      }
      case 'kpis': {
        const per = 4, w = Math.floor(PAGE_W / per);
        out += `<w:tbl><w:tblPr><w:tblW w:w="${w * per}" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="E4E4E7"/><w:left w:val="single" w:sz="4" w:color="E4E4E7"/><w:bottom w:val="single" w:sz="4" w:color="E4E4E7"/><w:right w:val="single" w:sz="4" w:color="E4E4E7"/><w:insideH w:val="single" w:sz="4" w:color="E4E4E7"/><w:insideV w:val="single" w:sz="4" w:color="E4E4E7"/></w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="100" w:type="dxa"/><w:left w:w="140" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="140" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${Array(per).fill(`<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
        for (let i = 0; i < b.items.length; i += per) {
          out += `<w:tr><w:trPr><w:cantSplit/></w:trPr>${Array.from({ length: per }, (_, j) => { const k = b.items[i + j]; return cellXml(k ? para(run(k.label, { caps: true, sz: 15, color: '52525B' }), undefined, '<w:spacing w:after="0"/>') + para(run(k.value, { b: true, sz: 34 }), undefined, '<w:spacing w:after="0"/>') + (k.sub ? para(run(k.sub, { sz: 16, color: '52525B' }), undefined, '<w:spacing w:after="0"/>') : '') : para(''), w); }).join('')}</w:tr>`;
        }
        out += '</w:tbl>' + para('', undefined, '<w:spacing w:after="60"/>');
        break;
      }
      case 'table': {
        const ws = (b.widths ?? b.head.map(() => 100 / b.head.length)).map((p) => Math.floor((PAGE_W * p) / 100));
        out += `<w:tbl><w:tblPr><w:tblW w:w="${ws.reduce((s, x) => s + x, 0)}" w:type="dxa"/><w:tblBorders><w:bottom w:val="single" w:sz="4" w:color="E4E4E7"/><w:insideH w:val="single" w:sz="4" w:color="E4E4E7"/></w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="50" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="50" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${ws.map((x) => `<w:gridCol w:w="${x}"/>`).join('')}</w:tblGrid>`
          + `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${b.head.map((h, i) => cellXml(para(run(h, { b: true, caps: true, sz: 16, color: '3F3F46' }), undefined, `<w:spacing w:after="0"/>${b.num.includes(i) ? '<w:jc w:val="right"/>' : ''}`), ws[i], { fill: 'F4F4F5', borders: '<w:tcBorders><w:bottom w:val="single" w:sz="8" w:color="18181B"/></w:tcBorders>' })).join('')}</w:tr>`
          + b.rows.map((r) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${r.map((x, i) => cellXml(para(run(x, { sz: 19 }), undefined, `<w:spacing w:after="0"/>${b.num.includes(i) ? '<w:jc w:val="right"/>' : ''}`), ws[i])).join('')}</w:tr>`).join('')
          + '</w:tbl>' + para('', undefined, '<w:spacing w:after="60"/>');
        break;
      }
    }
  }
  return out;
}
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Arial"/><w:color w:val="0A0A0A"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="120" w:after="480"/></w:pPr><w:rPr><w:b/><w:sz w:val="56"/><w:szCs w:val="56"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:pageBreakBefore/><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="18181B"/></w:pBdr><w:spacing w:before="0" w:after="200"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="320" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="25"/><w:szCs w:val="25"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="34"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${PAGE_W}"/></w:tabs><w:spacing w:before="100" w:after="40"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${PAGE_W}"/></w:tabs><w:spacing w:after="20"/><w:ind w:left="360"/></w:pPr><w:rPr><w:color w:val="3F3F46"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/><w:jc w:val="center"/></w:pPr><w:rPr><w:color w:val="71717A"/><w:sz w:val="17"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="right" w:pos="${PAGE_W}"/></w:tabs><w:spacing w:after="0"/></w:pPr><w:rPr><w:color w:val="71717A"/><w:sz w:val="17"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="18181B"/></w:rPr></w:style>
</w:styles>`;
const field = (code: string, shown: string) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${shown}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;

/** Builds the Word file and saves it under `<reference>-report-<date>.docx`. */
export async function downloadDocx(d: Report) {
  const blocks = outline(d), brand = await loadBrand(d); const enc = new TextEncoder();
  const charts = blocks.filter((b): b is Extract<Block, { t: 'chart' }> => b.t === 'chart').map((b) => b.chart);
  const pics = new Map<Svg, string>(); const media: { name: string; data: Uint8Array }[] = [];
  for (const [i, c] of charts.entries()) { const id = `rIdImg${i + 1}`; pics.set(c, id); media.push({ name: `word/media/chart${i + 1}.png`, data: await png(c) }); }
  const logos: ['rIdAfcd' | 'rIdProgram', string, Pic][] = [...(brand.afcd ? [['rIdAfcd', 'afcd', brand.afcd] as ['rIdAfcd', string, Pic]] : []), ...(brand.program ? [['rIdProgram', 'program', brand.program] as ['rIdProgram', string, Pic]] : [])];
  for (const [, file, p] of logos) media.push({ name: `word/media/${file}.png`, data: p.bytes });
  const logoRels = (only?: string) => logos.filter(([id]) => !only || id === only).map(([id, file]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${file}.png"/>`).join('');
  const sect = `<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/><w:titlePg/></w:sectPr>`;
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W_NS}><w:body>${docxBody(d, blocks, pics, brand)}${sect}</w:body></w:document>`;
  const header = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W_NS}>${para(`${brand.afcd ? picture('rIdAfcd', 1, 'AFCD Foundation', fit(brand.afcd, 1300000, 220000)) : run('AFCD Foundation')}<w:r><w:tab/></w:r>${run(`${d.call.title} · Applications report`)}`, 'Header')}</w:hdr>`;
  const footer = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${W_NS}>${para(`${run('Page ')}${field('PAGE', '1')}${run(' of ')}${field('NUMPAGES', '1')}`, 'Footer')}</w:ftr>`;
  const stamp = new Date(d.generated.at).toISOString().replace(/\.\d+Z$/, 'Z');
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
    { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xe(`${d.call.reference} applications report`)}</dc:title><dc:creator>${xe(d.generated.by)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created></cp:coreProperties>` },
    { name: 'word/_rels/document.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/><Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>${logoRels()}${charts.map((_, i) => `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart${i + 1}.png"/>`).join('')}</Relationships>` },
    { name: 'word/document.xml', data: docXml },
    { name: 'word/styles.xml', data: STYLES },
    { name: 'word/settings.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="720"/><w:updateFields w:val="true"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>` },
    { name: 'word/header1.xml', data: header },
    { name: 'word/_rels/header1.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${logoRels('rIdAfcd')}</Relationships>` },
    { name: 'word/footer1.xml', data: footer },
  ].map((f) => ({ name: f.name, data: enc.encode(f.data) }));
  const blob = zip([...files, ...media]);
  const name = `${d.call.reference}-report-${d.generated.at.slice(0, 10)}.docx`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}
