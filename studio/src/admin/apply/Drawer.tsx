// AFCD Apply → the application drawer: one application, managed from the Applicants list without leaving it.
// Tabs: Overview, Answers, Documents, Eligibility, Evaluation, Decision, Emails, Activity. Every action calls the
// existing, permission-checked API; badges change only after the server confirms. Stage, eligibility and decision are
// three separate things here, as in the database: moving an application never makes it eligible, and an approval
// email can only follow an approved decision.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, del, post, ApiError } from '../api.ts';
import { Icon, Link, Modal, fmtDate, useCan, useMe, useToast } from '../ui.tsx';
import { isTopDialog, useDialogFocus } from '../focus.ts';
import { Loading } from '../pages/Dashboard.tsx';
import type { Answers, Field, FileRef, FormDef } from '../../server/modules/apply/engine.ts';
import { FIELD_TYPES, applicantField, evaluate, optionLabel, t } from '../../server/modules/apply/engine.ts';
import { StatusBadge, stageLabel } from './badges.tsx';
import { MessagesTable } from './Communications.tsx';
import { Composer } from './Composer.tsx';
import { Menu } from './Menu.tsx';
import { ChipTitle, toneOf, type Tone } from './kit.tsx';
import './drawer.css';
import { DECISIONS, ELIGIBILITY_STATES, OUTCOMES, STAGES } from '../../server/modules/apply/stages.ts';
import { printApplication } from './printApplication.ts';

type Decision = { id: string; outcome: string; status: string; reason: string; decisionNote: string; createdAt: string; decidedAt: string | null; notifiedAt: string | null; proposedBy: string | null; proposer: string | null; decider: string | null };
export type Detail = { id: string; reference: string; applicantName: string; applicantEmail: string; status: string; eligibility: string; lang: string; submittedAt: string; answers: Answers;
  scoreBp: number | null; scoreReviews: number; disagreement: boolean;
  eligibilityAuto: { result: string; reasons: { en: string }[]; rules: string[]; formVersion: number }; eligibilityOverride: null | { result: string; reason: string; byName: string; at: string };
  consent: { field: string; label: string; text: string; at: string }[];
  call: { id: string; reference: string; title: string; status: string; timeZone: string; eligibility: string[]; places: number | null; selected: number };
  version: { number: number; definition: FormDef };
  files: { id: string; fieldId: string; name: string; kind: string; mime: string; bytes: number; sha256: string }[];
  events: { id: string; kind: string; fromValue: string | null; toValue: string | null; body: string; meta: Record<string, unknown> | null; createdAt: string; actorName: string | null }[];
  decisions: Decision[]; moves: string[];
  team?: Member[]; teamEdited?: boolean };
type Member = { key: string; name: string; email: string; phone: string; age: string; source: 'form' | 'staff' | 'lead' };
type Review = { assignmentId: string; reviewer: string; status: string; coi: null | { hasConflict: boolean; note: string }; criteria: { id: string; label: string; min: number; max: number }[];
  scores: Record<string, number> | null; comments: Record<string, string> | null; overallComment: string | null; recommendation: string | null; totalBp: number | null; reviewStatus: string | null; finalAt: string | null };

const TABS = ['Overview', 'Answers', 'Documents', 'Eligibility', 'Evaluation', 'Decision', 'Emails', 'Activity'] as const;
type Tab = (typeof TABS)[number];
const OUTCOME: Record<string, string> = Object.fromEntries(Object.entries(OUTCOMES).map(([k, d]) => [k, d.label]));
const TEMPLATE_OF: Record<string, string> = { selected: 'decision_selected', waitlisted: 'decision_waitlisted', not_selected: 'decision_not_selected' };
const DECIDABLE = ['submitted', 'eligibility_review', 'under_evaluation', 'shortlisted', 'interview'];
const MOVE_LABEL: Record<string, string> = { eligibility_review: 'Send to eligibility screening', under_evaluation: 'Send to In review', shortlisted: 'Shortlist', interview: 'Invite to interview', submitted: 'Back to New', withdrawn: 'Withdraw' };
const DECIDE_LABEL: Record<string, string> = { selected: 'Select', waitlisted: 'Put on the waiting list', not_selected: 'Mark not selected' };
const LIFECYCLE: [string, string][] = [['submitted', 'New'], ['eligibility_review', 'Eligibility'], ['under_evaluation', 'In review'], ['shortlisted', 'Shortlist'], ['decision', 'Decision']];
const errText = (e: unknown) => (e instanceof ApiError && e.details?.length ? `${e.message} ${e.details.map((d) => d.message).join(' ')}` : (e as Error).message);
const pts = (bp: number | null | undefined) => (bp === null || bp === undefined ? '—' : (bp / 100).toFixed(1));
// the colour of a stage, eligibility or decision, as on its badge
const toneIn = (set: Record<string, { tone: string }>) => (k: string) => toneOf(set[k]?.tone);
const stageTone = toneIn(STAGES), eligTone = toneIn(ELIGIBILITY_STATES), decTone = toneIn(DECISIONS);
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';

/** The decision shown in the header: the outcome once approved, "waiting" while proposed, otherwise none yet. */
export const decisionOf = (d: Pick<Detail, 'status' | 'decisions'>) => (OUTCOME[d.status] ? d.status : d.decisions.some((x) => x.status === 'proposed') ? 'proposed' : 'pending');

export type Step = { tone: Tone; title: string; text: string };
type StepIn = Pick<Detail, 'status' | 'eligibility' | 'scoreReviews' | 'scoreBp' | 'disagreement' | 'decisions' | 'call'> & { eligibilityAuto: { reasons: unknown[] } };
/** What happens next with this application, in words: shown above the tabs with the one main button. */
export function nextStep(d: StepIn, outbox: Set<string> = new Set()): Step {
  const proposed = d.decisions.find((x) => x.status === 'proposed'), approved = d.decisions.find((x) => x.status === 'approved');
  const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  if (d.status === 'withdrawn') return { tone: 'neutral', title: 'Withdrawn', text: 'This application was withdrawn. It stays here for the record.' };
  if (proposed) return { tone: 'warn', title: `Waiting for approval: ${OUTCOME[proposed.outcome]}`, text: `Proposed by ${proposed.proposer ?? 'a colleague'}. Someone else with the right to decide approves or rejects it.` };
  if (approved && OUTCOME[d.status]) {
    const tone = decTone(approved.outcome), what = OUTCOME[approved.outcome];
    if (approved.notifiedAt) return { tone, title: `Decided: ${what}`, text: `The applicant was emailed on ${fmtDate(approved.notifiedAt)}. Nothing else to do.` };
    if (outbox.has(approved.id)) return { tone, title: `Decided: ${what}`, text: 'The result email is in the outbox: follow it in Emails.' };
    return { tone, title: 'Next step: email the result', text: `${what} was approved. The applicant has not been told yet.` };
  }
  if (d.status === 'submitted' || d.status === 'eligibility_review') {
    if (d.eligibility === 'ineligible') return { tone: 'bad', title: 'Marked not eligible', text: 'Moving it forward needs a reason. You can still decide Not selected.' };
    if (d.eligibility !== 'eligible') {
      const n = d.eligibilityAuto.reasons.length;
      return { tone: 'warn', title: 'Next step: check eligibility', text: `${n ? `The automatic check flagged ${many(n, 'point')}. ` : ''}Confirm it in the Eligibility tab, then send it to review.` };
    }
    return { tone: 'info', title: 'Next step: send it to review', text: 'Eligibility is confirmed. Reviewers can score it once it is In review.' };
  }
  const left = d.call.places ? Math.max(0, d.call.places - d.call.selected) : null;
  const places = left === null ? '' : left ? ` ${many(left, 'place')} left of ${d.call.places}.` : ` All ${d.call.places} places are taken.`;
  if (d.status === 'under_evaluation') return d.scoreReviews
    ? { tone: 'violet', title: 'Next step: shortlist or decide', text: `${many(d.scoreReviews, 'final review')}, score ${pts(d.scoreBp)} / 100.${d.disagreement ? ' Reviewers disagree: read both before deciding.' : ''}` }
    : { tone: 'violet', title: 'In review: waiting for scores', text: 'No final review yet. Assign reviewers in the Evaluation tab if nobody has it.' };
  if (d.status === 'shortlisted' || d.status === 'interview') return { tone: 'violet', title: 'Next step: decide', text: `Choose Selected, Waiting list or Not selected in the Decision tab.${places}` };
  return { tone: 'neutral', title: stageLabel(d.status), text: '' };
}

/** Where the application is on the five steps: the index of the current step (-1 when withdrawn). */
export const stepAt = (status: string) => (OUTCOME[status] ? 4 : status === 'withdrawn' ? -1 : ['submitted', 'eligibility_review', 'under_evaluation', 'shortlisted'].indexOf(status === 'interview' ? 'shortlisted' : status));

