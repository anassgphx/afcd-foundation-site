// AFCD Apply → Analytics across programs: every call's applications side by side, grouped by program (the call's
// project), for a period. Counts only: people are counted by email address on the server, never listed here.
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api.ts';
import { Link } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { CallBadge } from './shared.tsx';
import { programsReport } from './reports.ts';
import './analytics.css';
import './program-analytics.css';

type Call = { id: string; reference: string; title: string; status: string; places: number | null; applications: number; selected: number };
type Prog = { key: string; name: string; places: number; calls: Call[]; applications: number; eligible: number; selected: number; decided: number; acceptance: number | null; meanScore: number | null };
type Data = { period: { from: string | null; to: string | null }; timeZone: string;
  totals: { calls: number; applications: number; eligible: number; selected: number; decided: number; acceptance: number | null; meanScore: number | null; uniqueApplicants: number; repeatApplicants: number };
  programs: Prog[]; months: { month: string; byProgram: Record<string, number> }[]; byLang: Record<string, number>; towns: { town: string; n: number }[] };

// distinct, readable on white and in print; a program keeps its colour across the page
const PALETTE = ['#2563EB', '#16A34A', '#D97706', '#7C3AED', '#DC2626', '#0D9488', '#DB2777', '#4B5563'];
const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
const MONTH = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function ProgramAnalyticsPage() {
  const [range, setRange] = useState<'all' | 'year' | '12m' | 'custom'>('all');
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [archived, setArchived] = useState(false);
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState(''); const [open, setOpen] = useState<string | null>(null);
  const q = useMemo(() => {
    const now = new Date(), p = new URLSearchParams();
    if (range === 'year') p.set('from', `${now.getFullYear()}-01-01`);
    if (range === '12m') { const s = new Date(now); s.setFullYear(s.getFullYear() - 1); p.set('from', iso(s)); }
    if (range === 'custom') { if (from) p.set('from', from); if (to) p.set('to', to); }
    if (archived) p.set('archived', '1');
    return p.toString();
  }, [range, from, to, archived]);
  useEffect(() => { setErr(''); api<Data>(`/apply/analytics${q ? `?${q}` : ''}`).then(setD).catch((e) => setErr(e instanceof ApiError ? e.message : (e as Error).message)); }, [q]);
  const colour = useMemo(() => new Map((d?.programs ?? []).map((p, i) => [p.key, PALETTE[i % PALETTE.length]])), [d]);
  if (err) return <div className="notice n-warn"><div>{err}</div></div>;
  if (!d) return <Loading />;
  const t = d.totals;
  const maxMonth = Math.max(1, ...d.months.map((m) => Object.values(m.byProgram).reduce((a, b) => a + b, 0)));
  const maxTown = Math.max(1, ...d.towns.map((x) => x.n));
  const langTotal = Object.values(d.byLang).reduce((a, b) => a + b, 0);
  return <>
    <div className="page-h"><div><h1>Analytics across programs</h1><p>Every call’s applications side by side, grouped by program. Counts only: nobody is listed here.</p></div></div>
    <section className="card pa-bar">
      <div className="rs-seg" role="radiogroup" aria-label="Period">{([['all', 'All time'], ['year', 'This year'], ['12m', 'Last 12 months'], ['custom', 'Dates…']] as const).map(([k, l]) =>
        <button key={k} type="button" role="radio" aria-checked={range === k} className={range === k ? 'on' : ''} onClick={() => setRange(k)}>{l}</button>)}</div>
      {range === 'custom' && <><label className="pa-date">From <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="pa-date">to <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label></>}
      <span className="an-sp" />
      <label className="ap-check"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />Include archived calls</label>
      <button type="button" className="btn btn-sm" onClick={() => d && programsReport(d, range === 'all' ? 'All time' : range === 'year' ? `This year (since 1 January ${new Date().getFullYear()})` : range === '12m' ? 'The last 12 months' : `From ${from || 'the start'} to ${to || 'today'}`, LANG)}>Report (PDF)</button>
    </section>

    <div className="an-kpis pa-kpis">
      <div className="an-kpi"><span>Applications</span><b>{t.applications}</b><small>across {t.calls} call{t.calls === 1 ? '' : 's'}</small></div>
      <div className="an-kpi"><span>People</span><b>{t.uniqueApplicants}</b><small>{t.repeatApplicants ? `${t.repeatApplicants} applied to more than one call` : 'nobody applied twice'}</small></div>
      <div className="an-kpi"><span>Selected</span><b>{t.selected}</b><small>{pct(t.acceptance)} of {t.decided} decided</small></div>
      <div className="an-kpi"><span>Eligible</span><b>{t.applications ? pct(t.eligible / t.applications) : '—'}</b><small>{t.eligible} confirmed eligible</small></div>
      <div className="an-kpi"><span>Mean score</span><b>{t.meanScore === null ? '—' : t.meanScore.toFixed(1)}</b><small>{t.meanScore === null ? 'No final review yet' : 'out of 100, final reviews'}</small></div>
    </div>

    <section className="card an-card"><header><h3>By program</h3><small>Click a program to see its calls</small></header>
      {!d.programs.length ? <p className="muted">No calls in this period.</p> : <div className="sb-scroll"><table className="pa-t"><thead><tr><th>Program</th><th className="r">Calls</th><th className="r">Applications</th><th className="r">Per place</th><th className="r">Eligible</th><th className="r">Selected</th><th className="r">Acceptance</th><th className="r">Mean score</th></tr></thead>
        <tbody>{d.programs.map((p) => <ProgRow key={p.key} p={p} colour={colour.get(p.key)!} open={open === p.key} onToggle={() => setOpen(open === p.key ? null : p.key)} />)}</tbody></table></div>}
    </section>

    <section className="card an-card"><header><h3>Applications per month</h3><small>Morocco time, by program</small></header>
      {!d.months.length ? <p className="muted">No application in this period.</p> : <>
        <div className="pa-months" role="img" aria-label="Applications per month by program">{d.months.map((m) => { const tot = Object.values(m.byProgram).reduce((a, b) => a + b, 0); return <div key={m.month} className="pa-col" title={`${MONTH(m.month)}: ${tot}`}>
          <div className="pa-stack" style={{ height: `${(tot / maxMonth) * 100}%` }}>{d.programs.filter((p) => m.byProgram[p.key]).map((p) => <i key={p.key} style={{ flexGrow: m.byProgram[p.key], background: colour.get(p.key) }} title={`${p.name}: ${m.byProgram[p.key]}`} />)}</div>
          <small>{MONTH(m.month)}</small></div>; })}</div>
        <ul className="pa-legend">{d.programs.filter((p) => p.applications).map((p) => <li key={p.key}><i style={{ background: colour.get(p.key) }} />{p.name}</li>)}</ul></>}
    </section>

    <div className="an-grid">
      <section className="card an-card"><header><h3>Towns</h3><small>The question marked as the applicant’s town, all programs</small></header>
        {!d.towns.length ? <p className="muted">No form in this period marks a town question.</p> : <ul className="an-bars">{d.towns.map((x) => <li key={x.town}><button type="button" tabIndex={-1}>
          <span className="an-bl">{x.town}</span><span className="an-track"><span style={{ width: `${(x.n / maxTown) * 100}%` }} /></span><b>{x.n}</b><small>{pct(x.n / Math.max(1, t.applications))}</small></button></li>)}</ul>}
      </section>
      <section className="card an-card"><header><h3>Form language</h3><small>The language applicants chose</small></header>
        <ul className="an-bars">{Object.entries(d.byLang).sort((a, b) => b[1] - a[1]).map(([k, n]) => <li key={k}><button type="button" tabIndex={-1}>
          <span className="an-bl">{LANG[k] ?? k}</span><span className="an-track"><span style={{ width: `${(n / Math.max(1, langTotal)) * 100}%` }} /></span><b>{n}</b><small>{pct(n / Math.max(1, langTotal))}</small></button></li>)}</ul>
      </section>
    </div>
  </>;
}

