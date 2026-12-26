// The reminder pop-up for unanswered messages and community posts nobody checked, on every Studio screen, for people who can answer (forms.manage):
// a small card at the bottom right with who has waited longest. "Later" only pauses it: it comes back until the
// message is answered, closed or archived (server: inbox/waiting.ts).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { Icon, navigate, useCan, useMe } from './ui.tsx';
import { idsOf, isDue, parseSnooze, waitedFor, type Waiting } from './waiting.ts';
import './waiting.css';

const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const TYPING_MS = 8_000, REPLY_IDLE_MS = 10 * 60_000;
/** Bars and lists that also live at the bottom of the screen: the card sits above them, never over a Save button. */
const BOTTOM = '.set-bar, .ssh-bar, .se-foot, .dt-bulk, .rt-save, .sf-rail, .ml-queue';
/** Asks the open editor, through the same check that guards closing the tab, whether something is not saved yet. */
const unsavedWork = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };

export function WaitingReminder() {
  const can = useCan();
  return can('forms.manage') ? <Reminder /> : null;
}

function Reminder() {
  const me = useMe();
  const key = `studio.waiting.${me.user.id}`;
  const [data, setData] = useState<Waiting | null>(null);
  const [show, setShow] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const active = useRef({ typed: 0, any: Date.now() });

  const load = useCallback(() => api<Waiting>('/inbox/waiting').then(setData).catch(() => undefined), []);
  useEffect(() => {
    load();
    const seen = () => { if (document.visibilityState === 'visible') load(); };
    const t = setInterval(load, 120_000);
    window.addEventListener('studio:inbox', load); window.addEventListener('studio:community', load); document.addEventListener('visibilitychange', seen);
    return () => { clearInterval(t); window.removeEventListener('studio:inbox', load); window.removeEventListener('studio:community', load); document.removeEventListener('visibilitychange', seen); };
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
      const answering = !!document.querySelector('.ix-compose') && t - active.current.any < REPLY_IDLE_MS;
      const busy = t - active.current.typed < TYPING_MS || !!document.querySelector('[aria-modal="true"]');
      const there = !data?.total && location.pathname.startsWith('/studio/community');   // already looking at them
      setShow((on) => isDue(data, snooze, t) && !there && !answering && (on || !busy));
    };
    const first = setTimeout(tick, 1500); const t = setInterval(tick, 3000);
    window.addEventListener('storage', tick);   // paused in another tab: this one goes quiet too
    return () => { clearTimeout(first); clearInterval(t); window.removeEventListener('storage', tick); };
  }, [data, key]);

  // the browser tab says it too
  const total = data?.total ?? 0, posts = data?.community, all = total + (posts?.total ?? 0), waitsFor = total ? 'Waiting for an answer' : 'Waiting for a check';
  useEffect(() => {
    if (!show) return;
    const was = document.title, mine = `(${all}) ${waitsFor} · ${was}`; document.title = mine;
    return () => { if (document.title === mine) document.title = was; };   // another screen may have set its own since
  }, [show, all, waitsFor]);

  const later = () => {
    const until = Date.now() + (data?.repeatMinutes ?? 60) * 60_000;
    try { localStorage.setItem(key, JSON.stringify({ until, ids: idsOf(data) })); } catch { /* private mode */ }
    setShow(false);
  };
  const go = (to: string) => { if (unsavedWork()) window.open(to, '_blank'); else navigate(to); later(); };   // never drops unsaved edits

  const p = data?.people[0];
  const community = posts?.total ? { text: `${posts.total} community post${posts.total === 1 ? '' : 's'}`, go: () => go(`/studio/community?view=${posts.view}`) } : null;
  if (!show || (!p && !community)) return null;
  if (!p) return <Card late={!!posts?.late} label="Community posts waiting for a check">
    <span className="wr-bell" aria-hidden="true"><Icon n="bell" /></span>
    <div className="wr-t">
      <p role="status"><b>{community!.text}</b> {posts!.total === 1 ? 'is' : 'are'} waiting for your check</p>
      <small><span className="wr-wait">{waitedFor(posts!.since!, now)}</span></small>
      <div className="wr-a"><button className="btn btn-sm btn-primary" onClick={community!.go}>Check</button><button className="btn btn-sm btn-ghost" onClick={later}>Later</button></div>
    </div>
  </Card>;
  return <Card late={p.late} label="Unanswered message">
    <span className="wr-bell" aria-hidden="true"><Icon n="bell" /></span>
    <div className="wr-t">
      <p role="status"><b>{p.name || 'Someone'}</b> is waiting for an answer</p>
      <small><span className="wr-wait">{waitedFor(p.createdAt, now)}</span>{total > 1 && <> · <button className="wr-more" onClick={() => go('/studio/inbox?sort=oldest')}>{total - 1} more waiting</button></>}{community && <> · <button className="wr-more" onClick={community.go}>{community.text} to check</button></>}</small>
      <div className="wr-a">
        <button className="btn btn-sm btn-primary" onClick={() => go(`/studio/inbox?m=${p.id}&reply=1`)}>Answer</button>
        <button className="btn btn-sm btn-ghost" onClick={later}>Later</button>
      </div>
    </div>
  </Card>;
}

/** Bottom right, above whatever else is there; Studio's short messages (toasts) stack on top of it. */
function Card({ late, label, children }: { late: boolean; label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const place = () => {
      const el = ref.current; if (!el) return;
      const { left, right, height } = el.getBoundingClientRect();
      let lift = 0;
      for (const bar of document.querySelectorAll<HTMLElement>(BOTTOM)) {
        const b = bar.getBoundingClientRect();
        if (b.height && b.right > left && b.left < right && b.top < innerHeight && b.bottom > innerHeight - 40) lift = Math.max(lift, innerHeight - b.top);
      }
      lift = Math.max(0, Math.min(lift, innerHeight - height - 80));
      root.style.setProperty('--wr-lift', `${Math.round(lift)}px`); root.style.setProperty('--wr-h', `${Math.round(height)}px`);
    };
    root.classList.add('wr-on'); place();
    const t = setInterval(place, 400); window.addEventListener('resize', place); window.addEventListener('scroll', place, { passive: true });
    return () => { clearInterval(t); window.removeEventListener('resize', place); window.removeEventListener('scroll', place); root.classList.remove('wr-on'); root.style.removeProperty('--wr-lift'); root.style.removeProperty('--wr-h'); };
  }, []);
  return <section ref={ref} className={`wr-card${late ? ' late' : ''}`} aria-label={label}>{children}</section>;
}