export function ApplicationDrawer({ id, ids, onClose, onNav, onChanged }: { id: string; ids: string[]; onClose: () => void; onNav: (id: string) => void; onChanged: () => void }) {
  const can = useCan(); const me = useMe(); const toast = useToast();
  const [d, setD] = useState<Detail | null>(null); const [err, setErr] = useState('');
  const [tab, setTab] = useState<Tab>('Overview'); const [full, setFull] = useState(false);
  const [preOutcome, setPreOutcome] = useState<string | null>(null);   // an outcome picked in Change status opens the Decision tab with it chosen
  const [dlg, setDlg] = useState<null | { kind: 'move'; to: string } | { kind: 'email'; preset: 'custom' | 'decision'; decisionId?: string }>(null);
  const panel = useRef<HTMLDivElement>(null); const tabs = useRef<HTMLElement>(null); const emailed = useRef(false);
  // decisions whose email is already in the outbox (queued, sending or accepted), so "Send" is not offered twice
  const [outbox, setOutbox] = useState<Set<string>>(new Set());
  const load = useCallback(async () => {
    try { setD(await api<Detail>(`/apply/submissions/${id}`)); setErr(''); } catch (e) { setErr((e as Error).message); }
    if (can('apply.message')) api<{ decisionId: string | null; status: string }[]>(`/apply/messages?submission=${id}`).then((m) => setOutbox(new Set(m.filter((x) => x.decisionId && x.status !== 'cancelled').map((x) => x.decisionId!)))).catch(() => {});
  }, [id]);
  useEffect(() => { setD(null); void load(); }, [load]);
  // on narrow screens the open tab may sit past the edge of the tab bar: bring it into view
  useEffect(() => { const el = tabs.current, on = el?.querySelector<HTMLElement>('button.on'); if (el && on && (on.offsetLeft + on.offsetWidth > el.scrollLeft + el.clientWidth || on.offsetLeft < el.scrollLeft)) el.scrollLeft = on.offsetLeft - 16; }, [tab]);
  useDialogFocus(panel);
  const at = ids.indexOf(id);
  // keyboard: Escape closes (not while a dialog is open), [ and ] move between applications
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (dlg || e.defaultPrevented || !isTopDialog(panel.current)) return;
      const typing = /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement)?.tagName ?? '');
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (!typing && e.key === '[' && at > 0) onNav(ids[at - 1]);
      else if (!typing && e.key === ']' && at >= 0 && at < ids.length - 1) onNav(ids[at + 1]);
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [dlg, at, ids, onClose, onNav]);
  useEffect(() => { const o = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = o; }; }, []);
  const changed = async (msg: string) => { await load(); onChanged(); toast(msg); };
  const manage = can('apply.submission.manage');
  const decision = d ? decisionOf(d) : 'pending';
  const [pdf, setPdf] = useState(false);
  const proposed = d?.decisions.find((x) => x.status === 'proposed');
  const approvedUnsent = d?.decisions.find((x) => x.status === 'approved' && !x.notifiedAt && !outbox.has(x.id));
  const step = d ? nextStep(d, outbox) : null;
  // counts on the tabs: answers given, files, things that happened
  const answered = d ? Object.values(d.answers).filter((v) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)).length : 0;

  // the one main action for where this application is
  const next: null | { label: string; run: () => void } = !d || !manage ? null
    : (d.status === 'submitted' || d.status === 'eligibility_review') && (d.eligibility === 'not_assessed' || d.eligibility === 'needs_review') ? { label: 'Check eligibility', run: () => setTab('Eligibility') }
    : (d.status === 'submitted' || d.status === 'eligibility_review') && d.moves.includes('under_evaluation') ? { label: 'Send to In review', run: () => setDlg({ kind: 'move', to: 'under_evaluation' }) }
    : proposed ? { label: 'Review the proposed decision', run: () => setTab('Decision') }
    : d.status === 'under_evaluation' && !d.scoreReviews && can('apply.evaluation.manage') ? { label: 'Assign reviewers', run: () => setTab('Evaluation') }
    : d.status === 'under_evaluation' ? { label: 'Shortlist', run: () => setDlg({ kind: 'move', to: 'shortlisted' }) }
    : DECIDABLE.includes(d.status) ? { label: 'Decide', run: () => setTab('Decision') }
    : approvedUnsent && can('apply.message') ? { label: `Send the ${OUTCOME[approvedUnsent.outcome].toLowerCase()} email`, run: () => setDlg({ kind: 'email', preset: 'decision', decisionId: approvedUnsent.id }) }
    : null;

  return createPortal(<div className="adr-back" onMouseDown={(e) => { if (e.target === e.currentTarget && !dlg) onClose(); }}>
    <div className={`adr${full ? ' full' : ''}`} role="dialog" aria-modal="true" aria-label={d ? `Application ${d.reference}` : 'Application'} ref={panel} tabIndex={-1}>
      <header className={`adr-head apo-t-${d ? stageTone(d.status) : 'neutral'}`}>
        <div className="adr-id">
          {!d ? <div className="skeleton" style={{ width: 260, height: 22 }} /> : <>
            <div className="adr-who">
              <span className="adr-av" aria-hidden="true">{initials(d.applicantName)}</span>
              <div className="adr-who-t">
                <div className="adr-ref"><span className="mono">{d.reference}</span><button type="button" className="adr-mini" onClick={() => { void navigator.clipboard?.writeText(d.reference).then(() => toast('Reference copied')); }} aria-label="Copy the reference" title="Copy the reference"><Icon n="layers" width={13} height={13} /></button></div>
                <h2>{d.applicantName || 'Applicant without a name'}</h2>
                <p className="adr-sub">{d.call.title} · submitted {fmtDate(d.submittedAt)}</p>
              </div>
            </div>
            <div className="adr-state" aria-live="polite">
              <ol className="adr-steps" aria-label="Where this application is">{LIFECYCLE.map(([k, l], i) => { const at = stepAt(d.status);
                return <li key={k} className={i < at ? 'done' : i === at ? `on apo-t-${OUTCOME[d.status] ? decTone(d.status) : stageTone(d.status)}` : ''} aria-current={i === at ? 'step' : undefined}>
                  {i < at ? <Icon n="check" width={13} height={13} /> : <i aria-hidden="true" />}{i === at && OUTCOME[d.status] ? OUTCOME[d.status] : i === at && d.status === 'interview' ? 'Interview' : l}</li>; })}</ol>
              {d.status === 'withdrawn' && <span className="adr-pill apo-t-neutral">Withdrawn</span>}
              <span className={`adr-pill apo-t-${eligTone(d.eligibility)}`}>{ELIGIBILITY_STATES[d.eligibility as keyof typeof ELIGIBILITY_STATES]?.label ?? d.eligibility}{d.eligibility === 'not_assessed' ? '' : d.eligibilityOverride ? ' · confirmed by staff' : ' · automatic check'}</span>
              {d.scoreReviews > 0 && <span className="adr-pill apo-t-info">Score {pts(d.scoreBp)} · {d.scoreReviews} final review{d.scoreReviews === 1 ? '' : 's'}</span>}
              <span className={`adr-pill apo-t-${decTone(decision)}`}>{DECISIONS[decision as keyof typeof DECISIONS]?.label ?? decision}</span>
            </div></>}
        </div>
        <div className="adr-tools">
          <span className="adr-count">{at >= 0 ? `${at + 1} of ${ids.length}` : ''}</span>
          <button type="button" className="adr-icon" disabled={at <= 0} onClick={() => onNav(ids[at - 1])} aria-label="Previous application" title="Previous ( [ )"><Icon n="chev" style={{ transform: 'rotate(180deg)' }} /></button>
          <button type="button" className="adr-icon" disabled={at < 0 || at >= ids.length - 1} onClick={() => onNav(ids[at + 1])} aria-label="Next application" title="Next ( ] )"><Icon n="chev" /></button>
          {d && can('apply.export') && <button type="button" className="adr-icon" onClick={() => setPdf(true)} aria-label="Save as PDF or print" title="Save as PDF or print"><Icon n="draft" /></button>}
          <button type="button" className="adr-icon adr-hide-sm" onClick={() => setFull((v) => !v)} aria-label={full ? 'Smaller' : 'Full screen'} aria-pressed={full} title={full ? 'Smaller' : 'Full screen'}><Icon n="monitor" /></button>
          <button type="button" className="adr-icon" onClick={onClose} aria-label="Close" title="Close (Esc)"><Icon n="x" /></button>
        </div>
      </header>
      {d && step && (manage || step.text) && <div className={`adr-next apo-t-${step.tone}`}>
        <div className="adr-next-t"><b>{step.title}</b>{step.text && <span>{step.text}</span>}</div>
        {manage && <div className="adr-next-a">
        {next && <button type="button" className="btn btn-primary" onClick={next.run}>{next.label}</button>}
        <MoveMenu moves={d.moves} outcomes={DECIDABLE.includes(d.status) && !proposed ? Object.keys(DECIDE_LABEL) : []} onPick={(to) => setDlg({ kind: 'move', to })}
          onDecide={(o) => { setPreOutcome(o); setTab('Decision'); }} />
        {can('apply.message') && <button type="button" className="btn" onClick={() => setDlg({ kind: 'email', preset: 'custom' })}><Icon n="mail" />Email</button>}
        </div>}
      </div>}
      <nav ref={tabs} className="adr-tabs" role="tablist" aria-label="Application sections">{TABS.filter((x) => (x !== 'Evaluation' || can('apply.evaluation.manage')) && (x !== 'Emails' || can('apply.message'))).map((x) =>
        <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? 'on' : ''} onClick={() => setTab(x)}>{x}{x === 'Answers' && d ? <em>{answered}</em> : x === 'Documents' && d ? <em>{d.files.length}</em> : x === 'Activity' && d ? <em>{d.events.length}</em> : null}{x === 'Decision' && proposed ? <i className="adr-ping" aria-label="waiting" /> : null}</button>)}</nav>
      <div className="adr-body">
        {err ? <div className="notice n-warn"><div>{err}</div></div> : !d ? <Loading /> : <>
          {tab === 'Overview' && <Overview d={d} decision={decision} manage={manage && !(d as { deletedAt?: string | null }).deletedAt} onDone={changed} go={setTab} canEval={can('apply.evaluation.manage')} />}
          {tab === 'Answers' && <AnswersView d={d} />}
          {tab === 'Documents' && <Documents d={d} />}
          {tab === 'Eligibility' && <Eligibility d={d} manage={manage} onDone={changed} />}
          {tab === 'Evaluation' && <Evaluation d={d} onDone={changed} />}
          {tab === 'Decision' && <DecisionTab key={preOutcome ?? ''} initial={preOutcome} d={d} outbox={outbox} me={me.user.id} role={me.user.role} onDone={changed} onEmail={(decisionId) => setDlg({ kind: 'email', preset: 'decision', decisionId })} />}
          {tab === 'Emails' && <section className="adr-card"><div className="adr-card-h"><ChipTitle icon="mail" tone="info">Emails to this applicant</ChipTitle>{can('apply.message') && <button type="button" className="btn btn-sm" onClick={() => setDlg({ kind: 'email', preset: 'custom' })}><Icon n="mail" />Write an email</button>}</div>
            <MessagesTable key={d.events.length} submissionId={d.id} /><p className="adr-note">“Accepted by the email server” means the server took the email; we do not receive delivery receipts, so nothing here claims it was delivered.</p></section>}
          {tab === 'Activity' && <Activity d={d} manage={manage} onDone={changed} />}
        </>}
      </div>
    </div>
    {d && pdf && <PdfDialog d={d} decision={decision} onClose={() => setPdf(false)} />}
    {d && dlg?.kind === 'move' && <MoveDialog d={d} to={dlg.to} onClose={() => setDlg(null)} onDone={async (m) => { setDlg(null); await changed(m); }} />}
    {d && dlg?.kind === 'email' && <Composer ids={[d.id]} initialKey={dlg.decisionId ? TEMPLATE_OF[d.decisions.find((x) => x.id === dlg.decisionId)?.outcome ?? ''] : undefined}
      onClose={() => { setDlg(null); if (emailed.current) { emailed.current = false; setTab('Emails'); } }} onDone={(m) => { emailed.current = true; void changed(m); }} />}
  </div>, document.body);
}

