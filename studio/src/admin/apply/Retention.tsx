// AFCD Apply → data retention on a call: how long applications are kept after the deadline, when they pass that date,
// and postponing it with a reason. Nothing is deleted: past the date, the call is flagged so the team can decide.
import { useEffect, useState } from 'react';
import { api, post, put, ApiError } from '../api.ts';
import { radioKeysFocusOnly, radioTab } from '../focus.ts';
import { Icon, Link, Modal, useCan, useToast } from '../ui.tsx';
import './retention.css';
import { BusyButton } from './CallHeader.tsx';

type State = 'none' | 'ok' | 'soon' | 'past';
export type Retention = { months: number; options: number[]; alumniMonths: number; dueAt: string | null; alumniDueAt: string | null; state: State; alumniState: State;
  applications: number; alumni: number; hold: null | { until: string; reason: string; by: string; at: string }; flaggedAt: string | null; alumniFlaggedAt: string | null };
const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Africa/Casablanca' }).format(new Date(iso)) : '');
const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
const LABEL: Record<State, string> = { none: 'Starts at the deadline', ok: 'Kept', soon: 'Date in less than 30 days', past: 'Past the retention date' };

/** The period, chosen in Details (saved at once, recorded). */
export function RetentionPicker({ callId, editable }: { callId: string; editable: boolean }) {
  const toast = useToast();
  const [r, setR] = useState<Retention | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { api<Retention>(`/apply/calls/${callId}/retention`).then(setR).catch(() => {}); }, [callId]);
  if (!r) return null;
  async function pick(months: number) {
    setBusy(true);
    try { setR(await put<Retention>(`/apply/calls/${callId}/retention`, { months })); toast(`Applications are now kept ${months} months after the deadline.`); }
    catch (e) { toast(errText(e), true); } finally { setBusy(false); }
  }
  return <div className="field ed-f s3 ret-pick"><span className="ed-lbl">How long applications are kept</span>
    <div className="ret-seg" role="radiogroup" aria-label="Retention period" onKeyDown={radioKeysFocusOnly}>{r.options.map((m) => <button key={m} type="button" role="radio" aria-checked={r.months === m} tabIndex={radioTab(r.options.includes(r.months) ? r.months === m : m === r.options[0])} className={r.months === m ? 'on' : ''} disabled={!editable || busy} onClick={() => pick(m)}>{m} months</button>)}</div>
    <small>After the deadline. Selected participants are kept {r.alumniMonths / 12} years, for alumni follow-up. Nothing is deleted automatically: Studio warns 30 days before and flags the call. Your privacy notice should say the same.</small></div>;
}

/** The card on a call's Overview: where retention stands, with Postpone. */
export function RetentionCard({ callId }: { callId: string }) {
  const can = useCan(); const toast = useToast();
  const [r, setR] = useState<Retention | null>(null); const [open, setOpen] = useState(false);
  const [until, setUntil] = useState(''); const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  useEffect(() => { api<Retention>(`/apply/calls/${callId}/retention`).then(setR).catch(() => {}); }, [callId]);
  if (!r) return null;
  const manage = can('apply.call.manage');
  async function save(cancel = false) {
    setBusy(true); setErr('');
    try { setR(await post<Retention>(`/apply/calls/${callId}/retention/postpone`, { until: cancel ? null : until, reason: cancel ? 'Postponement cancelled' : reason })); setOpen(false); setReason(''); toast(cancel ? 'Postponement cancelled.' : 'Retention date postponed and recorded.'); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }
  return <section className={`card cw-card cw-span ret ret-${r.state}`}>
    <header className="ap-h"><h2>Data retention</h2><span className="muted">Kept {r.months} months after the deadline · alumni {r.alumniMonths / 12} years</span></header>
    <div className="ret-body">
      {r.state === 'none' ? <p className="muted">The retention date is set when the call ends: {r.months} months after its deadline.</p> : <>
        <div className="ret-row"><span className={`ret-state ret-s-${r.state}`}>{r.state === 'past' ? <Icon n="alert" width={13} height={13} /> : r.state === 'soon' ? <Icon n="clock" width={13} height={13} /> : <Icon n="check" width={13} height={13} />}{LABEL[r.state]}</span>
          <span><b>{r.applications}</b> application{r.applications === 1 ? '' : 's'} · {r.state === 'past' ? 'since' : 'until'} <b>{day(r.dueAt)}</b></span></div>
        {r.alumni > 0 && <div className="ret-row"><span className={`ret-state ret-s-${r.alumniState}`}>{LABEL[r.alumniState]}</span><span><b>{r.alumni}</b> selected participant{r.alumni === 1 ? '' : 's'} · {r.alumniState === 'past' ? 'since' : 'until'} <b>{day(r.alumniDueAt)}</b></span></div>}
        {r.hold && <p className="ret-hold"><Icon n="history" width={13} height={13} />Postponed to {day(r.hold.until)} by {r.hold.by}: “{r.hold.reason}”</p>}
        {r.state === 'past' && <p className="ret-note">Nothing has been deleted. Decide with your privacy lead whether to delete these applications (each one, from the applicants list) or to postpone the date with a reason.</p>}
        {manage && <div className="ret-acts"><button type="button" className="btn btn-sm" onClick={() => { setUntil(''); setReason(''); setErr(''); setOpen(true); }}>Postpone…</button>
          {r.hold && <BusyButton className="btn btn-sm btn-ghost" busy={busy} busyLabel="Cancelling" onClick={() => save(true)}>Cancel postponement</BusyButton>}</div>}
      </>}
    </div>
    {open && <Modal size="sm" title="Postpone the retention date" onClose={() => !busy && setOpen(false)} footer={<><button className="btn" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
      <BusyButton className="btn btn-primary" busy={busy} busyLabel="Saving" disabled={!until || reason.trim().length < 3} onClick={() => save()}>Postpone</BusyButton></>}>
      <div className="modal-b stack">
        {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}
        <label className="field"><span>New date</span><input className="input" type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
        <label className="field"><span>Reason (kept in the activity log)</span><textarea className="textarea" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="A follow-up survey of this cohort runs until June 2028." /></label>
      </div></Modal>}
  </section>;
}

/** On Apply's overview: calls whose applications are near or past their retention date. */
export function RetentionDue({ rows }: { rows: { id: string; reference: string; title: string; state: State; dueAt: string | null; alumniState: State; alumniDueAt: string | null; applications: number; alumni: number; held: boolean }[] }) {
  if (!rows.length) return null;
  return <section className="card"><header className="ap-h"><h2>Data retention</h2><small className="muted">Nothing is deleted automatically</small></header>
    <table className="ap-t"><tbody>{rows.map((c) => <tr key={c.id}><td><Link to={`/studio/apply/calls/${c.id}`}>{c.title}</Link>
      <small className="mono">{c.reference}{c.held ? ' · postponed' : ''}</small></td>
      <td className="r">{(c.state === 'past' || c.state === 'soon') && <><b className={c.state === 'past' ? 'ret-bad' : 'ret-warn'}>{c.state === 'past' ? 'Past' : 'Soon'}: {c.applications} application{c.applications === 1 ? '' : 's'}</b><small>{day(c.dueAt)}</small></>}
        {(c.alumniState === 'past' || c.alumniState === 'soon') && <><b className={c.alumniState === 'past' ? 'ret-bad' : 'ret-warn'}>Alumni {c.alumniState === 'past' ? 'past' : 'soon'}: {c.alumni}</b><small>{day(c.alumniDueAt)}</small></>}</td></tr>)}</tbody></table></section>;
}
