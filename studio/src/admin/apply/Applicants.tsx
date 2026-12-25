// AFCD Apply → Applicants: a table of calls with how many people applied to each. A call's Applicants tab holds the
// pipeline (New → Eligibility → In review → Shortlist → Decision), where each stage shows the actions that fit it.
// Counts come from the server only.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApplicationDrawer } from './Drawer.tsx';
import { api } from '../api.ts';
import { radioKeys, radioTab } from '../focus.ts';
import { Icon, Link, navigate, useCan, useMe, useToast } from '../ui.tsx';
import { DataTable, EmptyState, ListToolbar, TableSkeleton, useUrlState, type Column } from '../DataTable.tsx';
import { CallBadge, inZone } from './shared.tsx';
import { ELIG, SubmissionsTable } from './Submissions.tsx';
import { ShortlistStage, DecisionStage } from './Selection.tsx';
import { ResponsesTable } from './Responses.tsx';
import { DeleteCall, PurgeCall } from './Calls.tsx';
import { UnfinishedApplications } from './Unfinished.tsx';
import { ExportStudio } from './ExportStudio.tsx';
import './submissions.css';
import { Stats, thumbTone, type Tone } from './kit.tsx';

export const STAGES: { key: string; label: string; statuses: string[]; hint: string }[] = [
  { key: 'all', label: 'All', statuses: [], hint: '' },
  { key: 'new', label: 'New', statuses: ['submitted'], hint: 'Arrived and not looked at yet. Check eligibility, or send eligible ones to review.' },
  { key: 'eligibility', label: 'Eligibility', statuses: ['eligibility_review'], hint: 'Being checked against the call’s conditions. Correct the automatic result on the application if needed.' },
  { key: 'review', label: 'In review', statuses: ['under_evaluation'], hint: 'With reviewers, ranked by their mean score. Shortlist the strongest when the scores are in.' },
  { key: 'shortlist', label: 'Shortlist', statuses: ['shortlisted', 'interview'], hint: 'Ranked by score. Invite people to interview, or propose a result for someone else to approve.' },
  { key: 'decision', label: 'Decision', statuses: ['selected', 'waitlisted', 'not_selected'], hint: 'Results are proposed by one person and approved by another. Applicants are emailed only after approval.' },
  { key: 'withdrawn', label: 'Withdrawn', statuses: ['withdrawn'], hint: 'Withdrawn applications. Nothing to do here.' },
];
type Counts = { status: Record<string, number>; total: number; drafts: number; deleted?: number };
export const stageCount = (c: Counts | null, statuses: string[]) => (!c ? null : statuses.length ? statuses.reduce((n, s) => n + (c.status[s] ?? 0), 0) : c.total);

type CallRow = { id: string; reference: string; title: string; status: string; closesAt: string | null; timeZone: string; projectName: string | null; pillarName: string | null; thumb: { url: string; kind: 'logo' | 'image' } | null };
type ByCall = Record<string, Counts>;
const sum = (c: Counts | undefined, st: string[]) => (c ? st.reduce((n, s) => n + (c.status[s] ?? 0), 0) : 0);
const TABS: [string, string, (r: CallRow) => boolean][] = [
  ['all', 'All', (r) => r.status !== 'archived'], ['open', 'Open', (r) => r.status === 'open' || r.status === 'paused'],
  ['closed', 'Closed', (r) => ['closed', 'under_evaluation', 'completed'].includes(r.status)], ['archived', 'Archived', (r) => r.status === 'archived'],
];
const REVIEW = ['eligibility_review', 'under_evaluation', 'shortlisted', 'interview'], DECIDED = ['selected', 'waitlisted', 'not_selected'];
/** Where a call's applications are, as one bar: new, being reviewed, decided (selected in green). */
function PipeBar({ c }: { c: Counts | undefined }) {
  const total = c?.total ?? 0;
  if (!total) return <span className="apg-none">No application yet</span>;
  const parts: [string, number, string][] = [['New', sum(c, ['submitted']), 'apg-new'], ['In review', sum(c, REVIEW), 'apg-rev'], ['Selected', sum(c, ['selected']), 'apg-sel'],
    ['Waiting list or not selected', sum(c, ['waitlisted', 'not_selected']), 'apg-dec'], ['Withdrawn', sum(c, ['withdrawn']), 'apg-wd']];
  return <span className="apg-pipe" role="img" aria-label={parts.filter((p) => p[1]).map(([l, n]) => `${l} ${n}`).join(', ')}>
    <span className="apg-bar">{parts.map(([l, n, k]) => (n ? <i key={k} className={k} style={{ flexGrow: n }} title={`${l}: ${n}`} /> : null))}</span>
    <small>{sum(c, ['submitted']) ? <b className="apg-newn">{sum(c, ['submitted'])} new</b> : null}{sum(c, REVIEW) ? <span>{sum(c, REVIEW)} in review</span> : null}{sum(c, DECIDED) ? <span>{sum(c, ['selected'])} selected</span> : null}</small></span>;
}