/** Change status: every stage the application can move to now, then the decisions it can get (they open the Decision
 *  tab: a decision is proposed and approved, or approved at once by a Super Administrator). */
function MoveMenu({ moves, outcomes, onPick, onDecide }: { moves: string[]; outcomes: string[]; onPick: (to: string) => void; onDecide: (outcome: string) => void }) {
  const stages = moves.filter((m) => m !== 'withdrawn');
  return <Menu start button={{ className: 'btn', disabled: !moves.length && !outcomes.length, title: moves.length || outcomes.length ? undefined : 'No status change from here: use the Decision tab',
    children: <>Change status<Icon n="chev" width={13} height={13} style={{ transform: 'rotate(90deg)' }} /></> }}>
    {stages.length > 0 && <small className="apm-h" role="presentation">Move to a stage</small>}
    {stages.map((m) => <button key={m} type="button" role="menuitem" onClick={() => onPick(m)}>
      <StatusBadge category="stage" status={m} size="sm" title="" /><span>{MOVE_LABEL[m] ?? stageLabel(m)}</span></button>)}
    {outcomes.length > 0 && <small className="apm-h" role="presentation">Decision</small>}
    {outcomes.map((o) => <button key={o} type="button" role="menuitem" onClick={() => onDecide(o)}>
      <StatusBadge category="decision" status={o} size="sm" title="" /><span>{DECIDE_LABEL[o]}</span></button>)}
    {moves.includes('withdrawn') && <><hr /><button type="button" role="menuitem" className="danger" onClick={() => onPick('withdrawn')}>
      <StatusBadge category="stage" status="withdrawn" size="sm" title="" /><span>{MOVE_LABEL.withdrawn}</span></button></>}
  </Menu>;
}

function MoveDialog({ d, to, onClose, onDone }: { d: Detail; to: string; onClose: () => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const forward = ['under_evaluation', 'shortlisted', 'interview'].includes(to);
  const reopen = !!OUTCOME[d.status];   // a decided application goes back: its decision is set aside
  const needReason = to === 'withdrawn' || reopen || (forward && d.eligibility === 'ineligible');
  async function run() {
    setBusy(true); setErr('');
    try { await post(`/apply/submissions/${d.id}/status`, { to, reason: reason.trim() }); onDone(`Moved to ${stageLabel(to)}. Recorded in the activity.`); }
    catch (e) { setErr(errText(e)); setBusy(false); }
  }
  return <Modal size="sm" title={MOVE_LABEL[to] ?? `Move to ${stageLabel(to)}`} onClose={() => !busy && onClose()} footer={<><button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
    <button className={`btn ${to === 'withdrawn' ? 'btn-danger' : 'btn-primary'}`} disabled={busy || (needReason && reason.trim().length < 3)} onClick={run}>{busy ? 'Saving…' : 'Confirm'}</button></>}>
    <div className="modal-b stack">
      <div className="adr-move"><StatusBadge category="stage" status={d.status} /><span aria-hidden="true">→</span><StatusBadge category="stage" status={to} /></div>
      {reopen && <div className="notice n-warn"><div>This application has a decision: <b>{OUTCOME[d.status]}</b>. Moving it sets that decision aside (it stays in the history). {d.decisions.some((x) => x.status === 'approved' && x.notifiedAt) ? 'The applicant was already emailed the decision and is not told about this change.' : ''}</div></div>}
      {forward && d.eligibility === 'ineligible' && <div className="notice n-warn"><div>This application is marked <b>ineligible</b>. Moving it forward does not change that; say why you are doing it anyway.</div></div>}
      {forward && (d.eligibility === 'not_assessed' || d.eligibility === 'needs_review') && <div className="notice n-info"><div>Eligibility is {d.eligibility === 'needs_review' ? 'flagged for review' : 'not assessed'}. You can confirm it in the Eligibility tab first.</div></div>}
      <label className="field"><span>{needReason ? 'Reason (required, kept in the activity)' : 'Internal note (optional, kept in the activity)'}</span><textarea className="textarea" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
      <small className="muted">The applicant is not notified. To write to them, use Email.</small>
      {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}
    </div></Modal>;
}

// ---------------------------------------------------------------- tabs
const LANG_NAME: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const eligLabel = (k: string) => ELIGIBILITY_STATES[k as keyof typeof ELIGIBILITY_STATES]?.label ?? k;
export type TrailStep = { key: string; label: string; note: string; state: 'done' | 'on' | 'todo' };
/** The five steps with who moved the application and when, read from its history (newest event first). */
export function stageTrail(d: Pick<Detail, 'status' | 'submittedAt' | 'events' | 'eligibility' | 'eligibilityOverride' | 'decisions'>): TrailStep[] {
  const at = stepAt(d.status);
  const moved = (to: string) => { const e = d.events.find((x) => x.kind === 'status' && x.toValue === to); return e ? `${fmtDate(e.createdAt)}${e.actorName ? ` · ${e.actorName}` : ''}` : ''; };
  const approved = d.decisions.find((x) => x.status === 'approved'), proposed = d.decisions.find((x) => x.status === 'proposed');
  const o = d.eligibilityOverride;
  const notes = [
    `Arrived ${fmtDate(d.submittedAt)}`,
    o ? `${eligLabel(o.result)} · ${o.byName}, ${fmtDate(o.at)}` : d.eligibility === 'not_assessed' ? 'Not checked yet' : `${eligLabel(d.eligibility)} by the automatic check`,
    moved('under_evaluation'), moved('shortlisted') || moved('interview'),
    approved ? `${OUTCOME[approved.outcome]} · approved by ${approved.decider ?? '—'}${approved.decidedAt ? `, ${fmtDate(approved.decidedAt)}` : ''}` : proposed ? `${OUTCOME[proposed.outcome]} proposed, waiting for approval` : 'Proposed, then approved by a second person',
  ];
  return LIFECYCLE.map(([key, label], i) => { const state = i < at ? 'done' : i === at ? 'on' : 'todo';
    return { key, label: i === at && OUTCOME[d.status] ? OUTCOME[d.status] : i === at && d.status === 'interview' ? 'Interview' : label, state, note: notes[i] || (state === 'done' ? 'Done' : 'Not yet') }; });
}

function Overview({ d, decision, manage, onDone, go, canEval }: { d: Detail; decision: string; manage: boolean; onDone: (m: string) => Promise<void> | void; go: (t: Tab) => void; canEval: boolean }) {
  const [fix, setFix] = useState(false);
  const phoneF = applicantField(d.version.definition, 'phone'), phone = phoneF && typeof d.answers[phoneF.id] === 'string' ? String(d.answers[phoneF.id]) : '';
  const townF = applicantField(d.version.definition, 'city'), town = townF && typeof d.answers[townF.id] === 'string' ? String(d.answers[townF.id]) : '';
  const o = d.eligibilityOverride, flagged = d.eligibilityAuto.reasons.length;
  const left = d.call.places ? Math.max(0, d.call.places - d.call.selected) : null;
  const Tile = ({ tone, to, label, value, sub }: { tone: Tone; to: Tab | null; label: string; value: ReactNode; sub: string }) => {
    const inner = <><small>{label}</small><b>{value}</b><span>{sub}</span></>;
    return to ? <button type="button" className={`adr-tile apo-t-${tone}`} onClick={() => go(to)}>{inner}</button> : <div className={`adr-tile apo-t-${tone}`}>{inner}</div>;
  };
  return <div className="adr-ov">
    <div className="adr-tiles">
      <Tile tone={eligTone(d.eligibility)} to="Eligibility" label="Eligibility" value={eligLabel(d.eligibility)}
        sub={o ? `Confirmed by ${o.byName}, ${fmtDate(o.at)}` : flagged ? `${flagged} point${flagged === 1 ? '' : 's'} flagged by the automatic check` : 'Automatic check · not confirmed by staff'} />
      <Tile tone="violet" to={canEval ? 'Evaluation' : null} label="Reviews" value={d.scoreReviews ? `${d.scoreReviews} final` : 'None yet'}
        sub={d.disagreement ? 'Reviewers disagree' : d.scoreReviews ? 'Counted in the score' : 'No final review yet'} />
      <Tile tone="info" to={canEval ? 'Evaluation' : null} label="Score" value={d.scoreReviews ? <>{pts(d.scoreBp)}<small> / 100</small></> : '—'}
        sub={d.scoreReviews ? `Mean of ${d.scoreReviews} final review${d.scoreReviews === 1 ? '' : 's'}` : 'Comes from final reviews'} />
      <Tile tone={left === 0 ? 'bad' : 'warn'} to="Decision" label="Places" value={d.call.places ? `${d.call.selected} of ${d.call.places}` : 'No limit'}
        sub={left === null ? 'The call sets no number of places' : left ? `selected so far · ${left} left` : 'All places are taken'} />
    </div>

    <div className="adr-ov3">
      <section className="adr-card"><div className="adr-card-h"><h3>Applicant</h3>{manage && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setFix(true)}>Correct details</button>}</div><dl className="adr-kv">
        <dt>Name</dt><dd>{d.applicantName || <span className="muted">Not given</span>}</dd>
        <dt>Email</dt><dd>{d.applicantEmail ? <a href={`mailto:${d.applicantEmail}`}>{d.applicantEmail}</a> : <span className="muted">Not given</span>}</dd>
        {phoneF && <><dt>Phone</dt><dd>{phone ? <a href={`tel:${phone.replace(/[^+0-9]/g, '')}`}>{phone}</a> : <span className="muted">Not given</span>}</dd></>}
        {townF && <><dt>Town</dt><dd>{town || <span className="muted">Not given</span>}</dd></>}
        <dt>Language</dt><dd>{LANG_NAME[d.lang] ?? d.lang}</dd>
        <dt>Consent</dt><dd>{d.consent.length ? `${d.consent.length} given · ${fmtDate(d.consent[0].at)}` : <span className="muted">None recorded</span>}</dd>
      </dl></section>
      <section className="adr-card"><h3>Application</h3><dl className="adr-kv">
        <dt>Call</dt><dd><Link to={`/studio/apply/calls/${d.call.id}`}>{d.call.title}</Link></dd>
        <dt>Submitted</dt><dd>{fmtDate(d.submittedAt)}</dd>
        <dt>Form</dt><dd>Version {d.version.number} · {LANG_NAME[d.lang] ?? d.lang}</dd>
        <dt>Answers</dt><dd><button type="button" className="adr-link" onClick={() => go('Answers')}>Read the answers</button></dd>
        <dt>Documents</dt><dd>{d.files.length ? <button type="button" className="adr-link" onClick={() => go('Documents')}>{d.files.length} file{d.files.length === 1 ? '' : 's'}</button> : <span className="muted">None</span>}</dd>
        <dt>Decision</dt><dd><StatusBadge category="decision" status={decision} size="sm" /></dd>
      </dl></section>
      <section className="adr-card"><div className="adr-card-h"><h3>Latest activity</h3>{d.events.length > 3 && <button type="button" className="adr-link" onClick={() => go('Activity')}>See all {d.events.length}</button>}</div>
        {!d.events.length ? <p className="muted">Nothing yet.</p> : <ol className="adr-mini-tl">{d.events.slice(0, 3).map((e) => <li key={e.id} className={`apo-t-${EV_TONE[e.kind] ?? 'neutral'}`}>
          <span><b>{EV_LABEL[e.kind] ?? e.kind}</b>{e.actorName ? ` · ${e.actorName}` : ''}</span><small>{fmtDate(e.createdAt)}</small></li>)}</ol>}
      </section>
    </div>

    <section className="adr-card"><div className="adr-card-h"><h3>Where this application stands</h3><small className="muted">Who moved it, and when</small></div>
      <ol className="adr-trail">{stageTrail(d).map((s) => <li key={s.key} className={`${s.state}${s.state === 'on' ? ` apo-t-${OUTCOME[d.status] ? decTone(d.status) : stageTone(d.status)}` : ''}`} aria-current={s.state === 'on' ? 'step' : undefined}>
        <b>{s.label}{s.state === 'on' && !OUTCOME[d.status] ? ' · now' : ''}</b><small>{s.note}</small></li>)}</ol>
      {d.status === 'withdrawn' && <p className="adr-note">This application was withdrawn.</p>}
    </section>
    <TeamCard d={d} manage={manage} onDone={onDone} />
    <OtherApplications d={d} />
    {fix && <CorrectDialog d={d} phone={phone} hasPhone={!!phoneF} onClose={() => setFix(false)} onDone={async (m) => { setFix(false); await onDone(m); }} />}
  </div>;
}

