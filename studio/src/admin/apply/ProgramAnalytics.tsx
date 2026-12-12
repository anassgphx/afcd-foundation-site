// AFCD Apply → Analytics across programs: every call's applications side by side, grouped by program (the call's
// project), for a period. Counts only: people are counted by email address on the server, never listed here.
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api.ts';
import { radioKeys, radioTab } from '../focus.ts';
import { Link } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { CallBadge } from './shared.tsx';
import { programsReport } from './reports.ts';
import './apply.css';
import './analytics.css';
import './program-analytics.css';
import { ChartSwitch, Pie, SERIES, colourOf } from './Pie.tsx';
import { Stats } from './kit.tsx';

type Call = { id: string; reference: string; title: string; status: string; places: number | null; applications: number; selected: number };
type Prog = { key: string; name: string; places: number; calls: Call[]; applications: number; eligible: number; selected: number; decided: number; acceptance: number | null; meanScore: number | null };
type Data = { period: { from: string | null; to: string | null }; timeZone: string;
  totals: { calls: number; applications: number; eligible: number; selected: number; decided: number; acceptance: number | null; meanScore: number | null; uniqueApplicants: number; repeatApplicants: number };
  programs: Prog[]; months: { month: string; byProgram: Record<string, number> }[]; byLang: Record<string, number>; towns: { town: string; n: number }[] };

// distinct, readable on white and in print; a program keeps its colour across the page
const PALETTE = SERIES;
type Intake = { id: string; reference: string; title: string; status: string; program: string; total: number; drafts: number; week: number; pace: number; open: boolean; closesAt: string | null; daysLeft: number | null;
  forecast: number | null; target: number | null; neededPerDay: number | null; state: 'none' | 'reached' | 'on_track' | 'behind' | 'closed' };
