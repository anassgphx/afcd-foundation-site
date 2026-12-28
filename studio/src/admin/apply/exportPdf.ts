// AFCD Apply → the Export screen's PDF (the browser's "Save as PDF"), from the content the server prepared
// (POST /apply/calls/:id/export with format "pdf"). "list": a landscape table, one line per application, with the header
// repeated on every page. "full": a page or more for each application with its answers. Every value is escaped text.
import type { ExportPdf } from '../../server/modules/apply/export-book.ts';
import { BAR, ELIGIBILITY_STATES, STAGES, type StageDef } from '../../server/modules/apply/stages.ts';
import { cssStr, esc, loadBrand, printHtml, type Brand } from './reportKit.ts';

export type PdfData = ExportPdf & { filename: string };
const SANS = 'Inter, -apple-system, "Segoe UI", Roboto, Arial, "Noto Naskh Arabic", sans-serif';
const TINT: Record<string, [string, string]> = { neutral: ['#F1F1EF', '#3F3F46'], teal: ['#E6F6F4', '#0F766E'], blue: ['#EAF2FF', '#1D4ED8'], violet: ['#F1EDFF', '#5B21B6'], amber: ['#FEF6E4', '#92400E'], green: ['#EAF7EE', '#166534'], red: ['#FDEEEE', '#B42318'], dark: ['#E7E7E9', '#27272A'] };
const pill = (set: Record<string, StageDef>, k: string) => { const d = set[k]; const [bg, fg] = TINT[d?.tone ?? 'neutral']; return `<span class="pill" style="background:${bg};color:${fg}">${esc(d?.label ?? k)}</span>`; };
const num = (n: number) => n.toLocaleString('en-GB');
const apps = (n: number) => `${num(n)} application${n === 1 ? '' : 's'}`;

