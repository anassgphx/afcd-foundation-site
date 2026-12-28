// AFCD Apply → Messages (every call's outbox, Studio's default templates) and each call's Emails tab: the outbox (delivery status, retries), sending (decision emails for approved decisions,
// messages to chosen applicants), email templates with {{variables}}, and the per-call receipt switch. Every send goes
// through the queue, one email per applicant, after a confirmed count.
import { EmailEditor } from './EmailEditor.tsx';
import { useCallback, useEffect, useState } from 'react';
import { api, del, post, put, ApiError } from '../api.ts';
import { radioKeys, radioTab } from '../focus.ts';
import { Link, Modal, fmtDate, navigate, useCan, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { APP_STATUS } from './Submissions.tsx';
import './evaluation.css';
import { OUTCOMES } from '../../server/modules/apply/stages.ts';
import { Attention, Stats } from './kit.tsx';

const errText = (e: unknown) => (e instanceof ApiError && e.details?.length ? `${e.message} ${e.details.map((d) => d.message).join(' ')}` : (e as Error).message);
type Msg = { id: string; kind: string; toEmail: string; subject: string; status: string; attempts: number; lastError: string | null; sentAt: string | null; createdAt: string; nextAttemptAt: string; reference: string; submissionId: string };
const KIND: Record<string, string> = { receipt: 'Receipt', stage: 'Stage update', decision: 'Decision', custom: 'Message' };
// stage emails, in the order an application moves (the status each is written for)
const STAGES: [string, string, string][] = [['stage_eligibility_review', 'eligibility_review', 'Eligibility check started'], ['stage_under_evaluation', 'under_evaluation', 'Application in review'],
  ['stage_shortlisted', 'shortlisted', 'Shortlisted'], ['stage_interview', 'interview', 'Invitation to interview'], ['stage_withdrawn', 'withdrawn', 'Withdrawal confirmed']];
// "sent" = the email server accepted it (we get no delivery receipts, so nothing claims "delivered")
const STATUS: Record<string, string> = { queued: 'Queued', sending: 'Sending', sent: 'Accepted by the email server', failed: 'Failed', cancelled: 'Cancelled' };

/** The Emails tab's one line on sending: how many of this call's emails wait, and why. Nothing when all is well. */
function CallOutboxState({ callId }: { callId: string }) {
  const can = useCan();
  const [o, setO] = useState<{ queued: number; failed: number; ready: boolean } | null>(null);
  useEffect(() => { api(`/apply/calls/${callId}/outbox`).then(setO).catch(() => {}); }, [callId]);
  if (!o) return null;
  const n = (k: number, w: string) => `${k} email${k === 1 ? '' : 's'} for this call ${k === 1 ? 'is' : 'are'} ${w}.`;
  const setup = can('settings.admin') ? <Link to="/studio/settings/email" className="btn">Set up email</Link> : undefined;
  if (!o.ready) return <Attention tone="warn" icon="alert" title={o.queued ? n(o.queued, 'waiting') : 'Email sending isn’t set up yet'} action={setup}>
    {o.queued ? 'They go out by themselves once an administrator connects email in Settings → Email.' : 'Emails to applicants will wait in the outbox until an administrator connects email in Settings → Email.'}</Attention>;
  if (o.failed) return <Attention tone="bad" icon="alert" title={n(o.failed, 'not delivered')}>Open the outbox below to see why and send them again.</Attention>;
  return null;
}

/** The line above Messages: emails waiting because sending is not set up, or emails that failed. Nothing when all is well. */
function SendingState() {
  const can = useCan();
  const [o, setO] = useState<{ queued: number; failed: number; ready: boolean } | null>(null);
  useEffect(() => { api('/apply/overview').then((x) => setO(x.outbox ?? null)).catch(() => {}); }, []);
  if (!o) return null;
  const setup = can('settings.admin') ? <Link to="/studio/settings/email" className="btn">Set up email →</Link> : undefined;
  if (!o.ready) return <Attention tone="warn" icon="mail" title={o.queued ? `${o.queued} email${o.queued === 1 ? ' is' : 's are'} waiting. Email sending isn’t set up yet.` : 'Email sending isn’t set up yet.'} action={setup}>
    An administrator can connect it in Settings → Email; the waiting emails then go out by themselves.</Attention>;
  if (o.failed) return <Attention tone="bad" icon="alert" title={`${o.failed} email${o.failed === 1 ? '' : 's'} could not be sent.`}>Fix the address on the application, then retry it below.</Attention>;
  return null;
}

type AutoCall = { id: string; reference: string; title: string; status: string };
const autoAll = (): [string, string, string][] => [['receipt', 'Application received', 'Right after applying, with their reference'], ...AUTO];
/** Automatic emails of one call, each with its own switch (a call setting: the receipt and the stage emails). */
function AutoEmails({ calls, onEditTexts }: { calls: AutoCall[]; onEditTexts: () => void }) {
  const toast = useToast();
  const [id, setId] = useState(() => (calls.find((c) => c.status === 'open') ?? calls[0])?.id ?? '');
  const [s, setS] = useState<{ receipt: boolean; stages: string[] } | null>(null); const [busy, setBusy] = useState('');
  // the calls arrive after the first draw: pick the first open one then, and again if the chosen call leaves the list
  useEffect(() => { if (!calls.some((c) => c.id === id)) setId((calls.find((c) => c.status === 'open') ?? calls[0])?.id ?? ''); }, [calls, id]);
  useEffect(() => { if (!id) return; setS(null); api(`/apply/calls/${id}`).then((c) => setS({ receipt: !!c.receiptEnabled, stages: c.autoStageEmails ?? [] })).catch(() => {}); }, [id]);
  if (!calls.length) return null;
  const isOn = (k: string) => (k === 'receipt' ? !!s?.receipt : !!s?.stages.includes(k));
  async function flip(k: string) {
    if (!s) return; setBusy(k);
    try {
      if (k === 'receipt') { const x = await put<{ enabled: boolean }>(`/apply/calls/${id}/receipts`, { enabled: !s.receipt }); setS({ ...s, receipt: x.enabled }); }
      else { const next = isOn(k) ? s.stages.filter((y) => y !== k) : [...s.stages, k]; const x = await put<{ stages: string[] }>(`/apply/calls/${id}/auto-emails`, { stages: next }); setS({ ...s, stages: x.stages }); }
      toast(`${autoAll().find((a) => a[0] === k)![1]} email ${isOn(k) ? 'off' : 'on'}.`);
    } catch (x) { toast(errText(x), true); } finally { setBusy(''); }
  }
  return <section className="card ms2-auto" aria-busy={!s}>
    <header className="ms2-h"><div><h2>Automatic emails</h2><p>Sent by themselves when an application reaches the step. Each person gets each one once.</p></div>
      {calls.length > 1 ? <select className="select ev-pick" value={id} onChange={(e) => setId(e.target.value)} aria-label="Call whose automatic emails these are">{calls.map((c) => <option key={c.id} value={c.id}>{c.reference} · {c.title}</option>)}</select>
        : <small className="muted">{calls[0].reference} · {calls[0].title}</small>}</header>
    <ul>{autoAll().map(([k, l, when]) => <li key={k}><span className="ms2-t"><b id={`ms2-${k}`}>{l}</b><small>{when}</small></span>
      <button type="button" className="btn btn-sm btn-ghost" onClick={onEditTexts}>Edit text</button>
      <button type="button" role="switch" aria-checked={isOn(k)} aria-labelledby={`ms2-${k}`} className="cm-switch" disabled={!s || !!busy} onClick={() => void flip(k)}><span /></button></li>)}</ul>
    <small className="muted">Results are emailed only after a second person approves them, from the call’s Emails tab.</small>
  </section>;
}

/** Messages: every email to applicants, across calls, and the default texts each call starts from. Writing to applicants happens in a call. */
export function MessagesPage() {
  const [call, setCall] = useState(''); const [tab, setTab] = useState('outbox');
  const [calls, setCalls] = useState<AutoCall[]>([]); const [all, setAll] = useState<AutoCall[]>([]);
  useEffect(() => { api<AutoCall[]>('/apply/calls').then((r) => { setAll(r.filter((c) => c.status !== 'archived')); setCalls(r.filter((c) => ['open', 'paused', 'closed', 'under_evaluation', 'completed'].includes(c.status))); }).catch(() => {}); }, []);
  const autoCalls = all.filter((c) => ['scheduled', 'open', 'paused', 'closed', 'under_evaluation'].includes(c.status));
  return <div className="ms2">
    <div className="page-h"><div><small className="apo2-eyebrow">Applications</small><h1>Messages</h1><p>Every email to applicants, one per person, in their language. Failed sends are retried and recorded.</p></div>
      <div className="ap-row"><button type="button" className={`btn${tab === 'templates' ? ' btn-primary' : ''}`} aria-pressed={tab === 'templates'} onClick={() => setTab(tab === 'templates' ? 'outbox' : 'templates')}>Email texts</button>
        {calls.length > 0 && <select className="select ev-pick" value="" onChange={(e) => e.target.value && navigate(`/studio/apply/calls/${e.target.value}/emails?tab=send`)} aria-label="Write to the applicants of a call"><option value="">Write to applicants of a call…</option>{calls.map((c) => <option key={c.id} value={c.id}>{c.reference} · {c.title}</option>)}</select>}</div></div>
    <SendingState />
    {tab === 'templates' ? <section className="card"><div className="ev-bar"><h2 className="ms2-th">Default email texts</h2><button type="button" className="btn btn-sm" onClick={() => setTab('outbox')}>Back to emails</button></div><Templates callId="" defaultOnly /></section> : <>
      <AutoEmails calls={autoCalls} onEditTexts={() => setTab('templates')} />
      <section className="card"><div className="ev-bar"><h2 className="ms2-th">Recent emails</h2>
        <select className="select ev-pick" value={call} onChange={(e) => setCall(e.target.value)} aria-label="Call"><option value="">All calls</option>{calls.map((c) => <option key={c.id} value={c.id}>{c.reference} · {c.title}</option>)}</select></div>
        <MessagesTable key={call} callId={call || undefined} /></section></>}
  </div>;
}

/** A call's Emails tab: its outbox, sending results and messages, and its own email texts. */
export function CallEmails({ callId }: { callId: string }) {
  const [tab, setTab] = useState(() => { const t = new URLSearchParams(location.search).get('tab'); return t === 'send' || t === 'templates' ? t : 'outbox'; });
  return <>
    <CallOutboxState callId={callId} />
    <ReceiptSetting callId={callId} onEditText={() => setTab('templates')} />
    <AutoStageSetting callId={callId} onEditText={() => setTab('templates')} />
    <section className="card">
      <div className="ev-bar"><div className="in-tabs ev-tabs" role="tablist">{[['outbox', 'Outbox'], ['send', 'Send'], ['templates', 'Email texts']].map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div></div>
      {tab === 'outbox' ? <Outbox callId={callId} /> : tab === 'send' ? <Send callId={callId} /> : <Templates callId={callId} />}
    </section>
  </>;
}

/** The "Application received" email: on by default, switchable per call. Sent when an application is submitted, never
 *  afterwards for applications already in. */
function ReceiptSetting({ callId, onEditText }: { callId: string; onEditText: () => void }) {
  const toast = useToast();
  const [on, setOn] = useState<boolean | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { api(`/apply/calls/${callId}`).then((c) => setOn(c.receiptEnabled ?? false)).catch(() => {}); }, [callId]);
  async function flip() {
    if (on === null) return; setBusy(true);
    try { const r = await put<{ enabled: boolean }>(`/apply/calls/${callId}/receipts`, { enabled: !on }); setOn(r.enabled); toast(r.enabled ? 'Confirmation email on: each new applicant gets it right after applying.' : 'Confirmation email off for this call.'); }
    catch (x) { toast(errText(x), true); } finally { setBusy(false); }
  }
  return <section className={`card cm-receipt${on ? ' on' : on === false ? ' off' : ''}`} aria-busy={on === null}>
    <div className="cm-receipt-t">
      <h3 id="cm-receipt-h">Confirmation email to applicants: <b>{on === null ? '…' : on ? 'On' : 'Off'}</b></h3>
      <p>{on === false ? 'Applicants to this call get no email when they apply. Switch it on so each one is told their application arrived.'
        : 'Right after applying, each applicant gets an “Application received” email in their language, with their reference. It is never sent again for applications already in.'}</p>
    </div>
    <button type="button" className="btn btn-sm btn-ghost" onClick={onEditText}>Edit the text</button>
    <button type="button" role="switch" aria-checked={!!on} aria-labelledby="cm-receipt-h" className="cm-switch" disabled={on === null || busy} onClick={flip}><span /></button>
  </section>;
}

const AUTO: [string, string, string][] = [['stage_eligibility_review', 'Eligibility check started', 'Moved to Eligibility screening'], ['stage_under_evaluation', 'Application in review', 'Moved to In review'],
  ['stage_shortlisted', 'Shortlisted', 'Moved to Shortlisted'], ['stage_interview', 'Invitation to interview', 'Moved to Interview'], ['stage_withdrawn', 'Withdrawal confirmed', 'Withdrawn by the team']];
/** Stage emails sent automatically when an application moves to that stage, chosen per call. Off by default. */
function AutoStageSetting({ callId, onEditText }: { callId: string; onEditText: () => void }) {
  const toast = useToast();
  const [saved, setSaved] = useState<string[] | null>(null); const [on, setOn] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  useEffect(() => { api(`/apply/calls/${callId}`).then((c) => { const x = c.autoStageEmails ?? []; setSaved(x); setOn(x); }).catch(() => {}); }, [callId]);
  const changed = saved !== null && (on.length !== saved.length || on.some((k) => !saved.includes(k)));
  async function save() {
    setBusy(true);
    try { const r = await put<{ stages: string[] }>(`/apply/calls/${callId}/auto-emails`, { stages: on }); setSaved(r.stages); setOn(r.stages); toast(r.stages.length ? 'Saved. These emails now go out by themselves when an application moves to the stage.' : 'Saved. No stage email goes out by itself.'); }
    catch (x) { toast(errText(x), true); } finally { setBusy(false); }
  }
  return <section className={`card cm-receipt cm-auto${saved?.length ? ' on' : ''}`} aria-busy={saved === null}>
    <div className="cm-receipt-t">
      <h3>Stage emails sent automatically{saved ? `: ${saved.length ? `${saved.length} on` : 'off'}` : ''}</h3>
      <p>When the team moves an application to one of these stages, its email goes out by itself, in the applicant’s language. Each applicant gets each stage email once, even if it was also sent by hand.</p>
      <div className="cm-auto-list">{AUTO.map(([k, l, when]) => <label key={k} className="ap-check"><input type="checkbox" checked={on.includes(k)} disabled={saved === null || busy}
        onChange={(e) => setOn((x) => (e.target.checked ? [...x, k] : x.filter((y) => y !== k)))} /><span><b>{l}</b> <small className="muted">{when}</small></span></label>)}</div>
    </div>
    <div className="cm-auto-btns"><button type="button" className="btn btn-sm btn-ghost" onClick={onEditText}>Edit the texts</button>
      <button type="button" className="btn btn-sm btn-primary" disabled={!changed || busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></div>
  </section>;
}

export function MessagesTable({ callId, submissionId }: { callId?: string; submissionId?: string }) {
  const toast = useToast();
  const [all, setAll] = useState<Msg[] | null>(null); const [rows, setRows] = useState<Msg[] | null>(null); const [status, setStatus] = useState(''); const [open, setOpen] = useState<null | { to: string; subject: string; body: string; lastError: string | null }>(null);
  // the cards count the newest emails of every status; a picked status is filtered on the server, so older ones show too
  const q = (st: string) => api<Msg[]>(`/apply/messages?${new URLSearchParams(Object.entries({ call: callId ?? '', submission: submissionId ?? '', status: st }).filter(([, v]) => v)).toString()}`);
  const load = useCallback(() => Promise.all([q(''), status ? q(status) : null]).then(([a, f]) => { setAll(a); setRows(f ?? a); })
    .catch((e) => { setAll([]); setRows([]); toast(e.message, true); }), [callId, submissionId, status]);
  useEffect(() => { void load(); }, [load]);
  const act = async (id: string, a: 'retry' | 'cancel') => { try { await post(`/apply/messages/${id}/${a}`); toast(a === 'retry' ? 'Queued again.' : 'Cancelled.'); await load(); } catch (e) { toast(errText(e), true); } };
  if (!all || !rows) return <Loading />;
  const more = all.length >= 500 ? '+' : '';
  const count = (...s: string[]) => `${all.filter((m) => s.includes(m.status)).length}${more}`;
  const pick = (s: string) => setStatus(status === s ? '' : s);
  return <>
    {!submissionId && <div className="ev-pad cm-stats"><Stats label="Emails by status" items={[
      { label: 'Waiting to send', n: count('queued', 'sending'), sub: 'In the queue, retried automatically', tone: 'warn', icon: 'clock', on: status === 'queued', onClick: () => pick('queued') },
      { label: 'Sent', n: count('sent'), sub: 'Accepted by the email server', tone: 'ok', icon: 'send', on: status === 'sent', onClick: () => pick('sent') },
      { label: 'Failed', n: count('failed'), sub: 'Can be retried', tone: 'bad', icon: 'alert', on: status === 'failed', onClick: () => pick('failed') },
      { label: 'Cancelled', n: count('cancelled'), sub: 'Will not be sent', tone: 'neutral', icon: 'x', on: status === 'cancelled', onClick: () => pick('cancelled') },
    ]} />
      <div className="ap-row cm-stats-bar"><span className="muted">{status ? `Showing ${rows.length} · ${STATUS[status] ?? status}` : `${all.length}${more} email${all.length === 1 ? '' : 's'}`}</span>
        {status && <button className="btn btn-sm btn-ghost" onClick={() => setStatus('')}>Show all</button>}<button className="btn btn-sm" onClick={() => void load()}>Refresh</button></div></div>}
    {!rows.length ? <p className="sb-empty">No emails{status ? ' with this status' : ''} yet.</p> : <div className="sb-scroll"><table className="table sb-table"><thead><tr><th>Email</th>{!submissionId && <th>Application</th>}<th>Status</th><th className="r">When</th><th /></tr></thead><tbody>
      {rows.map((m) => <tr key={m.id}><td><button className="linkish" onClick={async () => setOpen(await api(`/apply/messages/${m.id}`))}>{m.subject}</button><small>{KIND[m.kind]} · {m.toEmail}</small></td>
        {!submissionId && <td><Link to={`/studio/apply/applicants/${m.submissionId}`} className="mono sb-ref">{m.reference}</Link></td>}
        <td><span className={`badge cm-${m.status}`}>{STATUS[m.status] ?? m.status}</span>{m.lastError && <small className="cm-err" title={m.lastError}>{m.lastError}</small>}{m.status === 'queued' && m.attempts > 0 && <small>Retry {fmtDate(m.nextAttemptAt)}</small>}</td>
        <td className="r"><small>{m.sentAt ? `Sent ${fmtDate(m.sentAt)}` : `Queued ${fmtDate(m.createdAt)}`}</small><small>{m.attempts} attempt{m.attempts === 1 ? '' : 's'}</small></td>
        <td className="r">{m.status === 'failed' && <Link className="btn btn-sm btn-ghost" to={`/studio/apply/applicants/${m.submissionId}`}>Fix address</Link>}{m.status === 'failed' && <button className="btn btn-sm" onClick={() => act(m.id, 'retry')}>Retry</button>}{['queued', 'failed'].includes(m.status) && <button className="btn btn-sm btn-ghost" onClick={() => act(m.id, 'cancel')}>Cancel</button>}</td></tr>)}</tbody></table></div>}
    {open && <Modal title={open.subject} onClose={() => setOpen(null)}><div className="modal-b stack"><small className="muted">To {open.to}</small><pre className="cm-body">{open.body}</pre>{open.lastError && <div className="notice n-warn"><div>{open.lastError}</div></div>}</div></Modal>}
  </>;
}
const Outbox = ({ callId }: { callId: string }) => <MessagesTable callId={callId} />;

function ConfirmSend({ n, title, sample, onClose, onRun }: { n: number; title: string; sample: { to: string; subject: string; body: string } | null; onClose: () => void; onRun: () => Promise<void> }) {
  const [count, setCount] = useState(''); const [busy, setBusy] = useState(false);
  return <Modal title={title} onClose={() => !busy && onClose()} footer={<><button className="btn" disabled={busy} onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || Number(count) !== n} onClick={async () => { setBusy(true); try { await onRun(); } finally { setBusy(false); } }}>{busy ? 'Queuing…' : `Queue ${n} email${n === 1 ? '' : 's'}`}</button></>}>
    <div className="modal-b stack">{sample && <><small className="muted">Example, for the first applicant ({sample.to}):</small><b>{sample.subject}</b><pre className="cm-body">{sample.body}</pre></>}
      <p style={{ margin: 0 }}>Each applicant gets their own email; nobody sees other recipients. Emails already sent for the same purpose are not sent again.</p>
      <label className="field"><span>Type {n} to confirm</span><input className="input" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} /></label></div></Modal>;
}

