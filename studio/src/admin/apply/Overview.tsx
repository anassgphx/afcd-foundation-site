// AFCD Apply → Overview. Only real numbers from the server. Application counts (received, drafts, reviews, decisions)
// join this page when calls accept applications; until then it does not show empty or invented figures.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Icon, Link, ago, useCan } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { CallBadge, CALL_STATUS, inZone, relative } from './shared.tsx';
import { BAR, ELIGIBILITY_STATES, STAGES, STAGE_KEYS } from '../../server/modules/apply/stages.ts';
import { StatusBadge } from './badges.tsx';
import { RetentionDue } from './Retention.tsx';
const ELIG: Record<string, string> = Object.fromEntries(Object.entries(ELIGIBILITY_STATES).map(([k, d]) => [k, d.label]));

type Mini = { id: string; reference: string; title: string; status: string; opensAt: string | null; closesAt: string | null; timeZone: string };
type Data = {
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

export function ApplyOverview() {
  const can = useCan();
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState('');
  useEffect(() => { api<Data>('/apply/overview').then(setD).catch((e) => setErr(e.message)); }, []);
  if (err) return <div className="notice n-warn"><div>{err}</div></div>;
  if (!d) return <Loading />;
  const now = new Date(d.serverTime).getTime();
  const k = d.kpis;
  const a = d.applications;
  type Kpi = [string, number | string, string, string];
  const st = (...ks: string[]) => ks.reduce((n, x) => n + (a.status[x] ?? 0), 0);
  const decided = st('selected', 'waitlisted', 'not_selected');
  const appKpis: Kpi[] = [
    ['Applications received', a.total, '/studio/apply/applicants', a.drafts ? `${a.drafts} more started, not submitted` : 'Submitted applications'],
    ['Pending review', st('submitted', 'eligibility_review', 'under_evaluation'), '/studio/apply/applicants', `${st('submitted')} new, ${st('under_evaluation')} with reviewers`],
    ['Shortlisted', st('shortlisted', 'interview'), '/studio/apply/applicants', st('interview') ? `${st('interview')} at interview` : 'Including interviews'],
    ['Accepted', st('selected'), '/studio/apply/applicants', st('waitlisted') ? `${st('waitlisted')} on the waiting list` : 'Selected, decision approved'],
    ['Acceptance rate', decided ? `${Math.round((st('selected') / decided) * 100)}%` : '—', '', decided ? `Selected out of ${decided} decided` : 'No decision yet'],
    ['Needs eligibility review', a.eligibility.needs_review ?? 0, '/studio/apply/applicants', 'Flagged by the form’s rules'],
    ...(d.outbox ? [['Email errors', d.outbox.failed, '/studio/apply/messages', d.outbox.ready ? `${d.outbox.queued} waiting to send` : 'Email sending is not set up'] as Kpi] : []),
  ];
  const callKpis: Kpi[] = [
    ['Open calls', k.open, 'open', k.paused ? `${k.paused} paused` : 'Accepting applications'],
    ['Closing this week', k.closingThisWeek, 'open', 'Open calls with a deadline in 7 days'],
    ['Scheduled', k.scheduled, 'scheduled', 'Approved, opening on their date'],
    ['Awaiting approval', k.inReview, 'in_review', 'Submitted for review'],
    ['Under evaluation', k.underEvaluation, 'under_evaluation', 'Closed, being assessed'],
    ['Drafts', k.drafts, 'draft', 'Being prepared'],
  ];
  const tiles = (list: Kpi[]) => <div className="ap-kpis">{list.map(([l, n, s, sub]) => s === '' ? <div key={l} className="ap-kpi"><span>{l}</span><b>{n}</b><small title={sub}>{sub}</small></div>
    : <Link key={l} to={s.startsWith('/') ? s : `/studio/apply/calls?status=${s}`} className="ap-kpi"><span>{l}</span><b>{n}</b><small title={sub}>{sub}</small></Link>)}</div>;
  const what = (a: Data['activity'][number]) => a.kind === 'form_published' ? 'Form version published' : a.kind === 'extend' ? 'Deadline extended' : a.kind === 'reopen' ? 'Reopened' : a.kind === 'edit' ? 'Edited while released' : a.kind === 'duplicate' ? 'Created as a copy'
    : a.fromStatus ? `${CALL_STATUS[a.fromStatus] ?? a.fromStatus} → ${CALL_STATUS[a.toStatus ?? ''] ?? a.toStatus}` : 'Created';
  return <>
    <div className="page-h"><div><h1>Applications</h1><p>Calls for applications run from AFCD Studio: they open and close on the server’s clock.</p></div>
      {can('apply.call.manage') && <Link className="btn btn-primary" to="/studio/apply/calls?new=1"><Icon n="plus" />New call</Link>}</div>
    {k.total === 0 ? <section className="card ap-empty"><Icon n="spark" /><div><b>No calls yet</b><p>Create a call, send it for review, then schedule its opening. Application forms come next.</p></div>
      {can('apply.call.manage') && <Link className="btn btn-sm btn-primary" to="/studio/apply/calls?new=1">New call</Link>}</section> : <>
      <h2 className="ap-sec">Applications</h2>
      {tiles(appKpis)}
      {a.total > 0 && <div className="ap-grid ap-charts">
        <section className="card ap-chart"><header className="ap-h"><h2>Applications per day</h2><small className="muted">Last 30 days, Morocco time</small></header><Trend t={d.trends} /></section>
        <section className="card ap-chart"><header className="ap-h"><h2>Where applications are</h2><small className="muted">{a.total} in all</small></header><Stages status={a.status} total={a.total} /></section>
        {d.trends.byCall.length > 0 && <section className="card ap-chart ap-span"><header className="ap-h"><h2>By call</h2><Link to="/studio/apply/applicants" className="btn btn-ghost btn-sm">Applicants</Link></header><ByCall rows={d.trends.byCall} /></section>}
      </div>}
      <h2 className="ap-sec">Calls</h2>
      {tiles(callKpis)}
      <div className="ap-grid">
        {d.recent && d.recent.length > 0 && <section className="card"><header className="ap-h"><h2>Recent applications</h2><Link to="/studio/apply/applicants" className="btn btn-ghost btn-sm">All</Link></header>
          <table className="ap-t"><tbody>{d.recent.map((r) => <tr key={r.id}><td><Link to={`/studio/apply/applicants/${r.id}`}>{r.applicantName || r.reference}</Link><small>{r.reference} · {r.callTitle}</small></td>
            <td className="r"><small>{ELIG[r.eligibility]}{r.overridden ? ' (corrected)' : ''}</small><small>{ago(r.submittedAt)}</small></td></tr>)}</tbody></table></section>}
        {d.retention && <RetentionDue rows={d.retention} />}
        {d.deadlines.length > 0 && <section className="card"><header className="ap-h"><h2>Deadlines</h2></header>
          <table className="ap-t"><tbody>{d.deadlines.map((c) => <tr key={c.id}><td><Link to={`/studio/apply/calls/${c.id}`}>{c.title}</Link><small className="mono">{c.reference}</small></td>
            <td><CallBadge s={c.status} /></td><td className="r"><b>{relative(c.closesAt, now)}</b><small>{inZone(c.closesAt, c.timeZone, false)}</small></td></tr>)}</tbody></table></section>}
        {d.openings.length > 0 && <section className="card"><header className="ap-h"><h2>Opening soon</h2></header>
          <table className="ap-t"><tbody>{d.openings.map((c) => <tr key={c.id}><td><Link to={`/studio/apply/calls/${c.id}`}>{c.title}</Link><small className="mono">{c.reference}</small></td>
            <td className="r"><b>{relative(c.opensAt, now)}</b><small>{inZone(c.opensAt, c.timeZone, false)}</small></td></tr>)}</tbody></table></section>}
        {d.waiting.length > 0 && <section className="card"><header className="ap-h"><h2>Waiting for approval</h2></header>
          <table className="ap-t"><tbody>{d.waiting.map((c) => <tr key={c.id}><td><Link to={`/studio/apply/calls/${c.id}`}>{c.title}</Link><small className="mono">{c.reference}</small></td><td className="r"><CallBadge s={c.status} /></td></tr>)}</tbody></table></section>}
        {d.activity.length > 0 && <section className="card"><header className="ap-h"><h2>Recent activity</h2></header>
          <table className="ap-t"><tbody>{d.activity.map((a) => <tr key={a.id}><td><Link to={`/studio/apply/calls/${a.callId}`}>{a.title}</Link><small>{what(a)}</small></td>
            <td className="r"><small>{a.actorName ?? 'Scheduler'}</small><small>{ago(a.createdAt)}</small></td></tr>)}</tbody></table></section>}
      </div>
    </>}
  </>;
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

/** One stacked bar in the shared stage colours, and a legend with counts. */
function Stages({ status, total }: { status: Record<string, number>; total: number }) {
  const keys = STAGE_KEYS.filter((s) => status[s]);
  const pct = (n: number) => `${Math.round((n / total) * 100)}%`;
  return <>
    <div className="ap-stack" role="img" aria-label={keys.map((s) => `${STAGES[s].label} ${status[s]}`).join(', ')}>
      {keys.map((s) => <span key={s} style={{ flexGrow: status[s], background: BAR[STAGES[s].tone] }} title={`${STAGES[s].label}: ${status[s]} (${pct(status[s])})`} />)}</div>
    <ul className="ap-legend">{keys.map((s) => <li key={s}><StatusBadge category="stage" status={s} size="sm" /><b>{status[s]}</b><small>{pct(status[s])}</small></li>)}</ul>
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
