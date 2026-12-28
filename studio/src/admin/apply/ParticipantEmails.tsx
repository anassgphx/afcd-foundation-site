// AFCD Apply → Participants tab, writing to people: choose them (everyone, those not told yet, one Follow-up group, or by
// hand in the list), write in the composer, and see how each sending went. One separate email per person, through the outbox.
import { useCallback, useEffect, useState } from 'react';
import { api, post, ApiError } from '../api.ts';
import { Icon, Modal, useToast } from '../ui.tsx';

export type Reach = { who: string; name: string; email: string; selected: boolean; group: string | null; told: boolean };
type Last = { id: string; subject: string; status: string; at: string };
type Batch = { id: string; message: string; subject: string; at: string; by: string | null; total: number; sent: number; waiting: number; failed: number; cancelled: number; problems: { id: string; to: string; error: string | null }[] };
type Mails = { last: Record<string, Last>; told: string[]; batches: Batch[] };
type Use = { data: Mails | null; load: () => Promise<void> };
const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
const day = (at: string, tz: string, time = false) => new Date(at).toLocaleString('en-GB', { timeZone: tz, day: 'numeric', month: 'short', ...(time ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' as const } : {}) });

/** The emails sent to this call's participants; while some are waiting to go out it looks again every 15 seconds. */
export function useParticipantEmails(callId: string, on: boolean): Use {
  const toast = useToast();
  const [data, setData] = useState<Mails | null>(null);
  const load = useCallback(async () => { if (on) await api<Mails>(`/apply/calls/${callId}/participants/emails`).then(setData).catch((e) => toast(errText(e), true)); }, [callId, on]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);
  const waiting = !!data?.batches.some((b) => b.waiting);
  useEffect(() => { if (!waiting) return; const t = setInterval(() => { if (!document.hidden) void load(); }, 15_000); return () => clearInterval(t); }, [waiting, load]);
  return { data, load };
}

/** The bar above the list: who to write to, then the button. A choice only ticks people, so they can still be changed. */
export function EmailPeople({ filtered, people: all, groups, chosen, onChoose, onWrite }: { /** the list's filter is on: only the people it shows can be chosen */ filtered: boolean; people: Reach[]; groups: { id: string; name: string }[]; chosen: Reach[]; onChoose: (who: string[]) => void; onWrite: () => void }) {
  const picks: [string, string, Reach[]][] = [['all', filtered ? 'Everyone shown' : 'Everyone', all], ['new', 'Not told yet', all.filter((p) => p.selected && p.email && !p.told)],
    ...groups.map((g): [string, string, Reach[]] => [g.id, g.name, all.filter((p) => p.group === g.id)])];
  const now = new Set(chosen.map((p) => p.who));
  const is = (l: Reach[]) => l.length > 0 && l.length === now.size && l.every((p) => now.has(p.who));
  const ready = chosen.filter((p) => p.email).length, without = chosen.length - ready;
  return <section className="card pt-reach" aria-label="Email the participants">
    <div className="pt-picks" role="group" aria-label="Choose who to email">{picks.filter(([k, , l]) => k === 'all' || l.length).map(([k, label, l]) => <button key={k} type="button" className={is(l) ? 'on' : ''} aria-pressed={is(l)}
      title={k === 'new' ? 'Selected, but the decision email has not been sent to them' : undefined} onClick={() => onChoose(is(l) ? [] : l.map((p) => p.who))}>{label}<b>{l.length}</b></button>)}</div>
    <small className="muted" aria-live="polite">{!chosen.length ? 'Choose who to email here, or tick people in the list.' : without ? `${people(chosen.length)} chosen, ${without} without an email address` : `${people(chosen.length)} chosen`}</small>
    <button type="button" className="btn btn-primary" disabled={!ready} onClick={onWrite}><Icon n="mail" />{ready ? `Email ${people(ready)}` : 'Email'}</button>
  </section>;
}

const STATE: Record<string, [string, string]> = { sent: ['Sent', 'ok'], failed: ['Not sent', 'bad'], queued: ['Waiting', 'wait'], sending: ['Waiting', 'wait'] };
/** Under a person's address: the last email they were sent. */
export function LastEmail({ m, tz }: { m?: Last; tz: string }) {
  if (!m) return null;
  const [word, tone] = STATE[m.status] ?? [m.status, 'wait'];
  return <small className={`pt-last is-${tone}`} title={m.subject}><b>{word}{m.status === 'sent' ? ` ${day(m.at, tz)}` : ''}</b> {m.subject}</small>;
}

/** Every sending to the participants, newest first; failed addresses can be tried again. */
export function EmailHistory({ mails, tz }: { mails: Use; tz: string }) {
  const toast = useToast();
  const [open, setOpen] = useState(false); const [read, setRead] = useState<{ subject: string; body: string } | null>(null); const [busy, setBusy] = useState('');
  const list = mails.data?.batches ?? []; if (!list.length) return null;
  const failed = list.reduce((n, b) => n + b.failed, 0);
  async function again(b: Batch) {
    setBusy(b.id);
    try { for (const p of b.problems) await post(`/apply/messages/${p.id}/retry`); toast('Trying again: they leave within a minute.'); }
    catch (e) { toast(errText(e), true); } finally { setBusy(''); await mails.load(); }
  }
  const show = async (b: Batch) => { try { setRead(await api(`/apply/messages/${b.message}`)); } catch (e) { toast(errText(e), true); } };
  return <section className="card pt-hist">
    <button type="button" className="pt-hist-h" aria-expanded={open} onClick={() => setOpen(!open)}><Icon n="history" /><b>Emails sent</b><span className="muted">{list.length}</span>{failed > 0 && <span className="apo-pill apo-t-warn">{failed} not sent</span>}<Icon n="chev" /></button>
    {open && <ul>{list.map((b) => <li key={b.id}>
      <div><button type="button" className="linkish" onClick={() => void show(b)}>{b.subject}</button><small className="muted">{day(b.at, tz, true)}{b.by ? `, by ${b.by}` : ''}</small></div>
      <span className="pt-hist-n">{b.sent > 0 && <span className="is-ok">{b.sent} sent</span>}{b.waiting > 0 && <span className="is-wait">{b.waiting} waiting</span>}{b.failed > 0 && <span className="is-bad">{b.failed} not sent</span>}{b.cancelled > 0 && <span>{b.cancelled} cancelled</span>}</span>
      {b.failed > 0 && <div className="pt-hist-bad"><span>{b.problems.map((p) => p.to).join(', ')}</span><button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => void again(b)}>{busy === b.id ? 'Trying…' : 'Try again'}</button></div>}
    </li>)}</ul>}
    {read && <Modal title={read.subject} onClose={() => setRead(null)}><div className="modal-b"><p className="pt-read" dir="auto">{read.body}</p></div></Modal>}
  </section>;
}
