// Follow-up → Analytics: what changed (the same questions before and after), how the sessions were rated, who needs
// attention and the logistics totals. All figures come from the server (pf-analytics.ts), which leaves out what a form
// with hidden names must not show. Every bar has its number next to it.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Icon } from '../ui.tsx';
import { DataTable, EmptyState, TableSkeleton, type Column } from '../DataTable.tsx';
import { Attention, Empty, Stats } from './kit.tsx';
import { PersonDialog } from './FollowUpPeople.tsx';
import { errText, plural } from './followup-types.ts';

type V = { n: number; before: number; after: number; change: number; up: number; same: number; down: number; dist: number[][] } | null;
type Count = { id: string; label: string; n: number; options: { label: string; n: number }[] };
type Texts = { id: string; label: string; items: { t: string; n: number }[] }[];
type Eval = { id: string; title: string; kind: string; asked: number; answered: number; hidden: boolean; split: boolean; score: number | null; segs: { key: string; score: number | null }[]; questions: { id: string; label: string; score: number | null }[]; counts: Count[]; texts: Texts };
type P = { id: string; name: string; seg: string; before: number | null; after: number | null; change: number | null; sessions: number | null; missing: number; flags: string[] };
type A = { by: string; byLabel: string; options: { key: string; label: string }[]; segs: { key: string; label: string; n: number }[]; min: number; total: number;
  overview: { asked: number; answered: number; progressed: { up: number; of: number } | null; change: number | null; satisfaction: { label: string; score: number | null; n: number } | null };
  found: { title: string; text: string; tab: string }[]; pairs: { id: string; before: string; after: string; programme: boolean; n: number; hidden: boolean; split: boolean; questions: { id: string; label: string; all: V; segs: { key: string; v: V }[] }[] }[];
  evals: Eval[]; before: { id: string; title: string; answered: number; hidden: boolean; counts: Count[]; texts: Texts }[]; logistics: { id: string; title: string; asked: number; answered: number; hidden: boolean; counts: Count[] }[]; people: P[] };
const TABS = [['overview', 'Overview'], ['change', 'Before and after'], ['sessions', 'Sessions'], ['people', 'People'], ['logistics', 'Logistics']] as const;
const f1 = (n: number) => n.toFixed(1), sign = (n: number) => (n > 0 ? `+${f1(n)}` : n < 0 ? `−${f1(-n)}` : '0.0');

export function FollowUpAnalytics({ base, by, setBy, show, setShow }: { base: string; by: string; setBy: (x: string) => void; show: string; setShow: (x: string) => void }) {
  const [a, setA] = useState<A | null>(null), [err, setErr] = useState('');
  useEffect(() => { let on = true; api<A>(`${base}/analytics?by=${encodeURIComponent(by)}`).then((x) => { if (on) { setA(x); setErr(''); } }).catch((e) => on && setErr(errText(e))); return () => { on = false; }; }, [base, by]);
  if (err) return <Attention tone="bad" icon="alert" title="The analytics could not be loaded">{err}</Attention>;
  if (!a) return <div className="card"><TableSkeleton /></div>;
  if (!a.overview.answered) return <Empty icon="dash" tone="teal" title="No answers yet">As soon as people answer, you see here what changed, how the sessions were rated and who needs attention.</Empty>;
  return <>
    <div className="fo-bar"><div className="seg" role="group" aria-label="Analytics">{TABS.map(([k, l]) => <button key={k} type="button" className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => setShow(k)}>{l}</button>)}</div><span className="fo-grow" />
      {show !== 'overview' && show !== 'logistics' && <label className="fo-by"><span>Compare by</span><select className="select" value={a.by} onChange={(e) => setBy(e.target.value)}>{a.options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select></label>}</div>
    {show === 'change' ? <Change a={a} /> : show === 'sessions' ? <Sessions a={a} /> : show === 'people' ? <People a={a} base={base} /> : show === 'logistics' ? <Logistics a={a} /> : <Overview a={a} go={setShow} />}
  </>;
}
function Overview({ a, go }: { a: A; go: (x: string) => void }) {
  const o = a.overview, pct = o.asked ? Math.round((o.answered / o.asked) * 100) : 0;
  return <><Stats label="Key figures" items={[
    { label: 'Answers received', n: `${pct}%`, sub: `${o.answered} of ${o.asked}`, tone: 'info', icon: 'log', meter: pct },
    { label: 'People who progressed', n: o.progressed?.of ? `${Math.round((o.progressed.up / o.progressed.of) * 100)}%` : '–', sub: o.progressed?.of ? `${o.progressed.up} of ${o.progressed.of} who answered both forms` : 'Needs answers before and after', tone: 'ok', icon: 'checkcircle' },
    { label: 'Average change', n: o.change === null ? '–' : sign(o.change), sub: 'On a scale of 1 to 5', tone: 'teal', icon: 'dash' },
    { label: 'Satisfaction', n: o.satisfaction?.score ? <>{f1(o.satisfaction.score)}<small className="fo-of"> / 5</small></> : '–', sub: o.satisfaction ? plural(o.satisfaction.n, 'answer') : 'From the post-evaluation', tone: 'violet', icon: 'heart' }]} />
    {a.found.length > 0 && <section className="card fo-found"><h2>What stands out</h2><ul>{a.found.map((f, i) => <li key={i}><button type="button" onClick={() => go(f.tab)}><span><b dir="auto">{f.title}</b><small>{f.text}</small></span><Icon n="chev" /></button></li>)}</ul></section>}</>;
}

