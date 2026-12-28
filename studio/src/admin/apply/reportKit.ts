// AFCD Apply → a call's report as PDF (the browser's "Save as PDF") or Word (.docx), put together in the browser from
// the dataset the server gives (POST /apply/calls/:id/report). One outline feeds both: a cover with the AFCD logo, the partners' logos and the program's
// poster, contents, an executive summary with the key findings, who applied, the path from application to selection, who was selected,
// how applications arrived, where people stopped, every question with its chart (full report), points for the next call, and how the report is made. Charts are SVG, drawn here; Word gets them as PNG images. Excel is built on the
// server with native charts.
import type { ReportData } from '../../server/modules/apply/report.ts';
import { comparable, everyDay, profileOf, questionRows, QUESTION_KIND, REPORT_SERIES, WEEKDAYS } from '../../server/modules/apply/report-shared.ts';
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
  | { t: 'finds'; items: { title: string; text: string }[] }
  | { t: 'list' | 'lead'; items: string[] };

// ---------------------------------------------------------------- formatting
// the printed participant sheet's greys: a report and a sheet look like one set of documents
const INK = '#1C1917', MUTED = '#57534E', GRID = '#E7E5E4', AXIS = '#A8A29E', TRACK = '#F5F5F4', PALE = '#CBC7C3', STOP = '#E8710A', EDGE = '#D6D3D1', SOFT = '#78716C';
/** The coloured line under the logos, as on the participant sheet. */
const RULE: [number, string][] = [[0, '#6D5BD0'], [0.35, '#E0457B'], [0.65, '#F29F38'], [1, '#6BB04F']];
/** The colour of the main bars: the program's own, taken from its logo or poster (accentOf); black without one. Set by outline(). */
let accent = INK;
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
    b += T(0, y + row / 2 + 4, clip(r.label, 34)) + pill(span, TRACK) + (w ? pill(w, accent) : '')
      + T(W - 46, y + row / 2 + 4, num(r.n), { anchor: 'end', weight: 600 }) + T(W, y + row / 2 + 4, pct(r.n, of), { size: 11, fill: MUTED, anchor: 'end' });
  });
  return svgDoc(W, h, b, alt);
}
/** Columns over an ordered axis (days, months, number ranges), with a light grid; labels thinned to fit. */
function columns(rows: Row[], alt: string, colour = accent): Svg {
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
  const max = nice(Math.max(1, ...rows.map((r) => r.n))); const c = accent;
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

const box = (x: number, y: number, c: string) => `<rect x="${x}" y="${y}" width="10" height="10" rx="2.5" fill="${c}"/>`;
/** Two bars for each answer: its share among applicants (grey) and among the selected (colour); then the counts and the rate. */
function pairs(s: Split, alt: string): Svg {
  const rows = s.rows.filter((r) => r.applied), W = 640, L = 196, span = 228, row = 38, top = 30, H = top + rows.length * row + 4;
  const sh = (n: number, of: number) => (of ? n / of : 0), max = Math.max(0.01, ...rows.flatMap((r) => [sh(r.applied, s.applied), sh(r.selected, s.selected)]));
  let b = box(L, 4, PALE) + T(L + 15, 13, 'Applicants', { size: 11, fill: MUTED }) + box(L + 92, 4, accent) + T(L + 107, 13, 'Selected', { size: 11, fill: MUTED })
    + T(566, 13, 'Selected of applied', { size: 11, fill: MUTED, anchor: 'end' }) + T(W, 13, 'Rate', { size: 11, fill: MUTED, anchor: 'end' });
  rows.forEach((r, i) => {
    const y = top + i * row, a = sh(r.applied, s.applied), c = sh(r.selected, s.selected), wa = (span * a) / max, wc = (span * c) / max;
    b += `<line x1="0" y1="${y - 1}" x2="${W}" y2="${y - 1}" stroke="${GRID}"/>` + T(0, y + 22, clip(r.label, 31)) + barH(L, y + 6, wa, 11, PALE) + T(L + wa + 6, y + 15, pct(r.applied, s.applied), { size: 10, fill: MUTED })
      + barH(L, y + 19, wc, 11, accent) + T(L + wc + 6, y + 28, pct(r.selected, s.selected), { size: 10, weight: 600 })
      + T(566, y + 22, `${num(r.selected)} of ${num(r.applied)}`, { anchor: 'end' }) + T(W, y + 22, pct(r.selected, r.applied), { anchor: 'end', weight: 600 });
  });
  return svgDoc(W, H, b, alt);
}
/** The path from the first click to selection: one bar for each step, with its share of the applications sent. */
function path(rows: { label: string; n: number; sub: string }[], alt: string): Svg {
  const W = 640, L = 196, span = 330, row = 40, H = rows.length * row + 4, max = Math.max(1, ...rows.map((r) => r.n));
  return svgDoc(W, H, rows.map((r, i) => { const y = i * row, w = Math.max(r.n ? 4 : 0, (span * r.n) / max), last = i === rows.length - 1;
    return T(0, y + 25, r.label, { size: 13, weight: last ? 700 : 400 }) + barH(L, y + 8, w, 24, last ? accent : PALE) + T(L + w + 8, y + 25, num(r.n), { size: 14, weight: 700 }) + T(W, y + 25, r.sub, { size: 11, fill: MUTED, anchor: 'end' }); }).join(''), alt);
}
/** Final scores in steps of ten: the selected (colour) under the other applications (grey). */
function scoreBars(bins: Report['depth']['scores']['bins'], alt: string): Svg {
  const W = 640, H = 226, L = 40, R = 10, top = 36, bottom = 30, ph = H - top - bottom, pw = W - L - R, slot = pw / 10, bw = slot * 0.7, max = nice(Math.max(1, ...bins.map((x) => x.n)));
  let b = box(L, 4, accent) + T(L + 15, 13, 'Selected', { size: 11, fill: MUTED }) + box(L + 80, 4, PALE) + T(L + 95, 13, 'Not selected', { size: 11, fill: MUTED });
  for (let k = 0; k <= 4; k++) { const v = (max / 4) * k, y = top + ph - (ph * v) / max; b += `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" stroke="${k ? GRID : AXIS}"/>` + T(L - 6, y + 4, num(Math.round(v)), { size: 10, fill: MUTED, anchor: 'end' }); }
  bins.forEach((x, i) => { const px = L + i * slot + (slot - bw) / 2, hs = (ph * x.selected) / max, ho = (ph * (x.n - x.selected)) / max, base = top + ph;
    b += (ho ? barV(px, base - hs - (hs ? 2 : 0), bw, Math.max(1, ho - (hs ? 2 : 0)), PALE) : '') + (hs ? (ho ? `<rect x="${px}" y="${base - hs}" width="${bw}" height="${hs}" fill="${accent}"/>` : barV(px, base, bw, hs, accent)) : '')
      + (x.n ? T(px + bw / 2, base - hs - ho - 5, num(x.n), { size: 10, fill: MUTED, anchor: 'middle' }) : '') + T(px + bw / 2, H - bottom + 16, `${x.from}–${x.to}`, { size: 10, fill: MUTED, anchor: 'middle' }); });
  return svgDoc(W, H, b, alt);
}
/** Averages by scoring criterion: everyone reviewed (grey) and the selected (colour), out of 100. */
function criteria(rows: Report['depth']['scores']['criteria'], alt: string): Svg {
  const W = 640, L = 250, span = 330, row = 38, top = 24, H = top + rows.length * row + 4;
  return svgDoc(W, H, box(L, 4, PALE) + T(L + 15, 13, 'All reviewed', { size: 11, fill: MUTED }) + box(L + 100, 4, accent) + T(L + 115, 13, 'Selected', { size: 11, fill: MUTED }) + rows.map((r, i) => { const y = top + i * row, a = (span * (r.all ?? 0)) / 100, c = (span * (r.selected ?? 0)) / 100;
    return `<line x1="0" y1="${y - 1}" x2="${W}" y2="${y - 1}" stroke="${GRID}"/>` + T(0, y + 22, clip(r.label, 40)) + barH(L, y + 6, a, 11, PALE) + T(L + a + 6, y + 15, r.all === null ? '—' : r.all.toFixed(0), { size: 10, fill: MUTED }) + (r.selected === null ? '' : barH(L, y + 19, c, 11, accent) + T(L + c + 6, y + 28, r.selected.toFixed(0), { size: 10, weight: 600 })); }).join(''), alt);
}
/** Weekday by time of day: the darker, the more applications. */
function heat(grid: number[][], alt: string): Svg {
  const W = 640, L = 84, top = 22, cw = (W - L) / 8, ch = 26, H = top + 7 * ch + 2, max = Math.max(1, ...grid.flat());
  let b = Array.from({ length: 8 }, (_, h) => T(L + h * cw + cw / 2, 13, `${h * 3}–${h * 3 + 3}h`, { size: 10, fill: MUTED, anchor: 'middle' })).join('');
  grid.forEach((r, d) => { const y = top + d * ch; b += T(0, y + 17, WEEKDAYS[d]);
    r.forEach((x, h) => { const k = x / max; b += `<rect x="${L + h * cw + 1}" y="${y + 1}" width="${cw - 2}" height="${ch - 2}" rx="3" fill="${x ? accent : TRACK}"${x ? ` fill-opacity="${(0.12 + 0.88 * k).toFixed(2)}"` : ''}/>` + (x ? T(L + h * cw + cw / 2, y + 17, num(x), { size: 11, anchor: 'middle', fill: k > 0.8 ? '#fff' : INK }) : ''); }); });
  return svgDoc(W, H, b, alt);
}
/** Each form step: who went on, and who stopped there. */
function steps(f: Report['funnel'], alt: string): Svg {
  const W = 640, L = 220, span = 280, row = 30, top = 24, list = [...f.steps.map((s) => ({ label: s.label, on: s.reached - s.here, here: s.here })), { label: 'Submitted', on: f.submitted, here: 0 }], H = top + list.length * row + 4, k = span / Math.max(1, f.started);
  return svgDoc(W, H, box(L, 4, PALE) + T(L + 15, 13, 'Went on', { size: 11, fill: MUTED }) + box(L + 80, 4, STOP) + T(L + 95, 13, 'Stopped here', { size: 11, fill: MUTED }) + T(570, 13, 'Reached', { size: 11, fill: MUTED, anchor: 'end' }) + T(W, 13, 'Stopped', { size: 11, fill: MUTED, anchor: 'end' })
    + list.map((s, i) => { const y = top + i * row, w = s.on * k, last = i === list.length - 1;
      return T(0, y + 19, clip(last ? s.label : `${i + 1}  ${s.label}`, 36), { weight: last ? 700 : 400 }) + (w ? `<rect x="${L}" y="${y + 8}" width="${w.toFixed(1)}" height="14" fill="${last ? accent : PALE}"/>` : '') + (s.here ? barH(L + w + (w ? 2 : 0), y + 8, Math.max(2, s.here * k - 2), 14, STOP) : '')
        + T(570, y + 19, num(s.on + s.here), { anchor: 'end', weight: 600 }) + (last ? '' : T(W, y + 19, num(s.here), { anchor: 'end', fill: MUTED })); }).join(''), alt);
}

// ---------------------------------------------------------------- the outline
type Split = Report['depth']['splits'][number];
/** Whether the eligibility of any application has been looked at. */
const assessed = (d: Report) => d.analytics.total > (d.analytics.byEligibility.not_assessed ?? 0);
type Q = Report['analytics']['questions'][number];
/** One possible answer ("I confirm"): a box to tick, so there is nothing to compare in a chart. */
const tick = (q: Q) => q.chart === 'bars' && q.buckets.length < 2 && !q.other;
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

export function outline(d: Report, colour = INK): Block[] {
  accent = colour;
  const a = d.analytics, total = a.total, D = d.depth, F = d.funnel, out: Block[] = [], full = d.scope.length === 'full';
  const scoped = !!(d.scope.filter || d.scope.from || d.scope.to);
  let n1 = 0, n2 = 0;
  const h1 = (text: string) => { n1++; n2 = 0; out.push({ t: 'h1', text: `${n1}. ${text}`, id: `s${n1}` }); };
  const h2 = (text: string) => { n2++; out.push({ t: 'h2', text: `${n1}.${n2} ${text}`, id: `s${n1}-${n2}` }); };
  const p = (text: string, muted = true) => out.push({ t: 'p', text, muted });
  const chart = (c: Svg) => out.push({ t: 'chart', chart: c });
  const days = everyDay(a.perDay);
  const busiest = a.perDay.length ? a.perDay.reduce((x, y) => (y.n > x.n ? y : x)) : null;
  const selected = a.byStatus.selected ?? 0, short = (a.byStatus.shortlisted ?? 0) + (a.byStatus.interview ?? 0), eligible = a.byEligibility.eligible ?? 0;
  const I = d.intake;
  // short answers that are all different (team names) are counted like any written answer, never listed
  const ticks = new Set(a.questions.filter(tick).map((q) => q.key));
  const questions = a.questions.filter((q) => !q.removed || q.answered).map((q): Q => ((q.chart === 'top' && (q.top[0]?.n ?? 0) < 2) || tick(q) ? { ...q, chart: 'count' } as Q : q));

  const chosen = D.people.selected;   // people, not applications: a team takes a place for each member
  // executive summary
  h1('Executive summary');
  if (scoped) p(`This report covers ${plural(total, 'application')} out of ${num(a.everyone)} in the call: ${[d.scope.filter, d.scope.from || d.scope.to ? `submitted from ${d.scope.from ? day(d.scope.from, true) : 'the start'} to ${d.scope.to ? day(d.scope.to, true) : 'today'}` : ''].filter(Boolean).join('; ')}.`);
  const said: string[] = [];
  if (!total) said.push(`No application has been submitted${scoped ? ' in this selection' : ''} yet.`);
  else {
    said.push(`${plural(total, 'application')} ${total === 1 ? 'was' : 'were'} submitted${a.perDay.length === 1 ? ` on ${day(a.perDay[0].day, true)}` : a.perDay.length ? ` between ${day(a.perDay[0].day, true)} and ${day(a.perDay[a.perDay.length - 1].day, true)}` : ''}${busiest && a.perDay.length > 1 ? `, with the busiest day on ${day(busiest.day)} (${num(busiest.n)})` : ''}.`);
    said.push(`${assessed(d) ? `${pct(eligible, total)} are marked eligible.` : 'Eligibility is not assessed yet.'} ${selected ? `${plural(chosen, 'person', 'people')} ${chosen === 1 ? 'is' : 'are'} selected${d.call.places ? ` for ${num(d.call.places)} places` : ''}${chosen > selected ? `, in ${plural(selected, 'application')}` : ''}` : 'No applicant is selected yet'}${short ? `, and ${num(short)} ${short === 1 ? 'is' : 'are'} shortlisted` : ''}.${D.people.teams ? ` ${plural(D.people.teams, 'application')} ${D.people.teams === 1 ? 'is' : 'are'} from a team: ${num(D.people.all)} people in all.` : ''}`);
  }
  if (I.open && I.forecast !== null) said.push(`At the current pace of ${I.pace} a day, the call should reach about ${num(I.forecast)} applications by the deadline${I.daysLeft !== null ? ` (${I.daysLeft} days left)` : ''}${I.target ? `, against a target of ${num(I.target)}: ${({ reached: 'already reached', on_track: 'on track', behind: `behind${I.neededPerDay ? `, ${I.neededPerDay} a day are needed` : ''}`, closed: 'not reached', none: '' } as Record<string, string>)[I.state]}` : ''}.`);
  out.push({ t: 'lead', items: said });
  out.push({ t: 'kpis', items: [
    { label: 'Applications', value: num(total), sub: scoped ? `of ${num(a.everyone)} in the call` : 'submitted' },
    { label: 'Eligible', value: assessed(d) ? pct(eligible, total) : '—', sub: assessed(d) ? `${num(eligible)} of ${num(total)}` : 'not assessed yet' },
    { label: 'People selected', value: num(chosen), sub: d.call.places ? `of ${num(d.call.places)} places` : a.acceptance === null ? 'no decision yet' : `${Math.round(a.acceptance * 100)}% of ${num(a.decided)} decided` },
    { label: 'Average score', value: a.score.mean === null ? '—' : a.score.mean.toFixed(1), sub: a.score.n ? `${num(a.score.n)} reviewed, out of 100` : 'no final review yet' },
    { label: 'Started, not submitted', value: num(F.drafts), sub: 'whole call' },
    short ? { label: 'Shortlisted', value: num(short), sub: a.byStatus.interview ? `${num(a.byStatus.interview)} at interview` : 'including interviews' } : { label: 'Waitlisted', value: num(a.byStatus.waitlisted ?? 0), sub: 'ready if a place opens' },
    ...(I.open ? [{ label: 'Pace', value: `${I.pace}/day`, sub: `${num(I.week)} in the last 7 days` }, { label: I.target ? 'Forecast vs target' : 'Forecast', value: I.forecast === null ? '—' : num(I.forecast), sub: I.target ? `target ${num(I.target)}` : 'at the deadline' }]
      : [{ label: 'For each place', value: d.call.places ? (D.people.all / d.call.places).toFixed(1) : '—', sub: d.call.places ? 'people applied' : 'places not stated' }, { label: 'Target', value: I.target ? pct(I.total, I.target) : '—', sub: I.target ? `${num(I.total)} of ${num(I.target)} aimed for` : 'not set' }]),
  ] });
  if (d.findings.length) { h2('Key findings'); out.push({ t: 'finds', items: d.findings }); }

  // who applied: what the form asks about the applicant, first
  const about = questions.filter((q) => !q.removed).map((q) => ({ q, p: profileOf(q.label, q.key) })).filter((x, i, all) => x.p && all.findIndex((y) => y.p === x.p) === i).map((x) => x.q).filter((q) => questionRows(q).length);
  const inProfile = new Set(about.map((q) => q.key));
  if (total) {
    h1('Who applied');
    for (const q of about) question(q);
    h2('Language of the form'); breakdown(out, LANG.map(([k, l]) => ({ label: l, n: a.byLang[k] ?? 0 })), total, 'Language of the form', 'Language');
  }

  // from application to selection
  h1('From application to selection');
  if (total) {
    chart(path([...(scoped ? [] : [{ label: 'Started the form', n: F.started, sub: '' }]), { label: 'Sent it', n: total, sub: scoped ? '' : `${pct(total, F.started)} of started` },
      ...(D.scores.reviewed ? [{ label: 'Reviewed and scored', n: D.scores.reviewed, sub: `${pct(D.scores.reviewed, total)} of sent` }] : []), ...(assessed(d) ? [{ label: 'Eligible', n: eligible, sub: `${pct(eligible, total)} of sent` }] : []), { label: chosen > selected ? `Selected (${num(chosen)} people)` : 'Selected', n: selected, sub: `${pct(selected, total)} of sent` }], 'From starting the form to being selected'));
    if (D.decisions.n >= 5 && D.decisions.medianDays !== null) p(`Half of the applicants had their final decision within ${plural(Math.max(1, Math.round(D.decisions.medianDays)), 'day')} of applying.`);
  }
  h2('Stage today'); breakdown(out, STAGE_LIST.map(([k, s]) => ({ label: s.label, n: a.byStatus[k] ?? 0 })).filter((r) => r.n || !total), total, 'Applications by stage', 'Stage', 'bars');
  if (total) p(a.acceptance === null ? 'No final decision yet.' : `${num(a.decided)} decided: ${Math.round(a.acceptance * 100)}% of them selected.${chosen > selected ? ` These are applications: the ${num(selected)} selected hold ${num(chosen)} people, because some are teams.` : ''}`);
  h2('Eligibility'); breakdown(out, ELIG_LIST.map(([k, s]) => ({ label: s.label, n: a.byEligibility[k] ?? 0 })).filter((r) => r.n || !total), total, 'Eligibility', 'Eligibility', 'bars');
  if (D.scores.reviewed) {
    h2('Final scores');
    p(`${plural(D.scores.reviewed, 'application')} scored out of 100, from ${plural(D.scores.reviews, 'review')} by ${plural(D.scores.reviewers, 'reviewer')}.${D.scores.selected !== null && D.scores.others !== null ? ` The selected averaged ${D.scores.selected.toFixed(1)}, the others ${D.scores.others.toFixed(1)}. The lowest score among the selected is ${D.scores.lowest!.toFixed(1)}.` : ''}`);
    chart(scoreBars(D.scores.bins, 'Applications by final score'));
    if (D.scores.criteria.length > 1) { h2('Scores by criterion'); p('Averages, each criterion brought to a scale of 0 to 100.'); chart(criteria(D.scores.criteria, 'Average score by criterion')); }
  }

  // who was selected
  if (comparable(D) && D.splits.length) {
    h1('Who was selected');
    p(`How the ${plural(selected, 'selected application')}${chosen > selected ? ` (${num(chosen)} people)` : ''} compare with all ${num(total)}. A team counts once, with the answers of the person who applied. When the coloured bar is longer than the grey one, that group is more present among the selected than among the applicants. The rate is the selected out of those who applied with that answer; in a small group, one person changes it a lot.`);
    for (const s of [...D.splits].sort((x, y) => +!!y.profile - +!!x.profile)) if (full || s.profile) { h2(s.label.trim()); if (s.multi) p('Several answers were possible.'); chart(pairs(s, `${s.label.trim()}: applicants and selected`)); }
  }

  // how applications arrived
  h1('How applications arrived');
  if (!days.length) p('No application yet: the daily intake appears here once the first one is submitted.');
  else {
    h2('Applications per day');
    chart(columns(days.map((x) => ({ label: day(x.day), n: x.n })), 'Applications per day'));
    let cum = 0; const run = days.map((x) => ({ label: day(x.day), n: (cum += x.n) }));
    h2('Running total'); chart(line(run, 'Running total of applications'));
    h2('Day of the week and time of day'); p(`Times in ${D.when.timeZone}.`); chart(heat(D.when.grid, 'Applications by weekday and time of day'));
    h2('In numbers');
    out.push({ t: 'table', head: ['Measure', 'Value'], num: [1], widths: [70, 30], rows: [
      ['First application', day(a.perDay[0].day, true)], ['Latest application', day(a.perDay[a.perDay.length - 1].day, true)],
      ['Days with at least one application', `${num(a.perDay.length)} of ${num(days.length)}`], ['Busiest day', busiest ? `${day(busiest.day, true)} (${num(busiest.n)})` : '—'],
      ['Average per day', (total / days.length).toFixed(1)], ...(D.when.lastDays === null ? [] : [['In the last three days before the deadline', `${num(D.when.lastDays)} (${pct(D.when.lastDays, total)})`]])] });
  }
  if (I.open) { h2('Against the target (whole call)');
    out.push({ t: 'table', head: ['Measure', 'Value'], num: [1], widths: [70, 30], rows: [
      ['Applications so far', num(I.total)], ['Last 7 days', num(I.week)], ['Pace (a day, last 7 days)', String(I.pace)], ['Days left', I.daysLeft === null ? '—' : String(I.daysLeft)],
      ['Forecast at the deadline', I.forecast === null ? '—' : num(I.forecast)], ['Target', I.target ? num(I.target) : `Not set${I.suggested ? ` (suggested: ${num(I.suggested)}, three per place)` : ''}`],
      ['Needed a day to reach it', I.neededPerDay === null ? '—' : String(I.neededPerDay)]] }); }

  // where people stopped on the form
  if (F.started && F.steps.length > 1) {
    h1('Where people stopped on the form');
    p(`${num(F.drafts)} of the ${plural(F.started, 'person', 'people')} who started did not send the form${F.looked ? `; ${num(F.looked)} more opened it without answering` : ''}. These figures are for the whole call.`);
    chart(steps(F, 'Form steps reached, and where people stopped'));
  }

  // every question
  function question(q: Q) {
    h2(`${q.label.trim()}${q.removed ? ' (removed from the form)' : ''}`);
    p([`${plural(q.answered, 'answer')}`, q.missing ? `${num(q.missing)} without an answer` : '', q.page && !inProfile.has(q.key) ? `step “${q.page.trim()}”` : ''].filter(Boolean).join(' · '));
    const rows = questionRows(q);
    if (q.chart === 'bars') {
      breakdown(out, rows, q.answered, q.label, 'Answer', q.multi ? 'bars' : 'auto');
      if (q.multi && q.answered && rows.length > 1) p('Several answers were possible, so the shares add up to more than 100%.');
    } else if (q.chart === 'histogram') {
      if (!q.answered) p('No number given yet.');
      else {
        out.push({ t: 'kpis', items: [{ label: 'Lowest', value: String(q.min) }, { label: 'Median', value: String(q.median) }, { label: 'Average', value: q.mean === null ? '—' : q.mean.toFixed(1) }, { label: 'Highest', value: String(q.max) }] });
        breakdown(out, rows, q.answered, q.label, 'Value', 'columns');
      }
    } else if (q.chart === 'months') breakdown(out, rows, q.answered, q.label, 'Month', 'columns');
    else if (q.chart === 'top') {
      breakdown(out, rows, q.answered, q.label, 'Answer', 'bars');
      if (q.distinct > q.top.length) p(`${num(q.distinct)} different answers; the ${q.top.length} most frequent are shown.`);
    } else p(q.type === 'file' ? `${pct(q.answered, total)} of applications sent a file. Files open from each application in Studio.` : `${pct(q.answered, total)} of applications wrote an answer. ${d.scope.answers ? 'The answers are listed under “Written answers”.' : 'Written answers are read in Studio, or included in this report with the “applicants’ answers” option.'}`);
  }
  if (full) {
    h1('Answers, question by question');
    if (!questions.length) p('This call’s form has no published questions yet.');
    else out.push({ t: 'table', head: ['#', 'Question', 'Kind', 'Answered', 'Rate'], num: [3, 4], widths: [6, 56, 16, 11, 11],
      rows: questions.map((q, i) => [String(i + 1), `${q.label.trim()}${q.removed ? ' (removed from the form)' : ''}`, ticks.has(q.key) ? 'Tick box' : QUESTION_KIND[q.chart], num(q.answered), pct(q.answered, total)]) });
    if (inProfile.size && total) p('The questions about the applicant (age, place, education and similar) are charted under “Who applied”.');
    // written answers have their own section: only charted questions here
    questions.filter((q) => !(total && inProfile.has(q.key)) && !(q.chart === 'count' && q.type !== 'file')).forEach(question);

    const textQs = questions.filter((q) => q.kind === 'text' && (q.chart === 'count' || q.chart === 'top') && q.type !== 'file' && !inProfile.has(q.key));
    if (textQs.length) {
      h1('Written answers');
      out.push({ t: 'table', head: ['Question', 'Answered', 'No answer', 'Rate'], num: [1, 2, 3], widths: [58, 14, 14, 14], rows: textQs.map((q) => [q.label.trim(), num(q.answered), num(q.missing), pct(q.answered, total)]) });
      if (d.scope.answers) for (const w of d.written) {
        h2(w.label);
        if (!w.rows.length) { p('No written answer.'); continue; }
        if (w.shown < w.total) p(`The first ${w.shown} of ${w.total} answers, oldest first.`);
        out.push({ t: 'table', head: ['Application', 'Answer'], num: [], widths: [20, 80], rows: w.rows.map((r) => [r.reference, r.text]) });
      }
      else p('Counts only. The answers themselves are included when the report is made with the “applicants’ answers” option.');
    }
  }
  // for the team, not for a donor: the short report leaves it out
  if (full && d.advice.length) { h1('For the next call'); p('Points for the team to discuss, each with the figure it comes from.'); out.push({ t: 'finds', items: d.advice }); }
  h1('About this report'); out.push({ t: 'list', items: d.method });
  return out;
}
const coverRows = (d: Report): [string, string][] => [
  ['Reference', d.call.reference], ['Status', d.call.status.charAt(0).toUpperCase() + d.call.status.slice(1)], ['Type', d.call.type], ...(d.call.program ? [['Program', d.call.program] as [string, string]] : []),
  ...(d.call.pillar ? [['Pillar', d.call.pillar] as [string, string]] : []), ...(d.call.donors.length ? [['Support', d.call.donors.map((x) => x.name).join(', ')] as [string, string]] : []), ['Opens', d.call.opens ?? 'Not set'], ['Deadline', d.call.closes ?? 'Not set'],
  ['Places', d.call.places ? num(d.call.places) : 'Not stated'],
  ['Covers', [d.scope.filter ? `Applications where ${d.scope.filter}` : 'Every application', d.scope.from || d.scope.to ? `submitted ${d.scope.from ?? '…'} to ${d.scope.to ?? '…'}` : ''].filter(Boolean).join(', ')],
  ['Generated', `${d.generated.label} by ${d.generated.by}`]];

/** The line under the report's title: its program (when the title does not say it already) and its pillar. */
const subtitle = (d: Report) => [d.call.program && d.call.program !== d.call.title ? d.call.program : '', d.call.pillar ?? ''].filter(Boolean).join(' · ');

/** The line under the title, as on the participant sheet: the reference, the program, who made the report and when. */
const metaOf = (d: Report, dates = false) => [d.call.reference, subtitle(d), ...(dates ? [d.call.opens ? `Opened ${d.call.opens.replace(/ at .*/, '')}` : '', d.call.closes ? `Deadline ${d.call.closes.replace(/ at .*/, '')}` : '', d.scope.filter || d.scope.from || d.scope.to ? 'Part of the applications' : ''] : []), `Generated ${d.generated.label} by ${d.generated.by}`].filter(Boolean);
/** The cover's small table: what the line under the title does not say. */
const factRows = (d: Report) => coverRows(d).filter(([k]) => !['Reference', 'Generated', 'Program', 'Pillar', 'Type', 'Support'].includes(k));

// ---------------------------------------------------------------- logos
type Pic = { url: string; bytes: Uint8Array; w: number; h: number; type: 'png' | 'jpeg'; accent: string | null };
export type Brand = { afcd: Pic | null; program: Pic | null; poster: Pic | null; donors: { name: string; pic: Pic | null }[] };
const NO_BRAND: Brand = { afcd: null, program: null, poster: null, donors: [] };
/** A picture's main colour, dark enough to read on white (4.5 to 1), or null when it has none (black, white and grey only). */
export function accentOf(px: Uint8ClampedArray): string | null {
  const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b, al] = [px[i], px[i + 1], px[i + 2], px[i + 3]], hi = Math.max(r, g, b), lo = Math.min(r, g, b), c = hi - lo;
    if (al < 128 || hi < 50 || c < 60) continue;
    const hue = (hi === r ? ((g - b) / c + 6) % 6 : hi === g ? (b - r) / c + 2 : (r - g) / c + 4) * 2, k = bins[Math.floor(hue) % 12], w = c / 255;
    k.w += w; k.r += r * w; k.g += g * w; k.b += b * w;
  }
  const best = bins.reduce((x, y) => (y.w > x.w ? y : x)); if (best.w < (px.length / 4) * 0.01) return null;
  let rgb = [best.r, best.g, best.b].map((v) => v / best.w);
  const light = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  for (let i = 0; i < 40 && 1.05 / (0.2126 * light(rgb[0]) + 0.7152 * light(rgb[1]) + 0.0722 * light(rgb[2]) + 0.05) < 4.5; i++) rgb = rgb.map((v) => v * 0.95);
  return `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}
/** A picture from Studio as PNG, or as JPEG on white for a poster (Word reads no WebP). Null when it cannot be read: the report then shows the name instead. */
async function pic(url: string, photo = false): Promise<Pic | null> {
  try {
    const res = await fetch(url, { credentials: 'same-origin' }); if (!res.ok) return null;
    const img = await createImageBitmap(await res.blob()), k = photo ? Math.min(1, 1500 / Math.max(img.width, img.height)) : 1;
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const g = c.getContext('2d')!; if (photo) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); } g.drawImage(img, 0, 0, c.width, c.height);
    const small = document.createElement('canvas'); small.width = small.height = 64; const sg = small.getContext('2d')!; sg.drawImage(c, 0, 0, 64, 64);
    const type = photo ? 'jpeg' as const : 'png' as const, blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, `image/${type}`, 0.9)); if (!blob) return null;
    return { url: c.toDataURL(`image/${type}`, 0.9), bytes: new Uint8Array(await blob.arrayBuffer()), w: c.width, h: c.height, type, accent: accentOf(sg.getImageData(0, 0, 64, 64).data) };
  } catch { return null; }
}
export async function loadBrand(d: { call: Pick<Report['call'], 'programLogo'> & Partial<Pick<Report['call'], 'poster' | 'donors'>> }): Promise<Brand> {
  const [afcd, program, poster, donors] = await Promise.all([pic('/studio/brand/afcd-logo.png'), d.call.programLogo ? pic(d.call.programLogo.url) : null, d.call.poster ? pic(d.call.poster.url, true) : null,
    Promise.all((d.call.donors ?? []).map(async (x) => ({ name: x.name, pic: x.logo ? await pic(x.logo.url) : null })))]);
  return { afcd, program, poster, donors };
}
/** The report's colour: the program's logo first, then its poster. */
const colourOf = (b: Brand) => b.program?.accent ?? b.poster?.accent ?? INK;
/** The four main numbers on the cover. */
const coverNums = (d: Report): [string, string][] => { const a = d.analytics;
  return [[num(a.total), a.total === 1 ? 'application' : 'applications'], assessed(d) || !a.total ? [pct(a.byEligibility.eligible ?? 0, a.total), 'eligible'] : ['—', 'eligibility not assessed'], [num(d.depth.people.selected), d.call.places ? `people selected, of ${num(d.call.places)}` : 'people selected'],
    d.intake.open && d.intake.daysLeft !== null ? [num(d.intake.daysLeft), d.intake.daysLeft === 1 ? 'day left' : 'days left'] : d.depth.people.teams ? [num(d.depth.people.all), 'people applied, with teams'] : d.call.places ? [(a.total / d.call.places).toFixed(1), 'people for each place'] : [num(a.drafts), 'not submitted yet']]; };

// ---------------------------------------------------------------- PDF (print)
const SANS = 'Inter, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
const css = (d: Report) => `@page { size: A4; margin: 12mm 12mm 16mm;
      @bottom-left { content: "AFCD Foundation · ${cssStr(d.call.reference)} · Applications report"; font: 7.5pt Arial, sans-serif; color: ${SOFT}; }
      @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt Arial, sans-serif; color: ${SOFT}; } }
  * { box-sizing: border-box; } body { font: 9.5pt/1.45 ${SANS}; color: ${INK}; margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; } p { margin: 4px 0; } .muted { color: ${MUTED}; font-size: 8.5pt; }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding-bottom: 12px; } .top img { display: block; object-fit: contain; } .top .afcd { height: 38px; width: auto; } .top > b { font-size: 12pt; }
  .giv { display: flex; align-items: center; gap: 12px; } .giv > span { font-size: 7.5pt; line-height: 1.35; color: ${SOFT}; text-align: right; max-width: 50mm; } .giv > span b { display: block; font-size: 8.5pt; font-weight: 600; color: #44403C; } .giv img { max-height: 54px; max-width: 160px; } .giv.many img { max-height: 40px; max-width: 100px; }
  .rule { height: 3px; border-radius: 2px; background: linear-gradient(90deg, ${RULE.map(([at, c]) => `${c} ${at * 100}%`).join(', ')}); margin-bottom: 14px; }
  .eyebrow { font-size: 7.5pt; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: ${SOFT}; margin: 0 0 3px; }
  h1 { font-size: 17pt; line-height: 1.15; margin: 0 0 12px; letter-spacing: -.01em; text-wrap: balance; overflow-wrap: anywhere; } .cover h1 { font-size: 24pt; margin-bottom: 6px; }
  .meta { margin: 0 0 14px; color: ${MUTED}; font-size: 8.5pt; } .meta span + span::before { content: "·"; margin: 0 7px; color: ${AXIS}; }
  .box, .grp, body > :is(figure, .finds, .kpis), body > table.t { border: 1px solid ${EDGE}; border-radius: 8px; overflow: hidden; margin: 0 0 5mm; }
  .cover.full { display: flex; flex-direction: column; height: 267mm; break-after: page; } .full .top { padding-bottom: 14px; } .full .top .afcd { height: 58px; } .full .giv > span { font-size: 9pt; max-width: 62mm; } .full .giv > span b { font-size: 10pt; } .full .giv img { max-height: 76px; max-width: 200px; } .full .giv.many img { max-height: 54px; max-width: 120px; }
  .full .rule { height: 5px; border-radius: 3px; } .full .eyebrow { font-size: 9pt; } .full h1 { font-size: 30pt; } .full h1.long { font-size: 23pt; } .full .meta { margin-bottom: 10px; font-size: 9.5pt; }
  .full .front { display: flex; flex-direction: column; flex: 1; min-height: 0; margin: 0; } .full .front > img { flex: 1; min-height: 0; width: 100%; height: 0; object-fit: contain; } .full .front .nums { grid-template-columns: repeat(4, 1fr); border: 0; border-top: 1px solid ${EDGE}; } .full .front .nums div + div { border: 0; border-left: 1px solid ${GRID}; } .full .front .nums div { display: block; padding: 9px 14px; } .full .nums b { font-size: 27pt; } .full .keep { margin-top: 8px; } .cover:not(.full) { margin-bottom: 9mm; } .front { display: grid; grid-template-columns: 132mm 1fr; } .front > img { display: block; width: 132mm; height: 132mm; object-fit: contain; background: #fff; }
  .nums { display: grid; grid-template-columns: repeat(4, 1fr); } .nums div { padding: 12px 14px; } .nums div + div { border-left: 1px solid ${GRID}; } .nums b { display: block; font-size: 24pt; line-height: 1.1; letter-spacing: -.02em; } .nums span { font-size: 8.5pt; color: ${MUTED}; }
  .front .nums { grid-template-columns: 1fr; border-left: 1px solid ${EDGE}; } .front .nums div { display: flex; flex-direction: column; justify-content: center; } .front .nums div + div { border: 0; border-top: 1px solid ${GRID}; }
  .facts { display: grid; grid-template-columns: 1fr 1fr; font-size: 8.8pt; } .facts div { display: grid; grid-template-columns: 26mm 1fr; border-top: 1px solid ${GRID}; } .facts div:nth-child(-n+2) { border-top: 0; } .facts div:nth-child(2):is(.wide) { border-top: 1px solid ${GRID}; } .facts div.wide { grid-column: 1 / -1; }
  .facts dt { padding: 6px 10px; background: ${TRACK}; color: #44403C; font-size: 8pt; font-weight: 600; } .facts dd { margin: 0; padding: 6px 10px; }
  .keep { padding: 8px 12px; border-radius: 8px; background: #FEF3C7; color: #713F12; font-size: 8.8pt; font-weight: 600; }
  .toc { break-after: page; } .toc ol { list-style: none; padding: 10px 14px; margin: 0 0 4mm; columns: 2; column-gap: 12mm; column-rule: 1px solid ${GRID}; } .toc li { display: grid; grid-template-columns: 10mm 1fr; } .toc li.l1 { font-size: 10pt; font-weight: 600; padding: 7px 0 2px; break-after: avoid; } .toc li.l2 { padding: 1px 0; font-size: 8.5pt; color: ${MUTED}; } .toc li i { font-style: normal; font-weight: 400; color: ${AXIS}; } .toc a { color: inherit; text-decoration: none; }
  header.s { break-before: page; break-after: avoid; } header.s.flow { break-before: auto; padding-top: 7mm; break-inside: avoid; }
  .grp { break-inside: avoid; } .grp > :not(h2) { margin-left: 12px; margin-right: 12px; } .grp > :last-child { margin-bottom: 10px; } .grp > h2 + p { margin-top: 8px; }
  h2.s { font-size: 9.5pt; line-height: 1.35; font-weight: 700; margin: 0 0 8px; padding: 7px 12px; background: ${TRACK}; border-bottom: 1px solid ${EDGE}; color: #292524; break-after: avoid; } h2.s i { font-style: normal; font-weight: 600; color: ${SOFT}; margin-right: 8px; }
  body > p { margin: 0 0 8px; } body > figure + p { margin-top: -8px; margin-bottom: 5mm; }
  .lead { margin: 0 0 5mm; } .lead p { margin: 0 0 4px; } .lead p:first-child { font-size: 12.5pt; line-height: 1.35; font-weight: 600; letter-spacing: -.005em; margin-bottom: 6px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); break-inside: avoid; } .kpi { padding: 9px 12px; } .kpi:not(:nth-child(4n+1)) { border-left: 1px solid ${GRID}; } .kpi:nth-child(n+5) { border-top: 1px solid ${GRID}; } .kpi span { display: block; font-size: 8pt; color: ${MUTED}; } .kpi b { display: block; font-size: 18pt; line-height: 1.25; letter-spacing: -.02em; } .kpi small { color: ${SOFT}; font-size: 7.5pt; }
  p:has(+ .finds) { break-after: avoid; margin-bottom: 8px; } .finds { display: grid; grid-template-columns: 1fr 1fr; break-inside: avoid; } .finds div { padding: 9px 12px; break-inside: avoid; } .finds div:nth-child(even) { border-left: 1px solid ${GRID}; } .finds div:nth-child(n+3) { border-top: 1px solid ${GRID}; } .finds b { display: block; font-size: 10pt; line-height: 1.3; } .finds span { display: block; margin-top: 2px; font-size: 8.5pt; color: ${MUTED}; }
  .grp > .finds { margin: -8px 0 0; } .grp > .finds:last-child { margin-bottom: 0; }
  figure { margin: 8px 0; break-inside: avoid; } figure svg { width: 100%; height: auto; display: block; } body > figure { padding: 10px 12px; }
  table.t { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 8.8pt; } table.t th { background: ${TRACK}; color: #44403C; font-size: 7.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; text-align: left; padding: 7px 8px; border-bottom: 1px solid ${EDGE}; }
  table.t td { padding: 6px 8px; border-bottom: 1px solid ${GRID}; vertical-align: top; overflow-wrap: anywhere; } table.t tbody tr:last-child td { border-bottom: 0; } table.t tbody tr:nth-child(even) td { background: #FBFAF9; } table.t .n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; } table.t tr { break-inside: avoid; } thead { display: table-header-group; }
  .grp > table.t { width: calc(100% - 24px); border: 1px solid ${GRID}; border-radius: 6px; overflow: hidden; } h2.s + table.t { margin-top: 0; }
  ul.m { margin: 0; padding-left: 18px; font-size: 8.8pt; color: ${MUTED}; } ul.m li { margin: 5px 0; }`;

/** Short sections that may share a page with the one before. */
const FLOW = /Where people stopped on the form$|Written answers$|For the next call$|About this report$/;
/** The short report runs on: only its first sections start a page. */
const flows = (d: Report, h: string) => FLOW.test(h) || (d.scope.length === 'short' && /Who was selected$|How applications arrived$/.test(h));
function html(d: Report, blocks: Block[], brand: Brand) {
  // "5.3 Question" → its number in grey, then the text
  const split = (s: string) => { const i = s.indexOf(' '); return `<i>${esc(s.slice(0, i).replace(/\.$/, ''))}</i><span>${esc(s.slice(i + 1))}</span>`; };
  const h = (b: Block): string => {
    switch (b.t) {
      case 'h1': { const i = b.text.indexOf(' '); return `<header class="s${flows(d, b.text) ? ' flow' : ''}" id="${b.id}"><div class="rule"></div><p class="eyebrow">Section ${esc(b.text.slice(0, i).replace(/\.$/, ''))}</p><h1>${esc(b.text.slice(i + 1))}</h1></header>`; }
      case 'h2': return `<h2 class="s" id="${b.id}">${split(b.text)}</h2>`;
      case 'p': return `<p${b.muted ? ' class="muted"' : ''}>${esc(b.text)}</p>`;
      case 'lead': return `<div class="lead">${b.items.map((x) => `<p>${esc(x)}</p>`).join('')}</div>`;
      case 'kpis': return `<div class="kpis">${b.items.map((k) => `<div class="kpi"><span>${esc(k.label)}</span><b>${esc(k.value)}</b>${k.sub ? `<small>${esc(k.sub)}</small>` : ''}</div>`).join('')}</div>`;
      case 'chart': return `<figure>${b.chart.svg}</figure>`;
      case 'table': return `<table class="t">${b.widths ? `<colgroup>${b.widths.map((w) => `<col style="width:${w}%">`).join('')}</colgroup>` : ''}<thead><tr>${b.head.map((x, i) => `<th${b.num.includes(i) ? ' class="n"' : ''}>${esc(x)}</th>`).join('')}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((x, i) => `<td${b.num.includes(i) ? ' class="n"' : ''}>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      case 'finds': return `<div class="finds">${b.items.map((x) => `<div><b>${esc(x.title)}</b><span>${esc(x.text)}</span></div>`).join('')}</div>`;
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
  const logo = (p: Pic | null, cls: string, name: string) => (p ? `<img class="${cls}" src="${p.url}" alt="${esc(name)}">` : `<b>${esc(name)}</b>`);
  const nums = `<div class="nums">${coverNums(d).map(([v, l]) => `<div><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('')}</div>`;
  const givers = brand.donors, side = givers.length ? `<div class="giv${givers.length > 1 ? ' many' : ''}"><span>Financed by<b>${givers.map((x) => esc(x.name)).join('<br>')}</b></span>${givers.map((x) => (x.pic ? `<img src="${x.pic.url}" alt="${esc(x.name)}">` : '')).join('')}</div>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(`${d.call.reference} report`)}</title><style>${css(d)}</style></head><body>
<section class="cover${brand.poster ? ' full' : ''}"><header class="top">${logo(brand.afcd, 'afcd', 'AFCD Foundation')}${side}</header><div class="rule"></div>
<p class="eyebrow">Applications report</p><h1 dir="auto"${d.call.title.length > 38 ? ' class="long"' : ''}>${esc(d.call.title)}</h1><p class="meta">${metaOf(d, !!brand.poster).map((x) => `<span>${esc(x)}</span>`).join('')}</p>
${brand.poster ? `<div class="box front"><img src="${brand.poster.url}" alt="${esc(`${d.call.program || d.call.title} poster`)}">${nums}</div>` : `<div class="box">${nums}</div>`}
${brand.poster ? '' : `<dl class="box facts">${factRows(d).map(([k, v]) => `<div${k === 'Covers' ? ' class="wide"' : ''}><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`}
${d.scope.answers ? '<div class="keep">Private: this report contains applicants’ answers. Do not share it outside AFCD.</div>' : ''}</section>
<nav class="toc"><div class="rule"></div><p class="eyebrow">Applications report</p><h1>Contents</h1><ol class="box">${toc}</ol><p class="muted">${esc(d.scope.answers ? 'This report contains applicants’ answers: personal data. Keep it private.' : 'Counts and summaries only: no applicant is named in this report.')}</p></nav>
${body}</body></html>`;
}

/** Opens the print dialog on the report (choose "Save as PDF"). */
export async function printReport(d: Report) {
  const brand = await loadBrand(d);
  await printHtml(html(d, outline(d, colourOf(brand)), brand));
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
export const reportHtml = (d: Report, brand: Brand = NO_BRAND) => html(d, outline(d, colourOf(brand)), brand);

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
  const rule = (extra: string) => para(picture('rIdRule', ++n, '', [PAGE_W * 635, 28575]), undefined, extra);
  // cover
  const bare = '<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders><w:tblLayout w:type="fixed"/>';
  const half = PAGE_W / 2, left0 = '<w:spacing w:after="0"/>', right0 = '<w:spacing w:after="0"/><w:jc w:val="right"/>';
  const givers = brand.donors, right = givers.length
    ? para(run('Financed by', { sz: 19, color: '57534E' }), undefined, '<w:spacing w:after="40"/><w:jc w:val="right"/>') + para(givers.map((x, i) => (x.pic ? picture(`rIdDonor${i}`, 810 + i, x.name, fit(x.pic, givers.length > 1 ? 1000000 : 2000000, givers.length > 1 ? 520000 : 760000)) + run('  ') : '')).join('') || run(' '), undefined, '<w:spacing w:after="40"/><w:jc w:val="right"/>')
      + para(run(givers.map((x) => x.name).join(', '), { b: true, sz: 17 }), undefined, right0)
    : para('', undefined, right0);
  const two = (l: string, r: string, wl: number, va = 'center') => `<w:tbl><w:tblPr><w:tblW w:w="${PAGE_W}" w:type="dxa"/>${bare}</w:tblPr><w:tblGrid><w:gridCol w:w="${wl}"/><w:gridCol w:w="${PAGE_W - wl}"/></w:tblGrid><w:tr>${[[l, wl], [r, PAGE_W - wl]].map(([x, w]) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/><w:vAlign w:val="${va}"/></w:tcPr>${x}</w:tc>`).join('')}</w:tr></w:tbl>`;
  out += two(para(brand.afcd ? picture('rIdAfcd', 801, 'AFCD Foundation', fit(brand.afcd, 2900000, 620000)) : run('AFCD Foundation', { b: true, sz: 26 }), undefined, left0), right, half) + para('', undefined, '<w:spacing w:after="60"/>');
  const box = '<w:tblBorders>' + ['top', 'left', 'bottom', 'right'].map((x) => `<w:${x} w:val="single" w:sz="4" w:color="D6D3D1"/>`).join('') + '<w:insideH w:val="single" w:sz="4" w:color="E7E5E4"/><w:insideV w:val="single" w:sz="4" w:color="E7E5E4"/></w:tblBorders><w:tblLayout w:type="fixed"/>';
  out += rule('<w:spacing w:after="160"/>') + para(run('Applications report', { b: true, caps: true, sz: 15, color: '78716C' }), undefined, left0) + para(run(d.call.title, { b: true, sz: 48 }), undefined, '<w:spacing w:after="60" w:line="240" w:lineRule="auto"/>') + para(run(metaOf(d, !!brand.poster).join('  ·  '), { sz: 17, color: '57534E' }), undefined, '<w:spacing w:after="200"/>');
  const nums = coverNums(d), one = ([v, l]: [string, string]) => para(run(v, { b: true, sz: 48 }), undefined, '<w:spacing w:before="120" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="120"/>') + para(run(l, { sz: 17, color: '57534E' }), undefined, '<w:spacing w:after="120"/><w:ind w:left="120"/>');
  // the poster with the main numbers beside it; without one, the numbers in a row
  if (brand.poster) out += para(picture('rIdPoster', 803, `${d.call.program ?? d.call.title} poster`, fit(brand.poster, 6120000, d.call.title.length > 32 ? 5300000 : 5800000)), undefined, '<w:spacing w:after="80"/><w:jc w:val="center"/>');
  out += `<w:tbl><w:tblPr><w:tblW w:w="${PAGE_W}" w:type="dxa"/>${box}</w:tblPr><w:tblGrid>${nums.map(() => `<w:gridCol w:w="${Math.floor(PAGE_W / 4)}"/>`).join('')}</w:tblGrid><w:tr>${nums.map((x) => `<w:tc><w:tcPr><w:tcW w:w="${Math.floor(PAGE_W / 4)}" w:type="dxa"/></w:tcPr>${one(x)}</w:tc>`).join('')}</w:tr></w:tbl>`;
  if (!brand.poster) out += para('', undefined, '<w:spacing w:after="60"/>') + `<w:tbl><w:tblPr><w:tblW w:w="${PAGE_W}" w:type="dxa"/>${box}<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2200"/><w:gridCol w:w="${PAGE_W - 2200}"/></w:tblGrid>`
    + factRows(d).map(([k, v]) => `<w:tr>${cellXml(para(run(k, { b: true, color: '44403C', sz: 17 }), undefined, left0), 2200, { fill: 'F5F5F4' })}${cellXml(para(run(v, { sz: 18 }), undefined, left0), PAGE_W - 2200)}</w:tr>`).join('') + '</w:tbl>';
  if (d.scope.answers) out += para(run('Private: this report contains applicants’ answers. Do not share it outside AFCD.', { b: true, sz: 18, color: '713F12' }), undefined, '<w:shd w:val="clear" w:color="auto" w:fill="FEF3C7"/><w:spacing w:before="160"/>');
  out += rule(`${brand.poster ? '<w:pageBreakBefore/>' : ''}<w:spacing w:before="${brand.poster ? 0 : 480}" w:after="160"/>`);
  // contents: Word fills in the page numbers when it opens the file (it asks to update the fields)
  out += para(run('Contents'), 'TOCHeading');
  const heads = blocks.filter((b): b is Extract<Block, { t: 'h1' | 'h2' }> => b.t === 'h1' || b.t === 'h2');
  heads.forEach((b, i) => {
    const start = i === 0 ? '<w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-2" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' : '';
    const end = i === heads.length - 1 ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : '';
    out += para(`${start}<w:hyperlink w:anchor="${b.id}" w:history="1">${run(b.text)}</w:hyperlink>${end}`, b.t === 'h1' ? 'TOC1' : 'TOC2');
  });
  out += para(run(d.scope.answers ? 'This report contains applicants’ answers: personal data. Keep it private.' : 'Counts and summaries only: no applicant is named in this report.', { color: '57534E', sz: 18 }), undefined, '<w:spacing w:before="240"/>');
  for (const b of blocks) {
    switch (b.t) {
      case 'h1': case 'h2': { if (b.t === 'h1') out += rule(flows(d, b.text) ? '<w:keepNext/><w:spacing w:before="480" w:after="120"/>' : '<w:keepNext/><w:pageBreakBefore/><w:spacing w:after="120"/>');
        n++; out += para(`<w:bookmarkStart w:id="${n}" w:name="${b.id}"/>${run(b.text)}<w:bookmarkEnd w:id="${n}"/>`, b.t === 'h1' ? 'Heading1' : 'Heading2'); break; }
      case 'p': out += para(run(b.text, b.muted ? { color: '57534E', sz: 19 } : {})); break;
      case 'lead': out += b.items.map((x, i) => para(run(x, i ? {} : { b: true, sz: 26 }), undefined, '<w:spacing w:after="100"/>')).join(''); break;
      case 'finds': out += b.items.map((x) => para(run(x.title, { b: true, sz: 22 }), undefined, '<w:keepNext/><w:spacing w:before="120" w:after="20"/>') + para(run(x.text, { sz: 19, color: '57534E' }), undefined, '<w:spacing w:after="100"/>')).join(''); break;
      case 'list': out += b.items.map((x) => para(run(`•  ${x}`), undefined, '<w:ind w:left="360" w:hanging="240"/>')).join(''); break;
      case 'chart': {
        const id = pics.get(b.chart)!; const cx = 6120000, cy = Math.round((cx * b.chart.h) / b.chart.w); n++;
        out += para(picture(id, n, b.chart.alt, [cx, cy]), undefined, '<w:keepNext/><w:spacing w:before="120" w:after="120"/>');
        break;
      }
      case 'kpis': {
        const per = 4, w = Math.floor(PAGE_W / per);
        out += `<w:tbl><w:tblPr><w:tblW w:w="${w * per}" w:type="dxa"/>${box}<w:tblCellMar><w:top w:w="100" w:type="dxa"/><w:left w:w="140" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="140" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${Array(per).fill(`<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
        for (let i = 0; i < b.items.length; i += per) {
          out += `<w:tr><w:trPr><w:cantSplit/></w:trPr>${Array.from({ length: per }, (_, j) => { const k = b.items[i + j]; return cellXml(k ? para(run(k.label, { caps: true, sz: 15, color: '57534E' }), undefined, '<w:spacing w:after="0"/>') + para(run(k.value, { b: true, sz: 34 }), undefined, '<w:spacing w:after="0"/>') + (k.sub ? para(run(k.sub, { sz: 16, color: '57534E' }), undefined, '<w:spacing w:after="0"/>') : '') : para(''), w); }).join('')}</w:tr>`;
        }
        out += '</w:tbl>' + para('', undefined, '<w:spacing w:after="60"/>');
        break;
      }
      case 'table': {
        const ws = (b.widths ?? b.head.map(() => 100 / b.head.length)).map((p) => Math.floor((PAGE_W * p) / 100));
        out += `<w:tbl><w:tblPr><w:tblW w:w="${ws.reduce((s, x) => s + x, 0)}" w:type="dxa"/>${box}<w:tblCellMar><w:top w:w="50" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="50" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${ws.map((x) => `<w:gridCol w:w="${x}"/>`).join('')}</w:tblGrid>`
          + `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${b.head.map((h, i) => cellXml(para(run(h, { b: true, caps: true, sz: 16, color: '44403C' }), undefined, `<w:spacing w:after="0"/>${b.num.includes(i) ? '<w:jc w:val="right"/>' : ''}`), ws[i], { fill: 'F5F5F4', borders: '<w:tcBorders><w:bottom w:val="single" w:sz="4" w:color="D6D3D1"/></w:tcBorders>' })).join('')}</w:tr>`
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
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:color w:val="1C1917"/><w:sz w:val="19"/><w:szCs w:val="19"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="120" w:after="480"/></w:pPr><w:rPr><w:b/><w:sz w:val="56"/><w:szCs w:val="56"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="0" w:after="200"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="320" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="25"/><w:szCs w:val="25"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="34"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${PAGE_W}"/></w:tabs><w:spacing w:before="100" w:after="40"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${PAGE_W}"/></w:tabs><w:spacing w:after="20"/><w:ind w:left="360"/></w:pPr><w:rPr><w:color w:val="44403C"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="right" w:pos="${PAGE_W}"/></w:tabs><w:spacing w:after="0"/></w:pPr><w:rPr><w:color w:val="78716C"/><w:sz w:val="17"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1C1917"/></w:rPr></w:style>
</w:styles>`;
const field = (code: string, shown: string) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${shown}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;

/** The coloured line as a picture, for Word. */
async function rulePng() {
  const c = document.createElement('canvas'); c.width = 1400; c.height = 7; const g = c.getContext('2d')!, fade = g.createLinearGradient(0, 0, 1400, 0);
  for (const [at, colour] of RULE) fade.addColorStop(at, colour); g.fillStyle = fade; g.fillRect(0, 0, 1400, 7);
  return new Uint8Array(await (await new Promise<Blob>((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('The report could not be drawn.'))), 'image/png'))).arrayBuffer());
}

/** Builds the Word file and saves it under `<reference>-report-<date>.docx`. */
export async function downloadDocx(d: Report) {
  const brand = await loadBrand(d), blocks = outline(d, colourOf(brand)); const enc = new TextEncoder();
  const charts = blocks.filter((b): b is Extract<Block, { t: 'chart' }> => b.t === 'chart').map((b) => b.chart);
  const pics = new Map<Svg, string>(); const media: { name: string; data: Uint8Array }[] = [];
  for (const [i, c] of charts.entries()) { const id = `rIdImg${i + 1}`; pics.set(c, id); media.push({ name: `word/media/chart${i + 1}.png`, data: await png(c) }); }
  media.push({ name: 'word/media/rule.png', data: await rulePng() });
  const logos: [string, string, Pic][] = [];
  const put = (id: string, file: string, p: Pic | null | undefined) => { if (p) logos.push([id, `${file}.${p.type}`, p]); };
  put('rIdAfcd', 'afcd', brand.afcd); put('rIdPoster', 'poster', brand.poster); brand.donors.forEach((x, i) => put(`rIdDonor${i}`, `donor${i}`, x.pic));
  for (const [, file, p] of logos) media.push({ name: `word/media/${file}`, data: p.bytes });
  const logoRels = () => logos.map(([id, file]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${file}"/>`).join('');
  const sect = `<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>`;
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W_NS}><w:body>${docxBody(d, blocks, pics, brand)}${sect}</w:body></w:document>`;
  const footer = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${W_NS}>${para(`${run(`AFCD Foundation · ${d.call.reference} · Applications report`)}<w:r><w:tab/></w:r>${run('Page ')}${field('PAGE', '1')}${run(' of ')}${field('NUMPAGES', '1')}`, 'Footer')}</w:ftr>`;
  const stamp = new Date(d.generated.at).toISOString().replace(/\.\d+Z$/, 'Z');
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
    { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xe(`${d.call.reference} applications report`)}</dc:title><dc:creator>${xe(d.generated.by)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created></cp:coreProperties>` },
    { name: 'word/_rels/document.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/><Relationship Id="rIdRule" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/rule.png"/><Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>${logoRels()}${charts.map((_, i) => `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart${i + 1}.png"/>`).join('')}</Relationships>` },
    { name: 'word/document.xml', data: docXml },
    { name: 'word/styles.xml', data: STYLES },
    { name: 'word/settings.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="720"/><w:updateFields w:val="true"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>` },
    { name: 'word/footer1.xml', data: footer },
  ].map((f) => ({ name: f.name, data: enc.encode(f.data) }));
  const blob = zip([...files, ...media]);
  const name = `${d.call.reference}-report-${d.generated.at.slice(0, 10)}.docx`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}
