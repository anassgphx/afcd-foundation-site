// AFCD Apply → reports to print or save as PDF (the browser's "Save as PDF"): a call's report from its Analytics, and
// the programs report from Analytics across programs. Counts and summaries only; built in a hidden frame with text
// nodes, like the single-application document.
type El = (tag: string, text?: string, cls?: string) => HTMLElement;

/** Opens the print dialog on a document built by `build`. `title` is what the browser suggests as the file name. */
export function printDocument(title: string, build: (el: El, body: HTMLElement) => void) {
  document.getElementById('report-print')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'report-print'; frame.title = 'Report for printing'; frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const w = frame.contentWindow!, doc = frame.contentDocument!;
  doc.open(); doc.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><title></title></head><body></body></html>'); doc.close();
  doc.title = title;
  const style = doc.createElement('style');
  style.textContent = `@page { size: A4; margin: 15mm; }
    body { font: 10pt/1.45 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #111; margin: 0; }
    header { display: flex; justify-content: space-between; gap: 16px; border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 12px; }
    h1 { font-size: 18pt; margin: 0; } .sub { color: #444; font-size: 9.5pt; } .org { text-align: right; font-size: 9pt; color: #444; }
    h2 { font-size: 12pt; margin: 18px 0 6px; padding-bottom: 3px; border-bottom: 1px solid #ccc; break-after: avoid; }
    h3 { font-size: 10.5pt; margin: 12px 0 4px; break-after: avoid; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 8px 0; } .kpi { border: 1px solid #ddd; border-radius: 6px; padding: 7px 9px; }
    .kpi b { display: block; font-size: 16pt; } .kpi span { font-size: 8pt; text-transform: uppercase; letter-spacing: .04em; color: #555; }
    table { width: 100%; border-collapse: collapse; margin: 4px 0 8px; } th, td { padding: 4px 6px; border-bottom: 1px solid #e4e4e4; text-align: left; vertical-align: top; }
    th { font-size: 8.5pt; color: #555; text-transform: uppercase; letter-spacing: .03em; } td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .bar { display: inline-block; height: 7px; background: #555; border-radius: 3px; vertical-align: middle; } .q { break-inside: avoid; }
    .note { color: #555; font-size: 9pt; } footer { margin-top: 18px; font-size: 8.5pt; color: #555; border-top: 1px solid #ccc; padding-top: 6px; }`;
  doc.head.append(style);
  const el: El = (tag, text, cls) => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  build(el, doc.body);
  doc.body.append(el('footer', `Printed ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'short' }).format(new Date())} from AFCD Studio. Counts and summaries only: no applicant is named in this report.`));
  w.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500));
  setTimeout(() => { w.focus(); w.print(); }, 100);
}

const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '—');
const fmt1 = (x: number | null | undefined) => (x === null || x === undefined ? '—' : Number.isInteger(x) ? String(x) : x.toFixed(1));

export function header(el: El, body: HTMLElement, title: string, sub: string, right: string[]) {
  const h = el('header'); const l = el('div'); l.append(el('h1', title), el('div', sub, 'sub'));
  const r = el('div', undefined, 'org'); for (const x of ['AFCD Foundation', ...right]) r.append(el('div', x)); h.append(l, r); body.append(h);
}
export function kpis(el: El, body: HTMLElement, items: [string, string][]) {
  const k = el('div', undefined, 'kpis'); for (const [label, v] of items) { const d = el('div', undefined, 'kpi'); d.append(el('b', v), el('span', label)); k.append(d); } body.append(k);
}
/** A table of counts with a percentage and a small bar per row. */
export function countTable(el: El, body: HTMLElement, rows: { label: string; n: number }[], of: number, head = 'Answer') {
  const t = el('table'); const hr = el('tr'); hr.append(el('th', head), el('th', '', ''), el('th', 'Count', 'n'), el('th', 'Share', 'n'));
  const th = el('thead'); th.append(hr); const tb = el('tbody'); const max = Math.max(1, ...rows.map((r) => r.n));
  for (const r of rows) { const tr = el('tr'); const bar = el('span', undefined, 'bar'); bar.style.width = `${Math.round((r.n / max) * 120)}px`; const bc = el('td'); bc.append(bar); tr.append(el('td', r.label), bc, el('td', String(r.n), 'n'), el('td', pct(r.n, of), 'n')); tb.append(tr); }
  t.append(th, tb); body.append(t);
}