type Related = { items: { id: string; reference: string; status: string; submittedAt: string; callId: string; callReference: string; callTitle: string; program: string | null; year: number }[]; selected: number };
/** The same person's other applications (matched by email), in the programs this user can see: alumni and returning applicants. */
function OtherApplications({ d }: { d: Detail }) {
  const [r, setR] = useState<Related | null>(null);
  useEffect(() => { setR(null); api<Related>(`/apply/submissions/${d.id}/related`).then(setR).catch(() => setR({ items: [], selected: 0 })); }, [d.id, d.applicantEmail]);
  if (!r || !d.applicantEmail) return null;
  return <section className="adr-card adr-span adr-other"><div className="adr-card-h"><ChipTitle icon="history" tone="neutral">Other applications{r.selected > 0 && <span className="apo-pill apo-t-ok" title="Selected in another call">Past participant</span>}</ChipTitle>
    <small className="muted">Same email address</small></div>
    {!r.items.length ? <p className="muted adr-other-none">No other application from {d.applicantEmail}.</p>
      : <ul className="adr-other-l">{r.items.map((x) => <li key={x.id}>
        <Link to={`/studio/apply/calls/${x.callId}/applicants?view=pipeline&app=${x.id}`}><b>{x.callTitle}</b><small className="mono">{x.reference}</small></Link>
        <span className="muted">{x.program ?? 'No program'} · {x.year}</span>
        <StatusBadge category="stage" status={x.status} size="sm" /></li>)}</ul>}
  </section>;
}

/** Answer ids the applicant changed after submitting, and ids staff corrected (name, email, phone). */
function changedIds(d: Detail) {
  const byApplicant = new Set<string>(), byStaff = new Set<string>();
  for (const e of d.events) {
    if (e.kind === 'edited') for (const id of (e.meta?.fields as string[] | undefined) ?? []) byApplicant.add(id);
    if (e.kind === 'corrected') for (const role of Object.keys((e.meta?.changes ?? {}) as Record<string, unknown>)) { const f = applicantField(d.version.definition, role as Parameters<typeof applicantField>[1]); if (f) byStaff.add(f.id); }
  }
  return { byApplicant, byStaff };
}

