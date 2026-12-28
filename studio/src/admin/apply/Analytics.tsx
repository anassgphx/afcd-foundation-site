// AFCD Apply → a call's Analytics tab: how many applied and what is left to do, where people give up on the form, then
// every question's answers grouped by form step. Counts are made on the server over the applications the filter selects.
// Clicking any value filters everything by it (one value per question): the question's own chart keeps its other values,
// in grey; the others show the filtered count over a pale bar of the total. Name, email and phone answers never come here.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, post, ApiError } from '../api.ts';
import { ReportDialog } from './ReportDialog.tsx';
import { Insights } from './Insights.tsx';
import { Icon, Link, navigate } from '../ui.tsx';
import { ELIGIBILITY_STATES, STAGES } from '../../server/modules/apply/stages.ts';
import './analytics.css';
import './call-analytics.css';
import { Pie } from './Pie.tsx';
import { IntakeSettings, type IntakeData } from './Monitoring.tsx';
import { AnswersPanel, CardMenu, CrossView, type CardQ, type ChartType, type Filter } from './CardExtras.tsx';
import './cardextras.css';
import { relative } from './shared.tsx';
import { Attention } from './kit.tsx';

type Leaf = { key: string; op: string; value?: string | number | string[]; value2?: string | number };
type Group = { all: Leaf[] };
type Bucket = { value: string; label: string; n: number };
type Q = { key: string; label: string; kind: string; type?: string; page?: string; removed?: boolean; answered: number; missing: number } & (
  | { chart: 'bars'; multi: boolean; buckets: Bucket[]; other: number }
  | { chart: 'histogram'; min: number | null; max: number | null; mean: number | null; median: number | null; bins: { from: number; to: number; n: number }[] }
  | { chart: 'months'; months: { month: string; n: number }[] }
  | { chart: 'top'; top: { value: string; n: number }[]; distinct: number }
  | { chart: 'count' });
type Data = { total: number; everyone: number; byStatus: Record<string, number>; byEligibility: Record<string, number>; byLang: Record<string, number>;
  perDay: { day: string; n: number }[]; decided: number; acceptance: number | null; score: { mean: number | null; n: number }; timeZone: string;
  todo: Record<string, number>; personal: { key: string; label: string; page?: string; removed?: boolean }[]; questions: Q[] };
type Funnel = { started: number; looked: number; drafts: number; submitted: number; steps: { key: string; label: string; reached: number; here: number }[] };
/** What the tab needs to know about the call, from the header's own data. */
type Call = { id: string; status: string; timeZone: string; opensAt: string | null; closesAt: string | null; serverTime: string };
/** One value of a chart: how many match the filter (n), and how many there are without it (all). */
type Row = Bucket & { all: number };

