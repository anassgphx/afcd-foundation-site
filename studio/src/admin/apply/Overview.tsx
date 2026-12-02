// AFCD Apply → Overview. Only real numbers from the server. Application counts (received, drafts, reviews, decisions)
// join this page when calls accept applications; until then it does not show empty or invented figures.
// Layout: four headline numbers with their share of all applications, the acceptance rate and what needs attention,
// the calls' lifecycle as one row of steps, then the charts and two columns of lists (deadlines / activity).
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Icon, Link, ago, useCan } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { CallBadge, CALL_STATUS, inZone, relative } from './shared.tsx';
import { BAR, ELIGIBILITY_STATES, STAGES, STAGE_KEYS } from '../../server/modules/apply/stages.ts';
import { StatusBadge } from './badges.tsx';
import { RetentionDue } from './Retention.tsx';
import './overview.css';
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

/** Colour families (overview.css): tinted background + same-hue text, all AA on their tint and on white. */
type Tone = 'info' | 'warn' | 'violet' | 'ok' | 'bad' | 'teal' | 'neutral';
const CALL_TONE: Record<string, Tone> = {
  draft: 'neutral', in_review: 'info', changes_requested: 'warn', approved: 'violet', scheduled: 'violet', open: 'ok', paused: 'warn',
  closed: 'teal', under_evaluation: 'teal', completed: 'neutral', archived: 'neutral',
};
const DAY = 86400_000;

