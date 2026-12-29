// AFCD Apply → Participants tab, writing to people: choose them (everyone, those not told yet, one Follow-up group, or by
// hand in the list), write in the composer, and see how each sending went. One separate email per person, through the outbox.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, post, ApiError } from '../api.ts';
import { Icon, Modal, useToast } from '../ui.tsx';
import { together, type Batch, type Got, type Sending } from './participantMails.ts';
import './participant-emails.css';

export type Reach = { who: string; name: string; email: string; selected: boolean; group: string | null; told: boolean };
type Last = { id: string; subject: string; status: string; at: string };
type Mails = { last: Record<string, Last>; told: string[]; informed: string[]; sent: number; batches: Batch[] };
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

const STATE: Record<string, [string, string]> = { sent: ['Sent', 'ok'], failed: ['Not sent', 'bad'], queued: ['Waiting', 'wait'], sending: ['Waiting', 'wait'] };
/** Under a person's address: the last email they were sent. */
export function LastEmail({ m, tz }: { m?: Last; tz: string }) {
  if (!m) return null;
  const [word, tone] = STATE[m.status] ?? [m.status, 'wait'];
  return <small className={`pt-last is-${tone}`} title={m.subject}><b>{word}{m.status === 'sent' ? ` ${day(m.at, tz)}` : ''}</b> {m.subject}</small>;
}

/** One line of colour for how a sending went: sent, waiting, not sent. The words beside it say the same. */
function Outcome({ b }: { b: Batch }) {
  const parts: [string, number, string][] = [['ok', b.sent, 'sent'], ['wait', b.waiting, 'waiting'], ['bad', b.failed, 'not sent'], ['off', b.cancelled, 'cancelled']];
  const on = parts.filter(([, n]) => n > 0);
  return <span className="ptm-out"><span className="ptm-bar" aria-hidden="true">{on.map(([k, n]) => <i key={k} className={`is-${k}`} style={{ flexGrow: n }} />)}</span>
    <span className="ptm-say">{on.length === 1 && on[0][0] === 'ok' ? (b.total === 1 ? 'Sent' : `All ${b.total} sent`) : on.map(([k, n, w]) => <span key={k} className={`is-${k}`}>{b.total === 1 ? w[0].toUpperCase() + w.slice(1) : `${n} ${w}`}</span>)}</span></span>;
}

type Names = Map<string, string>;
const FEW = 5;
/** When: one moment, or from the first to the last sending. */
const when = (b: Sending, tz: string) => { const a = day(b.from, tz, true), z = day(b.at, tz, true); return a === z ? z : a.split(',')[0] === z.split(',')[0] ? `${a} to ${z.split(', ').at(-1)}` : `${a} to ${z}`; };
/** Emails, one line until it is opened: how many people know they are selected, the last email and anything that needs a look. Inside: who to write to (a choice only ticks people in the list, so it can still
 *  be changed), and every email already sent. When the button is off the screen, a bar at the bottom carries it. */