const css = (d: PdfData) => { const full = d.layout === 'full', c = d.columns.length, size = c <= 7 ? 8.5 : c <= 10 ? 7.5 : c <= 14 ? 6.5 : 5.5;
  return `@page { size: A4 ${full ? 'portrait' : 'landscape'}; margin: 15mm 12mm 14mm; @bottom-right { content: counter(page) " / " counter(pages); font: 7.5pt ${SANS}; color: #71717a; }
    @bottom-left { content: "AFCD Foundation · personal data, keep private"; font: 7.5pt ${SANS}; color: #71717a; } @top-left { content: "${cssStr(d.call.title.slice(0, 80))}"; font: 600 7.5pt ${SANS}; color: #18181b; } @top-right { content: "${cssStr(d.call.reference)}"; font: 7.5pt ${SANS}; color: #71717a; } }
  @page :first { margin-top: 11mm; @top-left { content: none; } @top-right { content: none; } }
  * { box-sizing: border-box; } body { margin: 0; font: 9.5pt/1.45 ${SANS}; color: #18181b; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .logos { display: flex; align-items: center; justify-content: space-between; min-height: 13mm; margin-bottom: 5mm; } .logos img { display: block; max-height: 13mm; max-width: 60mm; } .logos b { font-size: 11pt; }
  .top h1 { margin: 0; font-size: ${full ? 24 : 22}pt; line-height: 1.12; letter-spacing: -.02em; text-wrap: balance; overflow-wrap: anywhere; } .top p { margin: 1.5mm 0 0; color: #52525b; font-size: 9pt; }
  .sum { display: flex; align-items: flex-end; gap: 8mm; margin: 5mm 0 6mm; padding: 4mm 0; border: solid #18181b; border-width: 1px 0; break-inside: avoid; } .sum .n b { display: block; font-size: 22pt; line-height: 1; letter-spacing: -.02em; } .sum .n span { font-size: 8pt; color: #52525b; white-space: nowrap; }
  .stg { flex: 1; } .bar { display: flex; gap: 2px; height: 4mm; } .bar i { min-width: 2px; border-radius: 1px; } .key { display: flex; flex-wrap: wrap; gap: 1mm 5mm; margin-top: 2mm; font-size: 8pt; color: #52525b; } .key i { display: inline-block; width: 2.4mm; height: 2.4mm; margin-right: 1.3mm; border-radius: 50%; } .key b { color: #18181b; }
  .pill { display: inline-block; padding: .3mm 2mm; border-radius: 99px; font-size: .92em; font-weight: 600; white-space: nowrap; }
  h2.g { margin: 7mm 0 2mm; font-size: 13pt; break-after: avoid; } h2.g small { margin-left: 2mm; font-size: 8.5pt; font-weight: 400; color: #71717a; }
  table { width: 100%; border-collapse: collapse; font-size: ${size}pt; line-height: 1.35; } thead { display: table-header-group; } th { padding: 1.8mm 2mm; background: #18181b; color: #fff; text-align: start; font-weight: 600; vertical-align: bottom; } td { padding: 1.6mm 2mm; border-bottom: 1px solid #e4e4e7; vertical-align: top; overflow-wrap: anywhere; } tr { break-inside: avoid; }
  tbody tr:nth-child(even) td { background: #fafaf9; } td.ref { white-space: nowrap; color: #52525b; font-variant-numeric: tabular-nums; } td.nm { font-weight: 600; } td.r, th.r { text-align: end; font-variant-numeric: tabular-nums; }
  .app { break-before: page; } .app header { display: flex; justify-content: space-between; gap: 6mm; padding-bottom: 3mm; border-bottom: 2px solid #18181b; } .app h2 { margin: 0; font-size: 18pt; line-height: 1.15; letter-spacing: -.015em; } .app .ref { color: #71717a; font-size: 9pt; } .app .tags { display: flex; flex-wrap: wrap; align-content: flex-start; justify-content: flex-end; gap: 1.5mm; font-size: 8.5pt; }
  .facts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2.5mm 6mm; margin: 4mm 0 2mm; } .facts span { display: block; font-size: 7.5pt; color: #71717a; } .facts b { font-weight: 500; overflow-wrap: anywhere; }
  .app h3 { margin: 6mm 0 1mm; font-size: 11pt; break-after: avoid; } .q { display: grid; grid-template-columns: 34% 1fr; gap: 5mm; padding: 1.8mm 0; border-top: 1px solid #e4e4e7; } .q:not(.long) { break-inside: avoid; } .q.long { grid-template-columns: 1fr; gap: 1mm; } .q dt { color: #52525b; font-size: 8.5pt; } .q dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; } dl { margin: 0; }
  .end { margin-top: 6mm; font-size: 8pt; color: #71717a; }`; };

