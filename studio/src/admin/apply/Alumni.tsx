// AFCD Apply → Alumni: everyone whose "Selected" decision was approved, across calls and programs, one row per person
// (matched by email address). Each cohort links to that application. Filters stay in the address bar. Export and print
// hold names and emails, so they need exporting rights and are written to the activity log.
import { useEffect, useMemo, useState } from 'react';
import { api, post, ApiError } from '../api.ts';
import { Icon, Link, useCan, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { useUrlState } from '../DataTable.tsx';
import './analytics.css';
import './program-analytics.css';
import './alumni.css';
import { Stats } from './kit.tsx';

type Cohort = { submissionId: string; reference: string; callId: string; callReference: string; callTitle: string; programKey: string; program: string; year: number };
type Person = { email: string; name: string; lang: string; town: string; cohorts: Cohort[]; applications: number; latest: string };
type Data = { people: Person[]; total: number; repeat: number; programs: { key: string; name: string }[]; years: number[]; towns: string[]; calls: number; since: number | null };
/** Initials for the round badge: first letters of the first two words. */
const initials = (name: string, email: string) => (name.trim() ? name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') : email[0] ?? '?').toUpperCase();
/** An email shortened until the person is opened: the first letter of each part before the @. */
const shortMail = (e: string) => { const [u, d] = e.split('@'); return d ? `${u.split(/([._-])/).map((p) => (/^[._-]$/.test(p) ? p : p[0] ?? '')).join('')}…@${d}` : e; };
const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const PAGE = 100;

export function AlumniPage() {
  const can = useCan(); const toast = useToast();
  const [st, set] = useUrlState({ program: '', year: '', town: '', q: '' });
  const [q, setQ] = useState(st.q);
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState(''); const [shown, setShown] = useState(PAGE); const [busy, setBusy] = useState(false);
  // the search waits for a pause in typing
  useEffect(() => { const t = setTimeout(() => set('q', q), 250); return () => clearTimeout(t); }, [q]);
  const qs = useMemo(() => new URLSearchParams(Object.entries({ program: st.program, year: st.year, town: st.town, q: st.q }).filter(([, v]) => v)).toString(), [st.program, st.year, st.town, st.q]);
  useEffect(() => { setErr(''); setShown(PAGE); api<Data>(`/apply/alumni${qs ? `?${qs}` : ''}`).then(setD).catch((e) => setErr(e instanceof ApiError ? e.message : (e as Error).message)); }, [qs]);
  if (err) return <div className="notice n-warn"><div>{err}</div></div>;
  if (!d) return <Loading />;
  const filtered = !!(st.program || st.year || st.town || st.q);
  const programName = d.programs.find((p) => p.key === st.program)?.name;
  const cohorts = d.people.reduce((n, p) => n + p.cohorts.length, 0);

  async function printList() {
    setBusy(true);
    try { await post('/apply/alumni/printed', { count: d!.people.length }); printAlumni(d!.people, [programName, st.year, st.town, st.q ? `“${st.q}”` : ''].filter(Boolean).join(' · ')); }
    catch (e) { toast(e instanceof ApiError ? e.message : (e as Error).message, true); } finally { setBusy(false); }
  }

  return <>
    <div className="page-h"><div><small className="apo2-eyebrow">Applications</small><h1>Alumni</h1><p>Everyone selected in a call, across programs and cohorts. One row per person, matched by email.</p></div>
      {can('apply.export') && d.people.length > 0 && <div className="al-acts">
        <button type="button" className="btn" disabled={busy} onClick={printList}>{busy ? 'Opening…' : 'Print list'}</button>
        <a className="btn btn-primary" href={`/studio/api/apply/alumni/export.csv${qs ? `?${qs}` : ''}`} download><Icon n="upload" style={{ transform: 'rotate(180deg)' }} />Export CSV</a></div>}</div>

    <div className="al-kpis"><Stats label="Alumni" items={[
      { label: 'Alumni', n: d.total, sub: filtered ? 'matching these filters' : d.since ? `Since ${d.since}, in ${d.calls} call${d.calls === 1 ? '' : 's'}` : 'people selected at least once', tone: 'info', icon: 'users' },
      { label: 'Places taken', n: cohorts, sub: cohorts > d.total ? 'Some people joined more than one program' : 'one place per person', tone: 'violet', icon: 'checkcircle' },
      { label: 'Selected more than once', n: d.repeat, sub: d.total ? `${Math.round((d.repeat / d.total) * 100)}% of alumni` : '—', tone: 'warn', icon: 'history' },
      { label: 'Programs', n: new Set(d.people.flatMap((p) => p.cohorts.map((c) => c.programKey))).size, sub: d.towns.length ? `People from ${d.towns.length} town${d.towns.length === 1 ? '' : 's'}` : 'with someone selected', tone: 'ok', icon: 'pillars' },
    ]} />
    </div>

    <section className="card al-list">
      <div className="al-bar">
        <label className="search al-q"><Icon n="search" /><span className="sr-only">Search alumni by name or email</span><input className="input" placeholder="Search alumni" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <select className="select" aria-label="Program" value={st.program} onChange={(e) => set('program', e.target.value)}><option value="">Program: all</option>{d.programs.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</select>
        <select className="select" aria-label="Cohort year" value={st.year} onChange={(e) => set('year', e.target.value)}><option value="">Cohort year: all</option>{d.years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
        {(d.towns.length > 0 || st.town) && <select className="select" aria-label="Town" value={st.town} onChange={(e) => set('town', e.target.value)}><option value="">Town: all</option>{[...new Set([...d.towns, st.town].filter(Boolean))].map((x) => <option key={x} value={x}>{x}</option>)}</select>}
        {filtered && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setQ(''); set('program', ''); set('year', ''); set('town', ''); set('q', ''); }}>Clear</button>}
      </div>
      {!d.people.length ? <div className="al-empty"><Icon n="users" /><div><b>{filtered ? 'Nobody matches these filters' : 'No alumni yet'}</b>
        <p className="muted">{filtered ? 'Try another program, year, town or name.' : 'People appear here as soon as a “Selected” decision is approved for them in any call.'}</p></div></div>
        : <><div className="sb-scroll"><table className="pa-t al-t">
          <thead><tr><th>Name</th><th>Cohorts</th><th>Town</th><th className="r">Applications</th><th>Language</th></tr></thead>
          <tbody>{d.people.slice(0, shown).map((p) => { const last = p.cohorts[p.cohorts.length - 1];
            return <tr key={p.email}>
            <td><div className="al-who"><span className="al-av" aria-hidden="true">{initials(p.name, p.email)}</span><span>
              <Link to={`/studio/apply/calls/${last.callId}/applicants?view=pipeline&app=${last.submissionId}`}><b>{p.name || '—'}</b></Link><small className="al-mail">{shortMail(p.email)}</small></span></div></td>
            <td><ul className="al-tags">{p.cohorts.map((c) => <li key={c.submissionId}><Link to={`/studio/apply/calls/${c.callId}/applicants?view=pipeline&app=${c.submissionId}`} title={`${c.program} · ${c.callTitle} · ${c.reference}`}>
              {c.callTitle} · {c.year}</Link></li>)}</ul></td>
            <td>{p.town || <span className="muted">—</span>}</td>
            <td className="r" title={`Selected ${p.cohorts.length} time${p.cohorts.length === 1 ? '' : 's'}`}>{p.applications}</td><td>{LANG[p.lang] ?? p.lang}</td></tr>; })}</tbody></table></div>
          <div className="al-privacy"><Icon n="lock" /><span><b>Personal data.</b> Exports and prints are written to the activity log. Emails are shortened until you open a person.</span></div>
          <div className="sb-foot"><span>{Math.min(shown, d.people.length)} of {d.people.length} shown</span>{shown < d.people.length && <button type="button" className="btn btn-sm" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, d.people.length - shown)} more</button>}</div>
        </>}
    </section>
  </>;
}