export function EmailPanel({ mails, tz, filtered, people: all, everyone, untold, names, groups, chosen, onChoose, onWrite }: { mails: Use; tz: string; /** the list's filter is on: only the people it shows can be chosen */ filtered: boolean; people: Reach[]; /** everyone in the list, whatever the filter */ everyone: Reach[]; /** on the waiting list and not told yet, whether the list shows them or not */ untold: Reach[]; /** the name of each person, the waiting list included */ names: Names;
  groups: { id: string; name: string }[]; chosen: Reach[]; onChoose: (who: string[]) => void; onWrite: () => void }) {
  const [show, setShow] = useState(false); const [more, setMore] = useState(false); const [open, setOpen] = useState<string | null>(null);
  const act = useRef<HTMLDivElement>(null); const [away, setAway] = useState(false);
  useEffect(() => { const el = act.current; if (!el || typeof IntersectionObserver === 'undefined') { setAway(!el); return; } const o = new IntersectionObserver(([e]) => setAway(!e.isIntersecting), { rootMargin: '-72px 0px 0px' }); o.observe(el); return () => o.disconnect(); }, [show, all.length > 0]);   // eslint-disable-line react-hooks/exhaustive-deps
  const batches = mails.data?.batches, list = useMemo(() => together(batches ?? []), [batches]), opened = list.find((b) => b.id === open);
  const informed = new Set(mails.data?.informed);
  const selected = everyone.filter((p) => p.selected), knows = selected.filter((p) => informed.has(p.who)).length;
  const mixed = all.some((p) => !p.selected) && all.some((p) => p.selected);   // the waiting list is shown too: never write to it by accident
  const picks: [string, string, Reach[]][] = [...(mixed ? [['sel', 'All selected', all.filter((p) => p.selected)] as [string, string, Reach[]]] : []), ['all', mixed ? 'Everyone, waiting list too' : filtered ? 'Everyone shown' : 'Everyone', all],
    ['new', 'Selected, not told yet', all.filter((p) => p.selected && p.email && !p.told)], ['wait', 'Waiting list, not told yet', untold],
    ...groups.map((g): [string, string, Reach[]] => [g.id, g.name, all.filter((p) => p.group === g.id)])];
  const waiting = list.reduce((n, b) => n + b.waiting, 0), failed = list.reduce((n, b) => n + b.failed, 0), noEmail = selected.filter((p) => !p.email).length;
  const now = new Set(chosen.map((p) => p.who));
  const is = (l: Reach[]) => l.length > 0 && l.length === now.size && l.every((p) => now.has(p.who));
  const ready = chosen.filter((p) => p.email).length, without = chosen.length - ready;
  const said = !chosen.length ? `Choose a group, or tick people in the list below.${noEmail ? ` ${people(noEmail)} ${noEmail === 1 ? 'has' : 'have'} no email address.` : ''}` : `${people(chosen.length)} chosen${without ? `, ${without} without an email address` : ''}`;
  const go = <button type="button" className="btn btn-primary" disabled={!ready} onClick={onWrite}><Icon n="mail" />{ready ? `Email ${people(ready)}` : 'Write email'}</button>;
  return <><section className="card ptm" aria-labelledby="ptm-h">
    <h2 id="ptm-h"><button type="button" className="ptm-h" aria-expanded={show} aria-controls="ptm-in" onClick={() => setShow(!show)}>
      <Icon n="mail" /><b>Emails</b>
      {selected.length > 0 && mails.data && <span className="ptm-told"><span className="ptm-meter" aria-hidden="true"><i style={{ width: `${(knows / selected.length) * 100}%` }} /></span><span><b>{knows}</b> of {selected.length} told they are selected</span></span>}
      <span className="ptm-last">{!show && list[0] && <>Last: <bdi>{list[0].title}</bdi>, {day(list[0].at, tz, true)}</>}</span>
      {mails.data && untold.length > 0 && <span className="apo-pill apo-t-warn" title="On the waiting list, and the decision email has not been sent to them">{untold.length} not told yet</span>}{waiting > 0 && <span className="apo-pill apo-t-warn">{waiting} waiting</span>}{failed > 0 && <span className="apo-pill ptm-bad">{failed} not sent</span>}
      <Icon n="chev" /></button></h2>
    {show && <div id="ptm-in">
    {all.length > 0 && <div className="ptm-write" ref={act}>
      <div className="ptm-to"><span id="ptm-to">Write to</span><div className="ptm-picks" role="group" aria-labelledby="ptm-to">{picks.filter(([k, , l]) => k === 'all' || l.length).map(([k, label, l]) => <button key={k} type="button" className={is(l) ? 'on' : ''} aria-pressed={is(l)}
        title={k === 'new' || k === 'wait' ? 'They have an email address, but the decision email has not been sent to them' : undefined} onClick={() => onChoose(is(l) ? [] : l.map((p) => p.who))}>{label}<b>{l.length}</b></button>)}</div>
        <small aria-live="polite">{said}</small></div>
      {go}</div>}
    {list.length > 0 ? <div className="ptm-log"><h3>{mails.data!.sent} {mails.data!.sent === 1 ? 'email' : 'emails'} sent</h3>
      <ul>{(more ? list : list.slice(0, FEW)).map((b) => <li key={b.id}><button type="button" className="ptm-row" onClick={() => setOpen(b.id)}>
        <span className="ptm-sub"><b dir="auto">{b.title}</b><small>{when(b, tz)}{b.by ? `, by ${b.by}` : ''}</small></span>
        <span className="ptm-n">{b.total === 1 ? nameOf(names, b.people[0]) : people(b.total)}</span><Outcome b={b} /><Icon n="chev" /></button></li>)}</ul>
      {list.length > FEW && <button type="button" className="ptm-more" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Show fewer' : `Show ${list.length - FEW} more`}</button>}</div>
      : mails.data && <p className="ptm-none">No email sent to participants yet. Each one appears here with who received it.</p>}
    </div>}
    {opened && <SentEmail b={opened} tz={tz} names={names} shown={opened.about === 'waitlisted' ? untold : opened.about ? all.filter((p) => p.selected && !p.told) : all} filtered={filtered} mails={mails} onClose={() => setOpen(null)} onChoose={(w) => { setOpen(null); onChoose(w); }} />}
  </section>
  {chosen.length > 0 && away && createPortal(<div className="ptm-dock" role="region" aria-label="People chosen"><span>{said}</span><button type="button" className="ptm-clear" onClick={() => onChoose([])}>Clear</button>{go}</div>, document.body)}</>;
}

const nameOf = (names: Names, p: Got) => names.get(p.who) || p.to;
const GROUPS: [string, string, (s: string) => boolean][] = [['all', 'Everyone', () => true], ['sent', 'Sent', (s) => s === 'sent'], ['wait', 'Waiting', (s) => s === 'queued' || s === 'sending'], ['failed', 'Not sent', (s) => s === 'failed'], ['cancelled', 'Cancelled', (s) => s === 'cancelled']];
/** One email: who got it and who did not, and the words that were sent. */
function SentEmail({ b, tz, names, shown, filtered, mails, onClose, onChoose }: { b: Sending; tz: string; names: Names; shown: Reach[]; filtered: boolean; mails: Use; onClose: () => void; onChoose: (who: string[]) => void }) {
  const toast = useToast();
  const [tab, setTab] = useState<'people' | 'message'>('people'); const [show, setShow] = useState(b.failed ? 'failed' : 'all'); const [q, setQ] = useState('');
  const [body, setBody] = useState<{ subject: string; body: string } | null>(null); const [of, setOf] = useState(b.message); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { let on = true; setBody(null); setErr(''); api<{ subject: string; body: string }>(`/apply/messages/${of}`).then((m) => { if (on) setBody(m); }).catch((e) => { if (on) setErr(errText(e)); }); return () => { on = false; }; }, [of]);
  const got = new Set(b.people.filter((p) => p.status !== 'cancelled').map((p) => p.who)), missed = shown.filter((p) => p.email && !got.has(p.who));
  const kinds = GROUPS.map(([k, w, f]) => ({ k, w, f, n: b.people.filter((p) => f(p.status)).length })).filter((g) => g.n), kind = kinds.find((g) => g.k === show) ?? kinds[0];
  const find = q.trim().toLowerCase(), rows = b.people.map((p) => ({ ...p, name: nameOf(names, p) })).filter((p) => kind.f(p.status) && (!find || `${p.name} ${p.to}`.toLowerCase().includes(find))).sort((x, y) => x.name.localeCompare(y.name));
  async function again() {
    setBusy(true);
    try { for (const p of b.problems) await post(`/apply/messages/${p.id}/retry`); toast('Trying again: they leave within a minute.'); setShow('all'); }
    catch (e) { toast(errText(e), true); } finally { setBusy(false); await mails.load(); }
  }
  return <Modal title={<span dir="auto">{b.title}</span>} onClose={onClose} footer={missed.length > 0 && (b.total > 1 || !!b.about) ? <><span className="ptm-miss">This email was not written to {people(missed.length)}{filtered ? ' of those shown' : ''}</span><button type="button" className="btn" onClick={() => onChoose(missed.map((p) => p.who))}>Choose them</button></> : undefined}>
    <div className="modal-b ptm-one">
      <div className="ptm-meta"><span>{when(b, tz)}{b.by ? `, by ${b.by}` : ''}</span><Outcome b={b} /></div>
      {b.failed > 0 && <div className="ptm-fail"><Icon n="alert" /><span>{people(b.failed)} did not get it. Check the address, then try again.</span><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void again()}>{busy ? 'Trying…' : 'Try again'}</button></div>}
      <div className="ptm-tabs" role="group" aria-label="What to show">{([['people', `People (${b.total})`], ['message', 'Message']] as const).map(([k, w]) => <button key={k} type="button" className={tab === k ? 'on' : ''} aria-pressed={tab === k} onClick={() => setTab(k)}>{w}</button>)}</div>
      {tab === 'message' ? <>{b.total > 1 && <label className="ptm-as">As sent to<select className="input" value={of} onChange={(e) => setOf(e.target.value)}>{b.people.map((p) => ({ id: p.id, name: nameOf(names, p) })).sort((x, y) => x.name.localeCompare(y.name)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
          {err ? <p className="field-error">{err}</p> : body === null ? <p className="muted">Loading…</p> : <div className="pt-read" dir="auto"><b className="ptm-subj">{body.subject}</b>{body.body}</div>}</>
        : <>{(b.total > 8 || kinds.length > 2) && <div className="ptm-find">{b.total > 8 && <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a name or email" aria-label="Find a name or email" />}
            {kinds.length > 2 && <div className="ptm-picks" role="group" aria-label="Show">{kinds.map((g) => <button key={g.k} type="button" className={kind.k === g.k ? 'on' : ''} aria-pressed={kind.k === g.k} onClick={() => setShow(g.k)}>{g.w}<b>{g.n}</b></button>)}</div>}</div>}
          <ul className="ptm-people">{rows.map((p) => { const [word, tone] = STATE[p.status] ?? ['Cancelled', 'off']; return <li key={p.id}><span><b dir="auto">{p.name}</b>{p.name !== p.to && <small>{p.to}</small>}{p.error && <small className="is-bad">{p.error}</small>}</span><em className={`is-${tone}`}>{word}{p.at && p.status === 'sent' ? ` ${day(p.at, tz, true)}` : ''}</em></li>; })}</ul>
          {!rows.length && <p className="muted">Nobody found.</p>}</>}
    </div></Modal>;
}
