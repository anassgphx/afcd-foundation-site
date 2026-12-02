// AFCD Apply → the header every tab of a call shares: back to Calls, the title, its status, reference and dates, what is
// left before review, ONE button for the next step, and everything else under "More" (view the page, duplicate, the
// history, the less common steps). Under it, where the call is in five phases, then the tabs. The server decides every
// step: only the actions it allows for this role and status show, with a reason asked where the history needs one.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, post, ApiError } from '../api.ts';
import { Icon, Link, Modal, fmtDate, navigate, useCan, useMe, useToast } from '../ui.tsx';
import { CALL_STATUS, CallBadge, inZone, relative } from './shared.tsx';
import './callheader.css';
import { type Tone } from './kit.tsx';

export type CallTab = 'overview' | 'details' | 'form' | 'applicants' | 'analytics' | 'participants' | 'reviews' | 'emails';
export type Act = { action: string; label: string; reason: 'required' | 'optional' | null; deadline: boolean };
export type Ev = { id: string; kind: string; fromStatus: string | null; toStatus: string | null; reason: string; meta: Record<string, unknown> | null; createdAt: string; actorName: string | null };
export type CallHead = { id: string; reference: string; title: string; status: string; timeZone: string; opensAt: string | null; closesAt: string | null; openedAt?: string | null; closedAt?: string | null;
  serverTime: string; problems: string[]; actions: Act[]; closesLocal?: string | null;
  page: null | { file: string; expected: boolean; onSite: boolean; current: boolean; hasForm?: boolean };
  history: { events: Ev[] } };

const base = (id: string) => `/studio/apply/calls/${id}`;
const PRIMARY = ['submit', 'approve', 'schedule', 'resume', 'start_evaluation', 'complete'];
const NEEDS_READY = ['submit', 'approve', 'schedule'];
const DONE: Record<string, string> = {
  submit: 'Sent for review.', withdraw: 'Back to draft.', request_changes: 'Sent back with your note.', approve: 'Approved. It can be scheduled.', schedule: 'Scheduled. It opens on its date (server time).',
  unschedule: 'Unscheduled. You can change its dates again.', pause: 'Paused.', resume: 'Resumed.', extend: 'Deadline extended and recorded.', close: 'Closed.', reopen: 'Reopened and recorded.',
  start_evaluation: 'Evaluation started.', complete: 'Marked completed.', archive: 'Archived.', restore: 'Restored.',
};
/** What the button says while the step runs. */
const DOING: Record<string, string> = {
  submit: 'Submitting', withdraw: 'Moving back to draft', request_changes: 'Sending back', approve: 'Approving', schedule: 'Scheduling', unschedule: 'Unscheduling',
  pause: 'Pausing', resume: 'Resuming', extend: 'Extending', close: 'Closing', reopen: 'Reopening', start_evaluation: 'Starting evaluation', complete: 'Completing',
  archive: 'Archiving', restore: 'Restoring',
};
/** A button that shows its work: a spinner and what is happening, in its own colour, and blocks double clicks. */
export function BusyButton({ busy, busyLabel, className = 'btn', children, ...rest }: { busy: boolean; busyLabel: string; className?: string; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} className={`${className}${busy ? ' is-busy' : ''}`} aria-busy={busy || undefined} aria-disabled={busy || rest.disabled || undefined}
    onClick={busy ? undefined : rest.onClick} disabled={rest.disabled && !busy}>
    {busy ? <><span className="btn-spin" aria-hidden="true" /><span>{busyLabel}…</span></> : children}
  </button>;
}
const NOTE: Record<string, string> = {
  close: 'Applications stop now. Reopening later needs a reason and a new deadline, and is recorded.', archive: 'Archived calls are hidden from the lists. You can restore them.',
  reopen: 'The call takes applications again until the new deadline. This is recorded in its history.', extend: 'The new deadline must be later than the current one.',
};
/** Five phases instead of eight statuses: what people mean by "where is this call". */
const PHASES: [string, string, string[]][] = [
  ['prepare', 'Prepare', ['draft', 'changes_requested']], ['review', 'Review', ['in_review', 'approved']], ['open', 'Open', ['scheduled', 'open', 'paused']],
  ['evaluate', 'Evaluate', ['closed', 'under_evaluation']], ['done', 'Done', ['completed', 'archived']],
];
export const EVENT_LABEL = (e: Ev) => e.kind === 'form_published' ? `Form version ${(e.meta?.version as number) ?? ''} published` : e.kind === 'deadline' ? 'Deadline changed' : e.kind === 'opening' ? 'Opening changed' : e.kind === 'extend' ? 'Deadline extended' : e.kind === 'reopen' ? 'Reopened' : e.kind === 'edit' ? `Edited while released (${((e.meta?.fields as string[]) ?? []).join(', ')})`
  : e.kind === 'duplicate' ? 'Created as a copy' : e.fromStatus ? `${CALL_STATUS[e.fromStatus] ?? e.fromStatus} → ${CALL_STATUS[e.toStatus ?? ''] ?? e.toStatus}` : 'Created';