const STAGE_LIST: [string, string][] = Object.entries(STAGES).map(([k, d]) => [k, d.label]);
const ELIG: [string, string][] = Object.entries(ELIGIBILITY_STATES).map(([k, d]) => [k, d.label]);
const LANG: Record<string, string> = { en: 'English', ar: 'Arabic', fr: 'French' };
const UNDECIDED = ['submitted', 'eligibility_review', 'under_evaluation', 'shortlisted', 'interview'];
const MONTH = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
const DAY = (k: string) => new Date(`${k}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const num = (n: number) => n.toLocaleString('en-GB');
const many = (n: number, one: string, more = `${one}s`) => `${num(n)} ${n === 1 ? one : more}`;
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '0%');
const fmt = (x: number | null, d = 1) => (x === null || x === undefined ? '—' : Number.isInteger(x) ? String(x) : x.toFixed(d));
const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
const read = <T,>(k: string, none: T): T => { try { return (JSON.parse(localStorage.getItem(k) ?? 'null') as T) ?? none; } catch { return none; } };
const keep = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const list = (names: string[]) => (names.length > 8 ? `${names.slice(0, 7).join(', ')} and ${names.length - 7} more` : names.join(', '));

function useNarrow() {
  const q = '(max-width: 860px)';
  const [on, set] = useState(() => matchMedia(q).matches);
  useEffect(() => { const m = matchMedia(q), f = () => set(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return on;
}

export function CallAnalytics({ call }: { call: Call }) {
  const callId = call.id, store = `afcd-analytics:${callId}`, modeStore = `afcd-analytics-chart:${callId}`;
  const narrow = useNarrow();
  const [filter, setFilter] = useState<Group>(() => { const f = read<Group>(store, { all: [] }); return Array.isArray(f?.all) ? f : { all: [] }; });
  const [base, setBase] = useState<Data | null>(null);                       // every application
  const [cut, setCut] = useState<{ for: string; data: Data } | null>(null);   // those the filter selects
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [funnel, setFunnel] = useState<Funnel | null>(null); const [intake, setIntake] = useState<IntakeData | null>(null);
  const [types, setTypes] = useState<Record<string, ChartType>>(() => read(modeStore, {}));
  const [splits, setSplits] = useState<Record<string, string | null>>({});
  const [more, setMore] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [reading, setReading] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'' | 'report' | 'target'>('');
  const [totals, setTotals] = useState(false); const [find, setFind] = useState(''); const [gone, setGone] = useState(false);
  const seq = useRef(0);
  const filtered = filter.all.length > 0, key = JSON.stringify(filter);

  useEffect(() => {
    post<Data>(`/apply/calls/${callId}/analytics`, { facets: true }).then((d) => {
      // a filter kept from before may be on a question that is no longer shown here (a name, a removed answer): drop it
      const ok = new Set([...d.questions.map((q) => q.key), '$status', '$eligibility', '$lang', '$submitted']);
      setFilter((f) => (f.all.every((l) => ok.has(l.key)) ? f : { all: f.all.filter((l) => ok.has(l.key)) }));
      setBase(d); setErr('');
    }).catch((e) => setErr(errText(e)));
    api<Funnel>(`/apply/calls/${callId}/analytics/funnel`).then(setFunnel).catch(() => setFunnel(null));
    api<IntakeData>(`/apply/calls/${callId}/monitoring`).then(setIntake).catch(() => setIntake(null));
  }, [callId]);
  useEffect(() => {
    keep(store, filter);
    const n = ++seq.current;
    if (!base) return;
    if (!filtered) { setCut(null); setTotals(false); setBusy(false); setErr(''); return; }
    setBusy(true);
    const t = setTimeout(() => {
      post<Data>(`/apply/calls/${callId}/analytics`, { filter, facets: true }).then((d) => { if (n === seq.current) { setCut({ for: key, data: d }); setErr(''); setBusy(false); } })
        .catch((e) => { if (n === seq.current) { setErr(errText(e)); setBusy(false); } });
    }, 120);
    return () => clearTimeout(t);
  }, [key, !!base]);

  // ------------------------------------------------------------ the filter
  const leafOf = (k: string) => filter.all.find((l) => l.key === k);
  const setLeaf = (k: string, leaf: Leaf | null) => setFilter((f) => ({ all: [...f.all.filter((l) => l.key !== k), ...(leaf ? [leaf] : [])] }));
  const isOn = (k: string, v: string) => { const l = leafOf(k); if (!l) return false;
    return Array.isArray(l.value) ? l.value.includes(v) : l.op === 'is_true' ? v === 'true' : l.op === 'is_false' ? v === 'false' : String(l.value).toLowerCase() === v.toLowerCase(); };
  const toggle = (leaf: Leaf, on: boolean) => setLeaf(leaf.key, on ? null : leaf);
  const pickSys = (k: string) => (v: string) => toggle({ key: k, op: 'is_any', value: [v] }, isOn(k, v));
  const pickIn = (q: Q) => (v: string) => toggle(q.kind === 'bool' ? { key: q.key, op: v === 'true' ? 'is_true' : 'is_false' }
    : q.chart === 'top' ? { key: q.key, op: 'is', value: v } : { key: q.key, op: q.kind === 'multi' ? 'includes_any' : 'is_any', value: [v] }, isOn(q.key, v));
  /** Shows exactly these applications in the Applicants table. */
  const openInTable = () => {
    const k = `afcd-responses:${callId}`;
    keep(k, { ...read<object>(k, {}), filter, stage: 'all' });
    navigate(`/studio/apply/calls/${callId}/applicants?view=table`);
  };
  const byKey = useMemo(() => new Map((base?.questions ?? []).map((q) => [q.key, q])), [base]);
  const chipText = (l: Leaf) => {
    const sys: Record<string, string> = { $status: 'Stage', $eligibility: 'Eligibility', $lang: 'Form language', $submitted: 'Submitted' };
    const q = byKey.get(l.key), name = sys[l.key] ?? q?.label ?? l.key;
    const lab = (v: string) => (l.key === '$status' ? STAGE_LIST.find((s) => s[0] === v)?.[1] : l.key === '$eligibility' ? ELIG.find((s) => s[0] === v)?.[1] : l.key === '$lang' ? LANG[v]
      : q?.chart === 'bars' ? q.buckets.find((b) => b.value === v)?.label : undefined) ?? v;
    if (l.op === 'not_empty') return `Answered: ${name}`;
    if (l.op === 'is_true' || l.op === 'is_false') return `${name}: ${l.op === 'is_true' ? 'Yes' : 'No'}`;
    if (l.key === '$status' && JSON.stringify(l.value) === JSON.stringify(UNDECIDED)) return 'Stage: not decided yet';
    if (l.op === 'between') return `${name}: ${l.key === '$submitted' ? DAY(String(l.value)) : q?.chart === 'months' ? MONTH(String(l.value).slice(0, 7)) : l.value === l.value2 ? l.value : `${l.value} to ${l.value2}`}`;
    return `${name}: ${Array.isArray(l.value) ? l.value.map(lab).join(' or ') : l.value}`;
  };

  if (!base) return err ? <section className="card an-pad"><div className="notice n-warn"><div>{err}</div></div></section>
    : <section className="card an-pad" aria-busy="true"><div className="an-skel">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: i ? 160 : 70 }} />)}</div></section>;
  const d = filtered && cut ? cut.data : base;
  const now = new Map(d.questions.map((q) => [q.key, q]));

  // ------------------------------------------------------------ charts
  const sysRows = (all: Record<string, number>, n: Record<string, number>, names: [string, string][]): Row[] => names.map(([value, label]) => ({ value, label, n: n[value] ?? 0, all: all[value] ?? 0 }));
  const qRows = (q: Q): Row[] => {
    const x = now.get(q.key);
    if (q.chart === 'bars') { const by = new Map(x?.chart === 'bars' ? x.buckets.map((b) => [b.value, b.n]) : []); return q.buckets.map((b) => ({ ...b, all: b.n, n: by.get(b.value) ?? 0 })); }
    if (q.chart === 'top') { const by = new Map(x?.chart === 'top' ? x.top.map((t) => [t.value, t.n]) : []); return q.top.map((t) => ({ value: t.value, label: t.value, all: t.n, n: by.get(t.value) ?? 0 })); }
    return [];
  };
  const subtitle = filtered ? `filtered: ${filter.all.map(chipText).join(', ')}` : '';
  const typeOf = (k: string, canPie: boolean): ChartType => { const t = types[k] ?? 'bars'; return t === 'pie' && !canPie ? 'bars' : t; };
  const setType = (k: string, t: ChartType) => setTypes((x) => { const n = { ...x, [k]: t }; keep(modeStore, n); return n; });

  /** A card with one row per value: the overview's, and every choice question. */
  const valueCard = (o: { k: string; title: string; meta?: string; rows: Row[]; of: number; none: string; noneOf?: string[]; multi?: boolean; pick: (v: string) => void; q?: Q; notes?: ReactNode; level?: 3 | 4 }) => {
    const shown = o.rows.filter((r) => r.all > 0 || isOn(o.k, r.value)), zero = o.rows.filter((r) => !shown.includes(r) && (!o.noneOf || o.noneOf.includes(r.value)));
    const canPie = !o.multi && shown.length > 0 && shown.length <= 6, type = typeOf(o.k, canPie), split = o.q ? splits[o.k] ?? null : null;
    const cq: CardQ = { key: o.k, label: o.title, kind: o.q?.kind ?? 'choice', answered: o.of, missing: 0, chart: 'bars', multi: o.multi, buckets: shown };
    const all = !!more[o.k] || shown.length <= 6 || shown.findIndex((r) => isOn(o.k, r.value)) > 4;
    const H = o.level === 3 ? 'h3' : 'h4';
    return <article key={o.k} className="cax-card">
      <header className="cax-ch"><div><H dir="auto">{o.title}</H>{o.meta && <p>{o.meta}</p>}</div>
        <CardMenu q={cq} mode={type === 'pie' ? 'pie' : 'bars'} subtitle={subtitle} split={split} onSplit={(b) => setSplits((x) => ({ ...x, [o.k]: b }))}
          types={split ? [] : ['bars', ...(canPie ? ['pie' as const] : []), 'numbers']} type={type} onType={(t) => setType(o.k, t)}
          splitOptions={o.q?.chart === 'bars' ? base.questions.filter((x) => x.chart === 'bars' && x.key !== o.k && !x.removed).map((x) => ({ key: x.key, label: x.label })) : []}
          onRead={o.q?.kind === 'text' ? () => setReading(o.k) : undefined} /></header>
      {split ? <CrossView callId={callId} filter={filter as Filter} a={o.k} b={split} />
        : !shown.length ? <p className="cax-quiet">{o.q ? 'No answer yet.' : 'No application yet.'}</p>
        : type === 'pie' ? <div className="cax-pie"><Pie rows={shown} of={o.of} on={(v) => isOn(o.k, v)} pick={o.pick} title={o.title} /></div>
        : <>
          <Rows rows={all ? shown : shown.slice(0, 5)} max={Math.max(1, ...shown.map((r) => r.all))} of={o.of} bars={type === 'bars'} on={(v) => isOn(o.k, v)} any={!!leafOf(o.k)} pick={o.pick} />
          {shown.length > 6 && (!all || more[o.k]) && <button type="button" className="cax-link" onClick={() => setMore((x) => ({ ...x, [o.k]: !x[o.k] }))}>{all ? 'Show fewer' : `Show ${shown.length - 5} more`}</button>}</>}
      {!split && o.notes}
      {!split && shown.length > 0 && zero.length > 0 && <p className="cax-none"><bdi>{o.none}: {list(zero.map((r) => r.label))}</bdi></p>}
    </article>;
  };
  const meta = (q: Q) => { const x = now.get(q.key) ?? q; return `${many(x.answered, 'answer')}${q.chart === 'bars' && q.multi ? ', several allowed' : ''}`; };
  const questionCard = (q: Q) => {
    const x = now.get(q.key) ?? q;
    if (q.chart === 'bars') return valueCard({ k: q.key, title: q.label, meta: meta(q), rows: qRows(q), of: x.answered, none: 'Not chosen', multi: q.multi, pick: pickIn(q), q,
      notes: q.other > 0 ? <p className="cax-none">{many(q.other, 'other answer')} not shown.</p> : null });
    if (q.chart === 'top') return valueCard({ k: q.key, title: q.label, meta: meta(q), rows: qRows(q), of: x.answered, none: '', pick: pickIn(q), q,
      notes: q.distinct > q.top.length ? <p className="cax-none">{num(q.distinct)} different answers; the {q.top.length} most frequent are here.</p> : null });
    return <article key={q.key} className="cax-card">
      <header className="cax-ch"><div><h4 dir="auto">{q.label}</h4><p>{meta(q)}</p></div><CardMenu q={x as CardQ} mode="bars" subtitle={subtitle} splitOptions={[]} split={null} onSplit={() => {}} /></header>
      {q.chart === 'histogram' && x.chart === 'histogram' && <Histogram q={q} x={x} picked={leafOf(q.key)} pick={(from, to, on) => toggle({ key: q.key, op: 'between', value: from, value2: to }, on)} />}
      {q.chart === 'months' && x.chart === 'months' && <Columns label={`${q.label}: by month`} picked={String(leafOf(q.key)?.value ?? '').slice(0, 7)}
        cols={q.months.map((m) => ({ key: m.month, label: MONTH(m.month), all: m.n, n: x.months.find((y) => y.month === m.month)?.n ?? 0 }))}
        pick={(m, on) => toggle({ key: q.key, op: 'between', value: `${m}-01`, value2: `${m}-31` }, on)} />}
    </article>;
  };
  /** Short answers are charted when some repeat (towns); all different (team names), they are read like any written answer. */
  const charted = (q: Q) => q.chart !== 'count' && !(q.chart === 'top' && (q.top[0]?.n ?? 0) < 2);
  const readable = base.questions.filter((q) => q.kind === 'text' && q.type !== 'file' && (q.answered > 0 || !q.removed));
  const writtenCard = (id: string, qs: Q[], priv: { key: string; label: string }[]) => <article key={`w-${id}`} className="cax-card">
    <header className="cax-ch"><div><h4>{qs.some((q) => q.kind === 'text') ? 'Written answers' : qs.length ? 'Files' : 'Kept private'}</h4>{qs.some((q) => q.kind === 'text') && <p>Read what people wrote</p>}</div></header>
    <ul className="cax-items">{qs.map((q) => { const x = now.get(q.key) ?? q, of = x.answered + x.missing, on = !!leafOf(q.key);
      return <li key={q.key}><span dir="auto">{q.label}</span><div>
        <button type="button" className={`cax-mini${on ? ' on' : ''}`} aria-pressed={on} aria-label={`${x.answered} of ${of} answered “${q.label}”. ${on ? 'Stop showing only these applications' : 'Show only these applications'}`} disabled={!x.answered && !on}
          onClick={() => toggle({ key: q.key, op: 'not_empty' }, on)}>{num(x.answered)} of {num(of)}</button>
        {q.kind === 'text' && <button type="button" className="btn btn-sm" aria-label={`Read the answers: ${q.label}`} disabled={!x.answered} onClick={() => setReading(q.key)}>Read</button>}</div></li>; })}
      {priv.length > 0 && <li className="cax-priv"><span><bdi>{priv.map((p) => p.label).join(', ')}</bdi></span>
        <Link to={`/studio/apply/calls/${callId}/applicants`}><Icon n="lock" width={13} height={13} />Private, see Applicants</Link></li>}</ul>
  </article>;

  // ------------------------------------------------------------ the answers, by form step
  const steps = (funnel?.steps ?? []).map((s) => s.label);
  const pages = [...new Set([...base.questions, ...base.personal].filter((q) => !q.removed).map((q) => q.page ?? ''))];
  const at = (p: string) => { const i = steps.indexOf(p.trim()); return i < 0 ? 99 : i; };
  if (steps.length) pages.sort((a, b) => at(a) - at(b));
  const word = find.trim().toLocaleLowerCase();
  const hit = (q: { label: string }) => !word || q.label.toLocaleLowerCase().includes(word);
  const sections = pages.map((p, i) => {
    const qs = base.questions.filter((q) => !q.removed && (q.page ?? '') === p), priv = base.personal.filter((q) => !q.removed && (q.page ?? '') === p);
    return { id: `cax-s${i}`, title: p || 'Questions', n: at(p) < 99 ? at(p) + 1 : i + 1, count: qs.length + priv.length, qs: qs.filter(hit), priv: priv.filter(hit) };
  });
  const found = sections.filter((s) => s.qs.length || s.priv.length);
  const removed = base.questions.filter((q) => q.removed), kept = removed.filter((q) => q.answered > 0), empty = removed.filter((q) => !q.answered);
  const isOpen = (id: string, i: number) => !narrow || !!word || (open[id] ?? i === 0);
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  const canTarget = !!intake?.people;
  const stageNotes = [d.score.n ? `Average score ${d.score.mean!.toFixed(1)} from ${many(d.score.n, 'review')}` : '', d.acceptance === null ? '' : `${Math.round(d.acceptance * 100)}% of ${num(d.decided)} decided were selected`].filter(Boolean).join('. ');

  const pace = intakeNote(intake);
  return <div className="cax" aria-busy={busy}>
    {pace && <Attention tone={pace.tone} icon={pace.icon} title={pace.title} action={canTarget ? <button type="button" className="btn" onClick={() => setDialog('target')}>Target &amp; alerts</button> : undefined}>{pace.text}</Attention>}
    <div className="cax-bar">
      <p className="cax-count" aria-live="polite">{filtered ? `${cut ? num(cut.data.total) : '…'} of ${many(base.everyone, 'application')}` : 'All applications'}{busy && <i className="an-spin" aria-hidden="true" />}</p>
      {filtered && <div className="cax-chips">
        {filter.all.map((l) => <button key={l.key} type="button" className="cax-chip" aria-label={`Remove filter ${chipText(l)}`} onClick={() => setLeaf(l.key, null)}><bdi>{chipText(l)}</bdi><Icon n="x" width={13} height={13} /></button>)}
        <button type="button" className="cax-link" onClick={() => setFilter({ all: [] })}>Clear</button>
        <button type="button" className="cax-link" onClick={openInTable}>Open these applications</button></div>}
      <div className="cax-acts">
        {canTarget && !narrow && <button type="button" className="btn" onClick={() => setDialog('target')}>Target &amp; alerts</button>}
        <button type="button" className="btn btn-primary" title="PDF, Word or Excel" onClick={() => setDialog('report')}>Report</button></div>
    </div>
    {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}

    {filtered && !totals ? <p className="cax-hid"><span>Totals and drop-off are hidden: filters do not change them.</span><button type="button" className="cax-link" onClick={() => setTotals(true)}>Show</button></p>
      : <>
        {intake && <Intake call={call} d={base} it={intake} funnel={funnel} />}
        <div className="cax-two">
          {funnel && <DropOff f={funnel} callId={callId} />}
          <ToDo d={base} call={call} intake={intake} onTarget={canTarget ? () => setDialog('target') : undefined}
            show={(e) => { const all = base.byEligibility[e] ?? 0; setFilter({ all: [{ key: '$eligibility', op: 'is_any', value: [e] }, ...(all === (base.todo[e] ?? 0) ? [] : [{ key: '$status', op: 'is_any', value: UNDECIDED }])] }); }} />
        </div></>}

    <section className="cax-over" aria-label="Applications">
      <PerDay all={base.perDay} now={d.perDay} call={call} tz={base.timeZone} picked={String(leafOf('$submitted')?.value ?? '')} pick={(day, on) => toggle({ key: '$submitted', op: 'between', value: day, value2: day }, on)} />
      {valueCard({ k: '$status', title: 'Stage', meta: stageNotes, rows: sysRows(base.byStatus, d.byStatus, STAGE_LIST), of: sum(d.byStatus), none: 'None yet', noneOf: ['shortlisted', 'selected'], pick: pickSys('$status'), level: 3 })}
      {valueCard({ k: '$eligibility', title: 'Eligibility', rows: sysRows(base.byEligibility, d.byEligibility, ELIG), of: sum(d.byEligibility), none: 'None yet', pick: pickSys('$eligibility'), level: 3 })}
      {valueCard({ k: '$lang', title: 'Form language', rows: sysRows(base.byLang, d.byLang, Object.entries(LANG)), of: sum(d.byLang), none: 'None yet', pick: pickSys('$lang'), level: 3 })}
    </section>

    <Insights callId={callId} filter={filter} />

    <div className="cax-ans">
      <aside className="cax-side"><h2>Answers</h2>
        <label className="search cax-find"><Icon n="search" /><span className="sr-only">Find a question</span><input className="input" type="search" placeholder="Find a question" value={find} onChange={(e) => setFind(e.target.value)} /></label>
        {!narrow && found.length > 0 && <nav aria-label="Form steps">{found.map((s) => <button key={s.id} type="button" onClick={() => jump(s.id)}><span>{s.n}</span><span dir="auto">{s.title}</span><em>{word ? s.qs.length + s.priv.length : s.count}</em></button>)}</nav>}
      </aside>
      <div className="cax-main">
        {!sections.length && <p className="cax-quiet">This call’s form has no published questions yet.</p>}
        {sections.length > 0 && !found.length && <p className="cax-quiet">No question matches. Try another word.</p>}
        {found.map((s, i) => { const on = isOpen(s.id, i), charts = s.qs.filter(charted), rest = s.qs.filter((q) => !charted(q));
          return <section key={s.id} id={s.id} className="cax-sec">
            {narrow ? <h3><button type="button" aria-expanded={on} disabled={!!word} onClick={() => setOpen((x) => ({ ...x, [s.id]: !on }))}><span>{s.n}</span><span dir="auto">{s.title}</span><em>{s.count}</em><Icon n="chev" width={16} height={16} /></button></h3> : <h3 dir="auto">{s.title}</h3>}
            {on && <div className="cax-grid">{charts.map(questionCard)}{(rest.length > 0 || s.priv.length > 0) && writtenCard(s.id, rest, s.priv)}</div>}
          </section>; })}
        {removed.length > 0 && !word && <section className="cax-gone">
          <button type="button" aria-expanded={gone} onClick={() => setGone((v) => !v)}><span>{many(removed.length, 'question')} removed from the form{kept.length ? `, ${kept.length} with answers` : ', no answers'}</span><Icon n="chev" width={16} height={16} /></button>
          {gone && <div className="cax-gone-b">{kept.length > 0 && <div className="cax-grid">{kept.filter(charted).map(questionCard)}{kept.some((q) => !charted(q)) && writtenCard('gone', kept.filter((q) => !charted(q)), [])}</div>}
            {empty.length > 0 && <ul>{empty.map((q) => <li key={q.key} dir="auto">{q.label}</li>)}</ul>}</div>}
        </section>}
      </div>
    </div>

    {dialog === 'report' && <ReportDialog callId={callId} total={base.everyone} chosen={filtered ? cut?.data.total ?? null : null} filter={filter} filterText={filter.all.map(chipText)} onClose={() => setDialog('')} />}
    {dialog === 'target' && intake?.people && <IntakeSettings callId={callId} d={intake} onClose={() => setDialog('')} onSaved={(x) => { setIntake(x); setDialog(''); }} />}
    {reading && <AnswersPanel callId={callId} filter={filter as Filter} filtered={filtered} list={readable.map((q) => ({ key: q.key, label: q.label }))} at={reading} onAt={setReading} onClose={() => setReading(null)} />}
  </div>;
}
const sum = (x: Record<string, number>) => Object.values(x).reduce((a, b) => a + b, 0);

/** One clickable row per value: label, bar over a pale bar of the total, count, share. */
function Rows({ rows, max, of, bars, on, any, pick }: { rows: Row[]; max: number; of: number; bars: boolean; on: (v: string) => boolean; any: boolean; pick: (v: string) => void }) {
  return <ul className="cax-rows">{rows.map((r) => { const sel = on(r.value);
    return <li key={r.value}><button type="button" className={sel ? 'on' : any ? 'off' : ''} aria-pressed={sel} aria-label={`${r.label}, ${r.n} of ${of}. ${sel ? 'Stop filtering by this' : 'Filter by this'}`} onClick={() => pick(r.value)}>
      <span className="cax-l" dir="auto">{r.label}</span><span className="cax-t">{bars && <><i style={{ width: `${(r.all / max) * 100}%` }} /><b style={{ width: `${(r.n / max) * 100}%` }} /></>}</span>
      <strong>{num(r.n)}</strong><small>{pct(r.n, of)}</small></button></li>; })}</ul>;
}
/** Upright bars (ages, months): the filtered count over a pale bar of the total. */
function Columns({ cols, label, picked, pick }: { cols: { key: string; label: string; n: number; all: number }[]; label: string; picked: string; pick: (key: string, on: boolean) => void }) {
  if (!cols.length) return <p className="cax-quiet">No answer yet.</p>;
  const max = Math.max(1, ...cols.map((c) => c.all)), every = Math.ceil(cols.length / 8);
  return <div className="cax-cols" role="group" aria-label={label}>{cols.map((c, i) => { const on = picked === c.key;
    return <button key={c.key} type="button" className={on ? 'on' : picked ? 'off' : ''} aria-pressed={on} disabled={!c.all} aria-label={`${c.label}: ${c.n}`} title={`${c.label}: ${c.n}`} onClick={() => pick(c.key, on)}>
      <span className="cax-col"><i style={{ height: `${(c.all / max) * 100}%` }} /><b style={{ height: `${(c.n / max) * 100}%` }} /></span><small>{i % every ? '' : c.label}</small></button>; })}</div>;
}
function Histogram({ q, x, picked, pick }: { q: Extract<Q, { chart: 'histogram' }>; x: Extract<Q, { chart: 'histogram' }>; picked?: Leaf; pick: (from: number, to: number, on: boolean) => void }) {
  if (!q.bins.length) return <p className="cax-quiet">No answer yet.</p>;
  const one = q.bins.every((b) => b.from === b.to);
  return <>
    <dl className="an-stats"><div><dt>Lowest</dt><dd>{fmt(x.min)}</dd></div><div><dt>Median</dt><dd>{fmt(x.median)}</dd></div><div><dt>Average</dt><dd>{fmt(x.mean)}</dd></div><div><dt>Highest</dt><dd>{fmt(x.max)}</dd></div></dl>
    <Columns label={`${q.label}: distribution`} picked={picked?.op === 'between' ? `${picked.value}|${picked.value2}` : ''} cols={q.bins.map((b, i) => ({ key: `${b.from}|${b.to}`, label: one ? String(b.from) : `${fmt(b.from)}–${fmt(b.to)}`, all: b.n, n: x.bins[i]?.n ?? 0 }))}
      pick={(k, on) => { const [f, t] = k.split('|').map(Number); pick(f, t, on); }} /></>;
}

const dayIn = (iso: string | number, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const step = (k: string, n: number) => new Date(Date.parse(`${k}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);
/** One bar per day from the first application, with the room left until the closing date. */
function PerDay({ all, now, call, tz, picked, pick }: { all: { day: string; n: number }[]; now: { day: string; n: number }[]; call: Call; tz: string; picked: string; pick: (day: string, on: boolean) => void }) {
  const close = call.closesAt ? dayIn(call.closesAt, tz) : null;
  const first = all[0]?.day, last = all.at(-1)?.day;
  const series = useMemo(() => {
    if (!first || !last) return [];
    const today = dayIn(call.serverTime, tz), end = [close && close < today ? (close > last ? close : last) : today > last ? today : last][0];
    const a = new Map(all.map((x) => [x.day, x.n])), b = new Map(now.map((x) => [x.day, x.n]));
    const n = Math.min(366, days(first, end));
    return Array.from({ length: n + 1 }, (_, i) => { const k = step(first, i); return { day: k, all: a.get(k) ?? 0, n: b.get(k) ?? 0 }; });
  }, [all, now]);
  const max = Math.max(1, ...series.map((s) => s.all)), end = series.at(-1)?.day;
  // the blank days to the deadline, at the same scale as the bars but never more than six sevenths of the width
  const ahead = close && end && close > end ? Math.min(days(end, close), Math.max(4, series.length * 6)) : 0;
  return <article className="cax-card"><header className="cax-ch"><div><h3>Applications per day</h3><p>{tz === 'Africa/Casablanca' ? 'Morocco time' : tz}</p></div></header>
    {!series.length ? <p className="cax-quiet">No application yet.</p> : <div className="cax-days">
      <div role="group" aria-label="Applications per day">{series.map((s) => { const on = picked === s.day;
        return <button key={s.day} type="button" className={on ? 'on' : picked ? 'off' : ''} aria-pressed={on} disabled={!s.all} aria-label={`${DAY(s.day)}: ${s.n}`} title={`${DAY(s.day)}: ${s.n}`} onClick={() => pick(s.day, on)}>
          {series.length <= 12 && s.all > 0 && <small>{s.n}</small>}<span><i style={{ height: `${(s.all / max) * 100}%` }} /><b style={{ height: `${(s.n / max) * 100}%` }} /></span></button>; })}
        {ahead > 0 && <em style={{ flexGrow: ahead }} aria-hidden="true" />}</div>
      <p><span>{DAY(series[0].day)}</span><span>{close ? `${close >= dayIn(call.serverTime, tz) ? 'Closes' : 'Closed'} ${DAY(close)}` : DAY(end!)}</span></p></div>}
  </article>;
}

