// AFCD Apply → a call's Analytics tab. Every question of the form gets a chart that fits its type, computed on the
// server over the applications the filter selects. Clicking a value (a city, an option, an age, a month, a stage) adds
// it to that one shared filter, so every chart updates together; clicking it again takes it out. "Open these
// applications" shows exactly the same set in the Applicants table. Only counts reach the browser here.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, post, ApiError } from '../api.ts';
import { ReportDialog } from './ReportDialog.tsx';
import { Icon, navigate } from '../ui.tsx';
import { StatusBadge } from './badges.tsx';
import { BAR, ELIGIBILITY_STATES, STAGES, type StageKey } from '../../server/modules/apply/stages.ts';
import './analytics.css';
import { ChartSwitch, Pie, colourOf } from './Pie.tsx';
import { IntakePanel } from './Monitoring.tsx';
import { AnswersDialog, CardMenu, CrossView, type CardQ } from './CardExtras.tsx';
import './cardextras.css';
import { Stats } from './kit.tsx';

type Leaf = { key: string; op: string; value?: string | number | string[]; value2?: string | number };
type Group = { all: Leaf[] };
type Bucket = { value: string; label: string; n: number };
type Q = { key: string; label: string; kind: string; type?: string; page?: string; removed?: boolean; answered: number; missing: number } & (
  | { chart: 'bars'; multi: boolean; buckets: Bucket[]; other: number }
  | { chart: 'histogram'; min: number | null; max: number | null; mean: number | null; median: number | null; bins: { from: number; to: number; n: number }[] }
  | { chart: 'months'; months: { month: string; n: number }[] }
  | { chart: 'top'; top: { value: string; n: number }[]; distinct: number }
  | { chart: 'count' });
type Data = { total: number; everyone: number; drafts: number; byStatus: Record<string, number>; byEligibility: Record<string, number>; byLang: Record<string, number>;
  perDay: { day: string; n: number }[]; decided: number; acceptance: number | null; score: { mean: number | null; n: number }; timeZone: string; questions: Q[] };

const STAGE_LIST: [string, string][] = Object.entries(STAGES).map(([k, d]) => [k, d.label]);
const ELIG: [string, string][] = Object.entries(ELIGIBILITY_STATES).map(([k, d]) => [k, d.label]);
const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const MONTH = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '—');
const fmt = (x: number | null, d = 1) => (x === null || x === undefined ? '—' : Number.isInteger(x) ? String(x) : x.toFixed(d));
const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);

