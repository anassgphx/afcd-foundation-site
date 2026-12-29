// AFCD Apply → a call's Communication tab: Control (who was told, who comes, what to do next), Replies (the emails people
// send back), Sent, Automatic, and the call's email texts. The open tab is in the address, so links and Back work.
import { useCallback, useEffect, useState } from 'react';
import { api, post } from '../api.ts';
import { Icon, Link, Modal, navigate, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { Attention, Stats } from './kit.tsx';
import { CommsWrite, type Start } from './CommsWrite.tsx';
import { CommsReplies } from './CommsReplies.tsx';
import { CommsSent } from './CommsSent.tsx';
import { CommsRules } from './CommsRules.tsx';
import { Dot } from './CommsParts.tsx';
import { Templates } from './Communications.tsx';
import { DECIDED, errText, go, n, people as pp, type Aud, type Control, type Person, at as when_ } from './comms.ts';
import './comms.css';

const TABS = ['control', 'replies', 'sent', 'automatic', 'templates'] as const;
type Tab = (typeof TABS)[number];
/** Addresses from before (Outbox, Send) open where that work now is. */
const read = (): Tab => { const t = new URLSearchParams(location.search).get('tab') ?? ''; return t === 'outbox' ? 'sent' : (TABS as readonly string[]).includes(t) ? t as Tab : 'control'; };

export function CallComms({ callId }: { callId: string }) {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>(read), [c, setC] = useState<Control | null>(null), [write, setWrite] = useState<Start | null>(null);
  const load = useCallback(() => api<Control>(`/apply/calls/${callId}/comms`).then(setC).catch((e) => toast(errText(e), true)), [callId]);
  useEffect(() => { void load(); const t = setInterval(() => { if (!document.hidden) void load(); }, 45_000); return () => clearInterval(t); }, [load]);
  useEffect(() => { const f = () => setTab(read()); window.addEventListener('popstate', f); window.addEventListener('studio:nav', f); return () => { window.removeEventListener('popstate', f); window.removeEventListener('studio:nav', f); }; }, []);
  const open = (t: Tab, more = '') => { setWrite(null); navigate(go(callId, t, more)); setTab(t); void load(); };
  if (!c) return <Loading />;
  if (write) return <CommsWrite callId={callId} c={c} start={write} onClose={() => setWrite(null)} onSent={() => open('sent')} />;
  const items: [Tab, string, number][] = [['control', 'Control', 0], ['replies', 'Replies', c.replies.open], ['sent', 'Sent', 0], ['automatic', 'Automatic', 0], ['templates', 'Email texts', 0]];
  return <div className="cc">
    <div className="cc-nav"><nav aria-label="Communication">{items.map(([k, l, x]) => <button key={k} type="button" className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => open(k)}>{l}{x > 0 && <em aria-label={`${x} waiting`}>{x}</em>}</button>)}</nav>
      <button type="button" className="btn btn-primary" onClick={() => setWrite({ audience: 'all' })}><Icon n="edit" />New email</button></div>
    {tab === 'control' ? <Board c={c} callId={callId} open={open} write={setWrite} reload={load} /> : tab === 'replies' ? <CommsReplies callId={callId} c={c} reload={load} /> : tab === 'sent' ? <CommsSent callId={callId} c={c} reload={load} />
      : tab === 'automatic' ? <CommsRules callId={callId} c={c} /> : <section className="card"><Templates callId={callId} /></section>}
  </div>;
}