export function ApplyOverview() {
  const can = useCan();
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState('');
  useEffect(() => { api<Data>('/apply/overview').then(setD).catch((e) => setErr(e.message)); }, []);
  if (err) return <div className="notice n-warn"><div>{err}</div></div>;
  if (!d) return <Loading />;
  const now = new Date(d.serverTime).getTime();
  const k = d.kpis;
  const a = d.applications;
  const st = (...ks: string[]) => ks.reduce((n, x) => n + (a.status[x] ?? 0), 0);
  const decided = st('selected', 'waitlisted', 'not_selected');
  const rate = decided ? Math.round((st('selected') / decided) * 100) : null;
  const APPS = '/studio/apply/applicants';

  const hero: { label: string; n: number; sub: string; tone: Tone; icon: string; share: boolean }[] = [
    { label: 'Applications received', n: a.total, sub: a.drafts ? `${a.drafts} more started, not submitted` : 'Submitted applications', tone: 'info', icon: 'inbox', share: false },
    { label: 'Pending review', n: st('submitted', 'eligibility_review', 'under_evaluation'), sub: `${st('submitted')} new, ${st('under_evaluation')} with reviewers`, tone: 'warn', icon: 'clock', share: true },
    { label: 'Shortlisted', n: st('shortlisted', 'interview'), sub: st('interview') ? `${st('interview')} at interview` : 'Including interviews', tone: 'violet', icon: 'layers', share: true },
    { label: 'Accepted', n: st('selected'), sub: st('waitlisted') ? `${st('waitlisted')} on the waiting list` : 'Selected, decision approved', tone: 'ok', icon: 'checkcircle', share: true },
  ];
  const elig = a.eligibility.needs_review ?? 0;
  const attention: { label: string; n: number; sub: string; tone: Tone; icon: string; to: string }[] = [
    { label: 'Needs eligibility review', n: elig, sub: 'Flagged by the form’s rules', tone: 'warn', icon: 'alert', to: APPS },
    { label: 'Closing this week', n: k.closingThisWeek, sub: 'Open calls with a deadline in 7 days', tone: 'warn', icon: 'calendar', to: '/studio/apply/calls?status=open' },
    ...(d.outbox ? [{ label: 'Email errors', n: d.outbox.failed, sub: d.outbox.ready ? `${d.outbox.queued} waiting to send` : 'Email sending is not set up', tone: 'bad' as Tone, icon: 'mail', to: '/studio/apply/messages' }] : []),
    { label: 'Started, not submitted', n: a.drafts, sub: 'Applicants with a saved draft', tone: 'info', icon: 'edit', to: APPS },
  ];
  const flagged = attention.filter((x) => x.n > 0 && x.tone !== 'info').length;
  const steps: { label: string; n: number; sub: string; tone: Tone; s: string }[] = [
    { label: 'Drafts', n: k.drafts, sub: 'Being prepared', tone: 'neutral', s: 'draft' },
    { label: 'Awaiting approval', n: k.inReview, sub: 'Submitted for review', tone: 'info', s: 'in_review' },
    { label: 'Scheduled', n: k.scheduled, sub: 'Opening on their date', tone: 'violet', s: 'scheduled' },
    { label: 'Open', n: k.open, sub: k.paused ? `${k.paused} paused` : 'Accepting applications', tone: 'ok', s: 'open' },
    { label: 'Under evaluation', n: k.underEvaluation, sub: 'Closed, being assessed', tone: 'teal', s: 'under_evaluation' },
  ];
  const what = (a: Data['activity'][number]) => a.kind === 'form_published' ? 'Form version published' : a.kind === 'extend' ? 'Deadline extended' : a.kind === 'reopen' ? 'Reopened' : a.kind === 'edit' ? 'Edited while released' : a.kind === 'duplicate' ? 'Created as a copy'
    : a.fromStatus ? `${CALL_STATUS[a.fromStatus] ?? a.fromStatus} → ${CALL_STATUS[a.toStatus ?? ''] ?? a.toStatus}` : 'Created';

  const left = <>
    {d.deadlines.length > 0 && <section className="apo-panel"><header className="apo-ph"><h2><span className="apo-ico sm apo-t-warn"><Icon n="clock" /></span>Deadlines</h2><Link to="/studio/apply/calls?status=open" className="btn btn-ghost btn-sm">Open calls</Link></header>
      <ul className="apo-list">{d.deadlines.map((c) => <Deadline key={c.id} c={c} now={now} />)}</ul></section>}
    {d.openings.length > 0 && <section className="apo-panel"><header className="apo-ph"><h2><span className="apo-ico sm apo-t-violet"><Icon n="calendar" /></span>Opening soon</h2></header>
      <ul className="apo-list">{d.openings.map((c) => <li key={c.id} className="apo-li"><div className="apo-li-main"><Link to={`/studio/apply/calls/${c.id}`}>{c.title}</Link><small className="mono">{c.reference}</small></div>
        <div className="apo-li-end"><span className="apo-pill apo-t-violet">{relative(c.opensAt, now)}</span><small>{inZone(c.opensAt, c.timeZone, false)}</small></div></li>)}</ul></section>}
    {d.waiting.length > 0 && <section className="apo-panel"><header className="apo-ph"><h2><span className="apo-ico sm apo-t-info"><Icon n="eye" /></span>Waiting for approval</h2></header>
      <ul className="apo-list">{d.waiting.map((c) => <li key={c.id} className="apo-li"><div className="apo-li-main"><Link to={`/studio/apply/calls/${c.id}`}>{c.title}</Link><small className="mono">{c.reference}</small></div>
        <div className="apo-li-end"><CallBadge s={c.status} /></div></li>)}</ul></section>}
  </>;
  const right = <>
    {d.recent && d.recent.length > 0 && <section className="apo-panel"><header className="apo-ph"><h2><span className="apo-ico sm apo-t-info"><Icon n="users" /></span>Recent applications</h2><Link to={APPS} className="btn btn-ghost btn-sm">All</Link></header>
      <ul className="apo-list">{d.recent.map((r) => <li key={r.id} className="apo-li"><div className="apo-li-main"><Link to={`/studio/apply/applicants/${r.id}`}>{r.applicantName || r.reference}</Link><small>{r.reference} · {r.callTitle}</small></div>
        <div className="apo-li-end"><StatusBadge category="eligibility" status={r.eligibility} size="sm" />{r.overridden && <small>Corrected</small>}<small>{ago(r.submittedAt)}</small></div></li>)}</ul></section>}
    {d.activity.length > 0 && <section className="apo-panel"><header className="apo-ph"><h2><span className="apo-ico sm apo-t-neutral"><Icon n="history" /></span>Recent activity</h2></header>
      <ol className="apo-feed">{d.activity.map((x) => <li key={x.id} className={`apo-t-${CALL_TONE[x.toStatus ?? ''] ?? 'neutral'}`}>
        <div className="apo-li-main"><Link to={`/studio/apply/calls/${x.callId}`}>{x.title}</Link>
          {x.fromStatus && x.toStatus ? <span className="apo-move"><CallBadge s={x.fromStatus} /><span aria-hidden="true">→</span><span className="sr-only">to</span><CallBadge s={x.toStatus} /></span> : <small>{what(x)}</small>}</div>
        <div className="apo-li-end"><small className="apo-who">{x.actorName ?? 'Scheduler'}</small><small>{ago(x.createdAt)}</small></div></li>)}</ol></section>}
    {d.retention && <RetentionDue rows={d.retention} />}
  </>;

  return <div className="apo">
    <div className="page-h"><div><h1>Applications</h1><p>Calls for applications run from AFCD Studio: they open and close on the server’s clock.</p></div>
      {can('apply.call.manage') && <Link className="btn btn-primary" to="/studio/apply/calls?new=1"><Icon n="plus" />New call</Link>}</div>
    {k.total === 0 ? <section className="card ap-empty"><Icon n="spark" /><div><b>No calls yet</b><p>Create a call, send it for review, then schedule its opening. Application forms come next.</p></div>
      {can('apply.call.manage') && <Link className="btn btn-sm btn-primary" to="/studio/apply/calls?new=1">New call</Link>}</section> : <>
      <section className="apo-sec" aria-labelledby="apo-apps"><h2 id="apo-apps" className="apo-sec-h">Applications</h2>
        <ul className="apo-hero">{hero.map((h) => {
          const pct = a.total ? Math.round((h.n / a.total) * 100) : 0;
          return <li key={h.label}><Link to={APPS} className={`apo-kpi apo-t-${h.tone}`}>
            <span className="apo-kpi-top"><span className="apo-ico"><Icon n={h.icon} /></span><span className="apo-kpi-l">{h.label}</span></span>
            <b>{h.n}</b>
            <span className="apo-meter" aria-hidden="true"><i style={{ width: `${h.share ? pct : a.total ? 100 : 0}%` }} /></span>
            <small title={h.sub}>{h.share && a.total ? <><em>{pct}%</em> of received · </> : null}{h.sub}</small>
          </Link></li>;
        })}</ul>
        <div className="apo-row">
          <section className="apo-panel apo-rate"><header className="apo-ph"><h2>Acceptance rate</h2></header>
            <div className="apo-rate-b">
              <div className={`apo-ring${rate === null ? ' is-empty' : ''}`} style={{ '--p': rate ?? 0 } as React.CSSProperties} role="img" aria-label={rate === null ? 'No decision yet' : `${rate}% accepted`}><span>{rate === null ? '—' : `${rate}%`}</span></div>
              <div className="apo-rate-t"><b>{rate === null ? 'No decision yet' : `${st('selected')} selected`}</b>
                <small>{decided ? `out of ${decided} decided` : 'Shows once decisions are approved'}</small>
                {decided > 0 && <ul className="apo-split">
                  <li className="apo-t-ok"><i />{st('selected')} selected</li><li className="apo-t-warn"><i />{st('waitlisted')} waitlisted</li><li className="apo-t-bad"><i />{st('not_selected')} not selected</li></ul>}</div>
            </div></section>
          <section className="apo-panel"><header className="apo-ph"><h2>Needs attention</h2>
            {flagged ? <span className="apo-pill apo-t-warn">{flagged} to check</span> : <span className="apo-pill apo-t-ok"><Icon n="check" />All clear</span>}</header>
            <ul className="apo-att">{attention.map((x) => <li key={x.label}><Link to={x.to} className={x.n > 0 ? `is-on apo-t-${x.tone}` : 'apo-t-neutral'}>
              <span className="apo-ico sm"><Icon n={x.icon} /></span><span className="apo-att-t"><span>{x.label}</span><small>{x.sub}</small></span><b>{x.n}</b></Link></li>)}</ul></section>
        </div>
      </section>

      {a.total > 0 && <div className="apo-cols apo-charts">
        <section className="apo-panel ap-chart"><header className="ap-h"><h2>Applications per day</h2><small className="muted">Last 30 days, Morocco time</small></header><Trend t={d.trends} /></section>
        <section className="apo-panel ap-chart"><header className="ap-h"><h2>Where applications are</h2><small className="muted">{a.total} in all</small></header><Stages status={a.status} total={a.total} /></section>
        {d.trends.byCall.length > 0 && <section className="apo-panel ap-chart ap-span"><header className="ap-h"><h2>By call</h2><Link to={APPS} className="btn btn-ghost btn-sm">Applicants</Link></header><ByCall rows={d.trends.byCall} /></section>}
      </div>}

      <section className="apo-sec" aria-labelledby="apo-calls"><h2 id="apo-calls" className="apo-sec-h">Calls <small>{k.total} in all</small></h2>
        <ol className="apo-flow">{steps.map((s) => <li key={s.s}><Link to={`/studio/apply/calls?status=${s.s}`} className={`apo-step apo-t-${s.tone}${s.n ? ' is-on' : ''}`}>
          <span className="apo-step-l"><i aria-hidden="true" />{s.label}</span><b>{s.n}</b><small>{s.sub}</small></Link></li>)}</ol>
      </section>

      <div className="apo-cols"><div className="apo-stack">{left}</div><div className="apo-stack">{right}</div></div>
    </>}
  </div>;
}

