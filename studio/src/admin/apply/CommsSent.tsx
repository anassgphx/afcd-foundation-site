// Communication centre → Sent: every email to a group (planned, leaving, done, stopped) and what left by itself, with
// who got it, who answered and which ones never arrived.
import { useCallback, useEffect, useState } from 'react';
import { api, post } from '../api.ts';
import { Icon, Link, Modal, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { Empty } from './kit.tsx';
import { EmailDialog, GroupName } from './CommsParts.tsx';
import { MessagesTable } from './Communications.tsx';
import { errText, go, n, when, type Aud, type Control, at as when_ } from './comms.ts';

type Row = { id: string; subject?: string; name?: string; audience?: Aud | null; question?: string | null; at?: string; by?: string | null; kind: string; total: number; sent: number; waiting: number; failed: number; cancelled: number; returned: number; yes: number; no: number; next: string | null; last: string | null; state?: 'planned' | 'sending' | 'stopped' | 'done' };
type To = { id: string; who: string; name: string; to: string; reference: string; status: string; error: string | null; sentAt: string | null; next: string; bouncedAt: string | null; answer: string | null };
const STATE = { planned: 'Leaves', sending: 'Leaving now', stopped: 'Stopped', done: 'Sent' } as const;

export function CommsSent({ callId, c, reload }: { callId: string; c: Control; reload: () => Promise<unknown> }) {
  const toast = useToast(), base = `/apply/calls/${callId}/comms/sent`, tz = c.call.timeZone;
  const [d, setD] = useState<{ batches: Row[]; automatic: Row[] } | null>(null), [open, setOpen] = useState<Row | null>(null), [ask, setAsk] = useState<Row | null>(null), [busy, setBusy] = useState('');
  const load = useCallback(() => api(base).then(setD).catch((e) => toast(errText(e), true)), [base]);
  const moving = !!d?.batches.some((b) => b.state === 'planned' || b.state === 'sending');
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!moving) return; const t = setInterval(() => { if (!document.hidden) void load(); }, 10_000); return () => clearInterval(t); }, [moving, load]);
  async function act(r: Row, what: 'stop' | 'now') { setBusy(r.id + what); try { const x = await post(`${base}/${r.id}/${what}`); toast(what === 'stop' ? `Stopped. ${n(x.stopped, 'email')} will not be sent.` : 'Leaving now.'); setAsk(null); await Promise.all([load(), reload()]); } catch (e) { toast(errText(e), true); await load(); } finally { setBusy(''); } }
  if (!d) return <Loading />;
  return <>
    {!d.batches.length ? <Empty icon="send" tone="info" title="No email to a group yet">Press “New email”, choose a group, and you will see here who got it and who answered.</Empty>
      : <section className="card cc-sent">{d.batches.map((b) => <article key={b.id}>
        <button type="button" className="cc-s-t" onClick={() => setOpen(b)}><b dir="auto">{b.subject}</b><small>{b.audience ? <GroupName a={b.audience} /> : b.kind === 'decision' ? 'Decision email' : 'Chosen people'} · {n(b.total, 'person', 'people')}{b.by ? ` · ${b.by}` : ''}</small></button>
        <div className="cc-s-s"><span className={`cc-st is-${b.state}`}>{STATE[b.state!]}{b.state === 'planned' ? ` ${when_(b.next, tz)}` : b.state === 'done' ? ` ${when_(b.last ?? b.at, tz)}` : ''}</span>
          <small>{[b.state === 'sending' ? `${b.sent} of ${b.total} sent` : b.state === 'done' && b.sent < b.total ? `${b.sent} of ${b.total} sent` : '', b.question && b.sent ? `${b.yes} yes, ${b.no} no, ${Math.max(0, b.sent - b.yes - b.no)} no answer` : '', b.failed ? `${b.failed} not sent` : '', b.returned ? `${b.returned} came back` : ''].filter(Boolean).join(' · ')}</small></div>
        <div className="cc-s-a">{b.waiting > 0 && <>{b.state === 'planned' && <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => setAsk(b)}>Send now</button>}<button type="button" className="btn btn-sm btn-danger" disabled={!!busy} onClick={() => void act(b, 'stop')}>Stop</button></>}<button type="button" className="btn btn-sm" onClick={() => setOpen(b)}>Details</button></div></article>)}</section>}
    {d.automatic.length > 0 && <><h3 className="cc-h">Sent automatically</h3><section className="card cc-sent">{d.automatic.map((b) => <article key={b.id}>
      <button type="button" className="cc-s-t" onClick={() => setOpen(b)}><b>{b.name}</b><small>{b.last ? `Last one ${when_(b.last, tz)}` : 'None sent yet'}</small></button><div className="cc-s-s"><span className="cc-st is-done">{n(b.sent, 'email')}</span><small>{[b.waiting ? `${b.waiting} leaving` : '', b.failed ? `${b.failed} not sent` : '', b.returned ? `${b.returned} came back` : '', b.yes + b.no ? `${b.yes + b.no} answered` : ''].filter(Boolean).join(' · ')}</small></div>
      <div className="cc-s-a"><button type="button" className="btn btn-sm" onClick={() => setOpen(b)}>Details</button></div></article>)}</section></>}
    <details className="cc-every"><summary>Every email, one by one</summary><p className="cc-fine">Also confirmations and emails to one person. Try a failed one again here.</p><MessagesTable callId={callId} /></details>
    {open && <Who callId={callId} r={open} onClose={() => setOpen(null)} />}
    {ask && <Modal size="sm" title="Send it now?" onClose={() => setAsk(null)} footer={<><button type="button" className="btn" onClick={() => setAsk(null)}>Not yet</button><button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void act(ask, 'now')}>Send {n(ask.waiting, 'email')} now</button></>}><div className="modal-b"><p><b dir="auto">{ask.subject}</b></p><p>It can’t be stopped after that.</p></div></Modal>}
  </>;
}