function Board({ c, callId, open, write, reload }: { c: Control; callId: string; open: (t: Tab, more?: string) => void; write: (s: Start) => void; reload: () => Promise<unknown> }) {
  const [list, setList] = useState<{ title: string; f: (p: Person) => boolean } | null>(null);
  const g = (k: Aud) => c.groups.find((x) => x.key === k)!, told = DECIDED.reduce((s, k) => s + (g(k).told ?? 0), 0), withResult = DECIDED.reduce((s, k) => s + g(k).people, 0), toTell = DECIDED.reduce((s, k) => s + (g(k).toTell ?? 0), 0);
  const asked = c.coming.yes + c.coming.no + c.coming.waiting + c.coming.closed;
  // the one thing to do next, the most urgent first
  const acc = c.offers.accepted[0], first = DECIDED.find((k) => g(k).toTell);
  const next = !c.mailReady ? <Attention tone="warn" icon="mail" title="Email sending is not set up yet">Nothing can leave before that. An administrator sets it up in Settings → Email.</Attention>
    : c.replies.late ? <Attention tone="bad" icon="clock" title={`${pp(c.replies.late)} ${c.replies.late === 1 ? 'has' : 'have'} waited more than a day for an answer`} action={<button type="button" className="btn btn-primary" onClick={() => open('replies')}>Answer them</button>}>The longest wait is at the top of the list.</Attention>
    : acc ? <Attention tone="ok" icon="checkcircle" title={`${acc.name} wants the free place`} action={<Link className="btn btn-primary" to={`/studio/apply/calls/${callId}/applicants?app=${acc.who.split(':')[0]}`}>Open the application</Link>}>Nothing is confirmed yet. Change their result to “Selected” and approve it, then send the decision email.</Attention>
    : c.freePlaces > 0 && g('waitlisted').people ? <Attention tone="warn" icon="users" title={`${c.freePlaces === 1 ? 'One place is' : `${c.freePlaces} places are`} free`} action={<button type="button" className="btn btn-primary" onClick={() => write({ audience: 'waitlisted', filter: 'told', question: 'place', who: [] })}>Offer it</button>}>{pp(c.coming.no)} can’t come. Offer the place to someone on the waiting list.</Attention>
    : first ? <Attention tone="info" icon="send" title={`${pp(g(first).toTell!)} on “${g(first).label}” ${g(first).toTell === 1 ? 'does' : 'do'} not know their result yet`} action={<button type="button" className="btn btn-primary" onClick={() => write({ audience: first, filter: 'untold' })}>Write to them</button>}>Only approved results are sent, in each person’s language.</Attention>
    : c.sending.failed || c.sending.returned ? <Attention tone="warn" icon="alert" title={`${n(c.sending.failed + c.sending.returned, 'email')} did not arrive`} action={<button type="button" className="btn" onClick={() => setList({ title: 'Emails that came back', f: (p) => p.returned })}>See who</button>}>Check the address, or call these people.</Attention>
    : c.coming.notAsked && told ? <Attention tone="info" icon="calendar" title={`Ask ${pp(c.coming.notAsked)} if they are coming`} action={<button type="button" className="btn btn-primary" onClick={() => write({ audience: 'selected', filter: 'quiet', question: 'coming' })}>Ask them</button>}>They answer with one click, and you see it here.</Attention>
    : <Attention tone="ok" icon="checkcircle" title="Everyone is up to date">No answer is waiting and nobody is missing their result.</Attention>;
  return <>
    {next}
    <Stats label="Communication at a glance" items={[
      { label: 'Know their result', n: `${told} of ${withResult}`, sub: toTell ? `${toTell} still to tell` : withResult ? 'Everyone with an email address' : 'No results yet', tone: 'info', icon: 'mail', meter: withResult ? (told / withResult) * 100 : 0, onClick: () => setList({ title: 'Have a result but don’t know it yet', f: (p) => DECIDED.includes(p.audience) && !p.told }) },
      { label: 'Coming', n: c.coming.yes, sub: asked ? `${c.coming.no} can’t come · ${c.coming.waiting + c.coming.closed} no answer` : 'Nobody was asked yet', tone: 'ok', icon: 'checkcircle', meter: g('selected').people ? (c.coming.yes / g('selected').people) * 100 : 0, onClick: () => setList({ title: 'Selected people', f: (p) => p.audience === 'selected' }) },
      { label: 'Waiting for our answer', n: c.replies.open, sub: c.replies.late ? `${c.replies.late} for more than a day` : c.mailbox.on ? 'Emails from people' : 'Mailbox not connected', tone: c.replies.late ? 'bad' : 'violet', icon: 'inbox', onClick: () => open('replies') },
      { label: 'On its way', n: c.sending.queued + c.sending.planned, sub: c.sending.failed ? `${c.sending.failed} could not be sent` : c.sending.planned ? `${c.sending.planned} planned for later` : c.sending.queued ? 'Leaving in the next minutes' : 'Nothing waiting', tone: c.sending.failed ? 'bad' : 'teal', icon: 'send', onClick: () => open('sent') },
    ]} />
    <section className="card cc-groups"><div className="cc-gr cc-gh" aria-hidden="true"><span>Group</span><span>What they know</span><span /></div>
      {c.groups.filter((x) => x.key !== 'all').map((x) => { const dec = DECIDED.includes(x.key); return <div key={x.key} className={`cc-gr${x.people ? '' : ' none'}`}>
        <button type="button" className="cc-gb" disabled={!x.people} onClick={() => setList({ title: x.label, f: (p) => p.audience === x.key })}><Dot a={x.key} /><span><b>{x.label}</b><small>{x.people ? pp(x.people) : 'Nobody'}{x.noEmail ? ` · ${x.noEmail} without email` : ''}</small></span></button>
        <div className="cc-gs">{!x.people ? null : dec ? <><span className="cc-bar" aria-hidden="true"><i style={{ width: `${((x.told ?? 0) / x.people) * 100}%` }} /></span><small>{x.told === x.people ? 'All told' : `${x.told} told`}{x.telling ? ` · ${x.telling} on the way` : ''}{x.toTell ? <> · <b>{x.toTell} to tell</b></> : ''}</small>
          {x.key === 'selected' && asked > 0 && <span className="cc-chips"><button type="button" onClick={() => setList({ title: 'Coming', f: (p) => p.audience === 'selected' && p.coming === 'yes' })}>{c.coming.yes} coming</button><button type="button" onClick={() => setList({ title: 'Can’t come', f: (p) => p.audience === 'selected' && p.coming === 'no' })}>{c.coming.no} can’t</button><button type="button" onClick={() => setList({ title: 'No answer yet', f: (p) => p.audience === 'selected' && !p.coming })}>{x.people - c.coming.yes - c.coming.no} no answer</button></span>}
          {x.key === 'waitlisted' && c.offers.open > 0 && <span className="cc-chips"><button type="button" onClick={() => setList({ title: 'Offered a place', f: (p) => !!p.offer })}>{c.offers.open} offered a place</button></span>}</> : <small>No result yet</small>}</div>
        <button type="button" className="btn" disabled={!x.people || x.people === x.noEmail} onClick={() => write({ audience: x.key, filter: dec ? (x.toTell ? 'untold' : 'told') : 'everyone' })}>Write</button></div>; })}
    </section>
    {list && <PeopleList callId={callId} title={list.title} f={list.f} onClose={() => { setList(null); void reload(); }} />}
  </>;
}