function ProgRow({ p, colour, open, onToggle }: { p: Prog; colour: string; open: boolean; onToggle: () => void }) {
  return <>
    <tr className={`pa-prog${open ? ' on' : ''}`} onClick={onToggle}>
      <td><button type="button" className="pa-name" aria-expanded={open}><i style={{ background: colour }} />{p.name}</button></td>
      <td className="r">{p.calls.length}</td><td className="r"><b>{p.applications}</b></td><td className="r">{p.places ? (p.applications / p.places).toFixed(1) : '—'}</td>
      <td className="r">{p.applications ? pct(p.eligible / p.applications) : '—'}</td><td className="r">{p.selected}</td><td className="r">{pct(p.acceptance)}</td>
      <td className="r">{p.meanScore === null ? '—' : p.meanScore.toFixed(1)}</td></tr>
    {open && p.calls.map((c) => <tr key={c.id} className="pa-call"><td><Link to={`/studio/apply/calls/${c.id}`}>{c.title}</Link> <small className="mono">{c.reference}</small></td>
      <td className="r"><CallBadge s={c.status} /></td><td className="r">{c.applications}</td><td className="r">{c.places ? (c.applications / c.places).toFixed(1) : '—'}</td>
      <td /><td className="r">{c.selected}</td><td /><td /></tr>)}
  </>;
}
