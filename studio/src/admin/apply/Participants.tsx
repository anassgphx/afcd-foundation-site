// AFCD Apply → a call's Participants tab: everyone whose "Selected" decision was approved, straight from their
// applications (nothing typed again), with the waiting list on request. Choose which answers to show, then export
// (Excel or CSV, through the same audited export as the responses table) or print a sign-in sheet. Sensitive answers
// and files never appear here.
import { useEffect, useMemo, useState } from 'react';
import { api, post, postDownload, ApiError } from '../api.ts';
import { Icon, Link, Modal, useCan, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { StatusBadge } from './badges.tsx';
import { STAGES, stageCount } from './Applicants.tsx';
import './participants.css';

type Col = { key: string; label: string; type?: string; page?: string; removed: boolean };
type Person = { id: string; reference: string; name: string; email: string; status: 'selected' | 'waitlisted'; lang: string; values: Record<string, string>;
  team?: { name: string; email: string; phone: string; age: string }[]; role?: 'Lead' | 'Member' | 'Individual'; key?: string };
/** One line per person: each applicant, then the team members they named (name, email and phone are theirs). */
const expand = (list: Person[], phoneKeys: string[]): Person[] => list.flatMap((p) => [{ ...p, key: p.id, role: p.team?.length ? 'Lead' as const : 'Individual' as const },
  ...(p.team ?? []).map((m, i) => ({ ...p, key: `${p.id}:${i}`, role: 'Member' as const, name: m.name, email: m.email, values: Object.fromEntries(phoneKeys.map((k) => [k, m.phone])) }))]);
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
  const [mail, setMail] = useState(false);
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
  const phoneKeys = d.columns.filter((c) => c.type === 'phone').map((c) => c.key);
  const people = expand(wait ? [...d.selected, ...d.waitlisted] : d.selected, phoneKeys);
  const teams = people.some((p) => p.role === 'Member');
  const places = d.call.places;
  // a team takes one place per person: the lead and each member
  const nPeople = d.selected.reduce((x, p) => x + 1 + (p.team?.length ?? 0), 0), nTeams = d.selected.filter((p) => p.team?.length).length;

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
      <span className="apo-ico apo-t-ok"><Icon n="checkcircle" /></span>
      <div className="pt-count">
        <span><b>{nPeople}</b>{places ? ` of ${places} places` : ''} {nPeople === 1 ? 'person' : 'people'} selected{nTeams ? ` · ${d.selected.length} applications, ${nTeams} ${nTeams === 1 ? 'team' : 'teams'}` : ''}</span>
        {places ? <span className="pt-meter" aria-hidden="true"><i style={{ width: `${Math.min(100, (nPeople / places) * 100)}%` }} /></span> : null}
        <small>{d.waitlisted.length ? `${d.waitlisted.length} on the waiting list` : 'No one on the waiting list'}{places && nPeople > places ? ` · ${nPeople - places} over the number of places` : ''}</small>
      </div>
      <span className="pt-sp" />
      {d.waitlisted.length > 0 && <label className="ap-check pt-wait"><input type="checkbox" checked={wait} onChange={(e) => setWait(e.target.checked)} />Include the waiting list</label>}
      <button type="button" className={`btn btn-sm${pick ? ' on' : ''}`} aria-expanded={pick} onClick={() => setPick(!pick)}><Icon n="settings" />Columns{cols.length ? ` · ${cols.length}` : ''}</button>
      {can('apply.export') && <>
        <button type="button" className="btn btn-sm" disabled={!people.length || !!busy} onClick={() => exportAs('xlsx')}>{busy === 'xlsx' ? 'Exporting…' : 'Excel'}</button>
        <button type="button" className="btn btn-sm" disabled={!people.length || !!busy} onClick={() => exportAs('csv')}>{busy === 'csv' ? 'Exporting…' : 'CSV'}</button>
        <button type="button" className="btn btn-sm btn-primary" disabled={!people.length || !!busy} onClick={printList}>{busy === 'print' ? 'Opening…' : 'Print'}</button>
      </>}
      {can('mailing.manage') && d.selected.length > 0 && <button type="button" className="btn btn-sm" onClick={() => setMail(true)}><Icon n="mail" />Add to mailing list</button>}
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

    {people.length === 0 ? <ParticipantsEmpty callId={callId} places={places} />
      : <section className="card pt-list"><div className="pt-scroll"><table className="pt-t">
        <thead><tr><th className="pt-n">#</th><th>Name</th>{teams && <th>Role</th>}<th>Reference</th><th>Email</th>{wait && <th>List</th>}{cols.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
        <tbody>{people.map((p, i) => <tr key={p.key}><td className="pt-n">{i + 1}</td>
          <td>{p.role === 'Member' ? <span className="pt-member">{p.name || '—'}</span> : <Link to={`/studio/apply/calls/${callId}/applicants?view=pipeline&app=${p.id}`}><b>{p.name || '—'}</b></Link>}</td>
          {teams && <td><small className={p.role === 'Individual' ? 'muted' : ''}>{p.role}</small></td>}
          <td className="mono">{p.reference}</td><td>{p.email || <span className="apo-pill apo-t-warn">No email</span>}</td>
          {wait && <td><StatusBadge category="stage" status={p.status} size="sm" /></td>}
          {cols.map((c) => <td key={c.key}>{p.values[c.key] || <span className="muted">—</span>}</td>)}</tr>)}</tbody></table></div>
        <p className="pt-foot muted">Sorted by name. This list holds personal data: exports and prints are recorded in the activity log.</p></section>}
    {mail && <MailingDialog callId={callId} reference={d.call.reference} onClose={() => setMail(false)} />}
  </div>;
}