/** Applicants: one row per call with how many people applied and where they are. A row opens that call's applicants. */
export function ApplicantsPage() {
  const toast = useToast(); const can = useCan(); const me = useMe();
  const [rows, setRows] = useState<CallRow[] | null>(null); const [by, setBy] = useState<ByCall>({});
  const [purge, setPurge] = useState<CallRow | null>(null);
  // the design's default is the pipeline across every call; "By call" is the list of calls with their counts
  const [st, set] = useUrlState({ status: 'all', q: '', view: '', stage: 'all', find: '', eligibility: '' });
  const [gone, setGone] = useState<{ row: CallRow; restore: boolean } | null>(null);
  const load = useCallback(() => Promise.all([api<CallRow[]>('/apply/calls'), api<ByCall>('/apply/submissions/by-call')])
    // calls that can receive applications, and any call that already has some
    .then(([calls, counts]) => { setBy(counts); setRows(calls.filter((c) => counts[c.id] || ['scheduled', 'open', 'paused', 'closed', 'under_evaluation', 'completed', 'archived'].includes(c.status))); })
    .catch((e) => { setRows([]); toast((e as Error).message, true); }), []);
  useEffect(() => { void load(); }, [load]);
  const base = (rows ?? []).filter((r) => !st.q || `${r.title} ${r.reference} ${r.projectName ?? ''}`.toLowerCase().includes(st.q.toLowerCase()));
  const tab = TABS.some((t) => t[0] === st.status) ? st.status : 'all';
  const shown = base.filter(TABS.find((t) => t[0] === tab)![2]);
  const tot = (f: (c: Counts) => number) => shown.reduce((n, r) => n + (by[r.id] ? f(by[r.id]) : 0), 0);
  const kpis: [string, number, string, Tone, string][] = [
    ['Applicants', tot((c) => c.total), `in ${shown.length} call${shown.length === 1 ? '' : 's'}`, 'info', 'users'], ['New', tot((c) => sum(c, ['submitted'])), 'not looked at yet', 'warn', 'bell'],
    ['In review', tot((c) => sum(c, REVIEW)), 'eligibility, reviews, shortlist', 'violet', 'eye'], ['Selected', tot((c) => sum(c, ['selected'])), 'decision approved', 'ok', 'checkcircle'], ['Unfinished', tot((c) => c.drafts), 'started, not submitted', 'neutral', 'edit'],
  ];
  const columns: Column<CallRow>[] = [
    { key: 'call', header: 'Call', sort: (r) => r.title, render: (r) => <div className="dt-main"><span className={`dt-thumb${r.thumb?.kind === 'logo' ? ' cl-logo' : ''}${r.thumb ? '' : ` ${thumbTone(r.status)}`}`}>{r.thumb ? <img src={r.thumb.url} alt="" loading="lazy" /> : <Icon n="spark" />}</span><span className="min-w-0"><Link className="title" to={`/studio/apply/calls/${r.id}/applicants`}>{r.title}</Link>
      <span className="sub"><span className="mono">{r.reference}</span>{r.projectName ? ` · ${r.projectName}` : r.pillarName ? ` · ${r.pillarName}` : ''}</span></span></div> },
    { key: 'status', header: 'Status', hideBelow: 700, sort: (r) => r.status, render: (r) => <CallBadge s={r.status} /> },
    { key: 'deadline', header: 'Deadline', hideBelow: 1000, sort: (r) => r.closesAt ?? '9999', render: (r) => <span className="sub ap-nowrap">{r.closesAt ? inZone(r.closesAt, r.timeZone, false) : '—'}</span> },
    { key: 'total', header: 'Applicants', align: 'right', sort: (r) => -(by[r.id]?.total ?? 0), render: (r) => <b className="ac-total">{by[r.id]?.total ?? 0}</b> },
    { key: 'drafts', header: 'Unfinished', align: 'right', sort: (r) => -(by[r.id]?.drafts ?? 0), render: (r) => (by[r.id]?.drafts && can('apply.submission.read')
      ? <span onClick={(e) => e.stopPropagation()}><Link to={`/studio/apply/calls/${r.id}/applicants?view=unfinished`} title="See who started and did not submit">{by[r.id].drafts}</Link></span> : <span className={`ac-n${by[r.id]?.drafts ? '' : ' zero'}`}>{by[r.id]?.drafts ?? 0}</span>) },
    { key: 'pipeline', header: 'Where they are', hideBelow: 800, sort: (r) => -sum(by[r.id], ['submitted']), render: (r) => <PipeBar c={by[r.id]} /> },
    // plain buttons on every row (no hover-only menu), like the Calls list
    { key: 'actions', header: '', align: 'right', render: (r) => <span className="ap-rowacts" onClick={(e) => e.stopPropagation()}>
      <Link className="btn btn-sm" to={`/studio/apply/calls/${r.id}/applicants`}>Open</Link>
      {can('apply.call.manage') && <Link className="btn btn-sm" to={`/studio/apply/calls/${r.id}/details`}>Edit</Link>}
      {can('apply.call.manage') && (r.status === 'archived'
        ? <><button type="button" className="btn btn-sm" onClick={() => setGone({ row: r, restore: true })}>Restore</button>
          {me.user.role === 'super_admin' && <button type="button" className="btn btn-sm btn-danger" onClick={() => setPurge(r)}>Delete forever</button>}</>
        : <button type="button" className="btn btn-sm btn-danger" onClick={() => setGone({ row: r, restore: false })}>Delete</button>)}</span> },
  ];
  const byCall = st.view === 'calls';
  const views = <div className="ac-views" role="tablist" aria-label="View">{([['', 'Pipeline'], ['calls', 'By call']] as const).map(([k, l]) =>
    <button key={k} type="button" role="tab" aria-selected={st.view === k} className={st.view === k ? 'on' : ''} onClick={() => set('view', k)}>{l}</button>)}</div>;
  return <>
    <div className="page-h"><div><small className="apo2-eyebrow">Applications</small><h1>Applicants</h1><p>{byCall ? 'Everyone who applied, call by call. Open a call to review its applications.' : 'Every application, in all calls, by where it is. Click one to see its eligibility, scores and the next step.'}</p></div>{views}</div>
    {!byCall ? <section className="card ac-pipe"><Pipeline call="" onDrafts={() => set('view', 'calls')} stage={st.stage} setStage={(v) => set('stage', v)} q={st.find} setQ={(v) => set('find', v)} eligibility={st.eligibility} setEligibility={(v) => set('eligibility', v)} /></section> : <>
    {rows && rows.length > 0 && <Stats label="Applicants" items={kpis.map(([label, n, sub, tone, icon]) => ({ label, n: n.toLocaleString('en-GB'), sub, tone, icon }))} />}
    <section className="card">
      <ListToolbar tabs={TABS.map(([k, l, f]) => [k, l, base.filter(f).length])} value={tab} onChange={(v) => set('status', v)} q={st.q} setQ={(v) => set('q', v)} placeholder="Search calls or projects" />
      {!rows ? <TableSkeleton /> : <DataTable id="apply-applicants" rows={shown} total={base.length} rowKey={(r) => r.id} columns={columns} initialSort={{ key: 'total', dir: 'asc' }}
        onOpen={(r) => navigate(`/studio/apply/calls/${r.id}/applicants`)}
        empty={<EmptyState icon="users" text={tab === 'archived' ? 'No archived calls' : rows.length ? 'No calls match' : 'No applications yet'} sub={rows.length ? undefined : 'Calls appear here once they are scheduled or open.'}
          onClear={st.q || tab !== 'all' ? () => { set('q', ''); set('status', 'all'); } : undefined} />} />}
    </section></>}
    {gone && <DeleteCall row={gone.row} restore={gone.restore} onClose={() => setGone(null)} onDone={() => { setGone(null); void load(); }} />}
    {purge && <PurgeCall row={purge} onClose={() => setPurge(null)} onDone={() => { setPurge(null); void load(); }} />}
  </>;
}