/** The alumni list printed from a hidden frame on this page (no pop-up), with text nodes only. */
function printAlumni(people: Person[], filters: string) {
  document.getElementById('al-print')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'al-print'; frame.title = 'Alumni list for printing'; frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const w = frame.contentWindow!, doc = frame.contentDocument!;
  doc.open(); doc.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><title></title></head><body></body></html>'); doc.close();
  doc.title = 'AFCD alumni';
  const style = doc.createElement('style');
  style.textContent = `@page { size: A4 landscape; margin: 14mm; }
    body { font: 10.5pt/1.35 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #111; margin: 0; }
    h1 { font-size: 16pt; margin: 0 0 2px; } p { margin: 0 0 10px; color: #444; font-size: 9.5pt; }
    table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #999; padding: 5px 7px; text-align: left; vertical-align: top; }
    th { background: #eee; font-size: 9pt; text-transform: uppercase; letter-spacing: .03em; } td.n { text-align: right; width: 22px; color: #555; } td.r { text-align: right; }
    tr { break-inside: avoid; } thead { display: table-header-group; } footer { margin-top: 10px; font-size: 8.5pt; color: #555; }`;
  doc.head.append(style);
  const el = (tag: string, text?: string, cls?: string) => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const when = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Casablanca', dateStyle: 'long', timeStyle: 'short' }).format(new Date());
  doc.body.append(el('h1', 'AFCD Foundation · Alumni'), el('p', `${filters ? `${filters} · ` : ''}${people.length} ${people.length === 1 ? 'person' : 'people'} · printed ${when}`));
  const table = el('table'), head = el('tr');
  for (const h of ['#', 'Name', 'Email', 'Cohorts', 'Selected']) head.append(el('th', h));
  const thead = el('thead'); thead.append(head); const tbody = el('tbody');
  people.forEach((p, i) => {
    const tr = el('tr');
    tr.append(el('td', String(i + 1), 'n'), el('td', p.name), el('td', p.email), el('td', p.cohorts.map((c) => `${c.program}: ${c.callTitle} (${c.year})`).join('; ')), el('td', String(p.cohorts.length), 'r'));
    tbody.append(tr);
  });
  table.append(thead, tbody);
  doc.body.append(table, el('footer', 'Personal data: keep this list private and destroy it when it is no longer needed.'));
  w.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500));
  setTimeout(() => { w.focus(); w.print(); }, 100);
}
