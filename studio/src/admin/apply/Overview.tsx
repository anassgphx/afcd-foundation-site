// AFCD Apply → Overview. Only real numbers from the server. Application counts (received, drafts, reviews, decisions)
// join this page when calls accept applications; until then it does not show empty or invented figures.
// Layout: four headline numbers with their share of all applications, the acceptance rate and what needs attention,
// the calls' lifecycle as one row of steps, then the charts and two columns of lists (deadlines / activity).
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Icon, Link, ago, useCan } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { CALL_STATUS } from './shared.tsx';
import { RetentionDue } from './Retention.tsx';
import { Attention, CALL_TONE, type Tone } from './kit.tsx';
import './kit.css';
import './overview.css';

type Mini = { id: string; reference: string; title: string; status: string; opensAt: string | null; closesAt: string | null; timeZone: string };
export type Data = {
  kpis: { open: number; paused: number; scheduled: number; inReview: number; closingThisWeek: number; underEvaluation: number; drafts: number; total: number };
  deadlines: Mini[]; openings: Mini[]; waiting: Mini[]; serverTime: string;
  applications: { total: number; drafts: number; status: Record<string, number>; eligibility: Record<string, number> };
  trends: { days: { day: string; n: number }[]; last30: number; prev30: number; timeZone: string;
    byCall: { id: string; reference: string; title: string; status: string; project: string | null; total: number; selected: number; pending: number }[] };
  outbox: null | { queued: number; failed: number; sent: number; ready: boolean };
  retention?: Parameters<typeof RetentionDue>[0]['rows'];
  recent: null | { id: string; reference: string; applicantName: string; callTitle: string; status: string; eligibility: string; overridden: boolean; submittedAt: string }[];
  activity: { id: string; callId: string; reference: string; title: string; kind: string; fromStatus: string | null; toStatus: string | null; createdAt: string; actorName: string | null }[];
};

const DAY = 86400_000;

export type Intake = { id: string; reference: string; title: string; status: string; total: number; target: number | null; daysLeft: number | null; opensAt: string | null; closesAt: string | null; state: string };
export type Task = { key: string; n: number; title: string; sub: string; cta: string; to: string; tone: Tone };

/** "Needs you today": only what this person can act on, and only when there is something (no zero rows). */
export function todayTasks(d: Pick<Data, 'applications' | 'waiting'> & { myPending?: number | null; toApprove?: number | null }, can: (p: string) => boolean): Task[] {
  const s = d.applications.status; const fresh = s.submitted ?? 0; const flagged = d.applications.eligibility.needs_review ?? 0;
  const APPS = '/studio/apply/applicants';
  const all: (Task | false)[] = [
    can('apply.submission.read') && fresh > 0 && { key: 'new', n: fresh, title: `New application${fresh === 1 ? '' : 's'} to screen`, sub: 'Not looked at yet', cta: 'Screen now', to: `${APPS}?stage=new`, tone: 'info' },
    (d.myPending ?? 0) > 0 && { key: 'reviews', n: d.myPending!, title: `Review${d.myPending === 1 ? '' : 's'} assigned to you`, sub: 'Not final yet', cta: 'Continue', to: '/studio/apply/reviews', tone: 'violet' },
    can('apply.submission.read') && flagged > 0 && { key: 'flagged', n: flagged, title: 'Flagged by the eligibility rules', sub: 'The form’s rules need a person to check', cta: 'Check', to: `${APPS}?eligibility=needs_review`, tone: 'warn' },
    (d.toApprove ?? 0) > 0 && { key: 'approve', n: d.toApprove!, title: `Result${d.toApprove === 1 ? '' : 's'} waiting for your approval`, sub: 'Proposed by another team member · emails go after approval', cta: 'Approve', to: `${APPS}?stage=decision`, tone: 'ok' },
    can('apply.call.approve') && d.waiting.length > 0 && { key: 'calls', n: d.waiting.length, title: `Call${d.waiting.length === 1 ? '' : 's'} waiting for approval`, sub: d.waiting.map((c) => c.title).slice(0, 2).join(' · '), cta: 'Review', to: '/studio/apply/calls?status=in_review', tone: 'teal' },
  ];
  return all.filter(Boolean) as Task[];
}

