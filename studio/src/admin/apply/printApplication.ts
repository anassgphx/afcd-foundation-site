// AFCD Apply → one application as a document to print or save as PDF (the browser's "Save as PDF"). Built in a hidden
// frame on the page (no pop-up to block) with text nodes only: nothing from the application is ever run as HTML.
// Answers follow the form version the applicant used, only the questions they were shown; sensitive answers only on
// request. The file name the browser suggests is the reference and the name (the document's title).
import { FIELD_TYPES, evaluate, optionLabel, t, type Answers, type Field, type FileRef, type FormDef } from '../../server/modules/apply/engine.ts';
import { DECISIONS, ELIGIBILITY_STATES, STAGES } from '../../server/modules/apply/stages.ts';

export type Printable = { reference: string; applicantName: string; applicantEmail: string; status: string; eligibility: string; lang: string; submittedAt: string; answers: Answers;
  scoreBp: number | null; decision: string; call: { title: string; reference: string; timeZone: string }; version: { number: number; definition: FormDef };
  consent: { label: string; at: string }[]; overridden: boolean };

const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };

export function answerText(f: Field, v: unknown, calc?: number | null): string {
  if (f.type === 'calculated') return calc === null || calc === undefined ? '—' : `${Number(calc).toLocaleString('en-GB', { maximumFractionDigits: f.config?.decimals ?? 2 })}${f.config?.unit ? ` ${f.config.unit}` : ''}`;
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return '—';
  if (typeof v === 'boolean') return f.type === 'consent' ? (v ? 'Agreed' : 'Not agreed') : v ? 'Yes' : 'No';
  if (f.type === 'file') return (v as FileRef[]).map((x) => `${x.name} (${Math.max(1, Math.round(x.bytes / 1024))} KB)`).join(', ');
  if (Array.isArray(v)) return (v as string[]).map((x) => optionLabel(f, x)).join(f.type === 'grid' ? '\n' : ', ');
  if (f.type === 'rating') return `${v} / ${f.config?.max ?? 5}`;
  return typeof v === 'string' && f.config?.options ? optionLabel(f, v) : String(v);
}

export function printApplication(a: Printable, opts: { sensitive: boolean }) {
  document.getElementById('adr-print')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'adr-print'; frame.title = 'Application for printing'; frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const w = frame.contentWindow!, doc = frame.contentDocument!;
  doc.open(); doc.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><title></title></head><body></body></html>'); doc.close();
  doc.title = `${a.reference} ${a.applicantName}`.trim();
  const style = doc.createElement('style');
  style.textContent = `@page { size: A4; margin: 16mm 15mm; }
    body { font: 10.5pt/1.45 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #111; margin: 0; }
    header { display: flex; justify-content: space-between; gap: 16px; border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 12px; }
    h1 { font-size: 17pt; margin: 0; } .ref { font-family: ui-monospace, Menlo, monospace; font-size: 10pt; color: #444; } .org { text-align: right; font-size: 9pt; color: #444; }
    .meta { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px 12px; margin: 0 0 14px; padding: 8px 10px; background: #f4f4f3; border-radius: 6px; }
    .meta div { display: grid; } .meta b { font-size: 8pt; text-transform: uppercase; letter-spacing: .04em; color: #555; font-weight: 600; }
    h2 { font-size: 11.5pt; margin: 16px 0 6px; padding-bottom: 3px; border-bottom: 1px solid #ccc; break-after: avoid; }
    dl { margin: 0; } .q { display: grid; grid-template-columns: 38% 1fr; gap: 10px; padding: 5px 0; border-bottom: 1px solid #eee; break-inside: avoid; }
    dt { color: #333; font-weight: 600; } dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; } .tag { font-size: 8pt; color: #a16207; font-weight: 600; margin-left: 4px; }
    footer { margin-top: 18px; font-size: 8.5pt; color: #555; border-top: 1px solid #ccc; padding-top: 6px; }`;
  doc.head.append(style);
  const el = (tag: string, text?: string, cls?: string) => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const fmt = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: a.call.timeZone, dateStyle: 'long', timeStyle: 'short' }).format(new Date(iso));

  const head = el('header');
  const left = el('div'); left.append(el('h1', a.applicantName || a.reference), el('div', `${a.reference} · ${a.applicantEmail}`, 'ref'));
  const right = el('div', undefined, 'org'); right.append(el('div', 'AFCD Foundation'), el('div', a.call.title), el('div', a.call.reference));
  head.append(left, right);
  const meta = el('div', undefined, 'meta');
  const item = (k: string, v: string) => { const d = el('div'); d.append(el('b', k), el('span', v)); meta.append(d); };
  item('Submitted', fmt(a.submittedAt)); item('Stage', (STAGES as Record<string, { label: string }>)[a.status]?.label ?? a.status);
  item('Eligibility', `${(ELIGIBILITY_STATES as Record<string, { label: string }>)[a.eligibility]?.label ?? a.eligibility}${a.overridden ? ' (corrected by staff)' : ''}`);
  item('Decision', (DECISIONS as Record<string, { label: string }>)[a.decision]?.label ?? a.decision);
  item('Score', a.scoreBp === null ? 'No final review yet' : `${(a.scoreBp / 100).toFixed(1)} / 100`); item('Form', `Version ${a.version.number}`); item('Language', LANG[a.lang] ?? a.lang);
  item('Consent', a.consent.length ? `${a.consent.length} given` : 'None recorded');
  doc.body.append(head, meta);

  const def = a.version.definition, ev = evaluate(def, a.answers);
  let left_out = 0;
  for (const p of def.pages) {
    const fields = p.fields.filter((f) => (FIELD_TYPES[f.type]?.input || f.type === 'calculated') && ev.visibleFields.has(f.id));
    if (!fields.length) continue;
    const dl = el('dl');
    for (const f of fields) {
      const row = el('div', undefined, 'q'), dt = el('dt', t(f.label) || f.id);
      if (f.private) { if (!opts.sensitive) { left_out++; continue; } dt.append(el('span', 'sensitive', 'tag')); }
      row.append(dt, el('dd', answerText(f, a.answers[f.id], ev.values[f.id] as number | null)));
      dl.append(row);
    }
    if (dl.childElementCount) doc.body.append(el('h2', t(p.title) || p.id), dl);
  }
  doc.body.append(el('footer', `Printed ${fmt(new Date().toISOString())} from AFCD Studio. ${left_out ? `${left_out} sensitive answer${left_out === 1 ? ' was' : 's were'} left out. ` : ''}Uploaded documents are listed by name; open them in Studio. Personal data: keep this document private and destroy it when it is no longer needed.`));
  w.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500));
  setTimeout(() => { w.focus(); w.print(); }, 100);
}