const FILTER: [string, string, (t: To) => boolean][] = [['all', 'Everyone', () => true], ['yes', 'Yes', (t) => t.answer === 'yes'], ['no', 'No', (t) => t.answer === 'no'], ['quiet', 'No answer', (t) => t.status === 'sent' && !t.answer], ['bad', 'Did not arrive', (t) => t.status === 'failed' || !!t.bouncedAt]];
function Who({ callId, r, onClose }: { callId: string; r: Row; onClose: () => void }) {
  const toast = useToast(), [list, setList] = useState<To[] | null>(null), [f, setF] = useState('all'), [mail, setMail] = useState('');
  useEffect(() => { api<{ people: To[] }>(`/apply/calls/${callId}/comms/sent/${r.id}`).then((x) => setList(x.people)).catch((e) => toast(errText(e), true)); }, [r.id]);
  const asks = r.yes + r.no > 0 || !!r.question, fs = FILTER.filter(([k, , t]) => k === 'all' || ((asks || k === 'bad') && list?.some(t))), rows = (list ?? []).filter(FILTER.find((x) => x[0] === f)![2]);
  return <Modal title={r.subject ?? r.name ?? 'Email'} onClose={onClose}><div className="modal-b cc-pick">
    {fs.length > 1 && <div className="cc-pills">{fs.map(([k, l, t]) => <button key={k} type="button" aria-pressed={f === k} className={f === k ? 'on' : ''} onClick={() => setF(k)}>{l}<small>{list!.filter(t).length}</small></button>)}</div>}
    {!list ? <Loading /> : <ul>{rows.map((t) => <li key={t.id} className="cc-pr"><Link to={go(callId, 'replies', `&who=${t.who}`)}><b>{t.name}</b><small>{t.to} · {t.reference}</small></Link>
      <small className={t.status === 'failed' || t.bouncedAt ? 'bad' : ''}>{t.bouncedAt ? t.error ?? 'Came back' : t.status === 'failed' ? `Not sent: ${t.error ?? ''}` : t.status === 'cancelled' ? (t.error ?? 'Not sent') : t.status === 'sent' ? <>{t.answer ? <b>{t.answer === 'yes' ? 'Yes' : 'No'} · </b> : ''}{when(t.sentAt)}</> : `Leaves ${when_(t.next)}`}</small>
      <button type="button" className="btn btn-sm" onClick={() => setMail(t.id)}><Icon n="eye" />See</button></li>)}{!rows.length && <li className="muted">Nobody here.</li>}</ul>}</div>
    {mail && <EmailDialog callId={callId} id={mail} onClose={() => setMail('')} />}</Modal>;
}