/** The stage tiles: everything not withdrawn, grouped the way the team works through it. */
export function stageTiles(s: Record<string, number>) {
  const n = (...ks: string[]) => ks.reduce((x, k) => x + (s[k] ?? 0), 0);
  const tiles = [
    { key: 'new', label: 'New', n: n('submitted'), hint: 'Not looked at yet', tone: 'info' as Tone },
    { key: 'eligibility', label: 'Eligibility', n: n('eligibility_review'), hint: 'Being screened', tone: 'warn' as Tone },
    { key: 'review', label: 'In review', n: n('under_evaluation'), hint: 'With reviewers', tone: 'violet' as Tone },
    { key: 'shortlist', label: 'Shortlist', n: n('shortlisted', 'interview'), hint: n('interview') ? `${n('interview')} at interview` : 'Including interviews', tone: 'ok' as Tone },
    { key: 'decision', label: 'Decision', n: n('selected', 'waitlisted', 'not_selected'), hint: n('selected') ? `${n('selected')} selected` : 'Decided and approved', tone: 'neutral' as Tone },
  ];
  const total = Math.max(1, tiles.reduce((x, t) => x + t.n, 0));
  return { tiles: tiles.map((t) => ({ ...t, pct: Math.round((t.n / total) * 100) })), progress: tiles.slice(0, 4).reduce((x, t) => x + t.n, 0), decided: tiles[4].n };
}

const hello = (h = new Date().getHours()) => h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';