// ---------------------------------------------------------------- a call
type Q = { key: string; label: string; page?: string; removed?: boolean; answered: number; missing: number; chart: string; multi?: boolean;
  buckets?: { value: string; label: string; n: number }[]; other?: number; min?: number | null; max?: number | null; mean?: number | null; median?: number | null;
  months?: { month: string; n: number }[]; top?: { value: string; n: number }[]; distinct?: number };
export type CallReportData = { total: number; everyone: number; drafts: number; byStatus: Record<string, number>; byEligibility: Record<string, number>; byLang: Record<string, number>;
  perDay: { day: string; n: number }[]; decided: number; acceptance: number | null; score: { mean: number | null; n: number }; questions: Q[] };

export function callReport(call: { title: string; reference: string; status: string; opens: string; closes: string; places: number | null }, d: CallReportData,
  filters: string[], names: { stage: Record<string, string>; elig: Record<string, string>; lang: Record<string, string> }) {
  printDocument(`${call.reference} report`, (el, body) => {
    header(el, body, call.title, `${call.reference} · ${call.status} · opens ${call.opens} · deadline ${call.closes}`, ['Applications report']);
    if (filters.length) body.append(el('p', `Filtered: ${filters.join(' · ')} (${d.total} of ${d.everyone} applications).`, 'note'));
    kpis(el, body, [['Applications', String(d.total)], ['Started, not submitted', String(d.drafts)], ['Selected', `${d.byStatus.selected ?? 0}${call.places ? ` of ${call.places}` : ''}`],
      ['Acceptance', d.acceptance === null ? '—' : `${Math.round(d.acceptance * 100)}%`], ['Eligible', pct(d.byEligibility.eligible ?? 0, d.total)], ['Mean score', d.score.mean === null ? '—' : d.score.mean.toFixed(1)],
      ['Days with applications', String(d.perDay.length)], ['Busiest day', d.perDay.length ? (() => { const b = d.perDay.reduce((a, x) => (x.n > a.n ? x : a)); return `${b.day} (${b.n})`; })() : '—']]);
    body.append(el('h2', 'Where applications are'));
    countTable(el, body, Object.entries(names.stage).map(([k, l]) => ({ label: l, n: d.byStatus[k] ?? 0 })).filter((r) => r.n), d.total, 'Stage');
    body.append(el('h2', 'Eligibility and language'));
    countTable(el, body, Object.entries(names.elig).map(([k, l]) => ({ label: l, n: d.byEligibility[k] ?? 0 })), d.total, 'Eligibility');
    countTable(el, body, Object.entries(d.byLang).map(([k, n]) => ({ label: names.lang[k] ?? k, n })), d.total, 'Form language');
    body.append(el('h2', 'Answers, question by question'));
    for (const q of d.questions) {
      const box = el('div', undefined, 'q');
      box.append(el('h3', `${q.label}${q.removed ? ' (removed from the form)' : ''}`), el('div', `${q.answered} answered${q.missing ? ` · ${q.missing} without an answer` : ''}${q.multi ? ' · several answers possible, so shares can add up to more than 100%' : ''}`, 'note'));
      body.append(box);
      if (q.chart === 'bars' && q.buckets) countTable(el, box, [...q.buckets, ...(q.other ? [{ value: '_other', label: 'Other answers', n: q.other }] : [])], q.answered);
      else if (q.chart === 'histogram') { const t = el('table'); const tr = el('tr'); for (const [k, v] of [['Lowest', q.min], ['Mean', q.mean], ['Median', q.median], ['Highest', q.max]] as const) { const td = el('td'); td.append(el('b', fmt1(v)), el('div', k, 'note')); tr.append(td); } t.append(tr); box.append(t); }
      else if (q.chart === 'months' && q.months) countTable(el, box, q.months.map((m) => ({ label: m.month, n: m.n })), q.answered, 'Month');
      else if (q.chart === 'top' && q.top) { countTable(el, box, q.top.map((x) => ({ label: x.value, n: x.n })), q.answered, `Most frequent (${q.distinct} different)`); }
    }
  });
}