/** A deadline: countdown pill (green, amber within 7 days, red within 2) and how much of the open window has gone. */
function Deadline({ c, now }: { c: Mini; now: number }) {
  const close = c.closesAt ? new Date(c.closesAt).getTime() : 0;
  const open = c.opensAt ? new Date(c.opensAt).getTime() : 0;
  const left = close - now;
  const tone: Tone = left <= 2 * DAY ? 'bad' : left <= 7 * DAY ? 'warn' : 'ok';
  const pct = open && close > open ? Math.min(100, Math.max(0, Math.round(((now - open) / (close - open)) * 100))) : null;
  const days = Math.max(0, Math.ceil(left / DAY));
  return <li className={`apo-dl apo-t-${tone}`}>
    <div className="apo-li"><div className="apo-li-main"><Link to={`/studio/apply/calls/${c.id}`}>{c.title}</Link><small><span className="mono">{c.reference}</span> · <CallBadge s={c.status} /></small></div>
      <div className="apo-li-end"><span className="apo-count"><b>{left > DAY ? days : relative(c.closesAt, now).replace(/^in /, '')}</b>{left > DAY ? <span>days left</span> : <span>left</span>}</span></div></div>
    {pct !== null && <div className="apo-dl-bar"><span className="apo-meter" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${pct}% of the application window has passed`}><i style={{ width: `${pct}%` }} /></span>
      <small>Closes {inZone(c.closesAt, c.timeZone, false)}</small></div>}
  </li>;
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