const ISTATE: Record<Intake['state'], [string, string]> = { none: ['No target', 'mo-none'], reached: ['Target reached', 'mo-good'], on_track: ['On track', 'mo-good'], behind: ['Behind target', 'mo-bad'], closed: ['Closed below target', 'mo-bad'] };
const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
const MONTH = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function ProgramAnalyticsPage() {
  const [range, setRange] = useState<'all' | 'year' | '12m' | 'custom'>('all');
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [archived, setArchived] = useState(false);
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState(''); const [open, setOpen] = useState<string | null>(null);
  const [intake, setIntake] = useState<Intake[] | null>(null);
  useEffect(() => { api<Intake[]>('/apply/intake').then(setIntake).catch(() => setIntake([])); }, []);
  // pie or bars per chart, remembered in this browser
  const [modes, setModes] = useState<Record<string, 'pie' | 'bars'>>(() => { try { return JSON.parse(localStorage.getItem('afcd-pa-chart') || '{}'); } catch { return {}; } });
  const mode = (k: string) => modes[k] ?? 'pie';
  const setMode = (k: string, m: 'pie' | 'bars') => setModes((x) => { const n = { ...x, [k]: m }; try { localStorage.setItem('afcd-pa-chart', JSON.stringify(n)); } catch { /* private mode */ } return n; });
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
    <div className="page-h pa-head"><div><small className="apo2-eyebrow">Applications</small><h1>Analytics</h1><p>Every call side by side, grouped by program. Counts only: nobody is named here.</p></div>
      <div className="pa-head-r">
        <div className="rs-seg" role="radiogroup" aria-label="Period" onKeyDown={radioKeys}>{([['all', 'All time'], ['year', 'This year'], ['12m', 'Last 12 months'], ['custom', 'Dates…']] as const).map(([k, l]) =>
        <button key={k} type="button" role="radio" aria-checked={range === k} tabIndex={radioTab(range === k)} className={range === k ? 'on' : ''} onClick={() => setRange(k)}>{l}</button>)}</div>
        <button type="button" className="btn" onClick={() => d && programsReport(d, range === 'all' ? 'All time' : range === 'year' ? `This year (since 1 January ${new Date().getFullYear()})` : range === '12m' ? 'The last 12 months' : `From ${from || 'the start'} to ${to || 'today'}`, LANG)}>Report (PDF)</button></div></div>
    <div className="pa-opts">
      {range === 'custom' && <><label className="pa-date">From <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="pa-date">to <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label></>}
      <label className="ap-check"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />Include archived calls</label>
    </div>

    <div className="pa-kpis"><Stats label="Totals" items={[
      { label: 'Applications', n: t.applications, sub: `across ${t.calls} call${t.calls === 1 ? '' : 's'}`, tone: 'info', icon: 'inbox' },
      { label: 'People', n: t.uniqueApplicants, sub: t.repeatApplicants ? `${t.repeatApplicants} applied to more than one call` : 'nobody applied twice', tone: 'violet', icon: 'users' },
      { label: 'Selected', n: t.selected, sub: `${pct(t.acceptance)} of ${t.decided} decided`, tone: 'ok', icon: 'checkcircle', meter: (t.acceptance ?? 0) * 100 },
      { label: 'Eligible', n: t.applications ? pct(t.eligible / t.applications) : '—', sub: `${t.eligible} confirmed eligible`, tone: 'teal', icon: 'check', meter: t.applications ? (t.eligible / t.applications) * 100 : 0 },
      { label: 'Mean score', n: t.meanScore === null ? '—' : t.meanScore.toFixed(1), sub: t.meanScore === null ? 'No final review yet' : 'out of 100, final reviews', tone: 'warn', icon: 'spark', meter: t.meanScore ?? 0 },
    ]} />
    </div>

    <div className="pa-two">
      {intake && intake.length > 0 && <section className="card an-card"><header><h3>Open calls against their target</h3><small>Solid: received so far. Hatched: forecast by the deadline. Line: target.</small></header>
        <ul className="pa-in2">{intake.map((c) => {
          const soon = c.status === 'scheduled'; const st = ISTATE[c.state]; const days = c.daysLeft === null ? null : Math.ceil(c.daysLeft);
          const scale = Math.max(1, c.target ?? 0, c.forecast ?? 0, c.total) * 1.08;
          const line = soon ? (c.target ? `Target ${c.target}` : 'No target set') : [`${c.total} received`, c.open && c.forecast !== null ? `forecast ${c.forecast}` : '', c.target ? `target ${c.target}` : '',
            !c.open ? 'closed' : days === null ? 'no deadline' : `${days} day${days === 1 ? '' : 's'} left`].filter(Boolean).join(' · ');
          return <li key={c.id}><div className="pa-in2-h"><Link to={`/studio/apply/calls/${c.id}/analytics`}>{c.title}</Link><span className={`pa-in2-st ${soon ? 'mo-none' : st[1]}`}>{soon ? 'Opens soon' : st[0]}</span></div>
            <span className="pa-in2-bar" role="img" aria-label={`${c.title}: ${line}`}>
              {!soon && c.open && c.forecast !== null && c.forecast > c.total && <span className="pa-fc" style={{ width: `${(c.forecast / scale) * 100}%` }} />}
              {!soon && c.total > 0 && <span className="pa-got" style={{ width: `${(c.total / scale) * 100}%` }} />}
              {c.target ? <i className={`pa-tg ${soon ? 'mo-none' : st[1]}`} style={{ left: `${(c.target / scale) * 100}%` }} /> : null}</span>
            <small>{line}</small></li>; })}</ul>
        <p className="an-note">Set a call’s target in its Analytics tab (Target &amp; alerts).</p></section>}
      <section className="card an-card"><header><h3>Applications per month</h3><small>Morocco time</small></header>
        {!d.months.length ? <p className="muted">No application in this period.</p> : (() => {
          const rows = d.months.map((m) => ({ m, n: Object.values(m.byProgram).reduce((a, b) => a + b, 0) })); const peak = Math.max(1, ...rows.map((r) => r.n));
          return <div className="pa-mo" role="img" aria-label={rows.map((r) => `${MONTH(r.m.month)}: ${r.n}`).join(', ')}>{rows.map(({ m, n }) =>
            <div key={m.month} className="pa-mo-c" title={[`${MONTH(m.month)}: ${n}`, ...d.programs.filter((p) => m.byProgram[p.key]).map((p) => `${p.name}: ${m.byProgram[p.key]}`)].join('\n')}>
              <small className="pa-mo-v">{n || ''}</small><i className={n === peak ? 'pk' : ''} style={{ height: `${Math.max(2, (n / peak) * 160)}px` }} /><small>{MONTH(m.month)}</small></div>)}</div>; })()}
      </section>
    </div>

    <section className="card an-card"><header><h3>By program</h3><small>Click a program to see its calls</small></header>
      {!d.programs.length ? <p className="muted">No calls in this period.</p> : <div className="sb-scroll"><table className="pa-t"><thead><tr><th>Program</th><th className="r">Calls</th><th className="r">Applications</th><th className="r">Per place</th><th className="r">Eligible</th><th className="r">Selected</th><th className="r">Acceptance</th><th className="r">Mean score</th></tr></thead>
        <tbody>{d.programs.map((p) => <ProgRow key={p.key} p={p} colour={colour.get(p.key)!} open={open === p.key} onToggle={() => setOpen(open === p.key ? null : p.key)} />)}</tbody></table></div>}
    </section>

    <div className="an-grid">
      {d.programs.some((p) => p.applications) && <section className="card an-card"><header className="an-qh"><div><h3>Share of applications by program</h3><small><b>{t.applications}</b> applications</small></div><ChartSwitch mode={mode('prog')} set={(m) => setMode('prog', m)} label="programs" /></header>
        {mode('prog') === 'pie' ? <Pie rows={d.programs.map((p) => ({ value: p.key, label: p.name, n: p.applications }))} of={t.applications} on={(v) => open === v} pick={(v) => setOpen(open === v ? null : v)} title="Applications by program" />
          : <ul className="an-bars an-col-bars">{d.programs.map((p, i) => <li key={p.key}><button type="button" onClick={() => setOpen(open === p.key ? null : p.key)}>
            <span className="an-bl">{p.name}</span><span className="an-track"><span style={{ width: `${(p.applications / Math.max(1, ...d.programs.map((x) => x.applications))) * 100}%`, background: colourOf(i) }} /></span><b>{p.applications}</b><small>{pct(p.applications / Math.max(1, t.applications))}</small></button></li>)}</ul>}
      </section>}
      <section className="card an-card"><header className="an-qh"><div><h3>Form language</h3><small>The language applicants chose</small></div><ChartSwitch mode={mode('lang')} set={(m) => setMode('lang', m)} label="form language" /></header>
        {mode('lang') === 'pie' ? <Pie rows={Object.entries(d.byLang).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ value: k, label: LANG[k] ?? k, n }))} of={langTotal} on={() => false} pick={() => {}} title="Form language" />
          : <ul className="an-bars">{Object.entries(d.byLang).sort((a, b) => b[1] - a[1]).map(([k, n], i) => <li key={k}><button type="button" tabIndex={-1}>
          <span className="an-bl">{LANG[k] ?? k}</span><span className="an-track"><span style={{ width: `${(n / Math.max(1, langTotal)) * 100}%`, background: colourOf(i) }} /></span><b>{n}</b><small>{pct(n / Math.max(1, langTotal))}</small></button></li>)}</ul>}
      </section>
      <section className="card an-card an-wide"><header><h3>Towns</h3><small>The question marked as the applicant’s town, all programs</small></header>
        {!d.towns.length ? <p className="muted">No form in this period marks a town question.</p> : <ul className="an-bars">{d.towns.map((x) => <li key={x.town}><button type="button" tabIndex={-1}>
          <span className="an-bl">{x.town}</span><span className="an-track"><span style={{ width: `${(x.n / maxTown) * 100}%`, background: colourOf(d.towns.indexOf(x)) }} /></span><b>{x.n}</b><small>{pct(x.n / Math.max(1, t.applications))}</small></button></li>)}</ul>}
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