export function exportHtml(d: PdfData, brand: Brand = { afcd: null, program: null, poster: null, donors: [] }) {
  const logo = (p: Brand['afcd'], name: string) => (p ? `<img src="${p.url}" alt="${esc(name)}">` : `<b>${esc(name)}</b>`);
  const stages = Object.entries(STAGES as Record<string, StageDef>).filter(([k]) => d.byStatus[k]);
  const top = `<div class="top"><div class="logos">${logo(brand.afcd, 'AFCD Foundation')}${brand.program || d.call.program ? logo(brand.program, d.call.program ?? '') : ''}</div>
<h1 dir="auto">${esc(d.call.title)}</h1><p dir="auto">${esc(d.said ? `Applications where ${d.said}` : 'All applications')}</p><p>${esc(`${d.call.reference} · created ${d.when} by ${d.by} · times in ${d.call.timeZone}`)}</p></div>
<div class="sum"><div class="n"><b>${num(d.total)}</b><span>${d.total === 1 ? 'application' : 'applications'}</span></div>${d.people > d.total ? `<div class="n"><b>${num(d.people)}</b><span>people with teams</span></div>` : ''}
<div class="stg"><div class="bar">${stages.map(([k, s]) => `<i style="flex:${d.byStatus[k]};background:${BAR[s.tone]}"></i>`).join('')}</div><div class="key">${stages.map(([k, s]) => `<span><i style="background:${BAR[s.tone]}"></i>${esc(s.label)} <b>${num(d.byStatus[k])}</b></span>`).join('')}</div></div></div>`;
  const end = `<p class="end">${d.sensitiveLeftOut ? 'Answers marked sensitive are not included. ' : ''}Personal data: keep this document private and destroy it when it is no longer needed.</p>`;
  const cell = (r: PdfData['rows'][number], i: number) => { const c = d.columns[i], v = r.cells[i];
    if (c.key === '$status') return `<td>${pill(STAGES, r.status)}</td>`; if (c.key === '$eligibility') return `<td>${pill(ELIGIBILITY_STATES, r.eligibility)}</td>`;
    return `<td dir="auto"${c.key === '$reference' ? ' class="ref"' : c.key === '$name' ? ' class="nm"' : c.key === '$score' ? ' class="r"' : ''}>${esc(v)}</td>`; };
  const list = (rows: PdfData['rows']) => `<table><thead><tr>${d.columns.map((c) => `<th dir="auto"${c.key === '$score' ? ' class="r"' : ''}>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${d.columns.map((_, i) => cell(r, i)).join('')}</tr>`).join('')}</tbody></table>`;
  const app = (r: PdfData['rows'][number]) => {
    const facts = d.columns.map((c, i) => ({ c, v: r.cells[i] })).filter(({ c, v }) => c.key.startsWith('$') && !['$reference', '$name', '$status', '$eligibility'].includes(c.key) && v);
    const pages = new Map<string, string[]>();
    d.columns.forEach((c, i) => { if (c.key.startsWith('$') || !r.cells[i]) return; pages.set(c.page, [...(pages.get(c.page) ?? []), `<div class="q${c.long || r.cells[i].length > 160 ? ' long' : ''}"><dt dir="auto">${esc(c.label)}</dt><dd dir="auto">${esc(r.cells[i])}</dd></div>`]); });
    return `<section class="app"><header><div><h2 dir="auto">${esc(r.name || r.reference)}</h2><div class="ref">${esc(r.reference)}</div></div><div class="tags">${pill(STAGES, r.status)}${pill(ELIGIBILITY_STATES, r.eligibility)}</div></header>
${facts.length ? `<div class="facts">${facts.map(({ c, v }) => `<div><span>${esc(c.label)}</span><b dir="auto">${esc(v)}</b></div>`).join('')}</div>` : ''}
${[...pages].map(([p, qs]) => `<h3 dir="auto">${esc(p)}</h3><dl>${qs.join('')}</dl>`).join('')}${r.members.length ? `<h3>Team members</h3><dl>${r.members.map((m, i) => `<div class="q"><dt>Member ${i + 2}</dt><dd dir="auto">${esc(m)}</dd></div>`).join('')}</dl>` : ''}</section>`;
  };
  const groups = d.groups.length ? d.groups : [{ label: '', rows: d.rows.map((_, i) => i) }];
  // full applications: an index first (who is in the document), then one application after the other
  const index = (rows: PdfData['rows']) => `<table><thead><tr><th>Reference</th><th>Applicant</th><th>Stage</th><th>Eligibility</th><th>Submitted</th></tr></thead><tbody>${rows.map((r) => `<tr><td class="ref">${esc(r.reference)}</td><td class="nm" dir="auto">${esc(r.name)}</td><td>${pill(STAGES, r.status)}</td><td>${pill(ELIGIBILITY_STATES, r.eligibility)}</td><td>${esc(r.submitted)}</td></tr>`).join('')}</tbody></table>`;
  const part = (g: { label: string; rows: number[] }) => { const rows = g.rows.map((i) => d.rows[i]); return `${g.label ? `<h2 class="g" dir="auto">${esc(g.label)}<small>${apps(rows.length)}</small></h2>` : ''}${d.layout === 'full' ? index(rows) : list(rows)}`; };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(d.filename)}</title><style>${css(d)}</style></head><body>${top}${groups.map(part).join('')}${end}${d.layout === 'full' ? groups.flatMap((g) => g.rows.map((i) => app(d.rows[i]))).join('') : ''}</body></html>`;
}

/** Opens the print dialog on the export (choose "Save as PDF"). */
export async function printExport(d: PdfData) { await printHtml(exportHtml(d, await loadBrand(d))); }