function AnswersView({ d }: { d: Detail }) {
  const ev = useMemo(() => evaluate(d.version.definition, d.answers), [d]);
  const { byApplicant, byStaff } = useMemo(() => changedIds(d), [d]);
  const [q, setQ] = useState(''); const [onlyChanged, setOnlyChanged] = useState(false); const [at, setAt] = useState<string | null>(null);
  const fileUrl = (f: { id: string }) => `/studio/api/apply/submissions/${d.id}/files/${f.id}`;
  const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  const show = (f: Field, v: unknown): ReactNode => {
    if (empty(v)) return <span className="adr-empty">No answer</span>;
    if (typeof v === 'boolean') return f.type === 'consent' ? (v ? 'Agreed' : 'Not agreed') : v ? 'Yes' : 'No';
    const opt = (x: string) => optionLabel(f, x);
    if (f.type === 'file') return <ul className="adr-files-in">{(v as FileRef[]).map((x) => { const file = d.files.find((y) => y.id === x.id); return <li key={x.id}>{file ? <a href={fileUrl(file)}>{file.name}</a> : x.name}</li>; })}</ul>;
    if (Array.isArray(v)) return <ul className="adr-chips">{(v as string[]).map((x) => <li key={x}>{opt(x)}</li>)}</ul>;
    if (f.type === 'calculated') return `${Number(v).toLocaleString('en-GB', { maximumFractionDigits: f.config?.decimals ?? 2 })}${f.config?.unit ? ` ${f.config.unit}` : ''}`;
    return <span className="adr-pre">{typeof v === 'string' && f.config?.options ? opt(v) : String(v)}</span>;
  };
  const pages = d.version.definition.pages;
  const asks = (f: Field) => FIELD_TYPES[f.type].input || f.type === 'calculated';
  const valueOf = (f: Field) => (f.type === 'calculated' ? ev.values[f.id] : d.answers[f.id]);
  const match = (f: Field) => (!q || `${t(f.label)} ${JSON.stringify(d.answers[f.id] ?? '')}`.toLowerCase().includes(q.toLowerCase())) && (!onlyChanged || byApplicant.has(f.id) || byStaff.has(f.id));
  const changes = byApplicant.size + byStaff.size;
  const jump = (id: string) => { setAt(id); document.getElementById(`adr-sec-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  return <div className="adr-ans">
    <nav className="adr-ans-nav" aria-label="Sections of the form">
      <small>Sections</small>
      {pages.map((p, i) => { const fs = p.fields.filter(asks); const n = fs.filter((f) => ev.path.includes(p.id) && ev.visibleFields.has(f.id) && !empty(valueOf(f))).length;
        return <button key={p.id} type="button" className={at === p.id ? 'on' : ''} onClick={() => jump(p.id)}><span>{String(i + 1).padStart(2, '0')}</span>{t(p.title)}<em>{n}/{fs.length}</em></button>; })}
    </nav>
    <div className="adr-ans-main">
      <div className="adr-answers-bar">
        <input className="input" type="search" placeholder="Search the answers" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the answers" />
        <label className={`adr-toggle${onlyChanged ? ' on' : ''}`}><input type="checkbox" checked={onlyChanged} disabled={!changes} onChange={(e) => setOnlyChanged(e.target.checked)} />Only changed answers{changes ? ` (${changes})` : ''}</label>
        <button type="button" className="btn btn-sm" onClick={() => window.print()}>Print</button>
      </div>
      {pages.map((p, i) => { const fs = p.fields.filter((f) => asks(f) && match(f)); if (!fs.length) return null;
        const shown = ev.path.includes(p.id);
        return <section key={p.id} id={`adr-sec-${p.id}`} className="adr-sec">
          <h3><small>{String(i + 1).padStart(2, '0')}</small>{t(p.title)}{!shown && <em>Not shown to this applicant (form logic)</em>}</h3>
          <dl>{fs.map((f) => { const visible = shown && ev.visibleFields.has(f.id);
            return <div key={f.id} className={visible ? '' : 'hidden-q'}><dt>{t(f.label)}</dt>
              <dd>{visible ? show(f, valueOf(f)) : <span className="adr-empty">Not asked: hidden by the form’s logic</span>}
                {(f.private || byStaff.has(f.id) || byApplicant.has(f.id)) && <span className="adr-tags">
                  {byStaff.has(f.id) && <span className="adr-tag apo-t-warn">Corrected by staff</span>}
                  {byApplicant.has(f.id) && <span className="adr-tag apo-t-info">Changed by the applicant</span>}
                  {f.private && <span className="adr-tag apo-t-bad">Sensitive</span>}</span>}</dd></div>; })}</dl>
        </section>; })}
      {onlyChanged && !changes && <p className="muted">No answer was changed.</p>}
      <p className="adr-note">Exactly as submitted, with form version {d.version.number}. Answers cannot be edited here; staff can correct the name, email and phone from Overview.</p>
    </div>
  </div>;
}

function Documents({ d }: { d: Detail }) {
  const viewable = (m: string) => m === 'application/pdf' || /^image\/(jpeg|png|webp)$/.test(m);
  const [open, setOpen] = useState<string | null>(() => d.files.find((f) => viewable(f.mime))?.id ?? null);
  const url = (f: { id: string }, inline = false) => `/studio/api/apply/submissions/${d.id}/files/${f.id}${inline ? '?inline=1' : ''}`;
  const field = (fid: string) => t(d.version.definition.pages.flatMap((p) => p.fields).find((x) => x.id === fid)?.label) || fid;
  const opened = (id: string) => d.events.filter((e) => e.kind === 'download' && e.meta?.file === id).length;
  const size = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  const cur = d.files.find((f) => f.id === open);
  const privacy = <div className="adr-banner apo-t-teal"><Icon n="lock" /><span>Files stay private. They open only for signed-in staff allowed to read applications, and every view or download is kept in the activity.</span></div>;
  if (!d.files.length) return <div className="adr-ov">{privacy}<section className="card apk-empty"><span className="apo-ico apo-t-teal"><Icon n="folder" /></span><div><b>No documents</b><p>This application has no uploaded files.</p></div></section></div>;
  return <div className="adr-ov">{privacy}
    <div className="adr-docs2">
      <section className="adr-card adr-flush"><table className="adr-table">
        <thead><tr><th>File</th><th>Asked as</th><th>Size</th><th>Opened</th><th aria-label="Actions" /></tr></thead>
        <tbody>{d.files.map((f) => { const n = opened(f.id); return <tr key={f.id} className={open === f.id ? 'on' : ''}>
          <td><span className="adr-file"><span className={`adr-doc-ico apo-t-${f.mime === 'application/pdf' ? 'bad' : f.mime.startsWith('image/') ? 'violet' : 'info'}`}>{(f.kind || f.name.split('.').pop() || '').toUpperCase().slice(0, 4)}</span><b>{f.name}</b></span></td>
          <td>{field(f.fieldId)}</td><td className="num">{size(f.bytes)}</td><td>{n ? `${n} time${n === 1 ? '' : 's'}` : <span className="muted">Not yet</span>}</td>
          <td className="adr-td-a">{viewable(f.mime) && <button type="button" className="btn btn-sm" aria-pressed={open === f.id} onClick={() => setOpen(open === f.id ? null : f.id)}>{open === f.id ? 'Hide' : 'Preview'}</button>}<a className="btn btn-sm btn-ghost" href={url(f)}>Download</a></td></tr>; })}</tbody>
      </table></section>
      <section className="adr-card adr-flush adr-viewer2">{cur ? <>
        <div className="adr-viewer-h"><b>{cur.name}</b><span><a className="btn btn-sm btn-ghost" href={url(cur, true)} target="_blank" rel="noreferrer">Open full size</a><a className="btn btn-sm btn-ghost" href={url(cur)}>Download</a></span></div>
        <div className="adr-viewer">{cur.mime === 'application/pdf' ? <iframe title={cur.name} src={url(cur, true)} /> : <img src={url(cur, true)} alt={cur.name} />}</div></>
        : <p className="muted adr-viewer-none">Choose Preview to see a PDF or image here. Other files can only be downloaded.</p>}</section>
    </div>
  </div>;
}

const ELIG_HELP: Record<string, string> = { eligible: 'Meets the conditions. It can go to review.', needs_review: 'Unclear. Someone should look again before review.', ineligible: 'Does not meet the conditions. It cannot be selected.' };
function Eligibility({ d, manage, onDone }: { d: Detail; manage: boolean; onDone: (m: string) => void }) {
  const [result, setResult] = useState(d.eligibilityOverride?.result ?? (d.eligibility === 'not_assessed' ? 'eligible' : d.eligibility)); const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  async function save(body: unknown, msg: string) { setBusy(true); try { await post(`/apply/submissions/${d.id}/eligibility`, body); setReason(''); onDone(msg); } catch (e) { toast(errText(e), true); } finally { setBusy(false); } }
  // every eligibility rule of the form version, and whether it applied to this application
  const rules = d.version.definition.rules.filter((r) => r.then.some((a) => a.type === 'eligibility'));
  const fired = new Set(d.eligibilityAuto.rules);
  const o = d.eligibilityOverride;
  return <div className="adr-ov">
    <div className="adr-two">
      <section className="adr-card"><div className="adr-card-h"><h3>Automatic check</h3>{rules.length > 0 && <span className={`adr-pill apo-t-${eligTone(d.eligibilityAuto.result)}`}>{fired.size} of {rules.length} rule{rules.length === 1 ? '' : 's'} applied</span>}</div>
        <p className="adr-lead"><StatusBadge category="eligibility" status={d.eligibilityAuto.result} /> <span className="muted">from the rules of form version {d.eligibilityAuto.formVersion}</span></p>
        {rules.length ? <ul className="adr-rules">{rules.map((r) => { const a = r.then.find((x) => x.type === 'eligibility') as { result: string; reason: { en: string } } | undefined; const on = fired.has(r.id);
          return <li key={r.id} className={on ? `on apo-t-${eligTone(a?.result ?? '')}` : ''}><span className="adr-rule-dot" aria-hidden="true">{on ? <Icon n="check" width={12} height={12} /> : null}</span>
            <span><b>{r.name || a?.reason.en || 'Rule'}</b><small>{on ? `Applied: ${eligLabel(a?.result ?? '')}${a?.reason.en && r.name ? ` · ${a.reason.en}` : ''}` : 'Did not apply to these answers'}</small></span></li>; })}</ul>
          : <p className="muted">This form has no eligibility rules, so staff decide.</p>}
        <p className="adr-note">Nobody is rejected automatically: staff confirm.</p></section>
      <section className="adr-card"><h3>Who can apply to this call</h3>
        {d.call.eligibility.length ? <ul className="adr-crit">{d.call.eligibility.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="muted">The call lists no conditions.</p>}</section>
    </div>
    <section className="adr-card"><div className="adr-card-h"><h3>Staff assessment</h3>{o && <span className="muted">Last saved by {o.byName}, {fmtDate(o.at)}</span>}</div>
      <div className={`adr-now apo-t-${eligTone(d.eligibility)}`}><small>Now</small><b>{eligLabel(d.eligibility)}</b><span>{o ? <>Confirmed by staff: “{o.reason}”</> : d.eligibility === 'not_assessed' ? 'Nobody has checked it yet.' : 'From the automatic check. Not confirmed by staff yet.'}</span></div>
      {manage && <>
        <div className="adr-choices" role="radiogroup" aria-label="Assessment">{(['eligible', 'needs_review', 'ineligible'] as const).map((k) => <label key={k} className={`adr-choice apo-t-${eligTone(k)}${result === k ? ' on' : ''}`}>
          <input type="radio" name="elig" checked={result === k} onChange={() => setResult(k)} /><b>{eligLabel(k)}</b><small>{ELIG_HELP[k]}</small></label>)}</div>
        <label className="field"><span>Reason (required, kept with the assessment)</span><textarea className="textarea" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div className="ap-row"><button type="button" className="btn btn-primary" disabled={busy || reason.trim().length < 3} onClick={() => save({ result, reason: reason.trim() }, 'Eligibility saved')}>Save assessment</button>
          {o && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => save({ clear: true }, 'Back to the automatic result')}>Back to the automatic result</button>}</div>
      </>}</section>
  </div>;
}

const REC: Record<string, string> = { yes: 'Recommend', maybe: 'Maybe', no: 'Do not recommend' };
function Evaluation({ d, onDone }: { d: Detail; onDone: (m: string) => void }) {
  const toast = useToast();
  const [rows, setRows] = useState<Review[] | null>(null); const [pool, setPool] = useState<{ id: string; name: string; email: string }[]>([]); const [pick, setPick] = useState(''); const [busy, setBusy] = useState(false);
  const [rubric, setRubric] = useState<boolean | null>(null);
  const load = useCallback(() => api<Review[]>(`/apply/submissions/${d.id}/reviews`).then(setRows).catch(() => setRows([])), [d.id]);
  useEffect(() => { void load(); api(`/apply/reviewers?call=${d.call.id}`).then(setPool).catch(() => {}); api(`/apply/calls/${d.call.id}/rubric`).then((r) => setRubric(!!r.publishedVersionId)).catch(() => setRubric(null)); }, [load]);
  const assigned = new Set((rows ?? []).map((r) => r.reviewer));
  async function assign() { setBusy(true); try { const r = await post<{ created: number }>(`/apply/calls/${d.call.id}/assignments`, { submissionIds: [d.id], reviewerIds: [pick] }); setPick(''); await load(); onDone(r.created ? 'Reviewer assigned' : 'Already assigned'); } catch (e) { toast(errText(e), true); } finally { setBusy(false); } }
  async function remove(id: string) { setBusy(true); try { await del(`/apply/assignments/${id}`); await load(); onDone('Assignment removed'); } catch (e) { toast(errText(e), true); } finally { setBusy(false); } }
  if (!rows) return <Loading />;
  const finals = rows.filter((r) => r.reviewStatus === 'final' && r.totalBp !== null);
  const conflicts = rows.filter((r) => r.status === 'conflict' || r.coi?.hasConflict);
  const spread = finals.length > 1 ? (Math.max(...finals.map((r) => r.totalBp!)) - Math.min(...finals.map((r) => r.totalBp!))) / 100 : 0;
  // criteria in the order of the first final review; each reviewer's score and the average
  const criteria = finals[0]?.criteria ?? [];
  const avg = (id: string) => { const v = finals.map((r) => r.scores?.[id]).filter((x): x is number => typeof x === 'number'); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const status = (r: Review) => r.status === 'conflict' ? ['bad', 'Conflict of interest'] : r.reviewStatus === 'final' ? ['ok', 'Final'] : r.reviewStatus === 'draft' ? ['violet', 'Draft'] : ['neutral', 'Not started'];
  return <div className="adr-ov">
    {rubric === false && <div className="notice n-info"><div>Publish this call’s scoring rubric before assigning reviewers: <Link to={`/studio/apply/calls/${d.call.id}/reviews?tab=rubric`}>open the rubric</Link>.</div></div>}
    <div className="adr-two adr-two-l">
      <section className="adr-card adr-scorecard"><h3>Score</h3>
        {finals.length ? <><p className="adr-bigscore">{pts(d.scoreBp)}<small> / 100</small></p>
          <div className="adr-scale" aria-label="Each reviewer's score on a scale of 0 to 100"><i />{finals.map((r) => <span key={r.assignmentId} style={{ left: `${Math.max(0, Math.min(100, r.totalBp! / 100))}%` }} title={`${r.reviewer}: ${pts(r.totalBp)}`} />)}
            {d.scoreBp !== null && <b style={{ left: `${Math.max(0, Math.min(100, d.scoreBp / 100))}%` }} title={`Mean: ${pts(d.scoreBp)}`} />}</div>
          <div className="adr-scale-l"><span>0</span><span>50</span><span>100</span></div>
          <p className={`adr-agree apo-t-${d.disagreement ? 'warn' : 'ok'}`}>{finals.length < 2 ? 'One final review so far.' : d.disagreement ? `Reviewers disagree: ${spread.toFixed(1)} points apart. Read both before deciding.` : `Reviewers agree: ${spread.toFixed(1)} points apart.`}</p></>
          : <p className="muted">No final review yet. The score is the mean of final reviews only.</p>}
      </section>
      <section className="adr-card adr-flush"><div className="adr-card-h adr-pad"><h3>Reviewers</h3><span className="adr-pill apo-t-warn">{finals.length} of {rows.length} final</span></div>
        {rows.length ? <table className="adr-table"><thead><tr><th>Reviewer</th><th>Status</th><th className="num">Score</th><th>Recommendation</th><th aria-label="Actions" /></tr></thead>
          <tbody>{rows.map((r) => { const [tone, label] = status(r); return <tr key={r.assignmentId}><td><b>{r.reviewer}</b>{r.finalAt && <small className="muted"> · {fmtDate(r.finalAt)}</small>}</td>
            <td><span className={`adr-pill sm apo-t-${tone}`}>{label}</span></td><td className="num">{r.reviewStatus === 'final' ? pts(r.totalBp) : '—'}</td><td>{REC[r.recommendation ?? ''] ?? <span className="muted">—</span>}</td>
            <td className="adr-td-a">{r.reviewStatus !== 'final' && r.status !== 'conflict' && <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => remove(r.assignmentId)}>Remove</button>}</td></tr>; })}</tbody></table>
          : <p className="muted adr-pad">No reviewer assigned yet.</p>}
        {rubric !== false && <div className="ap-row adr-pad adr-add"><select className="select" value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Reviewer"><option value="">Add a reviewer…</option>{pool.filter((p) => !assigned.has(p.name)).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.email}</option>)}</select>
          <button type="button" className="btn btn-sm" disabled={!pick || busy} onClick={assign}>Assign</button></div>}
      </section>
    </div>
    {finals.length > 0 && criteria.length > 0 && <section className="adr-card adr-flush"><div className="adr-card-h adr-pad"><h3>Score by criterion</h3><small className="muted">Final reviews only</small></div>
      <table className="adr-table"><thead><tr><th>Criterion</th>{finals.map((r) => <th key={r.assignmentId} className="num">{r.reviewer}</th>)}<th className="num">Average</th><th className="num">Out of</th></tr></thead>
        <tbody>{criteria.map((c) => { const a = avg(c.id); return <tr key={c.id}><td>{c.label}</td>{finals.map((r) => <td key={r.assignmentId} className="num">{r.scores?.[c.id] ?? '—'}</td>)}
          <td className="num"><b>{a === null ? '—' : a.toFixed(1)}</b></td><td className="num muted">{c.max}</td></tr>; })}
          <tr className="adr-total"><td>Total (out of 100)</td>{finals.map((r) => <td key={r.assignmentId} className="num">{pts(r.totalBp)}</td>)}<td className="num"><b>{pts(d.scoreBp)}</b></td><td /></tr></tbody></table></section>}
    {finals.some((r) => r.overallComment || Object.keys(r.comments ?? {}).length) && <section className="adr-card"><h3>Comments</h3><ul className="adr-comments">{finals.map((r) => <li key={r.assignmentId}><b>{r.reviewer}</b>
      {r.overallComment && <q className="adr-q">{r.overallComment}</q>}
      {r.criteria.filter((c) => r.comments?.[c.id]).map((c) => <p key={c.id}><small className="muted">{c.label}:</small> {r.comments![c.id]}</p>)}</li>)}</ul></section>}
    <section className="adr-card"><h3>Conflicts of interest</h3>
      {conflicts.length ? <ul className="adr-comments">{conflicts.map((r) => <li key={r.assignmentId}><b>{r.reviewer}</b><span className="muted"> declared a conflict{r.coi?.note ? `: ${r.coi.note}` : '.'} This review does not count.</span></li>)}</ul>
        : <p className="muted">{rows.length ? 'No reviewer declared a conflict.' : 'Reviewers declare any conflict before they score.'}</p>}</section>
    <p className="adr-note">Scores come only from final reviews, computed on the server from the rubric version each reviewer used.</p>
  </div>;
}

function DecisionTab({ d, outbox, me, role, initial, onDone, onEmail }: { d: Detail; outbox: Set<string>; me: string; role: string; initial?: string | null; onDone: (m: string) => void; onEmail: (decisionId: string) => void }) {
  const can = useCan(); const toast = useToast();
  const [outcome, setOutcome] = useState(initial && OUTCOME[initial] ? initial : 'selected'); const [reason, setReason] = useState(''); const [sure, setSure] = useState(false); const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false); const [note, setNote] = useState('');
  const proposed = d.decisions.find((x) => x.status === 'proposed');
  const decided = d.decisions.find((x) => x.status === 'approved');
  const canPropose = can('apply.submission.manage') && DECIDABLE.includes(d.status) && !proposed;
  const canDecide = can('apply.decide');
  const selfOk = role === 'super_admin';
  // a team takes one place per person; an application already selected is in the count already
  const need = d.status === 'selected' ? 0 : 1 + (d.team?.length ?? 0);
  const full = !!d.call.places && d.call.selected + Math.max(need, 1) > d.call.places;
  const confirmText = outcome === 'selected' ? 'I confirm that this applicant is selected for this call.' : outcome === 'not_selected' ? 'I confirm that this application will be marked Not selected.' : 'I confirm that this applicant goes on the waiting list.';
  async function decide(ids: string[], approve: boolean, n = note) {
    await post('/apply/decisions/decide', { ids, approve, note: n, confirm: ids.length, ...(over ? { overCapacity: true } : {}) });
  }
  async function submit(now: boolean) {
    setBusy(true);
    try {
      await post('/apply/decisions', { ids: [d.id], outcome, reason: reason.trim(), confirm: 1 });
      if (now) {
        const fresh = await api<Detail>(`/apply/submissions/${d.id}`);
        const p = fresh.decisions.find((x) => x.status === 'proposed');
        if (p) { try { await decide([p.id], true, over ? note : ''); } catch (e) { toast(`Proposed, but not approved: ${errText(e)}`, true); onDone('Decision proposed'); return; } }
        onDone(`${OUTCOME[outcome]}: decision approved and recorded.`);
      } else onDone('Proposed. Someone else approves it.');
      setReason(''); setSure(false);
    } catch (e) { toast(errText(e), true); } finally { setBusy(false); }
  }
  async function act(approve: boolean) {
    if (!proposed) return; setBusy(true);
    try { await decide([proposed.id], approve, approve ? (over ? note : '') : note); setNote(''); onDone(approve ? 'Decision approved and recorded.' : 'Decision rejected; the application keeps its stage.'); }
    catch (e) { toast(errText(e), true); } finally { setBusy(false); }
  }
  async function back() { setBusy(true); try { await post(`/apply/submissions/${d.id}/status`, { to: 'under_evaluation', reason: reason.trim() || 'Returned for further review' }); onDone('Returned to In review'); } catch (e) { toast(errText(e), true); } finally { setBusy(false); } }
  return <div className="adr-grid">
    <section className="adr-card adr-span adr-dec-sum">
      <div className={`apo-t-${eligTone(d.eligibility)}`}><small>Eligibility</small><StatusBadge category="eligibility" status={d.eligibility} /></div>
      <div className="apo-t-warn"><small>Evaluation</small><b>{d.scoreReviews ? `${pts(d.scoreBp)} / 100` : '—'}</b><small>{d.scoreReviews ? `${d.scoreReviews} final review${d.scoreReviews === 1 ? '' : 's'}${d.disagreement ? ' · disagreement' : ''}` : 'no final review'}</small></div>
      <div className={`apo-t-${stageTone(d.status)}`}><small>Stage</small><StatusBadge category="stage" status={d.status} /></div>
      {d.call.places ? <div className={full ? 'apo-t-bad' : 'apo-t-ok'}><small>Places</small><b>{d.call.selected} / {d.call.places}</b><small>{full ? 'full' : `${d.call.places - d.call.selected} left`}</small></div> : null}
    </section>
    {decided && <section className={`adr-card adr-span adr-decided apo-t-${decTone(decided.outcome)}`}>
      <StatusBadge category="decision" status={decided.outcome} /><p>Approved by {decided.decider ?? '—'} on {decided.decidedAt ? fmtDate(decided.decidedAt) : '—'}. Proposed by {decided.proposer ?? '—'}: “{decided.reason}”</p>
      {decided.notifiedAt ? <p className="muted">The applicant was emailed on {fmtDate(decided.notifiedAt)}.</p>
        : outbox.has(decided.id) ? <p className="muted">The {OUTCOME[decided.outcome].toLowerCase()} email is in the outbox: follow it in Emails.</p>
        : can('apply.message') ? <button type="button" className="btn btn-primary" onClick={() => onEmail(decided.id)}><Icon n="mail" />Preview and send the {OUTCOME[decided.outcome].toLowerCase()} email</button> : <p className="muted">Not emailed yet.</p>}
    </section>}
    {proposed && <section className="adr-card adr-span adr-proposed apo-t-warn">
      <h3 className="apk-ct"><span className="apo-ico sm"><Icon n="history" /></span>Waiting for approval: <StatusBadge category="decision" status={proposed.outcome} /></h3>
      <p>Proposed by {proposed.proposer ?? '—'} on {fmtDate(proposed.createdAt)}: “{proposed.reason}”</p>
      {canDecide && (proposed.proposedBy !== me || selfOk) ? <div className="stack">
        {proposed.outcome === 'selected' && full && <label className="ap-check"><input type="checkbox" checked={over} onChange={(e) => setOver(e.target.checked)} />Select beyond the {d.call.places} places (needs a note)</label>}
        <label className="field"><span>Note (required to reject{over ? ' or to go over the places' : ''})</span><textarea className="textarea" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="ap-row"><button type="button" className="btn btn-primary" disabled={busy || (over && note.trim().length < 3)} onClick={() => act(true)}>Approve decision</button>
          <button type="button" className="btn" disabled={busy || note.trim().length < 3} onClick={() => act(false)}>Reject</button></div>
      </div> : <p className="muted">{proposed.proposedBy === me ? 'You proposed it: someone else with the right to decide approves or rejects it.' : 'You cannot approve decisions.'}</p>}
    </section>}
    {canPropose && <section className="adr-card adr-span"><div className="adr-card-h"><h3>Decide</h3>{d.call.places ? <span className="adr-places"><span className="apo-meter" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.round((d.call.selected / d.call.places) * 100))}%` }} /></span>{d.call.selected} of {d.call.places} places taken</span> : null}</div>
      <div className="adr-outcomes" role="radiogroup" aria-label="Decision">{(['selected', 'waitlisted', 'not_selected'] as const).map((k) => <label key={k} className={`adr-outcome apo-t-${decTone(k)}${outcome === k ? ' on' : ''}`}>
        <input type="radio" name="outcome" checked={outcome === k} onChange={() => { setOutcome(k); setSure(false); }} /><StatusBadge category="decision" status={k} /><small>{k === 'selected' ? 'Takes one of the places.' : k === 'waitlisted' ? 'Gets a place if one becomes free.' : 'Not selected this time. Can apply again.'}</small></label>)}</div>
      {outcome === 'selected' && full && <div className="notice n-warn"><div>{d.call.selected >= d.call.places! ? `All ${d.call.places} places are taken.` : `This ${need > 1 ? `team of ${need}` : 'application'} needs ${need} place${need === 1 ? '' : 's'}; ${d.call.places! - d.call.selected} left.`} Approving needs an explicit override with a note.</div></div>}
      {outcome === 'selected' && full && selfOk && canDecide && <label className="ap-check"><input type="checkbox" checked={over} onChange={(e) => setOver(e.target.checked)} />Select beyond the places</label>}
      {over && <label className="field"><span>Why go over the places (kept with the decision)</span><textarea className="textarea" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></label>}
      <label className="field"><span>Reason (kept with the decision; not shown to the applicant)</span><textarea className="textarea" rows={3} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <label className="ap-check adr-confirm"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />{confirmText}</label>
      <div className="ap-row">
        {selfOk && canDecide ? <button type="button" className="btn btn-primary" disabled={busy || !sure || reason.trim().length < 3 || (over && note.trim().length < 3)} onClick={() => submit(true)}>{busy ? 'Saving…' : `Approve: ${OUTCOME[outcome]}`}</button>
          : <button type="button" className="btn btn-primary" disabled={busy || !sure || reason.trim().length < 3} onClick={() => submit(false)}>{busy ? 'Saving…' : 'Propose for approval'}</button>}
        {d.status !== 'under_evaluation' && <button type="button" className="btn btn-ghost" disabled={busy} onClick={back}>Return for further review</button>}
      </div>
      <p className="adr-note">{selfOk ? 'As Super Administrator you can approve your own decision; it is recorded as proposed and approved by you.' : 'Someone else with the right to decide must approve it.'} Nothing is emailed until you choose to send it.</p>
    </section>}
    {!decided && !proposed && !canPropose && <section className="adr-card adr-span"><p className="muted" style={{ margin: 0 }}>{d.status === 'withdrawn' ? 'This application was withdrawn.' : 'A decision can be taken once the application is In review, Shortlisted or at Interview.'}</p></section>}
    <section className="adr-card adr-span"><h3>How a decision is made</h3><ol className="adr-how">
      <li className={proposed || decided ? 'done' : 'on'}><b>1. Propose</b><span>Someone who manages applications picks the outcome and writes a reason.</span></li>
      <li className={decided ? 'done' : proposed ? 'on' : ''}><b>2. Approve</b><span>A second person with the right to decide approves or rejects it.</span></li>
      <li className={decided?.notifiedAt ? 'done' : decided ? 'on' : ''}><b>3. Tell the applicant</b><span>Nothing is emailed until someone chooses to send the result.</span></li></ol></section>
    {d.decisions.length > 0 && <section className="adr-card adr-span"><h3>Decision history</h3><ol className="timeline adr-tl">{d.decisions.map((x) => <li key={x.id} className={`apo-t-${x.status === 'approved' ? decTone(x.outcome) : x.status === 'proposed' ? 'warn' : 'neutral'}`}><b>{OUTCOME[x.outcome]} · {({ proposed: 'waiting for approval', approved: 'approved', rejected: 'rejected', withdrawn: 'withdrawn' } as Record<string, string>)[x.status] ?? x.status}</b>
      <q>{x.reason}</q>{x.decisionNote && <q>{x.decisionNote}</q>}<small>{x.proposer ?? '—'} · {fmtDate(x.createdAt)}{x.decidedAt ? ` → ${x.decider ?? '—'} · ${fmtDate(x.decidedAt)}` : ''}{x.notifiedAt ? ` · emailed ${fmtDate(x.notifiedAt)}` : ''}</small></li>)}</ol></section>}
  </div>;
}

