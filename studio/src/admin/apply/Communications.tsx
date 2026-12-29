// AFCD Apply → Messages (every call's outbox, Studio's default templates) and the parts each call's Communication tab
// shares with it: the table of emails (delivery status, retries) and the email texts with {{variables}}.
import { EmailEditor } from './EmailEditor.tsx';
import { useCallback, useEffect, useState } from 'react';
import { api, del, post, put, ApiError } from '../api.ts';
import { Link, Modal, fmtDate, navigate, useCan, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import './evaluation.css';
import { Attention, Stats } from './kit.tsx';

const errText = (e: unknown) => (e instanceof ApiError && e.details?.length ? `${e.message} ${e.details.map((d) => d.message).join(' ')}` : (e as Error).message);
type Msg = { id: string; kind: string; toEmail: string; subject: string; status: string; attempts: number; lastError: string | null; sentAt: string | null; createdAt: string; nextAttemptAt: string; reference: string; submissionId: string };
const KIND: Record<string, string> = { receipt: 'Receipt', stage: 'Stage update', decision: 'Decision', custom: 'Message' };
// "sent" = the email server accepted it (we get no delivery receipts, so nothing claims "delivered")
const STATUS: Record<string, string> = { queued: 'Queued', sending: 'Sending', sent: 'Accepted by the email server', failed: 'Failed', cancelled: 'Cancelled' };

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

const AUTO: [string, string, string][] = [['stage_eligibility_review', 'Eligibility check started', 'Moved to Eligibility screening'], ['stage_under_evaluation', 'Application in review', 'Moved to In review'],
  ['stage_shortlisted', 'Shortlisted', 'Moved to Shortlisted'], ['stage_interview', 'Invitation to interview', 'Moved to Interview'], ['stage_withdrawn', 'Withdrawal confirmed', 'Withdrawn by the team']];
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
    <small className="muted">Results are emailed only after a second person approves them, from the call’s Communication tab.</small>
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
const GROUPS: [string, string, string][] = [['unfinished', 'Before applying', 'Sent only when someone presses Remind in Applicants → Unfinished. The button with the person’s own link is always added.'],
  ['received', '1 · Application received', 'Sent automatically after each application when it is switched on (Automatic).'],
  ['review', '2 · During the review', 'One email per step. Send them from Control, or let them leave by themselves in Automatic.'],
  ['decision', '3 · Decision', 'Sent from Control once a decision is approved.'],
  ['participants', '4 · Participants', 'Ready-made texts to write to the selected people, sent from Control or the call’s Participants tab.'],
  ['event', '5 · Event check-in', 'Sent from the call’s Check-in tab: automatically 48 hours before the event, and as a reminder when someone presses Remind. The button with the person’s own check-in link and their QR code are always added.']];
const LINK_VAR: Record<string, string> = { unfinished: 'continue_link', checkin_invite: 'checkin_link', checkin_reminder: 'checkin_link', team_emails: 'team_link' };
type Tpl = { key: string; label: string; group?: string; stage?: string | null; variants: Record<'en' | 'fr' | 'ar', { subject: string; body: string; heading?: string; button?: string }>; variables?: Record<string, string>; source: string; rev: number; defaultRev: number };
const UNF_FIELDS: ['subject' | 'heading' | 'body' | 'button', string, number][] = [['subject', 'Subject', 200], ['heading', 'Title', 120], ['body', 'Message', 10000], ['button', 'Button', 60]];
export function Templates({ callId, defaultOnly }: { callId: string; defaultOnly?: boolean }) {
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
