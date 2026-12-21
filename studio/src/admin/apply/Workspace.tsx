// AFCD Apply → one call as a workspace: Overview, Details, Form, Applicants, Reviews and Emails as tabs, so the call
// you are working on stays in view. Each tab is the screen that already does the job; this file only frames them.
import { useEffect, useState } from 'react';
import { api, put, ApiError } from '../api.ts';
import { Icon, Link, useCan, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { CallEditor } from './Calls.tsx';
import { CallFormBuilder } from './Forms.tsx';
import { CallApplicants, STAGES, stageCount } from './Applicants.tsx';
import { CallAnalytics } from './Analytics.tsx';
import { CallParticipants } from './Participants.tsx';
import { CallCheckIn } from './CheckIn.tsx';
import { CallReviews } from './Evaluation.tsx';
import { CallEmails } from './Communications.tsx';
import './workspace.css';

import { CallHeader, CallTabs, type CallHead, type CallTab } from './CallHeader.tsx';
import { RetentionCard } from './Retention.tsx';
import { Attention, Stats, type Tone } from './kit.tsx';
import { BAR, STAGES as STAGE_DEFS } from '../../server/modules/apply/stages.ts';
export { CallTabs, type CallTab };
type Summary = CallHead & { receiptEnabled?: boolean; maxApplications: number | null; onePerEmail: boolean; allowEdits: boolean };
type Counts = { status: Record<string, number>; total: number; drafts: number };
const RELEASED = ['scheduled', 'open', 'paused', 'closed', 'under_evaluation', 'completed'];
const base = (id: string) => `/studio/apply/calls/${id}`;

export function CallWorkspace({ id, tab }: { id: string; tab: CallTab }) {
  if (tab === 'details') return <div className="cw-root"><CallEditor key={id} id={id} /></div>;
  if (tab === 'form') return <FormTab id={id} />;
  return <Framed id={id} tab={tab} />;
}

/** The Form tab: the shared header, then the builder filling the rest of the screen. */
function FormTab({ id }: { id: string }) {
  const toast = useToast();
  const [c, setC] = useState<Summary | null>(null);
  const load = () => api<Summary>(`/apply/calls/${id}`).then(setC).catch((e) => toast(e.message, true));
  useEffect(() => { void load(); }, [id]);
  return <div className="cw-full cw-root">
    <div className="cw-full-head">{c ? <CallHeader c={c} tab="form" onChanged={load} /> : <div className="cw-full-ph" />}<FormState id={id} /></div>
    <CallFormBuilder key={id} callId={id} compact />
  </div>;
}

/** One line above the builder once the form is live: which version applicants see, and what publishing a change does. */
function FormState({ id }: { id: string }) {
  const can = useCan();
  const [s, setS] = useState<{ version: number; changes: boolean; sent: number | null } | null>(null);
  // the builder publishes on its own: look again every 20 seconds so the version shown here follows it
  useEffect(() => {
    const get = () => Promise.all([api(`/apply/calls/${id}/form`), can('apply.submission.read') ? api<Counts>(`/apply/submissions/counts?call=${id}`).catch(() => null) : Promise.resolve(null)])
      .then(([f, n]) => { const v = f.versions?.find((x: { current: boolean }) => x.current) ?? f.versions?.[0]; setS(v ? { version: v.number, changes: !!f.unpublishedChanges, sent: n ? n.total : null } : null); }).catch(() => {});
    void get(); const h = setInterval(get, 20_000); return () => clearInterval(h);
  }, [id]);
  if (!s) return null;
  return <p className="cw-formstate" role="status"><span className="ch-pill apo-t-ok"><i aria-hidden="true" />Published · version {s.version}</span>
    <span>{s.sent ? `${s.sent} ${s.sent === 1 ? 'person has' : 'people have'} sent this form. ` : ''}{s.changes ? 'You have changes that are not published yet. ' : ''}Changes you publish apply to new applicants only; answers already sent stay as they were.</span></p>;
}

function Framed({ id, tab }: { id: string; tab: Exclude<CallTab, 'details' | 'form'> }) {
  const toast = useToast();
  const [c, setC] = useState<Summary | null>(null);
  const load = () => api<Summary>(`/apply/calls/${id}`).then(setC).catch((e) => toast(e.message, true));
  useEffect(() => { void load(); }, [id]);
  if (!c) return <Loading />;
  return <div className="cw-root">
    <CallHeader c={c} tab={tab} onChanged={load} />
    {tab === 'overview' ? <CallOverview c={c} /> : tab === 'applicants' ? <CallApplicants callId={id} /> : tab === 'analytics' ? <CallAnalytics call={c} /> : tab === 'participants' ? <CallParticipants callId={id} /> : tab === 'reviews' ? <CallReviews callId={id} /> : tab === 'checkin' ? <CallCheckIn callId={id} /> : <CallEmails callId={id} />}
  </div>;
}

type Check = { label: string; done: boolean; optional?: boolean; note?: string; to: string; go: string };
/** Soft bar colours for the pipeline, one per stage tone. */
const SOFT_BAR: Partial<Record<string, string>> = { info: '#5B7FB8', blue: '#5B7FB8', warn: '#C9A24B', amber: '#C9A24B', violet: '#9C88D6', ok: '#6FAF8A', green: '#6FAF8A', teal: '#6AA9A3', bad: '#D98C8C', red: '#D98C8C', neutral: '#B5B0AA', dark: '#8C8781' };
type Next = { title: string; text: string; tone: Tone; icon: string; to?: string; go?: string };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The one thing to do next on this call, from its status, its setup and its applications. Null when nothing waits. */
export function nextStep(c: Pick<Summary, 'status' | 'problems'>, x: { formPublished: boolean | null; rubric: boolean | null; counts: Counts | null }): Next | null {
  const n = (s: string) => x.counts?.status[s] ?? 0;
  const inReview = n('under_evaluation'), fresh = n('submitted');
  switch (c.status) {
    case 'draft': case 'changes_requested':
      if (c.problems.length) return { title: 'Next step: finish the details', text: `${plural(c.problems.length, 'thing')} still missing before the call can be sent for approval.`, tone: 'warn', icon: 'edit', to: '/details', go: 'Open details' };
      if (x.formPublished === false) return { title: 'Next step: publish the application form', text: 'Applicants fill the published version. Build it, then publish it from the Form tab.', tone: 'violet', icon: 'layers', to: '/form', go: 'Open the form' };
      return { title: 'Next step: send it for approval', text: 'Everything is set up. Use the button at the top to send the call for approval.', tone: 'violet', icon: 'checkcircle' };
    case 'in_review': return { title: 'Waiting for approval', text: 'Someone with approval rights needs to look at this call. You’ll see it here as soon as it is approved.', tone: 'info', icon: 'clock' };
    case 'approved': return { title: 'Next step: schedule it', text: 'The call is approved. Scheduling it puts it on the site on its opening date.', tone: 'violet', icon: 'calendar' };
    case 'scheduled': return x.rubric === false ? { title: 'Before it opens: prepare the scoring rubric', text: 'Reviewers will need it once applications come in.', tone: 'info', icon: 'eye', to: '/reviews?tab=rubric', go: 'Open the rubric' } : null;
  }
  if (x.rubric === false && inReview > 0) return { title: 'Next step: publish the scoring rubric', text: `${plural(inReview, 'application is', 'applications are')} with reviewers, but they can’t score until the rubric is published.`, tone: 'violet', icon: 'eye', to: '/reviews?tab=rubric', go: 'Open the rubric' };
  if (fresh > 0) return { title: `${plural(fresh, 'new application')} to look at`, text: 'Check eligibility, then move each one on.', tone: 'info', icon: 'inbox', to: '/applicants?stage=new', go: 'Open new applications' };
  if (x.rubric === false && (c.status === 'open' || c.status === 'paused')) return { title: 'Prepare the scoring rubric', text: 'Reviewers need it to score. It is easier to publish before the call closes.', tone: 'warn', icon: 'eye', to: '/reviews?tab=rubric', go: 'Open the rubric' };
  return null;
}

function CallOverview({ c }: { c: Summary }) {
  const can = useCan();
  const [counts, setCounts] = useState<Counts | null>(null);
  const [form, setForm] = useState<{ published: boolean; changes: boolean } | null>(null);
  const [rubric, setRubric] = useState<boolean | null>(null);
  useEffect(() => {
    if (can('apply.submission.read')) api<Counts>(`/apply/submissions/counts?call=${c.id}`).then(setCounts).catch(() => {});
    api(`/apply/calls/${c.id}/form`).then((f) => setForm({ published: !!f.versions?.length, changes: !!f.unpublishedChanges })).catch(() => {});
    if (can('apply.evaluation.manage')) api(`/apply/calls/${c.id}/rubric`).then((r) => setRubric(!!r.publishedVersionId)).catch(() => {});
  }, [c.id]);
  const checks: Check[] = [
    { label: 'Details complete', done: c.problems.length === 0, note: c.problems.length ? `${c.problems.length} thing${c.problems.length === 1 ? '' : 's'} missing` : undefined, to: '/details', go: 'Details' },
    { label: 'Application form published', done: !!form?.published, note: form?.published && form.changes ? 'Changes not published yet' : undefined, to: '/form', go: 'Form' },
    { label: 'Approved and scheduled', done: RELEASED.includes(c.status), to: '/details', go: 'Details' },
    ...(rubric !== null ? [{ label: 'Scoring rubric published', done: rubric, to: '/reviews?tab=rubric', go: 'Reviews' }] : []),
    ...(can('apply.message') && c.receiptEnabled !== undefined ? [{ label: 'Confirmation email to applicants', done: c.receiptEnabled, optional: true, note: c.receiptEnabled ? undefined : 'Off', to: '/emails', go: 'Emails' }] : []),
  ];
  const left = checks.filter((x) => !x.done && !x.optional).length;
  const next = nextStep(c, { formPublished: form ? form.published : null, rubric, counts });
  const decided = stageCount(counts, ['selected', 'waitlisted', 'not_selected']) ?? 0;
  const pipe = STAGES.filter((s) => !['all', 'withdrawn'].includes(s.key));
  const max = Math.max(1, ...pipe.map((s) => stageCount(counts, s.statuses) ?? 0));
  const tiles: [string, number, string, string, Tone, string][] = counts ? [
    ['Applications', counts.total, '/applicants', counts.status.submitted ? `${counts.status.submitted} not looked at yet` : 'All looked at', 'info', 'inbox'],
    ['Drafts', counts.drafts, '', 'Started, not submitted', 'neutral', 'edit'],
    ['In review', stageCount(counts, ['under_evaluation']) ?? 0, '/applicants?stage=review', 'With reviewers', 'violet', 'eye'],
    ['Decided', decided, '/applicants?stage=decision', 'Selected, waitlisted or not selected', 'ok', 'checkcircle'],
  ] : [];
  return <>
    {next && <Attention tone={next.tone} icon={next.icon} title={next.title} action={next.to && <Link to={`${base(c.id)}${next.to}`} className="btn btn-primary">{next.go}</Link>}>{next.text}</Attention>}
    <div className="cw-grid">
    {tiles.length > 0 && <div className="cw-kpis"><Stats label="This call" items={tiles.map(([label, n, to, sub, tone, icon]) => ({ label, n, sub, tone, icon, to: to ? `${base(c.id)}${to}` : undefined }))} /></div>}
    <section className="card cw-card">
      <header className="ap-h"><h2>Setup</h2><span className="muted">{left ? `${left} step${left === 1 ? '' : 's'} left` : 'Ready'}</span></header>
      <ul className="cw-checks">{checks.map((x) => <li key={x.label} className={x.done ? 'done' : x.optional ? 'opt' : 'todo'}>
        <span className="cw-mark" role="img" aria-label={x.done ? 'Done' : x.optional ? 'Optional' : 'To do'}>{x.done && <Icon n="check" width={12} height={12} />}</span>
        <span><b>{x.label}</b>{x.note && <small>{x.note}</small>}</span><Link to={`${base(c.id)}${x.to}`}>{x.go}</Link></li>)}</ul>
    </section>
    {counts && <section className="card cw-card">
      <header className="ap-h"><h2>Pipeline</h2><Link to={`${base(c.id)}/applicants`} className="btn btn-ghost btn-sm">Open applicants</Link></header>
      {counts.total === 0 ? <p className="muted cw-pad">No applications yet. They appear here as applicants submit.</p> :
        <ul className="cw-pipe">{pipe.map((s) => { const n = stageCount(counts, s.statuses) ?? 0; return <li key={s.key}><Link to={`${base(c.id)}/applicants?stage=${s.key}`}>{s.label}</Link>
          <span className="cw-bar" aria-hidden="true"><span style={{ width: `${Math.round((n / max) * 100)}%`, background: SOFT_BAR[STAGE_DEFS[s.statuses[0] as keyof typeof STAGE_DEFS]?.tone ?? 'neutral'] ?? BAR.neutral }} /></span><b>{n}</b></li>; })}</ul>}
    </section>}
    <SubmissionSettings c={c} received={counts?.total ?? null} />
    <RetentionCard callId={c.id} />
  </div></>;
}

type Rules = { maxApplications: number | null; onePerEmail: boolean; allowEdits: boolean };
/** How this call takes applications. Applies at once (no new approval of the call), and is recorded in the audit log. */
function SubmissionSettings({ c, received }: { c: Summary; received: number | null }) {
  const can = useCan(); const toast = useToast();
  const [saved, setSaved] = useState<Rules>({ maxApplications: c.maxApplications, onePerEmail: c.onePerEmail, allowEdits: c.allowEdits });
  const [r, setR] = useState<Rules>(saved);
  const [cap, setCap] = useState(saved.maxApplications ? String(saved.maxApplications) : '');
  const [busy, setBusy] = useState(false);
  const edit = can('apply.call.manage');
  const capN = cap.trim() === '' ? null : Number(cap);
  const capBad = capN !== null && (!Number.isInteger(capN) || capN < 1 || capN > 100000);
  const changed = capN !== saved.maxApplications || r.onePerEmail !== saved.onePerEmail || r.allowEdits !== saved.allowEdits;
  const full = capN !== null && received !== null && received >= capN;
  async function save() {
    setBusy(true);
    try { const x = await put<Rules>(`/apply/calls/${c.id}/submission-settings`, { maxApplications: capN, onePerEmail: r.onePerEmail, allowEdits: r.allowEdits }); setSaved(x); setR(x); toast('Saved. Applicants see the change straight away.'); }
    catch (e) { toast(e instanceof ApiError ? e.message : (e as Error).message, true); } finally { setBusy(false); }
  }
  return <section className="card cw-card cw-rules cw-span">
    <header className="ap-h"><h2>How applications are taken</h2><span className="muted">Applies at once, no new approval needed</span></header>
    <div className="cw-rule">
      <label htmlFor="cw-cap"><b>Maximum number of applications</b><small>When it is reached, the form stops taking new applications. Leave empty for no maximum.{received !== null ? ` ${received} received so far.` : ''}</small></label>
      <input id="cw-cap" className="input" inputMode="numeric" placeholder="No maximum" value={cap} disabled={!edit} aria-invalid={capBad} onChange={(e) => setCap(e.target.value.replace(/[^0-9]/g, ''))} />
    </div>
    {full && !capBad && <p className="cw-warn" role="status">This call already has {received} applications: with this maximum the form is closed to new applicants.</p>}
    <div className="cw-rule cw-tog"><span><b id="cw-one">One application per email address</b><small>A second application with the same email is refused, in the applicant’s language. Withdrawn applications do not count.</small></span>
      <button type="button" role="switch" aria-checked={r.onePerEmail} aria-labelledby="cw-one" className="cm-switch" disabled={!edit} onClick={() => setR((x) => ({ ...x, onePerEmail: !x.onePerEmail }))}><span /></button></div>
    <div className="cw-rule cw-tog"><span><b id="cw-edit">Applicants can change their application until the deadline</b><small>They ask for a link with their email and reference; it goes only to the address they applied with. Each change is kept in the application’s activity. Not after review has moved past “In review”.</small></span>
      <button type="button" role="switch" aria-checked={r.allowEdits} aria-labelledby="cw-edit" className="cm-switch" disabled={!edit} onClick={() => setR((x) => ({ ...x, allowEdits: !x.allowEdits }))}><span /></button></div>
    {edit && <div className="cw-rules-f"><button type="button" className="btn btn-primary btn-sm" disabled={!changed || capBad || busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      {changed && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => { setR(saved); setCap(saved.maxApplications ? String(saved.maxApplications) : ''); }}>Cancel</button>}</div>}
  </section>;
}