/** The people behind a number, each opening their whole conversation. */
export function PeopleList({ callId, title, f, onClose }: { callId: string; title: string; f: (p: Person) => boolean; onClose: () => void }) {
  const toast = useToast(), [all, setAll] = useState<Person[] | null>(null), [q, setQ] = useState(''), [busy, setBusy] = useState('');
  const load = () => api<{ people: Person[] }>(`/apply/calls/${callId}/comms/people`).then((r) => setAll(r.people)).catch((e) => toast(errText(e), true));
  useEffect(() => { void load(); }, []);
  const rows = (all ?? []).filter(f).filter((p) => `${p.name} ${p.reference} ${p.email}`.toLowerCase().includes(q.trim().toLowerCase()));
  async function mark(p: Person, answer: 'yes' | 'no') { setBusy(p.who); try { await post(`/apply/calls/${callId}/comms/answer`, { who: p.who, question: 'coming', answer }); await load(); } catch (e) { toast(errText(e), true); } finally { setBusy(''); } }
  return <Modal title={`${title}${all ? ` (${rows.length})` : ''}`} onClose={onClose}><div className="modal-b cc-pick"><input className="input" type="search" placeholder="Search a name or number" aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
    {!all ? <Loading /> : <ul>{rows.map((p) => <li key={p.who} className="cc-pr"><Link to={go(callId, 'replies', `&who=${p.who}`)}><b>{p.name}</b><small>{p.canEmail ? p.email : 'No email address'} · {p.reference}</small></Link>
      <small className={p.returned ? 'bad' : ''}>{p.returned ? 'Email came back' : p.coming ? (p.coming === 'yes' ? 'Coming' : 'Can’t come') : p.told ? `Told ${when_(p.told)}` : p.telling ? 'On its way' : p.last ? `Last email ${when_(p.last.at)}` : 'No email yet'}</small>
      {p.audience === 'selected' && (p.told || !p.canEmail) && <span className="cc-yn"><button type="button" className={`btn btn-sm${p.coming === 'yes' ? ' on' : ''}`} disabled={busy === p.who} onClick={() => void mark(p, 'yes')}>Coming</button><button type="button" className={`btn btn-sm${p.coming === 'no' ? ' on' : ''}`} disabled={busy === p.who} onClick={() => void mark(p, 'no')}>Can’t</button></span>}</li>)}
      {!rows.length && <li className="muted">Nobody here.</li>}</ul>}</div></Modal>;
}