/** The tab bar under a call's header. Tabs this role cannot use are left out. */
export function CallTabs({ id, tab }: { id: string; tab: CallTab }) {
  const can = useCan();
  const [n, setN] = useState<number | null>(null);
  // on narrow screens the bar scrolls sideways: keep the open tab in view (without scrolling the page)
  const nav = useRef<HTMLElement>(null);
  useEffect(() => { const el = nav.current, on = el?.querySelector<HTMLElement>('a.on'); if (el && on && (on.offsetLeft + on.offsetWidth > el.scrollLeft + el.clientWidth || on.offsetLeft < el.scrollLeft)) el.scrollLeft = on.offsetLeft - 16; }, [tab, n]);
  useEffect(() => { if (can('apply.submission.read')) api<{ total: number }>(`/apply/submissions/counts?call=${id}`).then((c) => setN(c.total)).catch(() => {}); }, [id]);
  // each tab has an icon and a colour family (kit.css): the open tab shows its colour as a tinted chip and underline
  const tabs: [CallTab, string, string, boolean, string, Tone][] = [
    ['overview', 'Overview', '', true, 'home', 'info'], ['details', 'Details', '/details', true, 'edit', 'neutral'], ['form', 'Form', '/form', true, 'layers', 'violet'],
    ['applicants', 'Applicants', '/applicants', can('apply.submission.read'), 'users', 'info'], ['analytics', 'Analytics', '/analytics', can('apply.submission.read'), 'dash', 'teal'],
    ['participants', 'Participants', '/participants', can('apply.submission.read'), 'checkcircle', 'ok'],
    ['reviews', 'Reviews', '/reviews', can('apply.evaluation.manage'), 'eye', 'warn'], ['emails', 'Emails', '/emails', can('apply.message'), 'mail', 'violet'],
  ];
  return <nav ref={nav} className="cw-tabs apk-tabs" aria-label="Call sections">{tabs.filter((t) => t[3]).map(([k, l, p, , icon, tone]) =>
    <Link key={k} to={`${base(id)}${p}`} className={`apo-t-${tone}${k === tab ? ' on' : ''}`} aria-current={k === tab ? 'page' : undefined}>
      <span className="apk-tab-ico" aria-hidden="true"><Icon n={icon} /></span>{l}{k === 'applicants' && n !== null && n > 0 && <em>{n}</em>}</Link>)}</nav>;
}

function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const m = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', m); document.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', m); document.removeEventListener('keydown', k); };
  }, [open]);
  return ref;
}