export function CallAnalytics({ callId }: { callId: string }) {
  const store = `afcd-analytics:${callId}`;
  const [filter, setFilter] = useState<Group>(() => { try { const s = localStorage.getItem(store); if (s) return JSON.parse(s); } catch { /* none kept */ } return { all: [] }; });
  const [data, setData] = useState<Data | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  // the filter bar stays in view just under the call's own sticky header, whatever that header's height
  const [stick, setStick] = useState(64);
  useEffect(() => {
    const h = document.querySelector('.cw-head'); if (!h) return;
    const fit = () => { const cs = getComputedStyle(h); setStick(cs.position === 'sticky' ? (parseFloat(cs.top) || 0) + h.getBoundingClientRect().height + 8 : 64); };
    fit(); const ro = new ResizeObserver(fit); ro.observe(h); return () => ro.disconnect();
  }, []);
  useEffect(() => { try { localStorage.setItem(store, JSON.stringify(filter)); } catch { /* ignore */ } }, [filter]);
  // pie or bars, chosen per question and remembered in this browser
  const modeStore = `afcd-analytics-chart:${callId}`;
  const [modes, setModes] = useState<Record<string, 'pie' | 'bars'>>(() => { try { return JSON.parse(localStorage.getItem(modeStore) || '{}'); } catch { return {}; } });
  const setMode = (k: string, m: 'pie' | 'bars') => setModes((x) => { const n = { ...x, [k]: m }; try { localStorage.setItem(modeStore, JSON.stringify(n)); } catch { /* private mode */ } return n; });
  /** one answer each (yes/no, one choice): a pie by default when it has few options; several answers: bars only */
  const pieable = (q: Q) => q.chart === 'bars' && !q.multi;
  // card extras: one question split by another, and the written answers of a text question
  const [splits, setSplits] = useState<Record<string, string | null>>({});
  const [reading, setReading] = useState<CardQ | null>(null);
  const [reporting, setReporting] = useState(false);
  const modeOf = (q: Q): 'pie' | 'bars' => (!pieable(q) ? 'bars' : modes[q.key] ?? (q.chart === 'bars' && q.buckets.length <= 8 ? 'pie' : 'bars'));
  useEffect(() => {
    const n = ++seq.current; setBusy(true);
    const t = setTimeout(() => {
      post<Data>(`/apply/calls/${callId}/analytics`, { filter }).then((d) => { if (n === seq.current) { setData(d); setErr(''); setBusy(false); } })
        .catch((e) => { if (n === seq.current) { setErr(errText(e)); setBusy(false); } });
    }, 120);
    return () => clearTimeout(t);
  }, [callId, JSON.stringify(filter)]);

  // ------------------------------------------------------------ the shared filter
  const leafOf = (key: string) => filter.all.find((l) => l.key === key);
  const setLeaf = (key: string, leaf: Leaf | null) => setFilter((f) => ({ all: [...f.all.filter((l) => l.key !== key), ...(leaf ? [leaf] : [])] }));
  /** a value of a choice question: several values of one question combine with OR */
  const toggleValue = (key: string, op: 'is_any' | 'includes_any', v: string) => {
    const cur = leafOf(key); const vals = Array.isArray(cur?.value) ? cur!.value as string[] : [];
    const next = vals.includes(v) ? vals.filter((x) => x !== v) : [...vals, v];
    setLeaf(key, next.length ? { key, op, value: next } : null);
  };
  const isOn = (key: string, v: string) => { const l = leafOf(key); return !!l && (Array.isArray(l.value) ? l.value.includes(v) : String(l.value) === v || (l.op === 'is_true' && v === 'true') || (l.op === 'is_false' && v === 'false')); };
  const openInTable = () => {
    const k = `afcd-responses:${callId}`;
    try { const cur = JSON.parse(localStorage.getItem(k) ?? 'null'); localStorage.setItem(k, JSON.stringify({ ...(cur ?? {}), filter, stage: 'all' })); } catch { /* the table opens with its default view */ }
    navigate(`/studio/apply/calls/${callId}/applicants?view=table`);
  };
  const qByKey = useMemo(() => new Map((data?.questions ?? []).map((q) => [q.key, q])), [data]);
  const chipText = (l: Leaf) => {
    const sys: Record<string, string> = { $status: 'Stage', $eligibility: 'Eligibility', $lang: 'Language', $submitted: 'Submitted' };
    const q = qByKey.get(l.key); const name = sys[l.key] ?? q?.label ?? l.key;
    const lab = (v: string) => (l.key === '$status' ? STAGE_LIST.find((s) => s[0] === v)?.[1] : l.key === '$eligibility' ? ELIG.find((s) => s[0] === v)?.[1] : l.key === '$lang' ? LANG[v]
      : q && q.chart === 'bars' ? q.buckets.find((b) => b.value === v)?.label : undefined) ?? v;
    if (l.op === 'is_true' || l.op === 'is_false') return `${name}: ${l.op === 'is_true' ? 'Yes' : 'No'}`;
    if (l.op === 'between') return `${name}: ${l.key === '$submitted' || q?.chart === 'months' ? MONTH(String(l.value).slice(0, 7)) : l.value === l.value2 ? l.value : `${l.value} to ${l.value2}`}`;
    return `${name}: ${Array.isArray(l.value) ? l.value.map(lab).join(' or ') : l.value}`;
  };

  if (err && !data) return <section className="card an-pad"><div className="notice n-warn"><div>{err}</div></div></section>;
  if (!data) return <section className="card an-pad"><div className="an-skel">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: i ? 160 : 70 }} />)}</div></section>;
  const d = data, filtered = filter.all.length > 0;
  return <div className="an">
    {/* the filter every chart shares */}
    <div className={`an-filter${filtered ? ' on' : ''}`} style={{ top: stick }} aria-live="polite">
      <span className="an-count"><b>{d.total.toLocaleString('en-GB')}</b>{filtered ? ` of ${d.everyone.toLocaleString('en-GB')}` : ''} application{d.total === 1 ? '' : 's'}{busy && <i className="an-spin" aria-hidden="true" />}</span>
      {filtered ? <>
        <span className="an-chips">{filter.all.map((l) => <button key={l.key} type="button" className="an-chip" onClick={() => setLeaf(l.key, null)} title="Remove this filter">{chipText(l)}<Icon n="x" width={12} height={12} /></button>)}</span>
        <button type="button" className="an-link" onClick={() => setFilter({ all: [] })}>Clear all</button>
        <span className="an-sp" />
        <button type="button" className="btn btn-sm" onClick={() => setReporting(true)}>Report…</button>
        <button type="button" className="btn btn-sm btn-primary" onClick={openInTable}>Open these applications</button>
      </> : <><span className="an-hint">Click any bar or value to filter every chart by it.</span><span className="an-sp" /><button type="button" className="btn btn-sm" onClick={() => setReporting(true)} title="PDF, Word or Excel">Report…</button></>}
    </div>
    {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}

    <IntakePanel callId={callId} />
    <FunnelPanel callId={callId} />

    {/* the call at a glance */}
    <div className="an-kpis-w"><Stats label="This call" items={[
      { label: 'Applications', n: d.total.toLocaleString('en-GB'), sub: filtered ? `of ${d.everyone} in this call` : d.drafts ? `${d.drafts} more started, not submitted` : 'Submitted', tone: 'info', icon: 'inbox' },
      { label: 'Selected', n: d.byStatus.selected ?? 0, sub: d.acceptance === null ? 'No decision yet' : `${Math.round(d.acceptance * 100)}% of ${d.decided} decided`, tone: 'ok', icon: 'checkcircle', meter: (d.acceptance ?? 0) * 100 },
      { label: 'Shortlisted', n: (d.byStatus.shortlisted ?? 0) + (d.byStatus.interview ?? 0), sub: d.byStatus.interview ? `${d.byStatus.interview} at interview` : 'Including interviews', tone: 'violet', icon: 'layers' },
      { label: 'Average score', n: d.score.mean === null ? '—' : d.score.mean.toFixed(1), sub: d.score.n ? `${d.score.n} reviewed, out of 100` : 'No final review yet', tone: 'warn', icon: 'spark', meter: d.score.mean ?? 0 },
    ]} />
    </div>
    <section className="card an-card an-wide"><header><h3>Applications per day</h3><small>{d.timeZone === 'Africa/Casablanca' ? 'Morocco time' : d.timeZone}</small></header>
      <Trend days={d.perDay} onPick={(day) => setLeaf('$submitted', leafOf('$submitted')?.value === day ? null : { key: '$submitted', op: 'between', value: day, value2: day })} picked={String(leafOf('$submitted')?.value ?? '')} /></section>

    <div className="an-grid">
      <section className="card an-card an-wide"><header><h3>Stage</h3><small>Where each application is now</small></header>
        <div className="an-stack" role="group" aria-label="Applications by stage">{STAGE_LIST.filter(([k]) => d.byStatus[k]).map(([k, l]) => <button key={k} type="button" className={`an-seg${isOn('$status', k) ? ' on' : ''}`}
          style={{ flexGrow: d.byStatus[k], background: BAR[STAGES[k as StageKey].tone] }} onClick={() => toggleValue('$status', 'is_any', k)} title={`${l}: ${d.byStatus[k]} (${pct(d.byStatus[k], d.total)})`}><span className="sr-only">{l}</span></button>)}</div>
        <ul className="an-legend">{STAGE_LIST.filter(([k]) => d.byStatus[k]).map(([k]) => <li key={k}><button type="button" className={isOn('$status', k) ? 'on' : ''} onClick={() => toggleValue('$status', 'is_any', k)}>
          <StatusBadge category="stage" status={k} size="sm" /><b>{d.byStatus[k]}</b><small>{pct(d.byStatus[k], d.total)}</small></button></li>)}</ul>
      </section>
      <section className="card an-card"><header><h3>Eligibility</h3></header>
        <Bars rows={ELIG.map(([v, l]) => ({ value: v, label: l, n: d.byEligibility[v] ?? 0 }))} of={d.total} on={(v) => isOn('$eligibility', v)} pick={(v) => toggleValue('$eligibility', 'is_any', v)} /></section>
      <section className="card an-card"><header><h3>Language of the form</h3></header>
        <Bars rows={['en', 'fr', 'ar'].map((v) => ({ value: v, label: LANG[v], n: d.byLang[v] ?? 0 }))} of={d.total} on={(v) => isOn('$lang', v)} pick={(v) => toggleValue('$lang', 'is_any', v)} /></section>
    </div>

    <h2 className="an-h">Answers, question by question</h2>
    <div className="an-grid">
      {d.questions.map((q) => <section key={q.key} className={`card an-card${q.chart === 'histogram' || q.chart === 'months' ? ' an-wide' : ''}`}>
        <header className="an-qh"><div><h3>{q.label}{q.removed && <small className="an-tag">removed from the form</small>}</h3>
          <small><b>{q.answered.toLocaleString('en-GB')}</b> answer{q.answered === 1 ? '' : 's'}{q.missing ? ` · ${q.missing} without an answer` : ''}{q.page ? ` · ${q.page}` : ''}</small></div>
          <span className="cx-tools">{pieable(q) && !splits[q.key] && <ChartSwitch mode={modeOf(q)} set={(m) => setMode(q.key, m)} label={q.label} />}
            <CardMenu q={q as CardQ} mode={modeOf(q)} subtitle={filtered ? `filtered: ${filter.all.map(chipText).join(', ')}` : ''}
              splitOptions={q.chart === 'bars' ? d.questions.filter((x) => x.chart === 'bars' && x.key !== q.key).map((x) => ({ key: x.key, label: x.label })) : []}
              split={splits[q.key] ?? null} onSplit={(k) => setSplits((x) => ({ ...x, [q.key]: k }))}
              onRead={q.chart === 'count' && q.kind === 'text' ? () => setReading(q as CardQ) : undefined} /></span></header>
        {splits[q.key] ? <CrossView callId={callId} filter={filter as never} a={q.key} b={splits[q.key]!} /> : <>
        {q.chart === 'bars' && (() => {
          const pick = (v: string) => (q.kind === 'bool' ? setLeaf(q.key, isOn(q.key, v) ? null : { key: q.key, op: v === 'true' ? 'is_true' : 'is_false' }) : toggleValue(q.key, q.multi ? 'includes_any' : 'is_any', v));
          return modeOf(q) === 'pie' ? <Pie rows={q.buckets} of={q.answered} on={(v) => isOn(q.key, v)} pick={pick} title={q.label} />
            : <Bars rows={q.buckets} of={q.answered} on={(v) => isOn(q.key, v)} pick={pick} colours />;
        })()}
        {q.chart === 'bars' && <>
          {q.multi && <p className="an-note">People could choose several answers, so the percentages add up to more than 100%.</p>}
          {q.other > 0 && <p className="an-note">{q.other} other answers not shown.</p>}</>}
        {q.chart === 'top' && <>
          <Bars rows={q.top.map((t) => ({ value: t.value, label: t.value, n: t.n }))} of={q.answered} on={(v) => isOn(q.key, v)}
            pick={(v) => setLeaf(q.key, isOn(q.key, v) ? null : { key: q.key, op: 'is', value: v })} colours />
          {q.distinct > q.top.length && <p className="an-note">{q.distinct} different answers; the {q.top.length} most frequent are shown.</p>}</>}
        {q.chart === 'histogram' && <Histogram q={q} picked={leafOf(q.key)} pick={(from, to) => { const l = leafOf(q.key); setLeaf(q.key, l && l.value === from && l.value2 === to ? null : { key: q.key, op: 'between', value: from, value2: to }); }} />}
        {q.chart === 'months' && <Months q={q} picked={String(leafOf(q.key)?.value ?? '').slice(0, 7)} pick={(m) => { const l = leafOf(q.key); setLeaf(q.key, l && String(l.value).startsWith(m) ? null : { key: q.key, op: 'between', value: `${m}-01`, value2: `${m}-31` }); }} />}
        {q.chart === 'count' && <div className="an-countq"><Meter n={q.answered} of={q.answered + q.missing} />
          <button type="button" className="an-link" onClick={() => setLeaf(q.key, leafOf(q.key) ? null : { key: q.key, op: 'not_empty' })}>{leafOf(q.key) ? 'Stop filtering on this' : 'Only applications that answered'}</button>
          <small className="muted">{q.type === 'file' ? 'Files open from each application.' : q.kind === 'text' ? <button type="button" className="an-link" onClick={() => setReading(q as CardQ)}>Read the answers here</button> : 'Written answers are read in the applications themselves.'}</small></div>}
        </>}
      </section>)}
      {!d.questions.length && <section className="card an-card an-wide"><p className="muted">This call’s form has no published questions yet.</p></section>}
    </div>
    {reporting && <ReportDialog callId={callId} filter={filter} filterText={filter.all.map(chipText)} onClose={() => setReporting(false)} />}
    {reading && <AnswersDialog callId={callId} filter={filter as never} q={reading} onClose={() => setReading(null)} />}
  </div>;
}