/** A line from "before" to "after" on the 1 to 5 scale. */
function Line({ v, label }: { v: V; label: string }) {
  if (!v) return <div className="fo-line"><span className="fo-ll" dir="auto">{label}</span><span className="muted">Not enough answers</span></div>;
  const x = (n: number) => ((n - 1) / 4) * 100, lo = Math.min(v.before, v.after), hi = Math.max(v.before, v.after);
  return <div className="fo-line" title={`${label}: ${f1(v.before)} before, ${f1(v.after)} after, ${plural(v.n, 'person', 'people')}`}><span className="fo-ll" dir="auto">{label}<small>{v.n}</small></span>
    <span className="fo-track" role="img" aria-label={`${f1(v.before)} before, ${f1(v.after)} after`}>{[1, 2, 3, 4, 5].map((s) => <u key={s} style={{ left: `${x(s)}%` }} />)}<i style={{ left: `${x(lo)}%`, width: `${x(hi) - x(lo)}%` }} /><em className="b" style={{ left: `${x(v.before)}%` }} /><em className="a" style={{ left: `${x(v.after)}%` }} /></span>
    <span className="fo-vals">{f1(v.before)} → {f1(v.after)}</span><b className={`fo-chg ${v.change > 0 ? 'up' : v.change < 0 ? 'down' : ''}`}>{sign(v.change)}</b></div>;
}
function Change({ a }: { a: A }) {
  if (!a.pairs.length) return <Empty icon="undo" tone="warn" title="Nothing to compare yet">Mark questions with “Ask again at the end” in a pre-evaluation, then add a post-evaluation compared with it.</Empty>;
  return <>{a.pairs.map((p) => <section key={p.id} className="card fo-pair"><header><div><h2><bdi>{p.after}</bdi></h2><p>Compared with “<bdi>{p.before}</bdi>”.{p.n > 0 && ` ${plural(p.n, 'person', 'people')} answered both.`}</p></div><span className="fo-legend"><i className="b" />Before<i className="a" />After</span></header>
    {p.hidden ? <p className="fo-p">Names are hidden on these forms. Results appear once {a.min} people answered both.</p> : p.n === 0 ? <p className="fo-p">Nobody has answered both forms yet.</p> : p.questions.map((q) => <div key={q.id} className="fo-pq"><h3 dir="auto">{q.label}</h3><Line v={q.all} label="Everyone" />
      {p.split && a.segs.length > 1 && q.segs.filter((s) => s.v).map((s) => <Line key={s.key} v={s.v} label={s.key} />)}
      {q.all && <details><summary>{q.all.up} went up, {q.all.same} stayed the same, {q.all.down} went down</summary><Dist d={q.all.dist} /></details>}</div>)}
    {!p.split && !p.hidden && p.n > 0 && a.segs.length > 1 && <p className="fo-p">Not split by {a.byLabel.toLowerCase()}: a part is too small to keep names hidden.</p>}</section>)}</>;
}
/** How many people gave each score, before and after. */
function Dist({ d }: { d: number[][] }) {
  const max = Math.max(1, ...d.flat());
  return <div className="fo-dist">{[1, 2, 3, 4, 5].map((s, i) => <div key={s}><span className="fo-cols">{(['b', 'a'] as const).map((k, j) => <span key={k}><small>{d[j][i] || ''}</small><i className={k} style={{ height: `${(d[j][i] / max) * 64}px` }} /></span>)}</span><b>{s}</b></div>)}</div>;
}
const Bar = ({ label, v, max = 5, text }: { label: string; v: number | null; max?: number; text?: string }) => <div className="fo-hb"><span dir="auto">{label}</span><span className="fo-hbt"><i style={{ width: `${v === null ? 0 : (v / max) * 100}%` }} /></span><b>{v === null ? '–' : text ?? f1(v)}</b></div>;
const Texts = ({ x }: { x: Texts }) => <>{x.map((q) => <div key={q.id} className="fo-tx"><h4 dir="auto">{q.label}</h4><ul>{q.items.map((i, k) => <li key={k}><bdi>{i.t}</bdi>{i.n > 1 && <em>{i.n} people</em>}</li>)}</ul></div>)}</>;
const Counts = ({ x }: { x: Count[] }) => <div className="fo-cnts">{x.map((q) => <div key={q.id}><h4 dir="auto">{q.label}</h4>{q.options.map((o) => <Bar key={o.label} label={o.label} v={o.n} max={Math.max(1, q.n)} text={`${o.n}`} />)}</div>)}</div>;