// ---------------------------------------------------------------- the call as a whole: not affected by the filter
/** The line at the top of Analytics while a call is open with a target: behind it, or on track. */
export function intakeNote(x: Pick<IntakeData, 'intake'> | null): { tone: 'warn' | 'ok'; icon: string; title: string; text: string } | null {
  const it = x?.intake;
  if (!it || !it.open || !it.target || it.forecast === null) return null;
  const days = it.daysLeft === null ? '' : ` with ${it.daysLeft} day${it.daysLeft === 1 ? '' : 's'} left`;
  if (it.forecast < it.target) return { tone: 'warn', icon: 'alert', title: `Behind target: about ${num(it.forecast)} applications by the deadline, target ${num(it.target)}`,
    text: `${num(it.total)} received so far at about ${num(it.pace)} a day${days}. Sharing the call again or reminding unfinished drafts can close the gap.` };
  return { tone: 'ok', icon: 'checkcircle', title: `On track: about ${num(it.forecast)} applications by the deadline, target ${num(it.target)}`, text: `${num(it.total)} received so far at about ${num(it.pace)} a day${days}.` };
}
function Cell({ label, value, sub }: { label: string; value: string; sub: string }) { return <div><dt>{label}</dt><dd>{value}</dd><small>{sub}</small></div>; }
function Intake({ call, d, it: { intake: it, settings: s }, funnel }: { call: Call; d: Data; it: IntakeData; funnel: Funnel | null }) {
  const at = new Date(call.serverTime).getTime();
  const stamp = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: call.timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const future = call.status === 'scheduled' && call.opensAt, live = ['open', 'paused'].includes(call.status);
  const recent = d.perDay.filter((x) => days(x.day, dayIn(at, d.timeZone)) < 7).slice(-2);
  const scale = Math.max(1, it.target ?? 0, it.forecast ?? 0, it.total);
  const alerts = (s.weekly || s.behind) && s.recipients.length;
  // the same wording as the header's "in 12 days", so the two always agree
  const left = future ? `Opens ${relative(call.opensAt, at)}` : live && call.closesAt ? (new Date(call.closesAt).getTime() > at ? relative(call.closesAt, at).replace(/^in /, '') : 'Over') : live ? 'No deadline' : call.closesAt && new Date(call.closesAt).getTime() < at ? 'Closed' : '—';
  return <section className="cax-intake" aria-label="Intake">
    <dl>
      <Cell label="Applications" value={num(it.total)} sub={funnel?.started ? `${pct(funnel.submitted, funnel.started)} of ${num(funnel.started)} started` : 'Nobody has started yet'} />
      <Cell label="Time left" value={left} sub={future ? stamp(call.opensAt!) : call.closesAt ? `${new Date(call.closesAt).getTime() > at ? 'Closes' : 'Closed'} ${stamp(call.closesAt)}` : ''} />
      <Cell label="Pace" value={it.open ? `${it.pace.toLocaleString('en-GB')} a day` : '—'} sub={recent.length ? recent.map((x) => `${num(x.n)} on ${DAY(x.day)}`).join(', ') : 'None in the last 7 days'} />
      <Cell label="Forecast" value={it.forecast === null ? '—' : `about ${num(it.forecast)}`} sub={it.forecast === null ? 'Only while the call is open' : 'at the deadline'} />
      {(it.target || !matchMedia('(max-width: 860px)').matches) && <Cell label="Target" value={it.target ? num(it.target) : 'Not set'}
        sub={[it.state === 'reached' ? 'Reached' : it.state === 'on_track' ? 'On track' : it.state === 'behind' ? `Behind${it.neededPerDay ? `, ${it.neededPerDay.toLocaleString('en-GB')} a day needed` : ''}` : it.state === 'closed' ? 'Not reached' : '', alerts ? 'Alerts on' : 'No alert emails'].filter(Boolean).join('. ')} />}
    </dl>
    <div className="cax-prog" role="img" aria-label={`${it.total} received${it.forecast !== null ? ` of about ${it.forecast} forecast` : ''}${it.target ? `, target ${it.target}` : ''}`}><span style={{ width: `${(it.total / scale) * 100}%` }} />{it.target ? <i style={{ left: `${(it.target / scale) * 100}%` }} /> : null}</div>
  </section>;
}
/** Each form step: how many reached it, and how many stopped there. */
function DropOff({ f, callId }: { f: Funnel; callId: string }) {
  const W = (n: number) => `${(n / Math.max(1, f.started)) * 100}%`;
  const big = (n: number) => n > 0 && n >= f.drafts * 0.2;
  const worst = f.steps.map((s, i) => ({ i: i + 1, n: s.here })).sort((a, b) => b.n - a.n).slice(0, 2).filter((s) => big(s.n)).sort((a, b) => a.i - b.i);
  const looked = f.looked > 0 ? ` ${num(f.looked)} more opened the form without answering.` : '';
  const why = !f.drafts ? '' : worst.length ? `${num(worst.reduce((a, s) => a + s.n, 0))} of them stopped on step ${worst.map((s) => s.i).join(' or step ')}.` : 'They stopped on many different steps.';
  return <section className="cax-card cax-drop" aria-label="Where people stop">
    <header><div><h2>{!f.started ? 'Nobody has started the form yet' : !f.drafts ? `Everyone who started has sent their application` : `${num(f.drafts)} of ${num(f.started)} ${f.started === 1 ? 'person' : 'people'} started but did not send`}</h2>{(why || looked) && <p>{why}{looked}</p>}</div>
      <Link to={`/studio/apply/calls/${callId}/form`} className="btn">Edit form</Link></header>
    {f.started > 0 && <>
      <div className="cax-dh"><span>Form step</span><span><i className="go" />Went on<i className="stop" />Stopped here</span><span>Reached</span><span>Stopped</span></div>
      <ol>{f.steps.map((s, i) => <li key={s.key}>
        <span className="cax-dl"><i>{i + 1}</i><bdi>{s.label}</bdi></span>
        <span className="cax-db" aria-hidden="true"><i className="go" style={{ width: W(s.reached - s.here) }} /><i className="stop" style={{ width: W(s.here) }} /></span>
        <span className="cax-dr"><span className="sr-only">Reached: </span><b>{num(s.reached)}</b><small>{pct(s.reached, f.started)}</small></span>
        <span className={`cax-ds${big(s.here) ? ' big' : ''}`}>{num(s.here)}<span> stopped here</span></span></li>)}
        <li className="cax-dz"><span className="cax-dl"><i />Submitted</span><span className="cax-db" aria-hidden="true"><i className="sent" style={{ width: W(f.submitted) }} /></span><span className="cax-dr"><b>{num(f.submitted)}</b><small>{pct(f.submitted, f.started)}</small></span><span className="cax-ds" /></li></ol></>}
  </section>;
}
/** What the team can act on now. */
function ToDo({ d, call, intake, show, onTarget }: { d: Data; call: Call; intake: IntakeData | null; show: (eligibility: string) => void; onTarget?: () => void }) {
  const s = intake?.settings, noTarget = !s?.target, noAlerts = !(s && (s.weekly || s.behind) && s.recipients.length);
  const rows: { k: string; title: string; sub: string; go: ReactNode }[] = [];
  for (const [k, what, sub] of [['ineligible', 'ineligible', 'Check before you reject'], ['needs_review', 'to check', 'Eligibility is not certain'], ['not_assessed', 'not assessed', 'Eligibility is not decided yet']] as const) {
    const n = d.todo[k] ?? 0;
    if (n) rows.push({ k, title: `${num(n)} ${what}`, sub, go: <button type="button" className="btn" aria-label={`Show the applications: ${num(n)} ${what}`} onClick={() => show(k)}>Show</button> });
  }
  if (onTarget && ['open', 'scheduled', 'paused'].includes(call.status) && (noTarget || noAlerts)) rows.push({ k: 'target', title: noTarget && noAlerts ? 'No target or alerts' : noTarget ? 'No target' : 'No alerts', sub: noTarget && noAlerts ? 'Set both in one place' : noTarget ? 'How many applications do you aim for?' : 'Get a weekly email with the counts', go: <button type="button" className="btn" onClick={onTarget}>Target &amp; alerts</button> });
  else if (onTarget) rows.push({ k: 'target', title: 'Target and alerts', sub: 'Change the target or who gets emails', go: <button type="button" className="btn cax-phone" onClick={onTarget}>Change</button> });
  const real = rows.filter((r) => r.k !== 'target' || r.title !== 'Target and alerts');
  return <section className="cax-card cax-todo" aria-label="To do"><h2>To do</h2>
    {!real.length && <p className="cax-quiet">Nothing to do right now.</p>}
    <ul>{rows.map((r) => <li key={r.k} className={real.includes(r) ? '' : 'cax-phone'}><div><b>{r.title}</b><small>{r.sub}</small></div>{r.go}</li>)}</ul></section>;
}
