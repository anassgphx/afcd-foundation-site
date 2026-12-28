// AFCD Apply → the deeper cards of a call's Analytics tab: the main facts in plain sentences, who was selected against
// who applied, final scores, and when people apply. They follow the page's filter; the same figures are in the report.
import { useEffect, useRef, useState } from 'react';
import { post, ApiError } from '../api.ts';
import type { Depth } from '../../server/modules/apply/depth.ts';
import { comparable, WEEKDAYS, type Finding } from '../../server/modules/apply/report-shared.ts';
import './insights.css';

type Reading = { depth: Depth; findings: Finding[]; advice: Finding[] };
const num = (n: number) => n.toLocaleString('en-GB');
const share = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);
/** Already on the page in another card: the drop-off, eligibility and language. */
const ELSEWHERE = ['finish', 'eligible', 'lang', 'step', 'remind'];

export function Insights({ callId, filter }: { callId: string; filter: { all: unknown[] } }) {
  const [r, setR] = useState<Reading | null>(null); const [err, setErr] = useState(''); const seq = useRef(0);
  const key = JSON.stringify(filter);
  useEffect(() => {
    const n = ++seq.current;
    const t = setTimeout(() => post<Reading>(`/apply/calls/${callId}/analytics/depth`, filter.all.length ? { filter } : {})
      .then((x) => { if (n === seq.current) { setR(x); setErr(''); } }).catch((e) => { if (n === seq.current) setErr(e instanceof ApiError ? e.message : (e as Error).message); }), 150);
    return () => clearTimeout(t);
  }, [callId, key]);
  if (err) return <div className="notice n-warn" role="alert"><div>{err}</div></div>;
  if (!r) return <div className="skeleton" style={{ height: 180 }} aria-hidden="true" />;
  if (!r.depth.total) return null;
  const facts = r.findings.filter((f) => !ELSEWHERE.includes(f.key)), next = r.advice.filter((f) => !ELSEWHERE.includes(f.key)), d = r.depth;
  return <section className="cix" aria-label="Key findings and selection">
    {facts.length > 0 && <article className="cax-card cix-facts"><h2>Key findings</h2><dl>{facts.map((f) => <div key={f.key}><dt dir="auto">{f.title}</dt><dd dir="auto">{f.text}</dd></div>)}</dl></article>}
    {next.length > 0 && <article className="cax-card cix-next"><h2>For the next call</h2><ul>{next.map((f) => <li key={f.key}><b dir="auto">{f.title}</b><span dir="auto">{f.text}</span></li>)}</ul></article>}
    {comparable(d) && d.splits.length > 0 && <Compare d={d} />}
    {d.scores.reviewed > 0 && <Scores d={d} />}
    <When d={d} />
  </section>;
}

/** One question at a time: each answer's share among applicants and among the selected. */
function Compare({ d }: { d: Depth }) {
  const list = [...d.splits].sort((a, b) => +!!b.profile - +!!a.profile);
  const [at, setAt] = useState(''); const s = list.find((x) => x.key === at) ?? list[0];
  const rows = s.rows.filter((r) => r.applied), max = Math.max(1, ...rows.flatMap((r) => [share(r.applied, s.applied), share(r.selected, s.selected)]));
  return <article className="cax-card cix-cmp">
    <header><div><h3>Who was selected</h3><p>Longer blue bar: more present among the selected than among applicants.{d.people.selected > d.selected && ` A team counts once: ${num(d.selected)} applications, ${num(d.people.selected)} people.`}</p></div>
      <label><span className="sr-only">Compare by</span><select className="input" value={s.key} onChange={(e) => setAt(e.target.value)}>{list.map((x) => <option key={x.key} value={x.key}>{x.label.trim()}</option>)}</select></label></header>
    <p className="cix-key" aria-hidden="true"><span><i />Applicants</span><span><i className="on" />Selected</span></p>
    <table><thead><tr><th scope="col">Answer</th><th scope="col"><span className="sr-only">Share of applicants and of the selected</span></th><th scope="col">Selected</th><th scope="col">Rate</th></tr></thead>
      <tbody>{rows.map((r) => { const a = share(r.applied, s.applied), b = share(r.selected, s.selected);
        return <tr key={r.value}><th scope="row" dir="auto">{r.label}</th>
          <td><span className="cix-pair"><span><i style={{ width: `${(a / max) * 78}%` }} /><small>{a}%</small></span><span><i className="on" style={{ width: `${(b / max) * 78}%` }} /><small>{b}%</small></span></span></td>
          <td>{num(r.selected)} of {num(r.applied)}</td><td><b>{share(r.selected, r.applied)}%</b></td></tr>; })}</tbody></table>
  </article>;
}

/** Final scores in steps of ten, the selected at the bottom of each bar. */
function Scores({ d }: { d: Depth }) {
  const s = d.scores, max = Math.max(1, ...s.bins.map((b) => b.n));
  return <article className="cax-card cix-sc">
    <header><div><h3>Final scores</h3><p>{num(s.reviewed)} scored out of 100{s.selected !== null && s.others !== null ? `. Average ${s.selected.toFixed(1)} for the selected, ${s.others.toFixed(1)} for the others` : ''}.</p></div></header>
    {d.selected > 0 && <p className="cix-key" aria-hidden="true"><span><i className="on" />Selected</span><span><i />Not selected</span></p>}
    <ol>{s.bins.map((b) => <li key={b.from} title={`${b.from} to ${b.to}: ${b.n}, ${b.selected} selected`}><span className="sr-only">{b.from} to {b.to}: {b.n}, {b.selected} selected</span>
      <span aria-hidden="true"><em>{b.n || ''}</em>{b.n - b.selected > 0 && <i style={{ height: `${((b.n - b.selected) / max) * 82}%` }} />}{b.selected > 0 && <i className="on" style={{ height: `${(b.selected / max) * 82}%` }} />}</span><small aria-hidden="true">{b.from}</small></li>)}</ol>
  </article>;
}

/** Weekday by time of day: the darker, the more applications. */
function When({ d }: { d: Depth }) {
  const max = Math.max(1, ...d.when.grid.flat());
  return <article className="cax-card cix-when">
    <header><div><h3>When people apply</h3><p>{d.when.timeZone === 'Africa/Casablanca' ? 'Morocco time' : d.when.timeZone}. Darker means more applications.</p></div></header>
    <table><thead><tr><th scope="col"><span className="sr-only">Day</span></th>{Array.from({ length: 8 }, (_, h) => <th key={h} scope="col">{h * 3}h</th>)}</tr></thead>
      <tbody>{d.when.grid.map((r, i) => <tr key={i}><th scope="row"><abbr title={WEEKDAYS[i]}>{WEEKDAYS[i].slice(0, 3)}</abbr></th>
        {r.map((x, h) => <td key={h} className={x / max > 0.8 ? 'hi' : ''} title={`${WEEKDAYS[i]}, ${h * 3}:00 to ${h * 3 + 3}:00: ${x}`} style={x ? { background: `rgba(37, 99, 235, ${(0.12 + 0.88 * (x / max)).toFixed(2)})` } : undefined}>{x || ''}</td>)}</tr>)}</tbody></table>
  </article>;
}
