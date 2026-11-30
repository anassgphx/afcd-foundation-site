// AFCD Apply → a call's Participants tab: everyone whose "Selected" decision was approved, straight from their
// applications (nothing typed again), with the waiting list on request. Choose which answers to show, then export
// (Excel or CSV, through the same audited export as the responses table) or print a sign-in sheet. Sensitive answers
// and files never appear here.
import { useEffect, useMemo, useState } from 'react';
import { api, post, postDownload, ApiError } from '../api.ts';
import { Icon, Link, useCan, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { StatusBadge } from './badges.tsx';
import './participants.css';

type Col = { key: string; label: string; type?: string; page?: string; removed: boolean };
type Person = { id: string; reference: string; name: string; email: string; status: 'selected' | 'waitlisted'; lang: string; values: Record<string, string> };
type Data = { call: { id: string; reference: string; title: string; timeZone: string; places: number | null; location: string }; phoneKey: string | null; columns: Col[]; selected: Person[]; waitlisted: Person[] };
const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
const KEY = (id: string) => `afcd-participants:${id}`;
const MAX_COLS = 6;

export function CallParticipants({ callId }: { callId: string }) {
  const can = useCan(); const toast = useToast();
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState('');
  const [wait, setWait] = useState(false);
  const [keys, setKeys] = useState<string[] | null>(null);
  const [pick, setPick] = useState(false);
  const [sheet, setSheet] = useState({ sign: true, present: false });
  const [busy, setBusy] = useState('');
  useEffect(() => { api<Data>(`/apply/calls/${callId}/participants`).then(setD).catch((e) => setErr(errText(e))); }, [callId]);
  // the chosen columns are remembered in this browser for this call; by default the phone number(s)
  useEffect(() => {
    if (!d || keys) return;
    let saved: string[] | null = null;
    try { saved = JSON.parse(localStorage.getItem(KEY(callId)) || 'null'); } catch { /* none */ }
    const have = new Set(d.columns.map((c) => c.key));
    setKeys(Array.isArray(saved) ? saved.filter((k) => have.has(k)).slice(0, MAX_COLS) : d.phoneKey ? [d.phoneKey] : d.columns.filter((c) => c.type === 'phone' && !c.removed).slice(0, 1).map((c) => c.key));
  }, [d]);
  const choose = (k: string[]) => { setKeys(k); try { localStorage.setItem(KEY(callId), JSON.stringify(k)); } catch { /* private mode */ } };
  const cols = useMemo(() => (keys ?? []).map((k) => d?.columns.find((c) => c.key === k)).filter(Boolean) as Col[], [keys, d]);
  if (err) return <div className="notice n-warn"><div>{err}</div></div>;
  if (!d || !keys) return <Loading />;
  const people = wait ? [...d.selected, ...d.waitlisted] : d.selected;
  const places = d.call.places;

  async function exportAs(format: 'csv' | 'xlsx') {
    setBusy(format);
    try {
      const name = await postDownload(`/apply/calls/${callId}/responses/export`, { format, kind: 'participants', keys: ['$reference', '$name', '$email', ...(wait ? ['$status'] : []), ...cols.map((c) => c.key)],
        statuses: wait ? ['selected', 'waitlisted'] : ['selected'], sort: { key: '$name', dir: 'asc' } });
      toast(`${name} downloaded. It holds personal data: keep it private.`);
    } catch (e) { toast(errText(e), true); } finally { setBusy(''); }
  }
  async function printList() {
    setBusy('print');
    try {
      await post(`/apply/calls/${callId}/participants/printed`, { count: people.length, columns: cols.map((c) => c.label), waitlist: wait });
      printSheet(d!, people, cols, sheet, wait);
    } catch (e) { toast(errText(e), true); } finally { setBusy(''); }
  }

  return <div className="pt">
    <section className="card pt-head">
      <div className="pt-count">
        <span><b>{d.selected.length}</b>{places ? ` of ${places} places` : ''} selected</span>
        {places ? <span className="pt-meter" aria-hidden="true"><i style={{ width: `${Math.min(100, (d.selected.length / places) * 100)}%` }} /></span> : null}
        <small>{d.waitlisted.length ? `${d.waitlisted.length} on the waiting list` : 'No one on the waiting list'}{places && d.selected.length > places ? ` · ${d.selected.length - places} over the number of places` : ''}</small>
      </div>
      <span className="pt-sp" />
      {d.waitlisted.length > 0 && <label className="ap-check pt-wait"><input type="checkbox" checked={wait} onChange={(e) => setWait(e.target.checked)} />Include the waiting list</label>}
      <button type="button" className={`btn btn-sm${pick ? ' on' : ''}`} aria-expanded={pick} onClick={() => setPick(!pick)}><Icon n="settings" />Columns{cols.length ? ` · ${cols.length}` : ''}</button>
      {can('apply.export') && <>
        <button type="button" className="btn btn-sm" disabled={!people.length || !!busy} onClick={() => exportAs('xlsx')}>{busy === 'xlsx' ? 'Exporting…' : 'Excel'}</button>
        <button type="button" className="btn btn-sm" disabled={!people.length || !!busy} onClick={() => exportAs('csv')}>{busy === 'csv' ? 'Exporting…' : 'CSV'}</button>
        <button type="button" className="btn btn-sm btn-primary" disabled={!people.length || !!busy} onClick={printList}>{busy === 'print' ? 'Opening…' : 'Print'}</button>
      </>}
    </section>

    {pick && <section className="card pt-pick" aria-label="Columns to show">
      <p className="muted">Name, reference and email are always shown. Add up to {MAX_COLS} answers from the form; sensitive answers and files are never listed here.</p>
      <ul>{d.columns.map((c) => { const on = keys.includes(c.key); return <li key={c.key}><label className="ap-check">
        <input type="checkbox" checked={on} disabled={!on && keys.length >= MAX_COLS} onChange={() => choose(on ? keys.filter((k) => k !== c.key) : [...keys, c.key])} />
        <span>{c.label}{c.removed && <small className="pt-tag">removed</small>}</span></label></li>; })}</ul>
      {can('apply.export') && <div className="pt-sheet"><b>Printed sheet</b>
        <label className="ap-check"><input type="checkbox" checked={sheet.present} onChange={(e) => setSheet({ ...sheet, present: e.target.checked })} />A “Present” box</label>
        <label className="ap-check"><input type="checkbox" checked={sheet.sign} onChange={(e) => setSheet({ ...sheet, sign: e.target.checked })} />A signature column</label></div>}
    </section>}

    {people.length === 0 ? <section className="card pt-empty"><Icon n="users" /><div><b>No participants yet</b>
      <p>People appear here as soon as a “Selected” decision is approved for them. Nothing needs to be typed again.</p></div>
      <Link className="btn btn-sm" to={`/studio/apply/calls/${callId}/applicants?stage=decision`}>Go to decisions</Link></section>
      : <section className="card pt-list"><div className="pt-scroll"><table className="pt-t">
        <thead><tr><th className="pt-n">#</th><th>Name</th><th>Reference</th><th>Email</th>{wait && <th>List</th>}{cols.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
        <tbody>{people.map((p, i) => <tr key={p.id}><td className="pt-n">{i + 1}</td>
          <td><Link to={`/studio/apply/calls/${callId}/applicants?view=pipeline&app=${p.id}`}><b>{p.name || '—'}</b></Link></td>
          <td className="mono">{p.reference}</td><td>{p.email}</td>
          {wait && <td><StatusBadge category="stage" status={p.status} size="sm" /></td>}
          {cols.map((c) => <td key={c.key}>{p.values[c.key] || <span className="muted">—</span>}</td>)}</tr>)}</tbody></table></div>
        <p className="pt-foot muted">Sorted by name. This list holds personal data: exports and prints are recorded in the activity log.</p></section>}
  </div>;
}

/** A sign-in sheet in a hidden frame on this page (no pop-up to block), built with text nodes only, then the browser's
 *  print dialog. The frame is removed afterwards. */
function printSheet(d: Data, people: Person[], cols: Col[], sheet: { sign: boolean; present: boolean }, wait: boolean) {
  document.getElementById('pt-print')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'pt-print'; frame.title = 'Participant list for printing'; frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const w = frame.contentWindow!, doc = frame.contentDocument!;
  doc.open(); doc.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><title></title></head><body></body></html>'); doc.close();
  doc.title = `Participants · ${d.call.title}`;
  const style = doc.createElement('style');
  style.textContent = `@page { size: A4 ${cols.length + (sheet.sign ? 1 : 0) > 3 ? 'landscape' : 'portrait'}; margin: 14mm; }
    body { font: 11pt/1.35 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #111; margin: 0; }
    h1 { font-size: 16pt; margin: 0 0 2px; } p { margin: 0 0 10px; color: #444; font-size: 9.5pt; }
    table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #999; padding: 6px 7px; text-align: left; vertical-align: top; }
    th { background: #eee; font-size: 9pt; text-transform: uppercase; letter-spacing: .03em; } td { font-size: 10pt; height: 22px; }
    td.n { width: 22px; text-align: right; color: #555; } td.box { width: 50px; } td.sig { width: 150px; } .ref { font-family: ui-monospace, Menlo, monospace; font-size: 9pt; }
    tr { break-inside: avoid; } thead { display: table-header-group; } footer { margin-top: 10px; font-size: 8.5pt; color: #555; }`;
  doc.head.append(style);
  const el = (tag: string, text?: string, cls?: string) => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const when = new Intl.DateTimeFormat('en-GB', { timeZone: d.call.timeZone, dateStyle: 'long', timeStyle: 'short' }).format(new Date());
  doc.body.append(el('h1', `Participants · ${d.call.title}`),
    el('p', `${d.call.reference}${d.call.location ? ` · ${d.call.location}` : ''} · ${people.length} ${people.length === 1 ? 'person' : 'people'}${wait ? ' (with the waiting list)' : ''} · printed ${when}`));
  const table = el('table'); const head = el('tr');
  for (const h of ['#', 'Name', 'Reference', ...(wait ? ['List'] : []), ...cols.map((c) => c.label), ...(sheet.present ? ['Present'] : []), ...(sheet.sign ? ['Signature'] : [])]) head.append(el('th', h));
  const thead = el('thead'); thead.append(head); const tbody = el('tbody');
  people.forEach((p, i) => {
    const tr = el('tr');
    tr.append(el('td', String(i + 1), 'n'), el('td', p.name), el('td', p.reference, 'ref'));
    if (wait) tr.append(el('td', p.status === 'selected' ? 'Selected' : 'Waiting list'));
    for (const c of cols) tr.append(el('td', p.values[c.key] ?? ''));
    if (sheet.present) tr.append(el('td', '☐', 'box'));
    if (sheet.sign) tr.append(el('td', '', 'sig'));
    tbody.append(tr);
  });
  table.append(thead, tbody);
  doc.body.append(table, el('footer', 'Personal data: keep this sheet private and destroy it when it is no longer needed.'));
  w.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500));
  setTimeout(() => { w.focus(); w.print(); }, 100);
}