function Bars({ rows, of, on, pick, colours }: { rows: Bucket[]; of: number; on: (v: string) => boolean; pick: (v: string) => void; colours?: boolean }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return <ul className={`an-bars${colours ? ' an-col-bars' : ''}`}>{rows.map((r, i) => <li key={r.value}><button type="button" className={on(r.value) ? 'on' : ''} aria-pressed={on(r.value)} onClick={() => pick(r.value)} title={`Filter by “${r.label}”`}>
    <span className="an-bl">{r.label}</span><span className="an-track"><span style={{ width: `${(r.n / max) * 100}%`, ...(colours ? { background: colourOf(i) } : {}) }} /></span><b>{r.n}</b><small>{pct(r.n, of)}</small></button></li>)}</ul>;
}
function Meter({ n, of }: { n: number; of: number }) {
  return <div className="an-meter"><span className="an-track"><span style={{ width: `${of ? (n / of) * 100 : 0}%` }} /></span><b>{pct(n, of)}</b></div>;
}
function Histogram({ q, picked, pick }: { q: Extract<Q, { chart: 'histogram' }>; picked?: Leaf; pick: (from: number, to: number) => void }) {
  if (!q.bins.length) return <p className="muted">No number given yet.</p>;
  const max = Math.max(1, ...q.bins.map((b) => b.n)); const one = q.bins.every((b) => b.from === b.to);
  return <>
    <dl className="an-stats"><div><dt>Lowest</dt><dd>{fmt(q.min)}</dd></div><div><dt>Median</dt><dd>{fmt(q.median)}</dd></div><div><dt>Average</dt><dd>{fmt(q.mean)}</dd></div><div><dt>Highest</dt><dd>{fmt(q.max)}</dd></div></dl>
    <div className="an-hist" role="group" aria-label={`${q.label}: distribution`}>{q.bins.map((b) => { const on = !!picked && picked.value === b.from && picked.value2 === b.to;
      return <button key={b.from} type="button" className={on ? 'on' : ''} aria-pressed={on} disabled={!b.n && !on} onClick={() => pick(b.from, b.to)} title={`${one ? b.from : `${fmt(b.from)} to ${fmt(b.to)}`}: ${b.n}`}>
        <span className="an-col"><span style={{ height: `${(b.n / max) * 100}%` }} /></span><small>{one ? b.from : fmt(b.from, 0)}</small></button>; })}</div>
  </>;
}
function Months({ q, picked, pick }: { q: Extract<Q, { chart: 'months' }>; picked: string; pick: (m: string) => void }) {
  if (!q.months.length) return <p className="muted">No date given yet.</p>;
  const max = Math.max(1, ...q.months.map((m) => m.n));
  return <div className="an-hist" role="group" aria-label={`${q.label}: by month`}>{q.months.map((m) => <button key={m.month} type="button" className={picked === m.month ? 'on' : ''} aria-pressed={picked === m.month} disabled={!m.n && picked !== m.month} onClick={() => pick(m.month)} title={`${MONTH(m.month)}: ${m.n}`}>
    <span className="an-col"><span style={{ height: `${(m.n / max) * 100}%` }} /></span><small>{MONTH(m.month)}</small></button>)}</div>;
}
/** One bar per day from the first application to the last (days without one show as gaps). */
function Trend({ days, picked, onPick }: { days: { day: string; n: number }[]; picked: string; onPick: (day: string) => void }) {
  const series = useMemo(() => {
    if (!days.length) return [];
    const out: { day: string; n: number }[] = []; const by = new Map(days.map((x) => [x.day, x.n]));
    const start = new Date(`${days[0].day}T12:00:00Z`), end = new Date(`${days[days.length - 1].day}T12:00:00Z`);
    for (let t = start.getTime(), i = 0; t <= end.getTime() && i < 400; t += 86400000, i++) { const k = new Date(t).toISOString().slice(0, 10); out.push({ day: k, n: by.get(k) ?? 0 }); }
    return out;
  }, [days]);
  if (!series.length) return <p className="muted">No application yet.</p>;
  const max = Math.max(1, ...series.map((s) => s.n)); const total = series.reduce((s, x) => s + x.n, 0);
  const lab = (k: string) => new Date(`${k}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const peak = series.reduce((a, b) => (b.n > a.n ? b : a));
  return <>
    <div className="an-trend" role="group" aria-label="Applications per day">{series.map((s) => <button key={s.day} type="button" className={picked === s.day ? 'on' : ''} aria-pressed={picked === s.day} disabled={!s.n}
      onClick={() => onPick(s.day)} title={`${lab(s.day)}: ${s.n}`}><span style={{ height: `${(s.n / max) * 100}%` }} /></button>)}</div>
    <div className="an-axis"><span>{lab(series[0].day)}</span><span>Busiest day: {lab(peak.day)}, {peak.n}</span><span>{lab(series[series.length - 1].day)}</span></div>
    <p className="an-note">{total} applications over {series.length} day{series.length === 1 ? '' : 's'}. Click a day to filter by it.</p>
  </>;
}

// ---------------------------------------------------------------- Where applicants stop
type Funnel = { started: number; looked: number; drafts: number; submitted: number; steps: { key: string; label: string; reached: number; here: number }[] };
/** Each form page in order: how many people reached it, and how many drafts are on it now. Not affected by the filter. */
function FunnelPanel({ callId }: { callId: string }) {
  const [f, setF] = useState<Funnel | null>(null);
  useEffect(() => { api<Funnel>(`/apply/calls/${callId}/analytics/funnel`).then(setF).catch(() => setF(null)); }, [callId]);
  if (!f || (!f.started && !f.looked)) return null;
  const rows = [...f.steps.map((s) => ({ ...s, done: false })), { key: '$submitted', label: 'Submitted', reached: f.submitted, here: 0, done: true }];
  return <section className="card an-card an-wide fn" aria-label="Where applicants stop">
    <header><h3>Where applicants stop</h3>
      <small>{f.started.toLocaleString('en-GB')} started the form: {f.submitted.toLocaleString('en-GB')} submitted, {f.drafts.toLocaleString('en-GB')} drafts not submitted yet.{f.looked > 0 && ` ${f.looked.toLocaleString('en-GB')} more opened it without answering (not counted below).`} All drafts and applications of this call, whatever the filter.</small></header>
    <ol className="fn-list">{rows.map((r, i) => {
      const lost = i > 0 ? rows[i - 1].reached - r.reached : 0;
      return <li key={r.key} className={r.done ? 'fn-done' : ''}>
        <span className="fn-step">{r.done ? <Icon n="checkcircle" /> : i + 1}</span>
        <span className="fn-label">{r.label}</span>
        <span className="fn-bar" aria-hidden="true"><i style={{ width: `${(r.reached / Math.max(1, f.started)) * 100}%` }} /></span>
        <span className="fn-n"><b>{r.reached.toLocaleString('en-GB')}</b> <small>{pct(r.reached, f.started)}</small></span>
        <span className="fn-here">{r.done ? '' : r.here ? `${r.here} draft${r.here === 1 ? '' : 's'} here` : '—'}{lost > 0 && <small> · −{lost} from the step before</small>}</span>
      </li>;
    })}</ol>
  </section>;
}