const EV_LABEL: Record<string, string> = { team: 'Team changed', team_ask: 'Lead asked for team emails', email: 'Email', email_in: 'Email from them', email_returned: 'Email came back', answer: 'Answer', decision: 'Decision', submitted: 'Submitted by the applicant', status: 'Stage changed', eligibility: 'Eligibility', note: 'Note', download: 'Document opened', edited: 'Changed by the applicant', corrected: 'Details corrected' };
const EV_TONE: Record<string, Tone> = { team: 'teal', team_ask: 'info', submitted: 'info', edited: 'info', status: 'violet', decision: 'ok', eligibility: 'teal', email: 'info', email_in: 'violet', email_returned: 'bad', answer: 'ok', note: 'warn', corrected: 'warn', download: 'neutral' };
const ACT_FILTER: [string, string, string[]][] = [['all', 'All', []], ['stage', 'Stage', ['status', 'decision', 'eligibility', 'submitted']], ['emails', 'Emails', ['email', 'email_in', 'email_returned', 'answer']], ['files', 'Files', ['download']], ['notes', 'Notes', ['note', 'corrected', 'edited']]];
function Activity({ d, manage, onDone }: { d: Detail; manage: boolean; onDone: (m: string) => void }) {
  const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [only, setOnly] = useState('all'); const toast = useToast();
  const EV = EV_LABEL;
  const label = (fid: string) => t(d.version.definition.pages.flatMap((p) => p.fields).find((x) => x.id === fid)?.label) || fid;
  const what = (e: Detail['events'][number]) => e.kind === 'answer' ? `${e.body} ${e.toValue === 'yes' ? 'Yes' : 'No'}` : e.kind === 'corrected' ? Object.entries((e.meta?.changes ?? {}) as Record<string, { from: string; to: string }>).map(([k, c]) => `${k} “${c.from || '—'}” → “${c.to || '—'}”`).join('; ') : e.kind === 'edited' ? (((e.meta?.fields as string[] | undefined) ?? []).map(label).join(', ') || 'no answer changed') : e.kind === 'status' ? `${stageLabel(e.fromValue ?? '')} → ${stageLabel(e.toValue ?? '')}` : e.kind === 'decision' ? (e.toValue ?? '').replace(':', ' · ').replace('_', ' ') : e.kind === 'eligibility' ? `${e.fromValue ?? ''} → ${e.toValue ?? ''}`.replace(/_/g, ' ') : e.kind === 'download' ? String(e.meta?.name ?? '') : '';
  const kinds = Object.fromEntries(ACT_FILTER.map(([k, , ks]) => [k, ks]));
  const count = (k: string) => (k === 'all' ? d.events.length : d.events.filter((e) => kinds[k].includes(e.kind)).length);
  const list = only === 'all' ? d.events : d.events.filter((e) => kinds[only].includes(e.kind));
  return <div className="adr-ov">
    {manage && <section className="adr-card"><h3>Add an internal note</h3><div className="adr-note-f"><textarea className="textarea" rows={2} maxLength={5000} placeholder="Only staff see notes. The applicant never does." value={note} onChange={(e) => setNote(e.target.value)} aria-label="Internal note" />
      <button type="button" className="btn btn-primary btn-sm" disabled={!note.trim() || busy} onClick={async () => { setBusy(true); try { await post(`/apply/submissions/${d.id}/notes`, { body: note.trim() }); setNote(''); onDone('Note added'); } catch (e) { toast(errText(e), true); } finally { setBusy(false); } }}>Add note</button></div></section>}
    <section className="adr-card">
      <div className="adr-card-h"><h3>Everything that happened</h3><div className="adr-chipsel" role="group" aria-label="Show">{ACT_FILTER.filter(([k]) => k === 'all' || count(k) > 0).map(([k, l]) => <button key={k} type="button" aria-pressed={only === k} className={only === k ? 'on' : ''} onClick={() => setOnly(k)}>{l}<em>{count(k)}</em></button>)}</div></div>
      {list.length ? <ol className="timeline adr-tl">{list.map((e) => <li key={e.id} className={`apo-t-${EV_TONE[e.kind] ?? 'neutral'}`}><b>{EV[e.kind] ?? e.kind}{what(e) ? `: ${what(e)}` : ''}</b>{e.body && <q>{e.body}</q>}<small>{e.actorName ?? (e.kind === 'submitted' || e.kind === 'edited' ? 'Applicant' : 'System')} · {fmtDate(e.createdAt)}</small></li>)}</ol>
        : <p className="muted">Nothing of this kind yet.</p>}
      <p className="adr-note">Kept for the record: entries here cannot be edited.</p>
    </section>
  </div>;
}