export function ApplyOverview() {
  const can = useCan();
  const [d, setD] = useState<(Data & { myPending: number | null; toApprove: number | null }) | null>(null); const [err, setErr] = useState('');
  const [intake, setIntake] = useState<Intake[] | null>(null);
  useEffect(() => { api<Data & { myPending: number | null; toApprove: number | null }>('/apply/overview').then(setD).catch((e) => setErr(e.message)); api<Intake[]>('/apply/intake').then(setIntake).catch(() => setIntake([])); }, []);
  if (err) return <div className="notice n-warn"><div>{err}</div></div>;
  if (!d) return <Loading />;
  const now = new Date(d.serverTime).getTime();
  const k = d.kpis; const a = d.applications;
  const APPS = '/studio/apply/applicants';
  const tasks = todayTasks(d, can);
  const { tiles, progress, decided } = stageTiles(a.status);
  const calls = (intake ?? []).filter((c) => c.status !== 'scheduled' || c.opensAt);
  const ob = d.outbox;
  const what = (x: Data['activity'][number]) => x.kind === 'form_published' ? 'form version published' : x.kind === 'extend' ? 'deadline extended' : x.kind === 'reopen' ? 'reopened' : x.kind === 'edit' ? 'edited while released' : x.kind === 'duplicate' ? 'created as a copy'
    : x.fromStatus ? `${CALL_STATUS[x.fromStatus] ?? x.fromStatus} → ${CALL_STATUS[x.toStatus ?? ''] ?? x.toStatus}` : 'created';

  return <div className="apo apo2">
    <div className="page-h apo2-h"><div><small className="apo2-eyebrow">Applications</small><h1>{tasks.length ? `${hello()}. Here is what needs you.` : `${hello()}. Nothing needs you right now.`}</h1>
      <p>{k.open} call{k.open === 1 ? '' : 's'} open · {a.total} application{a.total === 1 ? '' : 's'} · times in Morocco time</p></div>
      <div className="apo2-acts">{can('apply.read') && <Link className="btn" to="/studio/apply/analytics">Report (PDF)</Link>}
        {can('apply.call.manage') && <Link className="btn btn-primary" to="/studio/apply/calls?new=1"><Icon n="plus" />New call</Link>}</div></div>

    {k.total === 0 ? <section className="card ap-empty"><Icon n="spark" /><div><b>No calls yet</b><p>Create a call, send it for review, then schedule its opening. Application forms come next.</p></div>
      {can('apply.call.manage') && <Link className="btn btn-sm btn-primary" to="/studio/apply/calls?new=1">New call</Link>}</section> : <>
      {ob && ob.failed > 0 ? <Attention tone="bad" icon="alert" title={`${ob.failed} email${ob.failed === 1 ? '' : 's'} could not be sent.`} action={<Link to="/studio/apply/messages" className="apo2-go">Open Messages →</Link>}>Check the address, then send again.</Attention>
        : ob && !ob.ready && ob.queued > 0 ? <Attention tone="warn" icon="mail" title={`${ob.queued} email${ob.queued === 1 ? ' is' : 's are'} waiting in the outbox.`} action={<Link to="/studio/apply/messages" className="apo2-go">Open Messages →</Link>}>Email sending isn’t set up, so applicants have not been told yet.</Attention> : null}

      <div className="apo2-two">
        <section className="apo-panel apo2-todo" aria-labelledby="apo2-todo"><header className="apo2-ph"><h2 id="apo2-todo">Needs you today</h2>
          {tasks.length > 0 && <small>{tasks.length} task{tasks.length === 1 ? '' : 's'} · {tasks.reduce((x, t) => x + t.n, 0)} item{tasks.reduce((x, t) => x + t.n, 0) === 1 ? '' : 's'}</small>}</header>
          {tasks.length ? <ul>{tasks.map((t) => <li key={t.key}><span className={`apo2-n apo-t-${t.tone}`}>{t.n}</span><span className="apo2-tt"><b>{t.title}</b><small>{t.sub}</small></span>
            <Link to={t.to} className="btn btn-sm">{t.cta}</Link></li>)}</ul>
            : <p className="apo2-clear"><Icon n="checkcircle" />All clear: nothing is waiting for you.</p>}
        </section>
        <section className="apo-panel apo2-calls" aria-labelledby="apo2-calls"><header className="apo2-ph"><h2 id="apo2-calls">Open calls</h2><Link to="/studio/apply/calls">All calls →</Link></header>
          {intake === null ? <p className="muted">Loading…</p> : calls.length ? <ul>{calls.map((c) => <li key={c.id}><OpenCall c={c} now={now} /></li>)}</ul>
            : <p className="muted">No call is open or scheduled.</p>}
        </section>
      </div>

      {a.total > 0 && <section className="apo-panel apo2-pipe" aria-labelledby="apo2-pipe"><header className="apo2-ph"><div><h2 id="apo2-pipe">Where applications are</h2><p>All calls together. Click a stage to open those applications.</p></div>
        <small>{progress} in progress · {decided} decided</small></header>
        <div className="apo2-tiles">{tiles.map((t) => <Link key={t.key} to={`${APPS}?stage=${t.key}`} className={`apo2-tile apo-t-${t.tone}`}><span>{t.label}</span><b>{t.n}</b>
          <span className="apo2-tbar" aria-hidden="true"><i style={{ width: `${t.pct}%` }} /></span><small>{t.hint}</small></Link>)}</div>
      </section>}

      {d.activity.length > 0 && <section className="apo-panel apo2-feed" aria-labelledby="apo2-feed"><h2 id="apo2-feed">Recent activity</h2>
        <ol>{d.activity.map((x) => <li key={x.id}><i className={`apo-t-${CALL_TONE[x.toStatus ?? ''] ?? 'neutral'}`} aria-hidden="true" />
          <span><Link to={`/studio/apply/calls/${x.callId}`}>{x.title}</Link>: {what(x)}{x.actorName ? ` · ${x.actorName}` : ''}</span><small>{ago(x.createdAt)}</small></li>)}</ol></section>}

      {a.total > 0 && <div className="apo-cols apo-charts">
        <section className="apo-panel ap-chart"><header className="ap-h"><h2>Applications per day</h2><small className="muted">Last 30 days, Morocco time</small></header><Trend t={d.trends} /></section>
        {d.trends.byCall.length > 0 && <section className="apo-panel ap-chart"><header className="ap-h"><h2>By call</h2><Link to={APPS} className="btn btn-ghost btn-sm">Applicants</Link></header><ByCall rows={d.trends.byCall} /></section>}
      </div>}
      {d.retention && <RetentionDue rows={d.retention} />}
    </>}
  </div>;
}