// ---------------------------------------------------------------- programs
export type ProgramsReportData = { totals: { calls: number; applications: number; eligible: number; selected: number; decided: number; acceptance: number | null; meanScore: number | null; uniqueApplicants: number; repeatApplicants: number };
  programs: { name: string; places: number; calls: { title: string; reference: string; status: string; applications: number; selected: number }[]; applications: number; eligible: number; selected: number; acceptance: number | null; meanScore: number | null }[];
  months: { month: string; byProgram: Record<string, number> }[]; byLang: Record<string, number>; towns: { town: string; n: number }[] };

export function programsReport(d: ProgramsReportData, period: string, lang: Record<string, string>) {
  printDocument('Applications across programs', (el, body) => {
    header(el, body, 'Applications across programs', period, ['Programs report']);
    const t = d.totals;
    kpis(el, body, [['Applications', String(t.applications)], ['Calls', String(t.calls)], ['People', String(t.uniqueApplicants)], ['Applied more than once', String(t.repeatApplicants)],
      ['Selected', String(t.selected)], ['Acceptance', t.acceptance === null ? '—' : `${Math.round(t.acceptance * 100)}%`], ['Eligible', pct(t.eligible, t.applications)], ['Mean score', t.meanScore === null ? '—' : t.meanScore.toFixed(1)]]);
    body.append(el('h2', 'By program'));
    const tbl = el('table'); const hr = el('tr'); for (const [h, n] of [['Program', 0], ['Calls', 1], ['Applications', 1], ['Per place', 1], ['Eligible', 1], ['Selected', 1], ['Acceptance', 1], ['Mean score', 1]] as const) hr.append(el('th', h, n ? 'n' : ''));
    const th = el('thead'); th.append(hr); const tb = el('tbody');
    for (const p of d.programs) {
      const tr = el('tr'); tr.append(el('td', p.name), el('td', String(p.calls.length), 'n'), el('td', String(p.applications), 'n'), el('td', p.places ? (p.applications / p.places).toFixed(1) : '—', 'n'),
        el('td', pct(p.eligible, p.applications), 'n'), el('td', String(p.selected), 'n'), el('td', p.acceptance === null ? '—' : `${Math.round(p.acceptance * 100)}%`, 'n'), el('td', p.meanScore === null ? '—' : p.meanScore.toFixed(1), 'n'));
      tb.append(tr);
      for (const c of p.calls) { const r = el('tr'); const td = el('td', `   ${c.title} (${c.reference}, ${c.status})`, 'note'); r.append(td, el('td'), el('td', String(c.applications), 'n note'), el('td'), el('td'), el('td', String(c.selected), 'n note'), el('td'), el('td')); tb.append(r); }
    }
    tbl.append(th, tb); body.append(tbl);
    body.append(el('h2', 'Applications per month'));
    countTable(el, body, d.months.map((m) => ({ label: m.month, n: Object.values(m.byProgram).reduce((a, b) => a + b, 0) })), t.applications, 'Month');
    if (d.towns.length) { body.append(el('h2', 'Towns')); countTable(el, body, d.towns.map((x) => ({ label: x.town, n: x.n })), t.applications, 'Town'); }
    body.append(el('h2', 'Form language')); countTable(el, body, Object.entries(d.byLang).map(([k, n]) => ({ label: lang[k] ?? k, n })), t.applications, 'Language');
  });
}
