// AFCD Apply → reviews. Managers: rubric (criteria, weights, scales, mode, blind), assignments and progress in each
// call's Reviews tab. Reviewers: their own assignments only, a conflict-of-interest declaration first, then a blind view of the
// application and the scoring form (draft, then final and locked).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, post, put, ApiError } from '../api.ts';
import { radioKeys, radioTab } from '../focus.ts';
import { Icon, Link, Modal, ago, fmtDate, useCan, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import type { Answers, Field, FormDef } from '../../server/modules/apply/engine.ts';
import { FIELD_TYPES, evaluate, optionLabel, t } from '../../server/modules/apply/engine.ts';
import { APP_STATUS, EligBadge } from './Submissions.tsx';
import './evaluation.css';
import { StatusBadge } from './badges.tsx';
import { Attention, ChipTitle, Empty, Stats, type Tone } from './kit.tsx';

type Criterion = { id: string; label: string; description?: string; weight: number; min: number; max: number; commentRequired?: boolean };
type Settings = { mode: 'single' | 'double' | 'committee' | 'panel' | 'consensus'; reviewersPerApplication: number; blind: boolean; disagreementPoints: number };
const MODES: [Settings['mode'], string][] = [['single', 'One reviewer'], ['double', 'Two reviewers'], ['committee', 'Committee'], ['panel', 'Panel'], ['consensus', 'Consensus (panel, then agreement)']];
export const pts = (bp: number | null | undefined) => (bp === null || bp === undefined ? '—' : (bp / 100).toFixed(1));
const errText = (e: unknown) => (e instanceof ApiError && e.details?.length ? `${e.message} ${e.details.map((d) => d.message).join(' ')}` : (e as Error).message);

export function CallPicker({ value, onChange, withSubmissions = true }: { value: string; onChange: (v: string) => void; withSubmissions?: boolean }) {
  const [calls, setCalls] = useState<{ id: string; reference: string; title: string; status: string }[]>([]);
  useEffect(() => { api('/apply/calls').then((r) => { const list = r.filter((c: { status: string }) => !withSubmissions || ['open', 'paused', 'closed', 'under_evaluation', 'completed'].includes(c.status)); setCalls(list); if (!value && list[0]) onChange(list[0].id); }).catch(() => {}); }, []);
  return <select className="select ev-pick" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Call">{!calls.length && <option value="">No call has applications yet</option>}{calls.map((c) => <option key={c.id} value={c.id}>{c.reference} · {c.title}</option>)}</select>;
}

/** A call's Reviews tab: who reviews what and how far they are, and the scoring rubric. */
export function CallReviews({ callId }: { callId: string }) {
  const [tab, setTab] = useState(() => { const q = new URLSearchParams(location.search).get('tab'); return q === 'rubric' || q === 'ranking' ? q : 'progress'; });
  // whether reviewers can score yet: the rubric must be published; how many applications already wait for it
  const [state, setState] = useState<{ published: boolean; waiting: number } | null>(null);
  const check = useCallback(() => Promise.all([api(`/apply/calls/${callId}/rubric`), api<Prog>(`/apply/calls/${callId}/evaluation`).catch(() => null)])
    .then(([r, p]) => setState({ published: !!r.publishedVersionId, waiting: p ? p.applications.filter((a) => a.reviews.length > 0).length : 0 })).catch(() => {}), [callId]);
  useEffect(() => { void check(); }, [check]);
  return <>
  {state && !state.published && <Attention tone="violet" icon="eye"
    title={state.waiting ? 'Reviewers are waiting: the scoring rubric isn’t published' : 'Publish the scoring rubric before reviews start'}
    action={tab !== 'rubric' ? <button type="button" className="btn btn-primary" onClick={() => setTab('rubric')}>Open the rubric</button> : undefined}>
    {state.waiting ? `${state.waiting} application${state.waiting === 1 ? ' is' : 's are'} assigned, but nobody can score until you publish the criteria.` : 'Reviewers score each application on these criteria. Set them and their weights, then publish.'}
  </Attention>}
  <section className="card ev-card">
    <div className="ev-bar"><div className="in-tabs ev-tabs" role="tablist">{[['progress', 'Reviewers & progress'], ['ranking', 'Ranking'], ['rubric', 'Scoring rubric']].map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div></div>
    {tab === 'rubric' ? <RubricEditor key={callId} callId={callId} onPublished={check} /> : tab === 'ranking' ? <Ranking key={callId} callId={callId} /> : <Progress key={callId} callId={callId} />}
  </section></>;
}

export type Mine = { id: string; status: string; reference: string; callId?: string; callTitle: string; createdAt: string; updatedAt?: string; reviewStatus: string | null; scored?: number; criteria?: number };
type MyRubric = { callId: string; callTitle: string; criteria: { label: string; weight: number; min: number; max: number }[]; reviewers: number; disagreement: number; blind: boolean };
const mineLabel = (r: Mine) => r.status === 'conflict' ? 'Conflict declared' : r.status === 'final' ? 'Final' : r.reviewStatus === 'draft' ? 'Draft saved' : r.status === 'in_progress' ? 'Started' : 'To do';
const isDone = (r: Mine) => ['final', 'conflict'].includes(r.status);

/** What My reviews sums up: counts, what is left, and the review to pick up first (the one last worked on, else the oldest not started). */
export function reviewProgress(rows: Mine[]) {
  const open = rows.filter((r) => !isDone(r));
  const started = open.filter((r) => mineLabel(r) !== 'To do');
  const notStarted = open.filter((r) => mineLabel(r) === 'To do');
  const last = (r: Mine) => new Date(r.updatedAt ?? r.createdAt).getTime();
  const next = [...started].sort((a, b) => last(b) - last(a))[0] ?? [...notStarted].sort((a, b) => last(a) - last(b))[0] ?? null;
  const calls = [...new Set(open.map((r) => r.callTitle))];
  return { total: rows.length, done: rows.length - open.length, left: open.length, started: started.length, notStarted: notStarted.length, next, oneCall: calls.length === 1 ? calls[0] : null };
}

/** Reviews assigned to the signed-in user, across calls. Blind calls show the reference only. */
export function MyReviewsPage() {
  const [rows, setRows] = useState<Mine[] | null>(null); const [rubrics, setRubrics] = useState<MyRubric[]>([]);
  useEffect(() => { api<Mine[]>('/apply/my-reviews').then(setRows).catch(() => setRows([])); api<MyRubric[]>('/apply/my-reviews/rubrics').then(setRubrics).catch(() => {}); }, []);
  const p = reviewProgress(rows ?? []);
  const open = (rows ?? []).filter((r) => !isDone(r)); const done = (rows ?? []).filter(isDone);
  const blind = rubrics.some((r) => r.blind);
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
  const conflictNote = <section className="card mr-side"><h2>Know this applicant?</h2><p>If you recognise someone, declare a conflict when the application opens. It goes to another reviewer and nobody sees why.</p></section>;
  return <div className="mr2">
    <div className="page-h"><div><small className="apo2-eyebrow">Applications</small><h1>My reviews</h1><p>Applications assigned to you. You confirm you have no conflict of interest before each one opens.</p></div>
      {p.next && <Link className="btn btn-primary" to={`/studio/apply/reviews/${p.next.id}`}>{mineLabel(p.next) === 'To do' ? 'Start the next review' : 'Continue where I stopped'} →</Link>}</div>
    {!rows ? <Loading /> : !rows.length ? <div className="mr2-cols"><Empty icon="checkcircle" tone="ok" title="Nothing assigned to you">When a manager assigns you applications to review, they appear here.</Empty><aside>{conflictNote}</aside></div> : <div className="mr2-cols">
      <div className="mr2-main">
        <section className="card mr2-prog">
          <div className="mr2-ring" style={{ '--p': pct } as React.CSSProperties} role="img" aria-label={`${p.done} of ${p.total} reviews finished`}><span><b>{p.done}</b>/{p.total}</span></div>
          <div className="mr2-pt"><b>{p.left ? `${p.left} review${p.left === 1 ? '' : 's'} left${p.oneCall ? ` for ${p.oneCall}` : ''}` : 'All your reviews are finished'}</b>
            <small>{blind ? 'Blind review: names and contact details are hidden' : 'Scores are saved as you go; a review is locked once final'}</small></div>
          <dl className="mr2-counts"><div><dd>{p.notStarted}</dd><dt>Not started</dt></div><div><dd>{p.started}</dd><dt>In progress</dt></div><div><dd>{p.done}</dd><dt>Finished</dt></div></dl>
        </section>
        <section className="card mr2-list"><h2>To review</h2>
          {!open.length ? <p className="muted">All done. Nothing left to review.</p> : <ul>{open.map((r) => { const todo = mineLabel(r) === 'To do'; const n = r.criteria ?? 0, s = Math.min(r.scored ?? 0, n);
            return <li key={r.id}><span className={`mr2-ref${todo ? ' todo' : ''}`}>{r.reference.slice(-4)}</span>
              <span className="mr2-t"><b>Application {r.reference.slice(-4)}</b><small>{r.callTitle} · {todo ? 'not opened yet' : `${mineLabel(r).toLowerCase()} ${ago(r.updatedAt ?? r.createdAt)}`}{n && !todo ? ` · ${s} of ${n} criteria scored` : ''}</small>
                {n > 0 && <span className="mr2-steps" aria-hidden="true">{Array.from({ length: Math.min(n, 10) }, (_, i) => <i key={i} className={i < Math.round((s / n) * Math.min(n, 10)) ? 'on' : ''} />)}</span>}</span>
              <Link className={`btn btn-sm${todo ? '' : ' btn-primary'}`} to={`/studio/apply/reviews/${r.id}`}>{todo ? 'Start review' : 'Continue'}</Link></li>; })}</ul>}
        </section>
        {done.length > 0 && <details className="card mr2-done"><summary><b>Finished ({done.length})</b> · locked once final</summary>
          <p className="muted">Your finished reviews stay readable. Ask a manager to reopen one if you need to change it.</p>
          <ul>{done.map((r) => <li key={r.id}><span className="mr2-t"><b>Application {r.reference.slice(-4)}</b><small>{r.callTitle} · {mineLabel(r)}</small></span>
            <Link className="btn btn-sm" to={`/studio/apply/reviews/${r.id}`}>{r.status === 'final' ? 'Read' : 'Open'}</Link></li>)}</ul></details>}
      </div>
      <aside className="mr2-aside">
        {rubrics.map((rb) => <section key={rb.callId} className="card mr-side"><h2>How you score {rubrics.length > 1 ? rb.callTitle : 'this call'}</h2>
          <ul className="mr2-rub">{rb.criteria.map((c) => <li key={c.label}><span>{c.label}</span><b>{c.weight}%</b><span className="mr2-w" aria-hidden="true"><i style={{ width: `${(c.weight / Math.max(...rb.criteria.map((x) => x.weight), 1)) * 100}%` }} /></span></li>)}</ul>
          <small className="muted">Each criterion {rb.criteria[0] ? `${rb.criteria[0].min}–${rb.criteria[0].max}` : ''}. {rb.reviewers > 1 ? `${rb.reviewers} reviewers per application; differences above ${rb.disagreement} points are flagged to the manager.` : 'One reviewer per application.'}</small></section>)}
        {conflictNote}
      </aside>
    </div>}
  </div>;
}

// ---------------------------------------------------------------- Rubric
const WEIGHT_TONES = ['#5B7FB8', '#9C88D6', '#6FAF8A', '#C9A24B', '#D98C8C', '#6AA9A3'];
function RubricEditor({ callId, onPublished }: { callId: string; onPublished?: () => void }) {
  const toast = useToast();
  const [r, setR] = useState<{ criteria: Criterion[]; settings: Settings; rev: number; versions: { number: number; createdAt: string }[]; publishedVersionId: string | null } | null>(null);
  const [dirty, setDirty] = useState(false); const [busy, setBusy] = useState(false);
  const load = useCallback(() => api(`/apply/calls/${callId}/rubric`).then((x) => { setR(x); setDirty(false); }), [callId]);
  useEffect(() => { void load(); }, [load]);
  if (!r) return <Loading />;
  const set = (fn: (x: NonNullable<typeof r>) => void) => { setR((x) => { const n = JSON.parse(JSON.stringify(x)); fn(n); return n; }); setDirty(true); };
  const W = r.criteria.reduce((s, c) => s + (c.weight || 0), 0);
  async function save() { setBusy(true); try { const x = await put<{ rev: number }>(`/apply/calls/${callId}/rubric`, { criteria: r!.criteria, settings: r!.settings, rev: r!.rev }); setR({ ...r!, rev: x.rev }); setDirty(false); toast('Rubric saved. Publish it to use it for new assignments.'); } catch (e) { toast(errText(e), true); } finally { setBusy(false); } }
  async function publish() { setBusy(true); try { if (dirty) await save(); const x = await post<{ version: number }>(`/apply/calls/${callId}/rubric/publish`); toast(`Rubric version ${x.version} published. New assignments use it.`); await load(); onPublished?.(); } catch (e) { toast(errText(e), true); } finally { setBusy(false); } }
  return <div className="ev-pad stack">
    <div className="ev-settings">
      <label className="field"><span>Mode</span><select className="select" value={r.settings.mode} onChange={(e) => set((x) => { x.settings.mode = e.target.value as Settings['mode']; x.settings.reviewersPerApplication = e.target.value === 'single' ? 1 : e.target.value === 'double' ? 2 : Math.max(3, x.settings.reviewersPerApplication); })}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label className="field"><span>Reviewers per application</span><input className="input" type="number" min={1} max={12} disabled={['single', 'double'].includes(r.settings.mode)} value={r.settings.reviewersPerApplication} onChange={(e) => set((x) => { x.settings.reviewersPerApplication = Number(e.target.value) || 1; })} /></label>
      <label className="field"><span>Flag disagreement above (points of 100)</span><input className="input" type="number" min={1} max={100} value={r.settings.disagreementPoints} onChange={(e) => set((x) => { x.settings.disagreementPoints = Number(e.target.value) || 1; })} /></label>
      <label className="ap-check"><input type="checkbox" checked={r.settings.blind} onChange={(e) => set((x) => { x.settings.blind = e.target.checked; })} />Blind review: reviewers do not see names, contact details, sensitive answers or files</label>
    </div>
    <table className="table ev-crit"><thead><tr><th>Criterion</th><th>Weight</th><th>Scale</th><th>Comment</th><th /></tr></thead><tbody>
      {r.criteria.map((c, i) => <tr key={i}>
        <td><input className="input" value={c.label} maxLength={160} aria-label="Criterion" onChange={(e) => set((x) => { x.criteria[i].label = e.target.value; })} /><input className="input ev-desc" value={c.description ?? ''} maxLength={1000} placeholder="What reviewers should look for (optional)" aria-label="Description" onChange={(e) => set((x) => { x.criteria[i].description = e.target.value || undefined; })} /></td>
        <td><input className="input ev-num" type="number" min={1} max={100} value={c.weight} aria-label="Weight" onChange={(e) => set((x) => { x.criteria[i].weight = Number(e.target.value) || 1; })} /><small className="muted">{W ? Math.round((c.weight / W) * 100) : 0}%</small></td>
        <td className="ev-scale"><input className="input ev-num" type="number" min={0} max={99} value={c.min} aria-label="Lowest score" onChange={(e) => set((x) => { x.criteria[i].min = Number(e.target.value) || 0; })} />–<input className="input ev-num" type="number" min={1} max={100} value={c.max} aria-label="Highest score" onChange={(e) => set((x) => { x.criteria[i].max = Number(e.target.value) || 1; })} /></td>
        <td><label className="ap-check"><input type="checkbox" checked={!!c.commentRequired} onChange={(e) => set((x) => { x.criteria[i].commentRequired = e.target.checked || undefined; })} />Required</label></td>
        <td><button className="btn btn-ghost icon-btn btn-sm" aria-label="Remove criterion" disabled={r.criteria.length < 2} onClick={() => set((x) => { x.criteria.splice(i, 1); })}><Icon n="x" /></button></td></tr>)}
    </tbody></table>
    {W > 0 && <div className="ev-weights">
      <div className="ev-wbar" role="img" aria-label={`Weights: ${r.criteria.map((c) => `${c.label} ${Math.round((c.weight / W) * 100)}%`).join(', ')}`}>
        {r.criteria.map((c, i) => <i key={i} style={{ width: `${(c.weight / W) * 100}%`, background: WEIGHT_TONES[i % WEIGHT_TONES.length] }} />)}</div>
      <ul className="ev-wkey">{r.criteria.map((c, i) => <li key={i}><span style={{ background: WEIGHT_TONES[i % WEIGHT_TONES.length] }} />{c.label || 'Untitled'} <b>{Math.round((c.weight / W) * 100)}%</b></li>)}</ul>
      <small className="muted">Weights are shares of the total, so they always add up to 100%.</small>
    </div>}
    <div className="ap-row"><button className="btn btn-sm" onClick={() => set((x) => { let n = x.criteria.length + 1; while (x.criteria.some((c) => c.id === `criterion_${n}`)) n++; x.criteria.push({ id: `criterion_${n}`, label: 'New criterion', weight: 10, min: 1, max: 5 }); })}><Icon n="plus" />Add criterion</button>
      <span style={{ flex: 1 }} /><button className="btn" disabled={!dirty || busy} onClick={save}>Save</button><button className="btn btn-primary" disabled={busy} onClick={publish}>Publish version {(r.versions[0]?.number ?? 0) + 1}</button></div>
    <small className="muted">{r.versions.length ? `Published: ${r.versions.map((v) => `v${v.number} (${fmtDate(v.createdAt)})`).join(', ')}. Existing assignments keep the version they started with.` : 'Not published yet: reviewers can be assigned once a version is published.'}</small>
  </div>;
}

// ---------------------------------------------------------------- Assignments & progress
type Prog = { applications: { id: string; reference: string; applicantName: string; status: string; eligibility: string; scoreBp: number | null; scoreReviews: number; disagreement: boolean; reviews: { id: string; reviewer: string; status: string; totalBp: number | null }[] }[];
  workload: { reviewerId: string; name: string; assigned: number; final: number; conflict: number }[] };
function Progress({ callId }: { callId: string }) {
  const toast = useToast();
  const [p, setP] = useState<Prog | null>(null); const [pool, setPool] = useState<{ id: string; name: string; email: string }[]>([]);
  const [sel, setSel] = useState<Set<string>>(new Set()); const [revs, setRevs] = useState<Set<string>>(new Set()); const [busy, setBusy] = useState(false); const [open, setOpen] = useState(false);
  const load = useCallback(() => api<Prog>(`/apply/calls/${callId}/evaluation`).then(setP).catch((e) => toast(e.message, true)), [callId]);
  useEffect(() => { void load(); api(`/apply/reviewers?call=${callId}`).then(setPool).catch(() => {}); }, [load]);
  if (!p) return <Loading />;
  const assignable = p.applications.filter((a) => a.status !== 'withdrawn');
  async function assign() {
    setBusy(true);
    try { const r = await post<{ created: number; notEnoughReviewers: number }>(`/apply/calls/${callId}/assignments`, { submissionIds: [...sel], reviewerIds: [...revs] }); toast(`${r.created} review(s) assigned.${r.notEnoughReviewers ? ` ${r.notEnoughReviewers} application(s) still need more reviewers.` : ''}`); setOpen(false); setSel(new Set()); await load(); }
    catch (e) { toast(errText(e), true); } finally { setBusy(false); }
  }
  const label = (s: string) => (s === 'final' ? 'final' : s === 'conflict' ? 'conflict' : 'pending');
  return <div className="ev-pad stack">
    {p.workload.length > 0 && <div className="ev-load">{p.workload.map((w) => <div key={w.reviewerId}><b>{w.name}</b><small>{w.final}/{w.assigned} final{w.conflict ? ` · ${w.conflict} conflict` : ''}</small><span className="ev-meter"><i style={{ width: `${w.assigned ? (w.final / w.assigned) * 100 : 0}%` }} /></span></div>)}</div>}
    <div className="ap-row"><b>{p.applications.length} application{p.applications.length === 1 ? '' : 's'}</b><span style={{ flex: 1 }} />
      <button className="btn btn-sm" disabled={!sel.size} onClick={() => setOpen(true)}>Assign reviewers to {sel.size || '…'}</button></div>
    {!p.applications.length ? <p className="muted">No applications yet.</p> : <div className="sb-scroll"><table className="table sb-table"><thead><tr>
      <th className="sb-c"><input type="checkbox" aria-label="Select all" checked={sel.size === assignable.length && sel.size > 0} onChange={(e) => setSel(e.target.checked ? new Set(assignable.map((a) => a.id)) : new Set())} /></th>
      <th>Application</th><th>Status</th><th>Reviews</th><th className="r">Score</th></tr></thead><tbody>
      {p.applications.map((a) => <tr key={a.id} className={sel.has(a.id) ? 'on' : ''}>
        <td className="sb-c"><input type="checkbox" disabled={a.status === 'withdrawn'} aria-label={`Select ${a.reference}`} checked={sel.has(a.id)} onChange={(e) => setSel((x) => { const n = new Set(x); if (e.target.checked) n.add(a.id); else n.delete(a.id); return n; })} /></td>
        <td><Link to={`/studio/apply/applicants/${a.id}`} className="mono sb-ref">{a.reference}</Link><small>{a.applicantName}</small></td>
        <td><small>{APP_STATUS[a.status]}</small><EligBadge e={a.eligibility} /></td>
        <td>{a.reviews.length ? <ul className="ev-revs">{a.reviews.map((r) => <li key={r.id} className={`ev-r-${r.status}`}>{r.reviewer} · {label(r.status)}{r.totalBp !== null ? ` · ${pts(r.totalBp)}` : ''}</li>)}</ul> : <small className="muted">None</small>}</td>
        <td className="r"><b>{pts(a.scoreBp)}</b>{a.disagreement && <small className="ev-flag" title="Reviewers are further apart than the threshold">Disagreement</small>}</td></tr>)}</tbody></table></div>}
    {open && <Modal size="sm" title={`Assign reviewers to ${sel.size} application${sel.size === 1 ? '' : 's'}`} onClose={() => setOpen(false)} footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn btn-primary" disabled={busy || !revs.size} onClick={assign}>{busy ? 'Assigning…' : 'Assign'}</button></>}>
      <div className="modal-b stack"><p style={{ margin: 0 }}>Each application gets the rubric’s number of reviewers, least busy first; nobody is assigned twice to the same application.</p>
        {pool.length ? pool.map((u) => <label key={u.id} className="ap-check"><input type="checkbox" checked={revs.has(u.id)} onChange={(e) => setRevs((x) => { const n = new Set(x); if (e.target.checked) n.add(u.id); else n.delete(u.id); return n; })} />{u.name} <small className="muted">{u.email}</small></label>)
          : <p className="muted">No users can review yet. Give someone the Application Reviewer role in Users &amp; roles.</p>}</div></Modal>}
  </div>;
}

/** The call's applications ranked by their mean final score (ties share a rank), with how complete each one's reviewing
 *  is: final reviews out of those assigned (conflicts left out). Withdrawn applications are left out; unscored ones come
 *  last. Ranking informs the decision; it never decides. */
function Ranking({ callId }: { callId: string }) {
  const toast = useToast();
  const [p, setP] = useState<Prog | null>(null);
  const [only, setOnly] = useState<'all' | 'complete'>('all');
  useEffect(() => { api<Prog>(`/apply/calls/${callId}/evaluation`).then(setP).catch((e) => toast(e.message, true)); }, [callId]);
  if (!p) return <Loading />;
  const rows = p.applications.filter((a) => a.status !== 'withdrawn').map((a) => {
    const counted = a.reviews.filter((r) => r.status !== 'conflict');
    const finals = counted.filter((r) => r.status === 'final').length;
    return { ...a, assigned: counted.length, finals, complete: counted.length > 0 && finals === counted.length };
  });
  const scored = rows.filter((r) => r.scoreBp !== null).sort((a, b) => b.scoreBp! - a.scoreBp! || a.reference.localeCompare(b.reference));
  const unscored = rows.filter((r) => r.scoreBp === null).sort((a, b) => a.reference.localeCompare(b.reference));
  const rankOf = new Map<string, number>(); scored.forEach((r, i) => rankOf.set(r.id, i > 0 && scored[i - 1].scoreBp === r.scoreBp ? rankOf.get(scored[i - 1].id)! : i + 1));
  const list = [...scored, ...unscored].filter((r) => only === 'all' || r.complete);
  const complete = rows.filter((r) => r.complete).length, assignedAny = rows.filter((r) => r.assigned > 0).length;
  return <div className="ev-pad stack">
    <div className="rk-sum">
      <div><b>{complete}</b><small>of {rows.length} fully reviewed</small></div>
      <div><b>{scored.length}</b><small>with a score</small></div>
      <div><b>{rows.length - assignedAny}</b><small>not assigned yet</small></div>
      <span style={{ flex: 1 }} />
      <div className="rs-seg" role="radiogroup" aria-label="Which applications" onKeyDown={radioKeys}>{([['all', 'All'], ['complete', 'Fully reviewed only']] as const).map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={only === k} tabIndex={radioTab(only === k)} className={only === k ? 'on' : ''} onClick={() => setOnly(k)}>{l}</button>)}</div>
    </div>
    {!list.length ? <p className="muted">{rows.length ? 'No application is fully reviewed yet.' : 'No applications yet.'}</p> : <div className="sb-scroll"><table className="table sb-table rk-t"><thead><tr>
      <th className="r">Rank</th><th>Application</th><th>Stage</th><th>Reviews</th><th className="r">Score</th></tr></thead><tbody>
      {list.map((a) => <tr key={a.id}>
        <td className="r rk-rank">{rankOf.get(a.id) ?? '—'}</td>
        <td><Link to={`/studio/apply/applicants/${a.id}`} className="mono sb-ref">{a.reference}</Link><small>{a.applicantName}</small></td>
        <td><StatusBadge category="stage" status={a.status} size="sm" /></td>
        <td>{a.assigned ? <span className="rk-done"><span className="rk-meter" aria-hidden="true"><i style={{ width: `${(a.finals / a.assigned) * 100}%` }} /></span><small>{a.finals} of {a.assigned} final</small></span> : <small className="muted">Not assigned</small>}</td>
        <td className="r"><b>{pts(a.scoreBp)}</b>{a.disagreement && <small className="ev-flag" title="Reviewers are further apart than the threshold">Disagreement</small>}</td></tr>)}</tbody></table></div>}
    <p className="muted rk-note">Ranked by the mean of final reviews. Equal scores share a rank. The ranking informs the decision; decisions are still proposed and approved.</p>
  </div>;
}

// ---------------------------------------------------------------- Reviewer screen
type RV = { assignment: { id: string; status: string; coi: null | { hasConflict: boolean; note: string } }; call: { title: string; reference: string }; rubric: { number: number; criteria: Criterion[]; settings: Settings };
  review: null | { scores: Record<string, number>; comments: Record<string, string>; overallComment: string; recommendation: string | null; rev: number; status: string; totalBp: number | null };
  application: null | { reference: string; applicantName: string | null; eligibility: string; formVersion: number; definition: FormDef; answers: Answers; hidden: string[]; files: { id: string; fieldId: string; name: string; bytes: number }[] | null } };

export function ReviewScreen({ id }: { id: string }) {
  const toast = useToast();
  const [v, setV] = useState<RV | null>(null); const [f, setF] = useState({ scores: {} as Record<string, number>, comments: {} as Record<string, string>, overallComment: '', recommendation: null as string | null });
  const [rev, setRev] = useState(0); const [state, setState] = useState(''); const [busy, setBusy] = useState(false); const [note, setNote] = useState(''); const [confirm, setConfirm] = useState(false); const [errs, setErrs] = useState<string[]>([]);
  const timer = useRef(0);
  const load = useCallback(async () => { const x = await api<RV>(`/apply/reviews/${id}`); setV(x); setRev(x.review?.rev ?? 0); if (x.review) setF({ scores: x.review.scores, comments: x.review.comments, overallComment: x.review.overallComment, recommendation: x.review.recommendation }); }, [id]);
  useEffect(() => { load().catch((e) => toast(e.message, true)); }, [load]);
  const ev = useMemo(() => (v?.application ? evaluate(v.application.definition, v.application.answers) : null), [v]);
  if (!v) return <Loading />;
  const locked = v.assignment.status === 'final' || v.assignment.coi?.hasConflict;
  async function save(next = f): Promise<number | null> {
    setState('Saving…');
    try { const r = await put<{ rev: number }>(`/apply/reviews/${id}`, { ...next, rev }); setRev(r.rev); setState('Draft saved'); return r.rev; } catch (e) { setState(''); toast(errText(e), true); return null; }
  }
  const change = (fn: (x: typeof f) => void) => { const n = JSON.parse(JSON.stringify(f)); fn(n); setF(n); clearTimeout(timer.current); setState(''); timer.current = window.setTimeout(() => void save(n), 1200); };
  async function declare(hasConflict: boolean) { setBusy(true); try { await post(`/apply/reviews/${id}/coi`, { hasConflict, note }); await load(); } catch (e) { toast(errText(e), true); } finally { setBusy(false); } }
  async function finalize() {
    clearTimeout(timer.current); setBusy(true); setErrs([]);
    try { const r = await save(); if (r === null) return; const x = await post<{ totalBp: number }>(`/apply/reviews/${id}/final`, { rev: r }); setConfirm(false); toast(`Review submitted: ${pts(x.totalBp)} / 100. It is now locked.`); await load(); }
    catch (e) { setConfirm(false); setErrs(e instanceof ApiError && e.details?.length ? e.details.map((d) => d.message) : [(e as Error).message]); } finally { setBusy(false); }
  }
  // where this review stands, in the colours of the rest of Applications
  const scored = v.rubric.criteria.filter((c) => f.scores[c.id] !== undefined).length, total = v.rubric.criteria.length;
  const stage: [string, Tone, string] = v.assignment.status === 'final' ? ['Final', 'ok', 'checkcircle'] : v.assignment.coi?.hasConflict ? ['Conflict declared', 'warn', 'lock']
    : !v.assignment.coi ? ['Not started', 'neutral', 'history'] : scored || f.overallComment || f.recommendation ? ['Draft', 'info', 'edit'] : ['Not started', 'neutral', 'history'];
  const head = <div className="ed-head"><div className="min-w-0"><Link to="/studio/apply/reviews" className="ed-back"><Icon n="chev" width={14} height={14} style={{ transform: 'rotate(180deg)' }} />My reviews</Link>
    <div className="evr-title"><span className={`apo-ico apo-t-${stage[1]}`}><Icon n="eye" /></span><h1 className="sb-h1">{v.application?.reference ?? 'Application'}</h1></div>
    <div className="sb-meta"><span>{v.call.title}</span><span className="apo-pill apo-t-teal">Rubric v{v.rubric.number}</span>{v.rubric.settings.blind && <span className="apo-pill apo-t-violet"><Icon n="eyeoff" />Blind review</span>}
      <span className={`apo-pill apo-t-${stage[1]}`}>{stage[0]}</span></div></div></div>;
  if (!v.assignment.coi) return <>{head}<section className="card ev-pad ev-coi apo-t-warn"><ChipTitle icon="lock" tone="warn" as="h2">Conflict of interest</ChipTitle>
    <p>Before you see this application: do you know the applicant personally, work or study with them, or have any interest in the outcome?</p>
    <label className="field"><span>If yes, say how (kept with the assignment, visible to the evaluation managers)</span><textarea className="textarea" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
    <div className="ap-row"><button className="btn btn-primary" disabled={busy} onClick={() => declare(false)}>No conflict: show the application</button><button className="btn" disabled={busy || note.trim().length < 3} onClick={() => declare(true)}>I have a conflict</button></div></section></>;
  if (v.assignment.coi.hasConflict) return <>{head}<Empty icon="lock" tone="warn" title="You declared a conflict of interest">This application is not shown to you. The evaluation managers will reassign it.</Empty></>;
  const a = v.application!;
  const show = (fd: Field, x: unknown) => x === undefined || x === null || x === '' ? <span className="muted">No answer</span> : typeof x === 'boolean' ? (x ? 'Yes' : 'No')
    : Array.isArray(x) ? (fd.type === 'file' ? (a.files ? (x as { id: string; name: string }[]).map((y) => <a key={y.id} href={`/studio/api/apply/reviews/${id}/files/${y.id}`}>{y.name} </a>) : 'File (hidden in blind review)') : (x as string[]).map((y) => optionLabel(fd, y)).join(', '))
    : <span className="sb-pre">{typeof x === 'string' && fd.config?.options ? optionLabel(fd, x) : String(x)}</span>;
  const live = locked ? v.review?.totalBp : null;
  const RECO: Record<string, [string, Tone]> = { yes: ['Recommend', 'ok'], maybe: ['Maybe', 'warn'], no: ['Do not recommend', 'bad'] };
  const reco = f.recommendation ? RECO[f.recommendation] : null;
  return <>{head}
    <Stats label="This review" items={[
      { key: 'scored', label: 'Criteria scored', n: `${scored} / ${total}`, tone: scored === total && total ? 'ok' : 'info', icon: 'checkcircle', meter: total ? (scored / total) * 100 : 0, sub: scored === total ? 'Every criterion has a score' : `${total - scored} left to score` },
      { key: 'reco', label: 'Recommendation', n: reco ? reco[0] : '—', tone: reco ? reco[1] : 'neutral', icon: 'spark', sub: reco ? 'Your overall view' : 'Not chosen yet' },
      { key: 'state', label: 'Status', n: locked ? `${pts(v.review?.totalBp)} / 100` : stage[0], tone: stage[1], icon: stage[2], sub: locked ? 'Final and locked' : state || 'Saved as a draft while you type' },
    ]} />
    <div className="ev-grid">
      <section className="card sb-card evr-sheet">{v.rubric.settings.blind && <p className="apo-pill apo-t-violet ev-blind"><Icon n="eyeoff" />Blind review: {a.hidden.length} answer{a.hidden.length === 1 ? '' : 's'} (names, contact details, sensitive answers) and files are hidden.</p>}
        {ev && ev.path.map((pid, pi) => { const pg = a.definition.pages.find((x) => x.id === pid)!; const fs = pg.fields.filter((fd) => (FIELD_TYPES[fd.type].input || fd.type === 'calculated') && ev.visibleFields.has(fd.id) && !a.hidden.includes(fd.id));
          return fs.length ? <div key={pid} className="sb-page"><h2><span className="evr-num">{String(pi + 1).padStart(2, '0')}</span>{t(pg.title)}</h2><dl>{fs.map((fd) => <div key={fd.id}><dt>{t(fd.label)}</dt><dd>{show(fd, fd.type === 'calculated' ? ev.values[fd.id] : a.answers[fd.id])}</dd></div>)}</dl></div> : null; })}</section>
      <aside className="card ev-pad ev-score">
        <ChipTitle icon="spark" tone="warn" as="h2">Your review {locked && <span className="apo-pill apo-t-ok">Final · {pts(live)} / 100</span>}</ChipTitle>
        {errs.length > 0 && <div className="notice n-warn" role="alert"><div><ul style={{ margin: 0 }}>{errs.map((x) => <li key={x}>{x}</li>)}</ul></div></div>}
        <fieldset disabled={!!locked} className="ev-fs">
          {v.rubric.criteria.map((c, ci) => { const done = f.scores[c.id] !== undefined; return <div key={c.id} className={`ev-crit-row ${done ? 'apo-t-ok is-done' : 'apo-t-warn'}`}>
            <div className="evr-crit-h"><span className="evr-step" aria-hidden="true">{done ? <Icon n="check" /> : ci + 1}</span><b>{c.label}</b><span className="apo-pill apo-t-neutral">Weight {c.weight}</span><small className="muted">{c.min}–{c.max}</small></div>{c.description && <p className="muted">{c.description}</p>}
            <div className="ev-scale-btns apo-t-warn" role="radiogroup" aria-label={c.label}>{Array.from({ length: c.max - c.min + 1 }, (_, k) => c.min + k).map((n) => <label key={n} className={f.scores[c.id] === n ? 'on' : ''}><input type="radio" name={`s-${c.id}`} checked={f.scores[c.id] === n} onChange={() => change((x) => { x.scores[c.id] = n; })} />{n}</label>)}</div>
            <textarea className="textarea" rows={2} maxLength={3000} placeholder={c.commentRequired ? 'Comment (required)' : 'Comment (optional)'} value={f.comments[c.id] ?? ''} onChange={(e) => change((x) => { x.comments[c.id] = e.target.value; })} aria-label={`Comment on ${c.label}`} /></div>; })}
          <label className="field"><span>Overall comment</span><textarea className="textarea" rows={3} maxLength={5000} value={f.overallComment} onChange={(e) => change((x) => { x.overallComment = e.target.value; })} /></label>
          <div className="ev-reco" role="radiogroup" aria-label="Recommendation"><span>Recommendation</span>{Object.entries(RECO).map(([k, [l, tone]]) => <label key={k} className={`apo-t-${tone}${f.recommendation === k ? ' on' : ''}`}><input type="radio" name="reco" checked={f.recommendation === k} onChange={() => change((x) => { x.recommendation = k; })} />{l}</label>)}</div>
        </fieldset>
        {!locked && <div className="ap-row"><span className="muted evr-state">{state === 'Draft saved' && <Icon n="check" />}{state}</span><span style={{ flex: 1 }} /><button className="btn" disabled={busy} onClick={() => void save()}>Save draft</button><button className="btn btn-primary" disabled={busy} onClick={() => setConfirm(true)}>Submit final review</button></div>}
        <small className="muted">Other reviewers’ scores are not shown to you, and nobody can change your final review.</small>
      </aside>
    </div>
    {confirm && <Modal size="sm" title="Submit your final review?" onClose={() => setConfirm(false)} footer={<><button className="btn" onClick={() => setConfirm(false)}>Keep editing</button><button className="btn btn-primary" disabled={busy} onClick={finalize}>{busy ? 'Submitting…' : 'Submit and lock'}</button></>}>
      <div className="modal-b"><p style={{ margin: 0 }}>After this you cannot change your scores or comments. The score is computed from rubric version {v.rubric.number}.</p></div></Modal>}
  </>;
}