/** A call's Applicants tab: the stage pipeline, every application as a spreadsheet (answers as columns, filters), or the
 *  people who started and did not submit. */
export function CallApplicants({ callId }: { callId: string }) {
  const [st, set] = useUrlState({ stage: 'all', q: '', eligibility: '', bin: '', view: '' });
  const [title, setTitle] = useState(''); const [exporting, setExporting] = useState(false); const can = useCan();
  useEffect(() => { api<{ title: string }>(`/apply/calls/${callId}`).then((c) => setTitle(c.title)).catch(() => {}); }, [callId]);
  // the last choice is remembered on this computer
  const view = st.view || (() => { try { return localStorage.getItem('afcd-applicants-view') ?? 'pipeline'; } catch { return 'pipeline'; } })();
  const pick = (v: string) => { set('view', v); if (v !== 'unfinished') try { localStorage.setItem('afcd-applicants-view', v); } catch { /* ignore */ } };
  return <>
    <div className="exp-bar"><div className="rs-switch" role="radiogroup" aria-label="How to show the applications" onKeyDown={radioKeys}>
      {[['pipeline', 'Pipeline'], ['table', 'Table'], ['unfinished', 'Unfinished']].map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={view === k} tabIndex={radioTab(view === k)} className={view === k ? 'on' : ''} onClick={() => pick(k)}>{l}</button>)}
    </div>
      {view !== 'unfinished' && can('apply.submission.read') && can('apply.export') && <button type="button" className="btn btn-primary" onClick={() => setExporting(true)}><Icon n="download" />Export</button>}</div>
    {exporting && <ExportStudio callId={callId} title={title} onClose={() => setExporting(false)}
      start={view === 'pipeline' ? { statuses: STAGES.find((s) => s.key === st.stage)?.statuses ?? [], eligibility: st.eligibility, q: st.q } : undefined} />}
    {view === 'unfinished' ? <UnfinishedApplications callId={callId} /> : view === 'table' ? <ResponsesTable callId={callId} callTitle={title} />
      : <Pipeline call={callId} fixed onDrafts={() => pick('unfinished')} bin={st.bin === '1'} setBin={(v) => set('bin', v ? '1' : '')} stage={st.stage} setStage={(v) => set('stage', v)} q={st.q} setQ={(v) => set('q', v)} eligibility={st.eligibility} setEligibility={(v) => set('eligibility', v)} />}
  </>;
}