function Send({ callId }: { callId: string }) {
  const toast = useToast();
  const [decisions, setDecisions] = useState<{ id: string; outcome: string; reference: string; applicantName: string; notifiedAt: string | null; submissionId: string }[] | null>(null);
  const [selD, setSelD] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState('shortlisted'); const [subject, setSubject] = useState(''); const [body, setBody] = useState('');
  const [stageKey, setStageKey] = useState(STAGES[1][0]);
  const [stageN, setStageN] = useState<number | null>(null);
  const [dlg, setDlg] = useState<null | { kind: 'decisions' | 'custom' | 'stage'; n: number; ids: string[]; sample: { to: string; subject: string; body: string } | null }>(null);
  const load = useCallback(async () => {
    setDecisions((await api(`/apply/decisions?call=${callId}&status=approved`)).filter((d: { notifiedAt: string | null }) => !d.notifiedAt));
  }, [callId]);
  useEffect(() => { load().catch((e) => toast(e.message, true)); }, [load]);
  async function recipients(st = status) {
    const ids: string[] = []; let cursor = '';
    do { const r = await api<{ items: { id: string }[]; next: string | null }>(`/apply/submissions?call=${callId}&status=${st}&limit=100${cursor ? `&cursor=${cursor}` : ''}`); ids.push(...r.items.map((x) => x.id)); cursor = r.next ?? ''; } while (cursor && ids.length < 2000);
    return ids;
  }
  const stage = STAGES.find((x) => x[0] === stageKey)!;
  useEffect(() => { setStageN(null); recipients(stage[1]).then((ids) => setStageN(ids.length)).catch(() => setStageN(0)); }, [stageKey, callId]);
  const OUT: Record<string, string> = Object.fromEntries(Object.entries(OUTCOMES).map(([k, d]) => [k, d.label]));
  return <div className="ev-pad stack">
    <div className="cm-box"><h3>Stage emails</h3><p className="muted">Tell applicants where their application is. Each one goes to the applications at that stage now, in the applicant’s language, and nobody gets the same stage email twice. Edit the texts in Email texts.</p>
      <div className="cm-stages" role="radiogroup" aria-label="Stage email" onKeyDown={radioKeys}>{STAGES.map(([k, , l]) => <button key={k} type="button" role="radio" aria-checked={stageKey === k} tabIndex={radioTab(stageKey === k)} className={`cm-stage${stageKey === k ? ' on' : ''}`} onClick={() => setStageKey(k)}>{l}</button>)}</div>
      <div className="ap-row"><span className="muted">{stageN === null ? 'Counting…' : `${stageN} application${stageN === 1 ? '' : 's'} at “${APP_STATUS[stage[1]]}”`}</span><span style={{ flex: 1 }} />
        <button className="btn btn-primary btn-sm" disabled={!stageN} onClick={async () => {
          try { const ids = await recipients(stage[1]); if (!ids.length) { toast('No application is at this stage.', true); return; } const sample = await post('/apply/messages/preview', { submissionId: ids[0], key: stageKey }); setDlg({ kind: 'stage', n: ids.length, ids, sample }); } catch (e) { toast(errText(e), true); } }}>Review and send…</button></div></div>
    <div className="cm-box"><h3>Decision emails</h3><p className="muted">Approved decisions not sent yet. The text comes from the decision templates in the applicant’s language.</p>
      {!decisions ? <Loading /> : !decisions.length ? <p className="muted">No approved decision is waiting to be sent.</p> : <>
        <table className="ap-t"><tbody>{decisions.map((d) => <tr key={d.id}><td><label className="ap-check"><input type="checkbox" checked={selD.has(d.id)} onChange={(e) => setSelD((x) => { const n = new Set(x); if (e.target.checked) n.add(d.id); else n.delete(d.id); return n; })} /><span className="mono">{d.reference}</span> {d.applicantName}</label></td><td className="r"><b>{OUT[d.outcome]}</b></td></tr>)}</tbody></table>
        <div className="ap-row"><button className="btn btn-sm" onClick={() => setSelD(new Set(decisions.map((d) => d.id)))}>Select all</button><span style={{ flex: 1 }} />
          <button className="btn btn-primary btn-sm" disabled={!selD.size} onClick={async () => { const first = decisions.find((d) => selD.has(d.id))!; const sample = await post('/apply/messages/preview', { submissionId: first.submissionId, key: `decision_${first.outcome}` }); setDlg({ kind: 'decisions', n: selD.size, ids: [...selD], sample }); }}>Send {selD.size || ''} decision email{selD.size === 1 ? '' : 's'}…</button></div></>}</div>
    <div className="cm-box"><h3>Message to applicants</h3><p className="muted">Write to every application at one stage of this call. Variables: {'{{applicant_name}} {{call_title}} {{reference}} {{contact_email}} {{submitted_date}}'}.</p>
      <label className="field"><span>Applications at this stage</span><select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>{Object.entries(APP_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label className="field"><span>Subject</span><input className="input" maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
      <label className="field"><span>Message</span><textarea className="textarea" rows={6} maxLength={10000} value={body} onChange={(e) => setBody(e.target.value)} /></label>
      <div className="ap-row"><span style={{ flex: 1 }} /><button className="btn btn-primary btn-sm" disabled={subject.trim().length < 3 || body.trim().length < 10} onClick={async () => {
        try { const ids = await recipients(); if (!ids.length) { toast('No application is at this stage.', true); return; } const sample = await post('/apply/messages/preview', { submissionId: ids[0], subject, body }); setDlg({ kind: 'custom', n: ids.length, ids, sample }); } catch (e) { toast(errText(e), true); } }}>Review and send…</button></div></div>
    {dlg && <ConfirmSend n={dlg.n} title={dlg.kind === 'decisions' ? 'Send decision emails' : dlg.kind === 'stage' ? `Send “${stage[2]}”` : 'Send this message'} sample={dlg.sample} onClose={() => setDlg(null)} onRun={async () => {
      try {
        const r = dlg.kind === 'decisions' ? await post<{ queued: number; skippedNoEmail?: number; skippedAlreadySent?: number }>('/apply/messages/decisions', { callId, decisionIds: dlg.ids, confirm: dlg.n })
          : dlg.kind === 'stage' ? await post<{ queued: number; skippedNoEmail: number; skippedAlreadySent: number }>('/apply/messages/stage', { callId, key: stageKey, submissionIds: dlg.ids, confirm: dlg.n })
          : await post<{ queued: number; skippedNoEmail: number }>('/apply/messages/custom', { callId, submissionIds: dlg.ids, subject, body, confirm: dlg.n });
        const already = 'skippedAlreadySent' in r && r.skippedAlreadySent ? ` ${r.skippedAlreadySent} already had this email.` : '';
        toast(`${r.queued} email(s) queued.${already}${r.skippedNoEmail ? ` ${r.skippedNoEmail} application(s) have no valid email address.` : ''} Follow them in the Outbox.`);
        setDlg(null); setSelD(new Set()); if (dlg.kind === 'custom') { setSubject(''); setBody(''); } await load();
      } catch (e) { toast(errText(e), true); }
    }} />}
  </div>;
}

const GROUPS: [string, string, string][] = [['unfinished', 'Before applying', 'Sent only when someone presses Remind in Applicants → Unfinished. The button with the person’s own link is always added.'],
  ['received', '1 · Application received', 'Sent automatically after each application when receipts are on (Send tab).'],
  ['review', '2 · During the review', 'Stage emails, sent from the Send tab to the applications at that stage.'],
  ['decision', '3 · Decision', 'Sent from the Send tab once a decision is approved.'],
  ['participants', '4 · Participants', 'Ready-made texts to write to the selected people, sent from the call’s Participants tab.'],
  ['event', '5 · Event check-in', 'Sent from the call’s Check-in tab: automatically 48 hours before the event, and as a reminder when someone presses Remind. The button with the person’s own check-in link and their QR code are always added.']];
const LINK_VAR: Record<string, string> = { unfinished: 'continue_link', checkin_invite: 'checkin_link', checkin_reminder: 'checkin_link', team_emails: 'team_link' };
type Tpl = { key: string; label: string; group?: string; stage?: string | null; variants: Record<'en' | 'fr' | 'ar', { subject: string; body: string; heading?: string; button?: string }>; variables?: Record<string, string>; source: string; rev: number; defaultRev: number };
const UNF_FIELDS: ['subject' | 'heading' | 'body' | 'button', string, number][] = [['subject', 'Subject', 200], ['heading', 'Title', 120], ['body', 'Message', 10000], ['button', 'Button', 60]];
function Templates({ callId, defaultOnly }: { callId: string; defaultOnly?: boolean }) {
  const toast = useToast();
  const [scope, setScope] = useState<'call' | 'default'>(defaultOnly ? 'default' : 'call');
  const [data, setData] = useState<{ variables: Record<string, string>; templates: Tpl[]; pictures: Record<string, string> } | null>(null); const [edit, setEdit] = useState<Tpl | null>(null); const [busy, setBusy] = useState(false);
  const q = scope === 'call' ? `?call=${callId}` : '?call=default';
  const load = useCallback(() => api(`/apply/email-templates${q}`).then(setData), [q]);
  useEffect(() => { load().catch((e) => toast(e.message, true)); }, [load]);
  if (!data) return <Loading />;
  const SRC: Record<string, string> = { call: 'This call’s own text', default: 'Studio default', 'built-in': 'Built-in text' };
  return <div className="ev-pad stack">
    {!defaultOnly && <div className="ap-row"><select className="select ev-pick" value={scope} onChange={(e) => setScope(e.target.value as 'call')} aria-label="Which templates"><option value="call">Templates for this call</option><option value="default">Studio defaults (every call)</option></select></div>}
    {GROUPS.map(([g, title, hint]) => { const ts = data.templates.filter((t) => (t.group ?? 'received') === g); return ts.length ? <div key={g} className="cm-group"><h3>{title}</h3><p className="muted">{hint}</p>
    <table className="ap-t"><tbody>{ts.map((t) => <tr key={t.key}><td><b>{t.label}</b><small>{t.variants.en.subject}</small></td><td className="r"><small>{SRC[t.source]}</small>
      <button className="btn btn-sm" onClick={() => setEdit(JSON.parse(JSON.stringify(t)))}>Edit</button>
      {scope === 'call' && t.source === 'call' && <button className="btn btn-sm btn-ghost" onClick={async () => { await del(`/apply/email-templates/${t.key}?call=${callId}`); toast('This call uses the default text again.'); await load(); }}>Use default</button>}</td></tr>)}</tbody></table></div> : null; })}
    {edit && <Modal wide={false} title={`${edit.label}${scope === 'call' ? ' (this call)' : ' (Studio default)'}`} onClose={() => !busy && setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await put(`/apply/email-templates/${edit.key}${q}`, { variants: edit.variants, rev: scope === 'call' ? (edit.source === 'call' ? edit.rev : 0) : edit.defaultRev }); toast('Template saved.'); setEdit(null); await load(); }
      catch (e) { toast(errText(e), true); } finally { setBusy(false); } }}>Save</button></>}>
      <div className="modal-b stack"><small className="muted">Variables: {Object.keys(edit.variables ?? data.variables).map((v) => `{{${v}}}`).join(' ')}. They are filled in as plain text.{LINK_VAR[edit.key] && ` Use {{${LINK_VAR[edit.key]}}} in the message only.`}</small>
        {(['en', 'fr', 'ar'] as const).map((l) => <div key={l} className="cm-box" dir={l === 'ar' ? 'rtl' : undefined}><b>{l === 'en' ? 'English' : l === 'fr' ? 'Français' : 'العربية'}</b>
          {LINK_VAR[edit.key] ? UNF_FIELDS.map(([k, label, max]) => <label key={k} className="field"><span>{label}</span>{k === 'body'
            ? <textarea className="textarea" rows={9} maxLength={max} value={edit.variants[l].body} onChange={(e) => setEdit({ ...edit, variants: { ...edit.variants, [l]: { ...edit.variants[l], body: e.target.value } } })} aria-label={`${label} (${l})`} />
            : <input className="input" maxLength={max} value={edit.variants[l][k] ?? ''} onChange={(e) => setEdit({ ...edit, variants: { ...edit.variants, [l]: { ...edit.variants[l], [k]: e.target.value } } })} aria-label={`${label} (${l})`} />}</label>) : <>
          <input className="input" maxLength={200} value={edit.variants[l]?.subject ?? ''} onChange={(e) => setEdit({ ...edit, variants: { ...edit.variants, [l]: { ...edit.variants[l], subject: e.target.value } } })} aria-label={`Subject (${l})`} />
          <EmailEditor name={`Message (${l})`} dir={l === 'ar' ? 'rtl' : 'ltr'} lang={l} value={edit.variants[l]?.body ?? ''} pictures={data.pictures} onChange={(v) => setEdit((e) => e && ({ ...e, variants: { ...e.variants, [l]: { ...e.variants[l], body: v } } }))} /></>}</div>)}</div></Modal>}
  </div>;
}