/** Staff correct the applicant's name, email or phone. The previous values stay in the activity; a reason is required. */
function CorrectDialog({ d, phone, hasPhone, onClose, onDone }: { d: Detail; phone: string; hasPhone: boolean; onClose: () => void; onDone: (m: string) => Promise<void> | void }) {
  const [f, setF] = useState({ name: d.applicantName, email: d.applicantEmail, phone, reason: '' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const body = { ...(f.name.trim() !== d.applicantName ? { name: f.name.trim() } : {}), ...(f.email.trim().toLowerCase() !== d.applicantEmail ? { email: f.email.trim() } : {}),
    ...(hasPhone && f.phone.trim() !== phone ? { phone: f.phone.trim() } : {}) };
  const changed = Object.keys(body).length > 0;
  async function save() {
    setBusy(true); setErr('');
    try { const r = await post<{ changed: string[] }>(`/apply/submissions/${d.id}/applicant`, { ...body, reason: f.reason.trim() }); await onDone(`Corrected: ${r.changed.join(', ')}. The previous values are in the activity.`); }
    catch (e) { setErr(e instanceof ApiError && e.details?.length ? e.details.map((x) => x.message).join(' ') : (e as Error).message); } finally { setBusy(false); }
  }
  return <Modal size="sm" title={`Correct the details of ${d.reference}`} onClose={() => !busy && onClose()} footer={<><button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
    <button className="btn btn-primary" disabled={busy || !changed || f.reason.trim().length < 3} onClick={save}>{busy ? 'Saving…' : 'Save the correction'}</button></>}>
    <div className="modal-b stack">
      <label className="field"><span>Full name</span><input className="input" value={f.name} maxLength={200} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className="field"><span>Email</span><input className="input" type="email" value={f.email} maxLength={200} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
      {hasPhone && <label className="field"><span>Phone</span><input className="input" type="tel" value={f.phone} maxLength={40} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>}
      <label className="field"><span>Why (kept in the activity)</span><input className="input" value={f.reason} maxLength={1000} placeholder="For example: the applicant wrote to us with the right address" onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
      <small className="muted">The answer in the application changes too, and emails still waiting to be sent go to the corrected address. The applicant is not told.</small>
      {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}
    </div></Modal>;
}

const SOURCE: Record<Member['source'], string> = { form: 'From the application', staff: 'Changed by staff', lead: 'Added by the lead' };
/** The other people of a team application: who they are, who has no email yet, and (for managers) correcting the list or
 *  asking the lead for the missing emails. An individual application shows a single line. */
function TeamCard({ d, manage, onDone }: { d: Detail; manage: boolean; onDone: (m: string) => Promise<void> | void }) {
  const can = useCan(); const toast = useToast();
  const team = d.team ?? [], missing = team.filter((m) => !m.email).length;
  const [edit, setEdit] = useState(false); const [busy, setBusy] = useState(false);
  const ask = async () => { setBusy(true); try { await post(`/apply/submissions/${d.id}/team/ask`); await onDone(`Email sent to ${d.applicantName || 'the applicant'} asking for ${missing} missing email${missing === 1 ? '' : 's'}.`); } catch (e) { toast(e instanceof ApiError ? e.message : (e as Error).message, true); } finally { setBusy(false); } };
  const reset = async () => { setBusy(true); try { await api(`/apply/submissions/${d.id}/team`, { method: 'PUT', json: { reset: true } }); await onDone('The team was read from the answers again.'); } catch (e) { toast(e instanceof ApiError ? e.message : (e as Error).message, true); } finally { setBusy(false); } };
  if (!team.length && !manage) return null;
  return <section className="adr-card adr-team"><div className="adr-card-h"><h3>{team.length ? `Team of ${team.length + 1}` : 'Individual application'}</h3>
      <div className="adr-team-acts">{manage && d.teamEdited && <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={reset} title="Read the team from the answers again; hand changes are lost">Reset</button>}
        {missing > 0 && can('apply.message') && <button type="button" className="btn btn-sm" disabled={busy} onClick={ask}>Ask the lead for {missing === 1 ? 'the missing email' : `${missing} missing emails`}</button>}
        {manage && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEdit(true)}>{team.length ? 'Edit team' : 'Add team members'}</button>}</div></div>
    {!team.length ? <p className="muted">Only the applicant. A manager can add team members if the application names other people.</p> : <table className="table adr-team-t"><thead><tr><th>Person</th><th>Email</th><th>Phone</th><th>Age</th></tr></thead><tbody>
      <tr><td><b>{d.applicantName || '—'}</b><small className="muted"> · Lead</small></td><td>{d.applicantEmail || <span className="muted">—</span>}</td><td colSpan={2}><span className="muted">See Applicant</span></td></tr>
      {team.map((m) => <tr key={m.key}><td>{m.name || <span className="muted">No name</span>}<small className="muted" title={SOURCE[m.source]}> · {m.source === 'form' ? 'Member' : SOURCE[m.source]}</small></td>
        <td>{m.email ? <a href={`mailto:${m.email}`}>{m.email}</a> : <span className="apo-pill apo-t-warn">No email</span>}</td><td>{m.phone ? <a href={`tel:${m.phone.replace(/[^+0-9]/g, '')}`}>{m.phone}</a> : <span className="muted">—</span>}</td><td>{m.age || <span className="muted">—</span>}</td></tr>)}
    </tbody></table>}
    {missing > 0 && <p className="adr-note">{missing === 1 ? 'One team member has' : `${missing} team members have`} no email, so they get no emails and no check-in code until one is added.</p>}
    {edit && <TeamDialog d={d} onClose={() => setEdit(false)} onDone={async (m) => { setEdit(false); await onDone(m); }} />}
  </section>;
}
function TeamDialog({ d, onClose, onDone }: { d: Detail; onClose: () => void; onDone: (m: string) => Promise<void> | void }) {
  const [rows, setRows] = useState<Partial<Member>[]>(() => (d.team ?? []).map((m) => ({ ...m })));
  const [reason, setReason] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const set = (i: number, k: keyof Member, v: string) => setRows((x) => x.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  async function save() {
    setBusy(true); setErr('');
    try {
      await api(`/apply/submissions/${d.id}/team`, { method: 'PUT', json: { members: rows.map((r) => ({ ...(r.key ? { key: r.key } : {}), name: (r.name ?? '').trim(), email: (r.email ?? '').trim(), phone: (r.phone ?? '').trim(), age: (r.age ?? '').trim() })), reason: reason.trim() } });
      await onDone(`Team saved: ${rows.length + 1} ${rows.length ? 'people' : 'person'}.`);
    } catch (e) { setErr(e instanceof ApiError && e.details?.length ? e.details.map((x) => x.message).join(' ') : (e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={`Team of ${d.reference}`} onClose={() => !busy && onClose()} footer={<><button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
    <button className="btn btn-primary" disabled={busy || rows.some((r) => !(r.name ?? '').trim())} onClick={save}>{busy ? 'Saving…' : 'Save the team'}</button></>}>
    <div className="modal-b stack">
      <p className="muted" style={{ margin: 0 }}>The applicant, <b>{d.applicantName || d.applicantEmail}</b>, leads the team and is not listed here. Emails, the participant list and check-in use this list.</p>
      {rows.map((r, i) => <fieldset key={r.key ?? `new${i}`} className="adr-team-row"><legend>Team member {i + 2}</legend>
        <label className="field"><span>Full name</span><input className="input" value={r.name ?? ''} maxLength={200} onChange={(e) => set(i, 'name', e.target.value)} /></label>
        <label className="field"><span>Email</span><input className="input" type="email" value={r.email ?? ''} maxLength={200} onChange={(e) => set(i, 'email', e.target.value)} /></label>
        <label className="field"><span>Phone</span><input className="input" type="tel" value={r.phone ?? ''} maxLength={40} onChange={(e) => set(i, 'phone', e.target.value)} /></label>
        <label className="field"><span>Age</span><input className="input" value={r.age ?? ''} maxLength={40} onChange={(e) => set(i, 'age', e.target.value)} /></label>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>Remove</button></fieldset>)}
      {rows.length < 20 && <button type="button" className="btn btn-sm" onClick={() => setRows((x) => [...x, { name: '', email: '', phone: '', age: '' }])}>+ Add a team member</button>}
      <label className="field"><span>Why (kept in the activity, optional)</span><input className="input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="For example: the lead sent the right email" /></label>
      {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}
    </div></Modal>;
}

/** "Save as PDF or print": the browser's print dialog, where "Save as PDF" is one of the printers. Recorded in the audit
 *  log first; sensitive answers only when asked for. */
function PdfDialog({ d, decision, onClose }: { d: Detail; decision: string; onClose: () => void }) {
  const toast = useToast();
  const hasSensitive = d.version.definition.pages.some((p) => p.fields.some((f) => f.private));
  const [sensitive, setSensitive] = useState(false); const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try {
      await post(`/apply/submissions/${d.id}/printed`, { sensitive });
      printApplication({ ...d, decision, overridden: !!d.eligibilityOverride, consent: d.consent.map((c) => ({ label: c.label, at: c.at })) }, { sensitive });
      onClose();
    } catch (e) { toast(e instanceof ApiError ? e.message : (e as Error).message, true); } finally { setBusy(false); }
  }
  return <Modal size="sm" title="Save as PDF or print" onClose={() => !busy && onClose()} footer={<><button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
    <button className="btn btn-primary" disabled={busy} onClick={go}>{busy ? 'Opening…' : 'Open the print dialog'}</button></>}>
    <div className="modal-b stack">
      <p style={{ margin: 0 }}>The application as a clean A4 document: its stage, eligibility and decision, then every answer the applicant gave, in the form’s order. In the print dialog, choose <b>Save as PDF</b> to keep a file.</p>
      {hasSensitive && <label className="ap-check"><input type="checkbox" checked={sensitive} onChange={(e) => setSensitive(e.target.checked)} />Include sensitive answers</label>}
      <small className="muted">Recorded in the activity log, like an export. Uploaded documents are listed by name; open them in Studio.</small>
    </div></Modal>;
}
