// AFCD Apply → Check-in → Welcome desk: a full-screen view for the person at the door on the event day. A large live
// counter, a search that is always ready (type a name, press Enter), big Check in buttons, a whole team in one click,
// and the latest arrivals with Undo. It refreshes itself every few seconds, so several desks can work at once.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, put, ApiError } from '../api.ts';
import { Icon, useToast } from '../ui.tsx';
import type { Data, Person } from './CheckIn.tsx';

const REFRESH_MS = 5_000;
const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Check your connection and try again.');
const expected = (p: Person) => p.status !== 'pending_approval' && p.status !== 'declined' && p.status !== 'not_selected';
const time = (iso: string, tz: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Lower case with accents folded, so "Hajar El Idrissi" is found by "hajar el" or "idrissi", and "Élodie" by "elodie". */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const role = (p: Person) => (p.kind === 'guest' ? 'Guest' : p.teamMember ? `Team member of ${p.lead ?? 'the lead'}` : (p.teamSize ?? 1) > 1 ? `Lead · team of ${p.teamSize}` : 'Participant');
const RSVP: Record<string, [string, string]> = { coming: ['Coming', 'ok'], not_coming: ['Said they can’t come', 'bad'], pending: ['No reply', 'plain'] };
/** Each team together (lead first), then by name. */
const byTeam = (a: Person, b: Person) => `${a.kind}|${a.reference ?? a.name}|${a.teamMember ? 1 : 0}|${a.name}`.localeCompare(`${b.kind}|${b.reference ?? b.name}|${b.teamMember ? 1 : 0}|${b.name}`);

export function CheckInDesk({ callId, initial, onClose }: { callId: string; initial: Data; onClose: () => void }) {
  const toast = useToast();
  const [d, setD] = useState(initial);
  const [q, setQ] = useState('');
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState<string[]>([]);
  const [last, setLast] = useState<{ people: Person[]; at: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const tz = d.call.timeZone;

  const load = useCallback(() => api<Data>(`/apply/calls/${callId}/checkin`).then((x) => { setD(x); setOffline(false); }).catch(() => setOffline(true)), [callId]);
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS); return () => clearInterval(t); }, [load]);
  // the page under the desk does not scroll; Escape clears the search first, then leaves; "/" goes back to the search
  useEffect(() => {
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'; input.current?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); if (input.current?.value) { setQ(''); input.current.focus(); } else onClose(); }
      else if (e.key === '/' && document.activeElement !== input.current) { e.preventDefault(); input.current?.focus(); }
    };
    document.addEventListener('keydown', k);
    return () => { document.body.style.overflow = prev; document.removeEventListener('keydown', k); };
  }, [onClose]);
  useEffect(() => { if (!last) return; const t = setTimeout(() => setLast(null), 8000); return () => clearTimeout(t); }, [last]);

  const all = useMemo(() => d.people.filter(expected), [d.people]);
  const here = all.filter((p) => p.checkedInAt);
  const total = all.length, n = here.length, pct = total ? Math.round((n / total) * 100) : 0;
  const parts = all.filter((p) => p.kind === 'participant'), guests = all.filter((p) => p.kind === 'guest');
  const words = fold(q.trim()).split(/\s+/).filter(Boolean);
  const digits = q.replace(/\D/g, '');
  const key = words.join(' ');
  const found = useMemo(() => {
    if (!words.length) return all.filter((p) => !p.checkedInAt).sort(byTeam);
    return all.filter((p) => {
      const hay = fold(`${p.name} ${p.email} ${p.organization} ${p.reference ?? ''} ${p.lead ?? ''}`);
      return words.every((w) => hay.includes(w)) || (digits.length >= 4 && p.phone.replace(/\D/g, '').includes(digits));
    }).sort((a, b) => Number(!!a.checkedInAt) - Number(!!b.checkedInAt) || byTeam(a, b));
  }, [all, key, digits]);   // eslint-disable-line react-hooks/exhaustive-deps
  const recent = [...here].sort((a, b) => b.checkedInAt!.localeCompare(a.checkedInAt!)).slice(0, 8);
  const teamOf = (p: Person) => (p.kind === 'participant' && p.reference && (p.teamSize ?? 1) > 1 ? all.filter((x) => x.kind === 'participant' && x.reference === p.reference) : [p]);

  async function set(people: Person[], arrived: boolean) {
    const ids = people.map((p) => p.id);
    setBusy((b) => [...b, ...ids]);
    try {
      for (const p of people) await put(`/apply/calls/${callId}/checkin/people/${p.id}`, { arrived });
      if (arrived) { setLast({ people, at: Date.now() }); setQ(''); }
      else { setLast(null); toast(people.length === 1 ? `Check-in of ${people[0].name} undone.` : `Check-in of ${people.length} people undone.`); }
      await load();
    } catch (e) { toast(errText(e), true); await load(); }
    finally { setBusy((b) => b.filter((x) => !ids.includes(x))); input.current?.focus(); }
  }
  function onEnter() {   // Enter checks in the only person found; with several, the list stays for a click
    const open = found.filter((p) => !p.checkedInAt);
    if (words.length && open.length === 1) void set(open, true);
  }

  const ring = 2 * Math.PI * 54;
  return createPortal(<div className="ckd" role="dialog" aria-modal="true" aria-label="Welcome desk">
    <header className="ckd-top">
      <div className="ckd-title"><small>Welcome desk</small><b>{d.call.title}</b>{d.event && <span>{d.event.venue}</span>}</div>
      <span className={`ckd-live${offline ? ' is-off' : ''}`} role="status">{offline ? 'Offline · retrying' : 'Live'}</span>
      {document.fullscreenEnabled && <button type="button" className="btn" onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())}><Icon n="monitor" />Full screen</button>}
      <button type="button" className="btn" onClick={onClose}><Icon n="x" />Close</button>
    </header>

    <div className="ckd-body">
      <aside className="ckd-count" aria-label="Arrivals">
        <div className="ckd-ring">
          <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54" className="ckd-ring-bg" />
            <circle cx="60" cy="60" r="54" className="ckd-ring-fg" strokeDasharray={ring} strokeDashoffset={ring * (1 - pct / 100)} /></svg>
          <div><b>{n}</b><span>of {total}</span></div>
        </div>
        <p className="ckd-here">{n === total && total ? 'Everyone is here' : `${total - n} still expected`}</p>
        <dl className="ckd-split">
          <div><dt>Participants</dt><dd>{parts.filter((p) => p.checkedInAt).length} / {parts.length}</dd></div>
          {guests.length > 0 && <div><dt>Guests</dt><dd>{guests.filter((p) => p.checkedInAt).length} / {guests.length}</dd></div>}
        </dl>
        <h3>Just arrived</h3>
        {recent.length ? <ul className="ckd-recent">{recent.map((p) => <li key={p.id}><span><b>{p.name}</b><small>{time(p.checkedInAt!, tz)}</small></span>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy.includes(p.id)} onClick={() => void set([p], false)}>Undo</button></li>)}</ul>
          : <p className="muted">No one yet.</p>}
      </aside>

      <main className="ckd-main">
        <label className="ckd-search"><Icon n="search" />
          <input ref={input} type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } }}
            placeholder="Type a name, email, phone or reference" aria-label="Find a person" autoComplete="off" spellCheck={false} />
          {q && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setQ(''); input.current?.focus(); }}>Clear</button>}
        </label>

        {/* one slot of fixed height for the confirmation or the hint, so the list never moves under a finger */}
        <div className="ckd-slot" role="status" aria-live="polite">{last ? <div className="ckd-done"><Icon n="checkcircle" />
          <span><b>{last.people.length === 1 ? `${last.people[0].name} is checked in` : `${last.people.length} people checked in`}</b>
            {last.people.length > 1 && <small>{last.people.map((p) => p.name).join(', ')}</small>}</span>
          <button type="button" className="btn btn-sm" onClick={() => void set(last.people, false)}>Undo</button></div>
          : <p className="ckd-hint">{words.length ? `${found.length} found${found.filter((p) => !p.checkedInAt).length === 1 ? ' · press Enter to check in' : ''}` : 'Not arrived yet · each team together · type to search everyone'}</p>}</div>
        {found.length ? <ul className="ckd-list">{found.map((p) => {
          const team = teamOf(p), open = team.filter((x) => !x.checkedInAt), lead = !p.teamMember && team.length > 1, [rl, rt] = RSVP[p.rsvp] ?? RSVP.pending;
          return <li key={p.id} className={`${p.checkedInAt ? 'is-in' : ''}${p.teamMember ? ' is-member' : ''}`}>
            <div className="ckd-who"><b>{p.teamMember && <span aria-hidden="true">↳ </span>}{p.name}</b>
              <small>{role(p)}{p.organization ? ` · ${p.organization}` : ''}{p.reference ? ` · ${p.reference}` : ''}</small>
              <span className="ckd-tags"><em className={`is-${rt}`}>{rl}</em>{!p.email && <em className="is-warn">No email</em>}</span></div>
            <div className="ckd-acts">
              {p.checkedInAt ? <><span className="ckd-in"><Icon n="checkcircle" />In at {time(p.checkedInAt, tz)}</span>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy.includes(p.id)} onClick={() => void set([p], false)}>Undo</button></>
                : <>{lead && open.length > 1 && <button type="button" className="btn" disabled={open.some((x) => busy.includes(x.id))} onClick={() => void set(open, true)}>Whole team ({open.length})</button>}
                  <button type="button" className="btn btn-primary ckd-go" disabled={busy.includes(p.id)} onClick={() => void set([p], true)}>{busy.includes(p.id) ? 'Checking in…' : 'Check in'}</button></>}
            </div></li>;
        })}</ul>
          : <div className="ckd-empty">{words.length ? <><b>No one found</b><span>Check the spelling, or try the email, phone number or reference.</span></> : <><b>{total ? 'Everyone is here' : 'No one expected yet'}</b><span>{total ? 'All expected people are checked in.' : 'Selected participants and approved guests show here.'}</span></>}</div>}
      </main>
    </div>
  </div>, document.body);
}