export function CallHeader({ c, tab, onChanged, beforeAction, saveState, extra }: {
  c: CallHead; tab: CallTab; onChanged: () => Promise<void> | void;
  /** runs before any step (Details saves unsaved changes first); false stops the step */
  beforeAction?: () => Promise<boolean>;
  saveState?: ReactNode; extra?: ReactNode;
}) {
  const can = useCan(); const me = useMe(); const toast = useToast();
  const [busy, setBusy] = useState(''); const [errs, setErrs] = useState<string[]>([]);
  const [dialog, setDialog] = useState<Act | null>(null); const [reason, setReason] = useState(''); const [newClose, setNewClose] = useState('');
  const [more, setMore] = useState(false); const moreRef = useOutside(more, () => setMore(false));
  const [todo, setTodo] = useState(false); const [hist, setHist] = useState(false);
  const status = c.status;
  const now = new Date(c.serverTime).getTime();
  const preparing = ['draft', 'changes_requested'].includes(status);
  const when = status === 'open' || status === 'paused' ? (c.closesAt ? `Closes ${inZone(c.closesAt, c.timeZone, false)} · ${relative(c.closesAt, now)}` : 'No deadline set')
    : ['draft', 'changes_requested', 'in_review', 'approved', 'scheduled'].includes(status) ? (c.opensAt ? `Opens ${inZone(c.opensAt, c.timeZone, false)} · ${relative(c.opensAt, now)}` : 'No dates yet')
    : c.closesAt ? `Closed ${inZone(c.closesAt, c.timeZone, false)}` : '';
  const primary = c.actions.find((a) => PRIMARY.includes(a.action));
  const others = c.actions.filter((a) => a !== primary);
  const blocked = !!primary && NEEDS_READY.includes(primary.action) && c.problems.length > 0;
  const live = c.page?.expected && c.page.current;
  const at = PHASES.findIndex(([, , s]) => s.includes(status));
  const showErr = (e: unknown) => setErrs(e instanceof ApiError && e.details?.length ? e.details.map((d) => d.message) : [e instanceof Error ? e.message : 'Something went wrong.']);

  async function run(a: Act) {
    if (beforeAction && !(await beforeAction())) return;
    setBusy(a.action); setErrs([]);
    try {
      const r = await post<{ site?: { error: string | null } }>(`/apply/calls/${c.id}/transition`, { action: a.action, reason: reason.trim(), ...(a.deadline ? { closesLocal: newClose || null } : {}) });
      setDialog(null); setReason(''); setNewClose(''); await onChanged(); toast(DONE[a.action] ?? 'Done'); if (r.site?.error) toast(r.site.error, true);
    } catch (e) { showErr(e); } finally { setBusy(''); }
  }
  const start = (a: Act) => { setMore(false); if (a.reason || a.deadline || a.action === 'archive' || a.action === 'close') { setReason(''); setNewClose(a.deadline ? (c.closesLocal ?? '') : ''); setDialog(a); } else void run(a); };
  async function duplicate() {
    setMore(false);
    if (beforeAction && !(await beforeAction())) return;
    try { const r = await post<{ id: string; reference: string }>(`/apply/calls/${c.id}/duplicate`); toast(`Copied as ${r.reference}`); navigate(base(r.id)); } catch (e) { showErr(e); }
  }

  return <div className="ch">
    <div className="ch-top">
      <div className="ch-id">
        <Link to="/studio/apply/calls" className="ed-back"><Icon n="chev" width={14} height={14} style={{ transform: 'rotate(180deg)' }} />Calls</Link>
        <h1>{c.title || 'Untitled call'}</h1>
        <div className="ch-meta">
          <CallBadge s={status} /><span className="mono">{c.reference}</span>{when && <span>{when}</span>}
          {preparing && c.problems.length > 0 && <button type="button" className="ch-todo" aria-expanded={todo} onClick={() => setTodo((v) => !v)}><Icon n="alert" width={13} height={13} />{c.problems.length} thing{c.problems.length === 1 ? '' : 's'} to finish before review</button>}
          {preparing && c.problems.length === 0 && <span className="ch-ready"><Icon n="check" width={13} height={13} />Ready for review</span>}
          {saveState}
        </div>
      </div>
      <div className="ch-acts">
        {extra}
        <div className="ch-more" ref={moreRef}>
          <button type="button" className="btn" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore((v) => !v)}>More<Icon n="chev" width={13} height={13} style={{ transform: 'rotate(90deg)' }} /></button>
          {more && <div className="ch-menu" role="menu">
            {live && <a role="menuitem" href={`${me.siteUrl}${c.page!.file}`} target="_blank" rel="noopener" onClick={() => setMore(false)}><Icon n="ext" width={14} height={14} />View public page</a>}
            {tab !== 'details' && <button type="button" role="menuitem" onClick={() => { setMore(false); navigate(`${base(c.id)}/details`); }}><Icon n="edit" width={14} height={14} />Edit details</button>}
            {can('apply.call.manage') && <button type="button" role="menuitem" onClick={duplicate}><Icon n="layers" width={14} height={14} />Duplicate</button>}
            <button type="button" role="menuitem" onClick={() => { setMore(false); setHist(true); }}><Icon n="clock" width={14} height={14} />History</button>
            {others.length > 0 && <hr />}
            {others.map((a) => <button key={a.action} type="button" role="menuitem" className={['close', 'archive'].includes(a.action) ? 'danger' : ''} onClick={() => start(a)}>{a.label}</button>)}
          </div>}
        </div>
        {primary && <BusyButton className="btn btn-primary" busy={busy === primary.action} busyLabel={DOING[primary.action] ?? 'Working'} disabled={(!!busy && busy !== primary.action) || blocked} title={blocked ? 'Finish the details first' : undefined} onClick={() => start(primary)}>{primary.label}</BusyButton>}
      </div>
    </div>
    {todo && preparing && c.problems.length > 0 && <div className="ch-list"><ul>{c.problems.map((p) => <li key={p}>{p}</li>)}</ul>
      {tab !== 'details' && <Link to={`${base(c.id)}/details`} className="btn btn-sm">Go to details</Link>}</div>}
    {status === 'changes_requested' && <div className="notice n-warn ch-note"><div><b>Changes asked:</b> {c.history.events.find((e) => e.toStatus === 'changes_requested')?.reason || 'A reviewer asked for changes.'}</div></div>}
    {errs.length > 0 && <div className="notice n-warn ch-note" role="alert"><div><ul style={{ margin: 0 }}>{errs.map((x) => <li key={x}>{x}</li>)}</ul></div><button className="btn btn-ghost icon-btn btn-sm" onClick={() => setErrs([])} aria-label="Dismiss"><Icon n="x" /></button></div>}
    <ol className="ch-phases" aria-label="Where the call is">{PHASES.map(([k, l], i) => <li key={k} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>
      <span className="ch-dot">{i < at ? <Icon n="check" width={11} height={11} /> : null}</span>{l}{i === at && status === 'paused' ? ' (paused)' : ''}</li>)}</ol>
    <CallTabs id={c.id} tab={tab} />

    {dialog && <Modal size="sm" title={`${dialog.label}?`} onClose={() => !busy && setDialog(null)} footer={<><button className="btn" disabled={!!busy} onClick={() => setDialog(null)}>Cancel</button>
      <BusyButton className={`btn ${['close', 'archive'].includes(dialog.action) ? 'btn-danger' : 'btn-primary'}`} busy={busy === dialog.action} busyLabel={DOING[dialog.action] ?? 'Working'} disabled={(dialog.reason === 'required' && reason.trim().length < 3) || (dialog.deadline && !newClose)} onClick={() => run(dialog)}>{dialog.label}</BusyButton></>}>
      <div className="modal-b stack">
        {NOTE[dialog.action] && <p style={{ margin: 0 }}>{NOTE[dialog.action]}</p>}
        {dialog.deadline && <label className="field"><span>New deadline ({c.timeZone})</span><input className="input" type="datetime-local" value={newClose} onChange={(e) => setNewClose(e.target.value)} /></label>}
        {dialog.reason && <label className="field"><span>{dialog.action === 'request_changes' ? 'What needs to change' : dialog.reason === 'required' ? 'Reason (kept in the history)' : 'Note (optional)'}</span>
          <textarea className="textarea" rows={3} maxLength={2000} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
      </div></Modal>}
    {hist && <Modal title="History" onClose={() => setHist(false)}><div className="modal-b">
      <dl className="kv ch-kv"><dt>Reference</dt><dd className="mono">{c.reference}</dd>
        {c.openedAt && <><dt>Opened</dt><dd>{inZone(c.openedAt, c.timeZone, false)}</dd></>}
        {c.closedAt && <><dt>Closed</dt><dd>{inZone(c.closedAt, c.timeZone, false)}</dd></>}
        <dt>Server time</dt><dd>{inZone(c.serverTime, c.timeZone, false)}</dd></dl>
      {c.history.events.length ? <ol className="timeline">{c.history.events.slice(0, 50).map((e) => <li key={e.id}><b>{EVENT_LABEL(e)}</b>
        {['extend', 'reopen', 'deadline', 'opening'].includes(e.kind) ? <small>{e.kind === 'opening' ? 'New opening' : 'New deadline'} {inZone(String(e.meta?.to), c.timeZone, false)}{e.meta?.from ? `, was ${inZone(String(e.meta.from), c.timeZone, false)}` : ''}</small> : null}
        {e.reason && <q>{e.reason}</q>}<small>{e.actorName ?? 'Scheduler (server time)'} · {fmtDate(e.createdAt)}</small></li>)}</ol> : <p className="muted">Nothing yet.</p>}
    </div></Modal>}
  </div>;
}
