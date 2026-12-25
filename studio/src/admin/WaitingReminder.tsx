// The reminder pop-up for unanswered messages, on every Studio screen, for people who can answer (forms.manage).
// A card under the top bar; once someone has waited very long, a dialog in the middle of the screen. "Remind me later"
// and closing only pause it: it comes back until the message is answered, closed or archived (server: inbox/waiting.ts).
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, patch } from './api.ts';
import { Icon, Modal, initials, navigate, useCan, useMe, useToast } from './ui.tsx';
import { every, headline, isDue, parseSnooze, tomorrowMorning, waitedFor, type Person, type Waiting } from './waiting.ts';
import './waiting.css';

const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const TYPING_MS = 8_000, REPLY_IDLE_MS = 10 * 60_000;
/** Asks the open editor, through the same check that guards closing the tab, whether something is not saved yet. */
const unsavedWork = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
const canNotify = () => typeof Notification !== 'undefined';

export function WaitingReminder() {
  const can = useCan();
  return can('forms.manage') ? <Reminder /> : null;
}

function Reminder() {
  const me = useMe(); const toast = useToast();
  const key = `studio.waiting.${me.user.id}`;
  const [data, setData] = useState<Waiting | null>(null);
  const [show, setShow] = useState<'card' | 'dialog' | null>(null);
  const [busy, setBusy] = useState('');
  const [perm, setPerm] = useState(() => (canNotify() ? Notification.permission : 'denied'));
  const [now, setNow] = useState(() => Date.now());
  const active = useRef({ typed: 0, any: Date.now() });
  const notified = useRef(0);

  const load = useCallback(() => api<Waiting>('/inbox/waiting').then(setData).catch(() => undefined), []);
  useEffect(() => {
    load();
    const seen = () => { if (document.visibilityState === 'visible') load(); };
    const t = setInterval(load, 120_000);
    window.addEventListener('studio:inbox', load); document.addEventListener('visibilitychange', seen);
    return () => { clearInterval(t); window.removeEventListener('studio:inbox', load); document.removeEventListener('visibilitychange', seen); };
  }, [load]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { active.current.any = Date.now(); if ((e.target as HTMLElement | null)?.closest?.(EDITABLE)) active.current.typed = Date.now(); };
    const p = () => { active.current.any = Date.now(); };
    document.addEventListener('keydown', k, true); document.addEventListener('pointerdown', p, true);
    return () => { document.removeEventListener('keydown', k, true); document.removeEventListener('pointerdown', p, true); };
  }, []);

  // decides every few seconds: is a reminder due, and is this a good moment?
  useEffect(() => {
    const tick = () => {
      const t = Date.now(); setNow(t);
      let snooze = null; try { snooze = parseSnooze(localStorage.getItem(key)); } catch { /* private mode */ }
      if (!data || !isDue(data, snooze, t)) { setShow(null); return; }
      if (document.hidden && canNotify() && Notification.permission === 'granted' && t - notified.current > data.repeatMinutes * 60_000) {
        notified.current = t;
        // a count only: names never leave Studio's own screen
        try { const n = new Notification('AFCD Studio', { body: headline(data.total), tag: 'studio-waiting' }); n.onclick = () => { window.focus(); n.close(); }; } catch { /* phones: not from a page */ }
      }
      const answering = !!document.querySelector('.ix-compose') && t - active.current.any < REPLY_IDLE_MS;
      setShow((cur) => {
        if (answering) return null;
        if (cur) return cur;
        if (t - active.current.typed < TYPING_MS || document.querySelector('[aria-modal="true"]')) return null;
        // the dialog takes the keyboard, so work in progress gets the card instead
        const at = document.activeElement;
        const working = !!at?.closest(`${EDITABLE}, iframe`) || !!document.querySelector('.ix-compose') || unsavedWork();
        return data.late && !working ? 'dialog' : 'card';
      });
    };
    const first = setTimeout(tick, 1500); const t = setInterval(tick, 3000);
    window.addEventListener('storage', tick);   // paused in another tab: this one goes quiet too
    return () => { clearTimeout(first); clearInterval(t); window.removeEventListener('storage', tick); };
  }, [data, key]);

  // the browser tab says it too
  const total = data?.total ?? 0;
  useEffect(() => {
    if (!show) return;
    const was = document.title, mine = `(${total}) Waiting for an answer · ${was}`; document.title = mine;
    return () => { if (document.title === mine) document.title = was; };   // another screen may have set its own since
  }, [!!show, total]);

  const pause = useCallback((until: number) => {
    try { localStorage.setItem(key, JSON.stringify({ until, ids: data?.ids ?? [] })); } catch { /* private mode */ }
    setShow(null);
  }, [key, data]);
  const later = useCallback(() => pause(Date.now() + (data?.repeatMinutes ?? 60) * 60_000), [pause, data?.repeatMinutes]);

  if (!show || !data?.total) return null;
  const answer = (p: Person) => {
    const to = `/studio/inbox?m=${p.id}&reply=1`;
    if (unsavedWork()) window.open(to, '_blank'); else navigate(to);   // never drops unsaved edits
    later();
  };
  const answered = async (p: Person) => {
    setBusy(p.id);
    try { await patch(`/inbox/messages/${p.id}`, { status: 'replied' }); toast(`Marked as replied: ${p.name || 'message'}`); window.dispatchEvent(new Event('studio:inbox')); window.dispatchEvent(new Event('studio:inbox-refresh')); await load(); }
    catch (e) { toast((e as Error).message, true); } finally { setBusy(''); }
  };
  const more = total - data.people.length;
  const body = <>
    <ul className="wr-list">{data.people.map((p, i) => <li key={p.id} className={`wr-p${p.late ? ' late' : ''}`}>
      <span className="wr-av" aria-hidden="true">{initials(p.name || '?')}</span>
      <div className="wr-t">
        <b>{p.name || 'No name'}</b>
        <span className="wr-wait"><Icon n="clock" />Waiting for {waitedFor(p.createdAt, now)}</span>
        <p>{p.preview}</p>
        <small>{[p.topic, p.mine ? 'Assigned to you' : p.assigneeName && `Assigned to ${p.assigneeName}`].filter(Boolean).join(' · ')}</small>
        <div className="wr-a">
          <button className={`btn btn-sm${i === 0 ? ' btn-primary' : ''}`} onClick={() => answer(p)} aria-label={`Answer ${p.name}`}><Icon n="send" />Answer now</button>
          <button className="btn btn-sm btn-ghost" disabled={!!busy} onClick={() => answered(p)} aria-label={`Already answered ${p.name}`}><Icon n="check" />{busy === p.id ? 'Saving…' : 'Already answered'}</button>
        </div>
      </div></li>)}</ul>
    {more > 0 && <button className="wr-more" onClick={() => { if (unsavedWork()) window.open('/studio/inbox?sort=oldest', '_blank'); else navigate('/studio/inbox?sort=oldest'); later(); }}>And {more} more in the Inbox</button>}
    {perm === 'default' && <button className="wr-more" onClick={() => { Notification.requestPermission().then(setPerm).catch(() => undefined); }}><Icon n="bell" />Also remind me when I’m in another tab</button>}
  </>;
  const foot = <>
    <button className="btn btn-sm" onClick={() => pause(tomorrowMorning(Date.now()))}>Tomorrow morning</button>
    <button className="btn btn-sm" onClick={later}><Icon n="clock" />Remind me in {every(data.repeatMinutes)}</button>
  </>;
  if (show === 'dialog') return <Modal title={headline(total)} size="sm" onClose={later} footer={foot}><div className="modal-b wr-dialog">{body}</div></Modal>;
  return <section className={`wr-card${data.late ? ' late' : ''}`} aria-label="Unanswered messages">
    <header><span className="wr-bell" aria-hidden="true"><Icon n="bell" /></span><h2 role="status">{headline(total)}</h2>
      <button className="btn btn-ghost icon-btn btn-sm" onClick={later} aria-label={`Close, and remind me in ${every(data.repeatMinutes)}`}><Icon n="x" /></button></header>
    <div className="wr-body">{body}</div>
    <footer>{foot}</footer>
  </section>;
}