type MailReport = { participants: number; noQuestion: boolean; add: number; tag: number; already: number; declined: number; unsubscribed: number; noEmail: number; dryRun: boolean; tags: string[] };
/** The selected participants join the mailing list as alumni: first what would happen (nothing is changed), then on
 *  confirmation. Only people who ticked the form's newsletter question; nobody who unsubscribed is brought back. */
function MailingDialog({ callId, reference, onClose }: { callId: string; reference: string; onClose: () => void }) {
  const toast = useToast();
  const [r, setR] = useState<MailReport | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { post<MailReport>(`/apply/calls/${callId}/participants/mailing`, { dryRun: true }).then(setR).catch((e) => setErr(errText(e))); }, [callId]);
  const n = r ? r.add + r.tag : 0;
  async function go() {
    setBusy(true);
    try {
      const x = await post<MailReport>(`/apply/calls/${callId}/participants/mailing`, { dryRun: false });
      toast(`${x.add} added to the mailing list${x.tag ? `, ${x.tag} already there tagged` : ''}.`); onClose();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }
  const line = (k: number, text: string) => (k ? <li><b>{k}</b> {text}</li> : null);
  return <Modal size="sm" title="Add participants to the mailing list" onClose={() => !busy && onClose()} footer={<><button type="button" className="btn" disabled={busy} onClick={onClose}>{r && !n ? 'Close' : 'Cancel'}</button>
    {r && n > 0 && <button type="button" className="btn btn-primary" disabled={busy} onClick={go}>{busy ? 'Adding…' : `Add ${n} ${n === 1 ? 'person' : 'people'}`}</button>}</>}>
    <div className="modal-b stack pt-mail">
      {err ? <div className="notice n-warn"><div>{err}</div></div> : !r ? <p className="muted">Checking who agreed…</p> : r.noQuestion ? <>
        <p style={{ margin: 0 }}>Nobody can be added: this call’s form has no question marked as the applicant’s <b>newsletter consent</b>.</p>
        <p className="muted" style={{ margin: 0 }}>In the form builder, add a Consent question such as “I would like to receive AFCD’s newsletter”, and in its settings choose “This question is the applicant’s… Newsletter consent”. It works for applications made after you publish it.</p></> : <>
        <p style={{ margin: 0 }}>Of the {r.participants} selected {r.participants === 1 ? 'participant' : 'participants'} of {reference}:</p>
        <ul className="pt-mail-l">
          {line(r.add, `will join the list, tagged ${r.tags.map((x) => `“${x}”`).join(' and ')}. Their consent is the newsletter question they ticked in their application.`)}
          {line(r.tag, 'are already on the list and will get the tags only.')}
          {line(r.already, 'are already on the list with these tags.')}
          {line(r.declined, 'did not tick the newsletter question, so they are left out.')}
          {line(r.unsubscribed, 'unsubscribed earlier and are left out (only they can subscribe again).')}
          {line(r.noEmail, 'have no valid email address.')}
        </ul>
        {n === 0 && <p className="muted" style={{ margin: 0 }}>Nobody to add.</p>}
        <p className="muted" style={{ margin: 0 }}>No email is sent now. They get the newsletter like everyone on the list, with an unsubscribe link in each one. Recorded in the activity log.</p></>}
    </div></Modal>;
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
  for (const h of ['#', 'Name', ...(people.some((p) => p.role === 'Member') ? ['Role'] : []), 'Reference', ...(wait ? ['List'] : []), ...cols.map((c) => c.label), ...(sheet.present ? ['Present'] : []), ...(sheet.sign ? ['Signature'] : [])]) head.append(el('th', h));
  const thead = el('thead'); thead.append(head); const tbody = el('tbody');
  people.forEach((p, i) => {
    const tr = el('tr');
    tr.append(el('td', String(i + 1), 'n'), el('td', p.name));
    if (people.some((x) => x.role === 'Member')) tr.append(el('td', p.role ?? ''));
    tr.append(el('td', p.reference, 'ref'));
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

/** Before anyone is selected: what this tab will hold, and where the people come from. */
function ParticipantsEmpty({ callId, places }: { callId: string; places: number | null }) {
  const [counts, setCounts] = useState<{ status: Record<string, number>; total: number; drafts: number } | null>(null);
  useEffect(() => { api(`/apply/submissions/counts?call=${callId}`).then(setCounts).catch(() => {}); }, [callId]);
  const short = stageCount(counts, STAGES.find((s) => s.key === 'shortlist')!.statuses) ?? 0;
  const steps: [string, string][] = [
    ['Results are approved', 'One person proposes “Selected” or “Waiting list”, another approves it. Applicants are told only then.'],
    ['People appear here', 'Each selected person is listed with their reference and email; nothing is typed again. Add the waiting list with one tick.'],
    ['Lists for the sessions', 'Choose up to a few answers as columns (a phone number, a city), then print a sign-in sheet or export to Excel.'],
    ['Stay in touch', 'Add participants to a mailing list. Personal data follows the call’s retention rules.'],
  ];
  return <>
    <section className="card pt-empty">
      <span className="apo-ico apo-t-ok"><Icon n="users" /></span>
      <div><b>No participants yet</b>
        <p>People appear here once results are approved for them.{places ? ` This call has ${places} places.` : ''}</p></div>
      <Link className="btn btn-sm" to={`/studio/apply/calls/${callId}/applicants?stage=${short ? 'shortlist' : 'decision'}`}>{short ? `See the shortlist (${short})` : 'Go to decisions'}</Link>
    </section>
    <section className="card pt-how" aria-labelledby="pt-how-h">
      <h2 id="pt-how-h">What happens on this tab</h2>
      <ol>{steps.map(([b, s], i) => <li key={b}><span aria-hidden="true">{i + 1}</span><b>{b}</b><small>{s}</small></li>)}</ol>
    </section>
  </>;
}