function Pipeline({ call, fixed, onDrafts, bin = false, setBin, stage: key, setStage, q, setQ, eligibility, setEligibility }: { call: string; fixed?: boolean; onDrafts?: () => void; bin?: boolean; setBin?: (v: boolean) => void; stage: string; setStage: (v: string) => void; q: string; setQ: (v: string) => void; eligibility: string; setEligibility: (v: string) => void }) {
  const can = useCan();
  const [counts, setCounts] = useState<Counts | null>(null); const [search, setSearch] = useState(q); const [gen, setGen] = useState(0); const [team, setTeam] = useState('');
  // the application drawer: ?app=<id> in the address, so it can be linked to, and Back closes it
  const [app, setApp] = useState(() => new URLSearchParams(location.search).get('app') ?? '');
  const [ids, setIds] = useState<string[]>([]); const pushed = useRef(false);
  useEffect(() => { const f = () => setApp(new URLSearchParams(location.search).get('app') ?? ''); window.addEventListener('popstate', f); return () => window.removeEventListener('popstate', f); }, []);
  const openApp = (id: string) => { const u = new URL(location.href); u.searchParams.set('app', id); if (!app) { history.pushState(history.state, '', u); pushed.current = true; } else history.replaceState(history.state, '', u); setApp(id); };
  const closeApp = () => { if (pushed.current) { pushed.current = false; history.back(); } else { const u = new URL(location.href); u.searchParams.delete('app'); history.replaceState(history.state, '', u); } setApp(''); };
  const loadCounts = useCallback(() => { api<Counts>(`/apply/submissions/counts${call ? `?call=${call}` : ''}`).then(setCounts).catch(() => setCounts(null)); }, [call]);
  useEffect(() => { loadCounts(); }, [loadCounts, gen]);
  useEffect(() => { const h = setTimeout(() => { if (search !== q) setQ(search); }, 350); return () => clearTimeout(h); }, [search]);
  const stage = STAGES.find((s) => s.key === key) ?? STAGES[0];
  // ranking and decisions belong to one call; across calls these stages are a plain list
  const ranked = !bin && !!call && ['review', 'shortlist'].includes(stage.key);
  const decisions = !bin && !!call && stage.key === 'decision';
  const changed = () => setGen((g) => g + 1);
  return <>
    <nav className="pl-stages" aria-label="Pipeline stages">
      {STAGES.map((s, i) => { const n = stageCount(counts, s.statuses); const on = !bin && s.key === stage.key;
        return <button key={s.key} type="button" className={`pl-stage s-${s.key}${on ? ' on' : ''}`} aria-current={on ? 'step' : undefined} onClick={() => { setBin?.(false); setStage(s.key); }}
          title={s.key === 'all' || s.key === 'withdrawn' ? s.label : `Step ${i}: ${s.label}`}>
          <span className="apl-lbl"><i className="apl-dot" aria-hidden="true" />{s.label}</span><b className="apl-n">{n ?? '·'}</b></button>; })}
    </nav>
    {!ranked && !decisions && <div className="pl-tools">
      <label className="apl-search"><Icon n="search" width={16} height={16} /><input className="input" type="search" placeholder="Search by name, email or reference" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search applications" /></label>
      <select className="select" value={eligibility} onChange={(e) => setEligibility(e.target.value)} aria-label="Eligibility"><option value="">Any eligibility</option>{Object.entries(ELIG).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <select className="select" value={team} onChange={(e) => setTeam(e.target.value)} aria-label="Individuals or teams"><option value="">Individuals and teams</option><option value="individual">Individuals</option><option value="team">Teams</option></select>
      {counts && counts.drafts > 0 && can('apply.submission.read') && <button type="button" className="apl-chip" title="Started, not submitted yet. See who." onClick={onDrafts}><Icon n="clock" width={13} height={13} />{counts.drafts} unfinished</button>}
      {setBin && (bin || (counts?.deleted ?? 0) > 0) && <button type="button" className={`btn btn-sm pl-bin${bin ? ' on' : ''}`} aria-pressed={bin} onClick={() => setBin(!bin)}>{bin ? 'Back to applicants' : `Deleted (${counts?.deleted ?? 0})`}</button>}
    </div>}
    {bin ? <SubmissionsTable bin call={call} onChanged={changed} onOpen={openApp} onRows={setIds} reloadKey={gen} status="" eligibility={eligibility} q={q} team={team}
      hint="Deleted applications. Nothing was erased: Restore puts one back where it was." />
    : ranked || decisions ? <>
      <div className="pl-hint pl-hint-card">{stage.hint}{stage.key === 'review' && can('apply.evaluation.manage') && <> <Link to={`/studio/apply/calls/${call}/reviews`}>Assign reviewers</Link></>}</div>
      {decisions ? <DecisionStage key={call} callId={call} onChanged={changed} onOpen={openApp} onRows={setIds} reloadKey={gen} /> : <ShortlistStage key={`${call}:${stage.key}`} callId={call} stages={stage.statuses} onChanged={changed} onOpen={openApp} onRows={setIds} reloadKey={gen} />}
    </> : <SubmissionsTable call={call} onChanged={changed} onOpen={openApp} onRows={setIds} reloadKey={gen} status={stage.statuses.join(',')} eligibility={eligibility} q={q} team={team}
      hint={stage.hint ? <>{stage.hint}{!call && ['review', 'shortlist', 'decision'].includes(stage.key) && !fixed && ' Choose a call above to rank by score and decide.'}</> : undefined} />}
    {app && <ApplicationDrawer key="drawer" id={app} ids={ids.includes(app) ? ids : [app]} onClose={closeApp} onNav={openApp} onChanged={changed} />}
  </>;
}