/** An open (or scheduled) call: days left, applications against its target, and a bar. */
function OpenCall({ c, now }: { c: Intake; now: number }) {
  const close = c.closesAt ? new Date(c.closesAt).getTime() : 0;
  const days = close ? Math.max(0, Math.ceil((close - now) / DAY)) : null;
  const left = c.status === 'scheduled' ? `Opens ${new Date(c.opensAt!).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Casablanca' })}`
    : c.status === 'paused' ? 'Paused' : days === null ? 'No deadline' : days === 0 ? 'Closes today' : `${days} day${days === 1 ? '' : 's'} left`;
  const tone: Tone = c.status === 'open' && days !== null && days <= 7 ? 'warn' : 'neutral';
  const pct = c.target ? Math.min(100, Math.round((c.total / c.target) * 100)) : null;
  return <Link to={`/studio/apply/calls/${c.id}`} className="apo2-call">
    <span className="apo2-call-t"><b>{c.title}</b><span className={`apo-pill apo-t-${tone}`}>{left}</span></span>
    <span className="apo2-call-m"><span><span className="mono">{c.reference}</span>{c.closesAt ? ` · closes ${new Date(c.closesAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Casablanca' })}` : ''}</span>
      <span><b>{c.total}</b>{c.target ? ` / ${c.target} target` : ` application${c.total === 1 ? '' : 's'}`}</span></span>
    {pct !== null && <span className="apo2-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${pct}% of the target`}><i style={{ width: `${pct}%` }} /></span>}
  </Link>;
}

const dayLabel = (k: string) => new Date(`${k}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** 30 columns, one per day; the total against the 30 days before. */
function Trend({ t }: { t: Data['trends'] }) {
  const max = Math.max(1, ...t.days.map((x) => x.n));
  const diff = t.last30 - t.prev30;
  const vs = t.prev30 === 0 ? (t.last30 ? 'none in the 30 days before' : '') : `${diff >= 0 ? '+' : '−'}${Math.abs(Math.round((diff / t.prev30) * 100))}% on the 30 days before (${t.prev30})`;
  return <>
    <p className="ap-trend-sum"><b>{t.last30}</b><span>in the last 30 days{vs ? ` · ${vs}` : ''}</span></p>
    <div className="ap-trend" role="img" aria-label={`Applications per day, last 30 days: ${t.last30} in all`}>
      {t.days.map((x) => <span key={x.day} title={`${dayLabel(x.day)}: ${x.n}`}><i style={{ height: `${(x.n / max) * 100}%` }} /></span>)}</div>
    <div className="ap-axis"><span>{dayLabel(t.days[0].day)}</span><span>Today</span></div>
  </>;
}

/** Applications per call: a bar for the total, with how many are selected and still to review. */
function ByCall({ rows }: { rows: Data['trends']['byCall'] }) {
  const max = Math.max(1, ...rows.map((r) => r.total));
  return <table className="ap-t ap-bycall"><thead><tr><th>Call</th><th className="sr-only">Share</th><th className="r">Applications</th><th className="r">To review</th><th className="r">Selected</th></tr></thead>
    <tbody>{rows.map((r) => <tr key={r.id}><td><Link to={`/studio/apply/calls/${r.id}`}>{r.title}</Link><small>{r.project ? `${r.project} · ` : ''}<span className="mono">{r.reference}</span></small></td>
      <td className="ap-bar-cell"><span className="ap-bar"><i style={{ width: `${(r.total / max) * 100}%` }} /></span></td>
      <td className="r"><b>{r.total}</b></td><td className="r">{r.pending}</td><td className="r">{r.selected}</td></tr>)}</tbody></table>;
}