function Sessions({ a }: { a: A }) {
  const xs = a.evals.filter((e) => e.answered || e.asked), [open, setOpen] = useState<string | null>(null);
  if (!xs.length) return <Empty icon="spark" tone="violet" title="No session evaluation yet">Add a session in the Plan. Its results appear here.</Empty>;
  return <>{xs.some((e) => e.kind === 'session' && e.score !== null) && <section className="card fo-pair"><header><h2>Sessions side by side</h2><span className="fo-p">Average out of 5</span></header>{xs.filter((e) => e.kind === 'session').map((e) => <Bar key={e.id} label={e.title} v={e.score} />)}</section>}
    {xs.map((e) => { const on = open === e.id; return <section key={e.id} className="card fo-ev"><button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : e.id)}><b><bdi>{e.title}</bdi></b><small>{e.answered} of {e.asked} answered</small><span className="fo-grow" /><strong>{e.score === null ? '–' : f1(e.score)}<small> / 5</small></strong><Icon n="chev" style={{ transform: on ? 'rotate(90deg)' : undefined }} /></button>
      {on && <div>{e.hidden ? <p className="fo-p">Names are hidden on this form. Results appear once {a.min} people answered.</p> : !e.answered ? <p className="fo-p">Nobody has answered yet.</p> : <>{e.questions.map((q) => <Bar key={q.id} label={q.label} v={q.score} />)}
        {a.segs.length > 1 && (e.split ? <div className="fo-tx"><h4>By {a.byLabel.toLowerCase()}</h4>{e.segs.filter((s) => s.score !== null).map((s) => <Bar key={s.key} label={s.key} v={s.score} />)}</div> : <p className="fo-p">Not split by {a.byLabel.toLowerCase()}: a part is too small to keep names hidden.</p>)}<Counts x={e.counts} /><Texts x={e.texts} /></>}</div>}</section>; })}
    {a.before.some((b) => b.texts.length || b.counts.length) && a.before.map((b) => <section key={b.id} className="card fo-pair"><header><h2><bdi>{b.title}</bdi></h2></header><Counts x={b.counts} /><Texts x={b.texts} /></section>)}</>;
}
function People({ a, base }: { a: A; base: string }) {
  const [who, setWho] = useState<string | null>(null), n = (v: number | null) => (v === null ? <span className="muted">–</span> : f1(v));
  const cols: Column<P>[] = [{ key: 'name', header: 'Person', sort: (p) => p.name.toLowerCase(), render: (p) => <b className="fo-nm" dir="auto">{p.name}</b> },
    { key: 'flags', header: 'Needs attention', sort: (p) => -p.flags.length, filter: { type: 'set', get: (p) => (p.flags.length ? p.flags.map((x) => x.replace(/^\d+ /, '')) : ['Nothing']) }, render: (p) => (p.flags.length ? <span className="fo-flags">{p.flags.map((f) => <span key={f} className="apo-pill apo-t-warn">{f}</span>)}</span> : <span className="muted">–</span>) },
    { key: 'seg', header: a.byLabel, hideBelow: 900, sort: (p) => p.seg, filter: { type: 'set', get: (p) => p.seg }, render: (p) => <span className="sub">{p.seg}</span> },
    { key: 'before', header: 'Before', align: 'right', hideBelow: 700, sort: (p) => p.before ?? -1, render: (p) => n(p.before) }, { key: 'after', header: 'After', align: 'right', hideBelow: 700, sort: (p) => p.after ?? -1, render: (p) => n(p.after) },
    { key: 'change', header: 'Change', align: 'right', sort: (p) => p.change ?? -99, render: (p) => (p.change === null ? <span className="muted">–</span> : <b className={`fo-chg ${p.change > 0 ? 'up' : p.change < 0 ? 'down' : ''}`}>{sign(p.change)}</b>) },
    { key: 'sessions', header: 'Sessions', align: 'right', hideBelow: 700, sort: (p) => p.sessions ?? -1, render: (p) => n(p.sessions) }, { key: 'missing', header: 'Missing forms', align: 'right', sort: (p) => p.missing, render: (p) => p.missing || <span className="muted">0</span> }];
  return <><div className="card"><DataTable<P> id="follow-up-people" rows={a.people} total={a.people.length} rowKey={(p) => p.id} columns={cols} onOpen={(p) => setWho(p.id)} empty={<EmptyState icon="users" text="Nobody is selected yet" />} /></div>{who && <PersonDialog act={{ base }} id={who} onClose={() => setWho(null)} />}</>;
}
function Logistics({ a }: { a: A }) {
  if (!a.logistics.length) return <Empty icon="folder" tone="info" title="No logistics form yet">Add one in the Plan to know who comes, what they eat and who needs transport.</Empty>;
  return <>{a.logistics.map((l) => <section key={l.id} className="card fo-pair"><header><h2><bdi>{l.title}</bdi></h2><span className="fo-p">{l.answered} of {l.asked} answered</span></header>{l.hidden ? <p className="fo-p">Results appear once {a.min} people answered.</p> : <Counts x={l.counts} />}<p className="fo-p">Written answers, such as contacts and health needs, are only in Answers.</p></section>)}</>;
}
