// AFCD Apply → a call's Check-in tab: the event (date, time, hotel), who is expected (selected participants and
// guests), who confirmed, who arrived. The check-in email goes out by itself 48 hours before; staff can send it earlier,
// remind people who have not answered, approve guests, scan QR codes at the door and download the attendance list.
// Internal only: nothing here is on the website.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import qrcode from 'qrcode-generator';
import { api, post, put, del, postDownload, ApiError } from '../api.ts';
import { Icon, Link, Modal, useCan, useToast } from '../ui.tsx';
import { DataTable, EmptyState, ListToolbar, TableSkeleton, useUrlState, type Column } from '../DataTable.tsx';
import { Attention, Stats } from './kit.tsx';
import { CheckInDesk } from './CheckInDesk.tsx';
import './checkin.css';

type Status = 'pending_approval' | 'declined' | 'not_selected' | 'no_email' | 'not_sent' | 'queued' | 'failed' | 'no_reply' | 'coming' | 'not_coming';
export type Person = { id: string; kind: 'participant' | 'guest'; name: string; email: string; phone: string; organization: string; lang: string; reference: string | null; teamMember?: boolean; lead?: string | null; teamSize?: number; approval: string;
  rsvp: string; rsvpAt: string | null; arrival: string; invitedAt: string | null; remindedAt: string | null; mail: string | null; mailFailed: boolean; checkedInAt: string | null;
  checkInVia: string | null; checkedInBy: string | null; status: Status; createdAt: string };
type Ev = { date: string; time: string; venue: string; address: string; mapUrl: string; autoSend: boolean; guestsOpen: boolean; guestsApprove: boolean; guestsLimit: number | null;
  selfCheckIn: boolean; links: { guest: string; venue: string }; start: string | null; sendAt: string | null; phase: 'before' | 'checkin' | 'day' | 'after'; today: boolean };
export type Data = { call: { id: string; reference: string; title: string; timeZone: string }; event: Ev | null; people: Person[]; blocked: string | null; mailReady: boolean;
  counts: { expected: number; participants: number; guests: number; pendingGuests: number; emailed: number; coming: number; notComing: number; noReply: number; notSent: number; noEmail?: number; arrived: number } };
type Preview = { subject: string; text: string; html?: string };

const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Check your connection and try again.');
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const expected = (p: Person) => p.status !== 'pending_approval' && p.status !== 'declined' && p.status !== 'not_selected';
const canInvite = (p: Person) => expected(p) && !!p.email && !p.invitedAt && !p.mail && p.rsvp !== 'not_coming';
const canRemind = (p: Person) => expected(p) && !!p.invitedAt && !p.remindedAt && !p.mail && p.rsvp === 'pending';
const pending = (p: Person) => p.status === 'pending_approval';
const at = (iso: string | null, tz: string, withDay = false) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: tz, ...(withDay ? { day: 'numeric', month: 'short' } : {}), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');
const longDate = (ev: Ev, tz: string) => (ev.start ? new Date(ev.start).toLocaleDateString('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : ev.date);

const REPLY: Record<Status, [string, string]> = {
  pending_approval: ['Waiting for approval', 'warn'], declined: ['Declined', 'plain'], not_selected: ['No longer selected', 'plain'], no_email: ['No email · check in at the desk', 'warn'], not_sent: ['Not emailed yet', 'plain'],
  queued: ['Email being sent', 'info'], failed: ['Email failed', 'bad'], no_reply: ['No reply yet', 'warn'], coming: ['Coming', 'ok'], not_coming: ['Can’t come', 'bad'],
};
const VIA: Record<string, string> = { scan: 'QR code', list: 'ticked in the list', self: 'self check-in' };
const TABS: [string, string, (p: Person) => boolean][] = [
  ['all', 'Everyone', expected], ['participants', 'Participants', (p) => expected(p) && p.kind === 'participant'], ['guests', 'Guests', (p) => expected(p) && p.kind === 'guest'],
  ['approve', 'To approve', pending], ['arrived', 'Arrived', (p) => !!p.checkedInAt], ['waiting', 'Not arrived', (p) => expected(p) && !p.checkedInAt && p.rsvp !== 'not_coming'],
  ['other', 'Not expected', (p) => !expected(p) && !pending(p)],
];

export function CallCheckIn({ callId }: { callId: string }) {
  const can = useCan(); const toast = useToast();
  const [d, setD] = useState<Data | null>(null); const [error, setError] = useState('');
  const [st, set] = useUrlState({ who: 'all', find: '' });
  const [dialog, setDialog] = useState<null | { kind: 'event' } | { kind: 'guest' } | { kind: 'link'; which: 'guest' | 'venue' } | { kind: 'send'; mail: 'invite' | 'reminder'; rows: Person[] | null } | { kind: 'scan' } | { kind: 'desk' }>(null);
  const load = useCallback(() => api<Data>(`/apply/calls/${callId}/checkin`).then((x) => { setD(x); setError(''); }).catch((e) => setError(errText(e))), [callId]);
  useEffect(() => { void load(); }, [load]);
  // on the event day, and while emails are going out, the numbers follow along
  const live = !!d?.event && (d.event.today || d.people.some((p) => p.mail));
  useEffect(() => { if (!live || dialog?.kind === 'scan' || dialog?.kind === 'desk') return; const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 15_000); return () => clearInterval(t); }, [live, load, dialog]);

  const all = d?.people ?? [];
  const base = useMemo(() => { const q = st.find.trim().toLowerCase(); return all.filter((p) => !q || `${p.name} ${p.email} ${p.organization} ${p.reference ?? ''}`.toLowerCase().includes(q)); }, [all, st.find]);
  const tab = TABS.find((t) => t[0] === st.who) ?? TABS[0];
  const shown = useMemo(() => base.filter(tab[2]), [base, tab]);
  if (error) return <section className="card"><EmptyState icon="bell" text="The check-in could not be loaded" sub={error} action={<button type="button" className="btn btn-sm" onClick={() => void load()}>Try again</button>} /></section>;
  if (!d) return <section className="card"><TableSkeleton /></section>;

  const tz = d.call.timeZone, ev = d.event, c = d.counts;
  const mayManage = can('apply.call.manage'), mayMail = can('apply.message'), mayGuests = can('apply.submission.manage'), mayExport = can('apply.export');
  const close = () => setDialog(null);
  const done = async (msg?: string) => { if (msg) toast(msg); setDialog(null); await load(); };

  if (!ev) return <>
    <section className="card cki-setup">
      <span className="cki-setup-ico" aria-hidden="true"><Icon n="qr" /></span>
      <div><h2>Event check-in</h2>
        <p>Set the event’s date, time and hotel. 48 hours before it starts, each of the {people(c.participants)} selected gets an email in their language with a personal link to confirm, and a QR code to show at the door. Nothing is published on the website.</p>
        {mayManage ? <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: 'event' })}><Icon n="calendar" />Set up the event</button> : <p className="muted">An applications manager can set it up.</p>}</div>
    </section>
    {dialog?.kind === 'event' && <EventDialog callId={callId} tz={tz} ev={null} onClose={close} onDone={() => void done('Event saved.')} />}
  </>;

  const toInvite = all.filter(canInvite), toRemind = all.filter(canRemind);
  const phase = ev.phase === 'before' ? (ev.autoSend ? `Check-in emails go out by themselves on ${at(ev.sendAt, tz, true)} (48 hours before).` : 'Automatic sending is off: send the check-in email yourself.')
    : ev.phase === 'checkin' ? `Check-in is open. ${people(c.emailed)} emailed so far.` : ev.phase === 'day' ? 'The event has started. Open the welcome desk to check people in.' : 'The event is over. You can still download the list.';
  const columns: Column<Person>[] = [
    { key: 'person', header: 'Person', sort: (p) => p.name.toLowerCase(), render: (p) => <div className={`cki-who${p.teamMember ? ' is-member' : ''}`}><b>{p.teamMember && <span aria-hidden="true">↳ </span>}{p.name}</b>
      {p.email ? <a href={`mailto:${p.email}`}>{p.email}</a> : <small className="cki-noemail">No email</small>}
      {(p.organization || p.reference) && <small>{[p.organization, p.reference].filter(Boolean).join(' · ')}</small>}</div> },
    // the default order: each team together, lead first (sorting by name stays one click away)
    { key: 'kind', header: 'Type', hideBelow: 700, sort: (p) => `${p.kind === 'participant' ? 0 : 1}|${p.reference ?? ''}|${p.teamMember ? 1 : 0}|${p.name.toLowerCase()}`,
      render: (p) => <span className="cki-type"><span className={`cki-kind is-${p.kind}`}>{p.kind === 'guest' ? 'Guest' : p.teamMember ? 'Team member' : (p.teamSize ?? 1) > 1 ? 'Lead' : 'Participant'}</span>
        {p.kind === 'participant' && (p.teamSize ?? 1) > 1 && <small>{p.teamMember ? `of ${p.lead ?? 'the lead'}` : `team of ${p.teamSize}`}</small>}</span> },
    { key: 'email', header: 'Check-in email', hideBelow: 900, sort: (p) => p.invitedAt ?? (p.mail ? '1' : '0'), render: (p) => <span className="sub">{p.mail ? 'Sending…' : p.invitedAt ? `Sent ${at(p.invitedAt, tz, true)}${p.remindedAt ? ` · reminded ${at(p.remindedAt, tz, true)}` : ''}` : p.mailFailed ? 'Could not be sent' : expected(p) ? 'Not yet' : '—'}</span> },
    { key: 'reply', header: 'Reply', sort: (p) => Object.keys(REPLY).indexOf(p.status), render: (p) => <span className={`cki-tag is-${REPLY[p.status][1]}`}>{REPLY[p.status][0]}{p.status === 'coming' && p.arrival ? ` · ${p.arrival}` : ''}</span> },
    { key: 'arrived', header: 'Arrived', sort: (p) => p.checkedInAt ?? '', render: (p) => p.checkedInAt
      ? <span className="cki-in" title={`${VIA[p.checkInVia ?? ''] ?? ''}${p.checkedInBy ? ` by ${p.checkedInBy}` : ''}`}><Icon n="checkcircle" />{at(p.checkedInAt, tz)}</span>
      : expected(p) ? <button type="button" className="btn btn-sm" onClick={() => void arrive(p, true)}>Check in</button> : <span className="sub">—</span> },
  ];
  async function arrive(p: Person, on: boolean) {
    try { await put(`/apply/calls/${callId}/checkin/people/${p.id}`, { arrived: on }); toast(on ? `${p.name} checked in.` : `Check-in of ${p.name} undone.`); await load(); } catch (e) { toast(errText(e), true); }
  }
  async function decide(rows: Person[], approval: 'approved' | 'declined') {
    try { const r = await post<{ changed: number }>(`/apply/calls/${callId}/checkin/guests/decide`, { ids: rows.map((p) => p.id), approval }); toast(`${r.changed} guest${r.changed === 1 ? '' : 's'} ${approval}.`); await load(); } catch (e) { toast(errText(e), true); }
  }
  async function remove(p: Person) {
    if (!confirm(`Remove ${p.name} from the guest list? Their link and QR code stop working.`)) return;
    try { await del(`/apply/calls/${callId}/checkin/guests/${p.id}`); await done('Guest removed.'); } catch (e) { toast(errText(e), true); }
  }
  async function download(which: 'all' | 'arrived') { try { await postDownload(`/apply/calls/${callId}/checkin/export`, { which }); } catch (e) { toast(errText(e), true); } }

  return <>
    <section className="card cki-top">
      <div className="cki-ev">
        <h2>{longDate(ev, tz)} · {ev.time}</h2>
        <p className="cki-venue">{ev.venue}{ev.address ? `, ${ev.address}` : ''}{ev.mapUrl && <> · <a href={ev.mapUrl} target="_blank" rel="noopener noreferrer">Map</a></>}</p>
        <p className={`cki-phase is-${ev.phase}`}>{phase}</p>
      </div>
      <div className="cki-top-acts">
        <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: 'desk' })}><Icon n="users" />Welcome desk</button>
        <button type="button" className="btn" onClick={() => setDialog({ kind: 'scan' })}><Icon n="qr" />Scan QR codes</button>
        {mayManage && <button type="button" className="btn" onClick={() => setDialog({ kind: 'event' })}><Icon n="edit" />Edit event</button>}
      </div>
    </section>
    <Stats label="Check-in" items={[
      { label: 'Expected', n: c.expected, sub: `${c.participants} participant${c.participants === 1 ? '' : 's'} · ${c.guests} guest${c.guests === 1 ? '' : 's'}${c.noEmail ? ` · ${c.noEmail} without email` : ''}`, tone: 'info', icon: 'users', onClick: () => set('who', 'all'), on: st.who === 'all' },
      { label: 'Coming', n: c.coming, sub: c.expected ? `${Math.round((c.coming / c.expected) * 100)}% confirmed` : '', tone: 'ok', icon: 'checkcircle', meter: c.expected ? (c.coming / c.expected) * 100 : 0 },
      { label: 'Can’t come', n: c.notComing, tone: 'bad', icon: 'undo' },
      { label: 'No reply yet', n: c.noReply, sub: c.notSent ? `${c.notSent} not emailed yet` : '', tone: 'warn', icon: 'mail' },
      { label: 'Arrived', n: c.arrived, sub: `of ${c.expected} expected`, tone: 'teal', icon: 'qr', meter: c.expected ? (c.arrived / c.expected) * 100 : 0, onClick: () => set('who', 'arrived'), on: st.who === 'arrived' },
    ]} />
    {c.pendingGuests > 0 && <Attention tone="warn" icon="user" title={`${c.pendingGuests} guest${c.pendingGuests === 1 ? '' : 's'} waiting for approval`} action={<button type="button" className="btn btn-sm" onClick={() => set('who', 'approve')}>Review</button>}>
      They get their check-in email once approved.</Attention>}
    {d.blocked && mayMail && ev.phase !== 'after' && <Attention tone="info" icon="mail" title="Check-in emails can’t be sent now">{d.blocked}</Attention>}
    <section className="card cki-acts" aria-label="Actions">
      {mayMail && <button type="button" className="btn" disabled={!!d.blocked || !toInvite.length} onClick={() => setDialog({ kind: 'send', mail: 'invite', rows: null })}><Icon n="send" />Send check-in email now{toInvite.length ? ` (${toInvite.length})` : ''}</button>}
      {mayMail && <button type="button" className="btn" disabled={!!d.blocked || !toRemind.length || ev.phase === 'day'} onClick={() => setDialog({ kind: 'send', mail: 'reminder', rows: null })}><Icon n="bell" />Remind{toRemind.length ? ` ${people(toRemind.length)}` : ''}</button>}
      {mayGuests && ev.phase !== 'after' && <button type="button" className="btn" onClick={() => setDialog({ kind: 'guest' })}><Icon n="plus" />Add guest</button>}
      {mayManage && <button type="button" className="btn" onClick={() => setDialog({ kind: 'link', which: 'guest' })}><Icon n="user" />Guest registration{ev.guestsOpen ? '' : ' (off)'}</button>}
      {mayManage && <button type="button" className="btn" onClick={() => setDialog({ kind: 'link', which: 'venue' })}><Icon n="pin" />Venue check-in{ev.selfCheckIn ? '' : ' (off)'}</button>}
      {mayExport && <span className="cki-dl"><button type="button" className="btn" onClick={() => void download('all')}><Icon n="download" />Download list</button><button type="button" className="btn" disabled={!c.arrived} onClick={() => void download('arrived')}><Icon n="download" />Who came ({c.arrived})</button></span>}
    </section>
    <section className="card">
      <ListToolbar tabs={TABS.map(([k, l, f]) => [k, l, base.filter(f).length])} value={tab[0]} onChange={(v) => set('who', v)} q={st.find} setQ={(v) => set('find', v)} placeholder="Search by name, email or organisation" />
      <DataTable id="apply-checkin" rows={shown} total={base.length} rowKey={(p) => p.id} columns={columns} initialSort={{ key: 'kind', dir: 'asc' }}
        rowMenu={(p) => [
          ...(expected(p) ? [p.checkedInAt ? { label: 'Undo check-in', icon: 'undo', run: () => void arrive(p, false) } : { label: 'Check in', icon: 'checkcircle', run: () => void arrive(p, true), quick: true }] : []),
          ...(mayGuests && p.kind === 'guest' && p.approval !== 'approved' ? [{ label: 'Approve', icon: 'check', run: () => void decide([p], 'approved'), quick: pending(p) }] : []),
          ...(mayGuests && pending(p) ? [{ label: 'Decline', icon: 'eyeoff', run: () => void decide([p], 'declined') }] : []),
          ...(mayGuests && p.kind === 'guest' ? [{ label: 'Remove guest', icon: 'undo', danger: true, sep: true, run: () => void remove(p) }] : []),
        ]}
        actions={[
          ...(mayMail && !d.blocked ? [{ label: 'Send check-in email', icon: 'send', applies: canInvite, why: () => 'Already emailed, can’t come, or not expected', run: async (rows: Person[]) => setDialog({ kind: 'send', mail: 'invite', rows }) },
            { label: 'Remind', icon: 'bell', applies: canRemind, why: () => 'Only people who were emailed, have not answered and were not reminded', run: async (rows: Person[]) => setDialog({ kind: 'send', mail: 'reminder', rows }) }] : []),
          ...(mayGuests ? [{ label: 'Approve guests', icon: 'check', applies: (p: Person) => p.kind === 'guest' && p.approval !== 'approved', run: async (rows: Person[]) => decide(rows, 'approved') },
            { label: 'Decline guests', icon: 'eyeoff', applies: (p: Person) => p.kind === 'guest' && p.approval !== 'declined', run: async (rows: Person[]) => decide(rows, 'declined') }] : []),
        ]}
        empty={<EmptyState icon="users" text={all.length ? 'No one matches' : 'No one expected yet'} sub={all.length ? undefined : 'Selected participants show here once their decision is approved. Guests show once they register or you add them.'}
          onClear={all.length ? () => { set('who', 'all'); set('find', ''); } : undefined} />} />
    </section>
    {dialog?.kind === 'event' && <EventDialog callId={callId} tz={tz} ev={ev} onClose={close} onDone={() => void done('Event saved.')} />}
    {dialog?.kind === 'guest' && <GuestDialog callId={callId} onClose={close} onDone={() => void done('Guest added. They get their check-in email with the others.')} />}
    {dialog?.kind === 'link' && <LinkDialog callId={callId} which={dialog.which} ev={ev} title={d.call.title} onClose={close} onChanged={() => void load()} onEdit={() => setDialog({ kind: 'event' })} />}
    {dialog?.kind === 'send' && <SendDialog callId={callId} mail={dialog.mail} rows={dialog.rows ?? (dialog.mail === 'invite' ? toInvite : toRemind)} all={!dialog.rows} onClose={close}
      onDone={(n, skipped) => void done(`Sending ${n} email${n === 1 ? '' : 's'}.${skipped ? ` ${skipped} left out.` : ''}`)} />}
    {dialog?.kind === 'desk' && <CheckInDesk callId={callId} initial={d} onClose={() => { close(); void load(); }} />}
    {dialog?.kind === 'scan' && <Scanner callId={callId} data={d} onClose={() => { close(); void load(); }} reload={load} />}
  </>;
}

/** Event details and settings. */
function EventDialog({ callId, tz, ev, onClose, onDone }: { callId: string; tz: string; ev: Ev | null; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ date: ev?.date ?? '', time: ev?.time ?? '09:00', venue: ev?.venue ?? '', address: ev?.address ?? '', mapUrl: ev?.mapUrl ?? '', autoSend: ev?.autoSend ?? false,
    guestsOpen: ev?.guestsOpen ?? false, guestsApprove: ev?.guestsApprove ?? true, guestsLimit: ev?.guestsLimit ? String(ev.guestsLimit) : '', selfCheckIn: ev?.selfCheckIn ?? true });
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const on = <K extends keyof typeof f>(k: K) => (v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  async function save() {
    setBusy(true); setError('');
    try { await put(`/apply/calls/${callId}/checkin/event`, { ...f, guestsLimit: f.guestsLimit ? Number(f.guestsLimit) : null }); onDone(); }
    catch (e) { setError(errText(e)); setBusy(false); }
  }
  const box = (k: 'autoSend' | 'guestsOpen' | 'guestsApprove' | 'selfCheckIn', label: string, hint: string, disabled = false) =>
    <label className="cki-check"><input type="checkbox" checked={f[k]} disabled={disabled} onChange={(e) => on(k)(e.target.checked)} /><span><b>{label}</b><small>{hint}</small></span></label>;
  return <Modal title={ev ? 'Edit the event' : 'Set up the event'} onClose={() => !busy && onClose()} footer={<><button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
    <button type="button" className="btn btn-primary" disabled={busy || !f.date || !f.time || f.venue.trim().length < 2} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button></>}>
    <div className="modal-b stack">
      <div className="cki-grid2">
        <label className="field"><span>Date</span><input className="input" type="date" value={f.date} onChange={(e) => on('date')(e.target.value)} /></label>
        <label className="field"><span>Start time</span><input className="input" type="time" value={f.time} onChange={(e) => on('time')(e.target.value)} /></label>
      </div>
      <small className="muted">Time zone: {tz} (the call’s).</small>
      <label className="field"><span>Hotel or venue</span><input className="input" maxLength={160} value={f.venue} onChange={(e) => on('venue')(e.target.value)} placeholder="e.g. Hotel name, Marrakech" /></label>
      <label className="field"><span>Address <em className="muted">(optional)</em></span><input className="input" maxLength={300} value={f.address} onChange={(e) => on('address')(e.target.value)} /></label>
      <label className="field"><span>Map link <em className="muted">(optional, https://)</em></span><input className="input" type="url" maxLength={500} value={f.mapUrl} onChange={(e) => on('mapUrl')(e.target.value)} /></label>
      <fieldset className="cki-fs"><legend>Check-in email</legend>
        {box('autoSend', 'Send it automatically 48 hours before the start', 'To every selected participant and approved guest, once. Off: you send it with “Send check-in email now”.')}</fieldset>
      <fieldset className="cki-fs"><legend>Guests</legend>
        {box('guestsOpen', 'Guests can register with the private link', 'Share the link yourself. It is not on the website. Registration closes when the event starts.')}
        {box('guestsApprove', 'Approve each guest before they get a QR code', 'Off: guests are accepted at once.', !f.guestsOpen)}
        <label className="field cki-limit"><span>Most guests <em className="muted">(optional)</em></span><input className="input" type="number" min={1} max={5000} disabled={!f.guestsOpen} value={f.guestsLimit} onChange={(e) => on('guestsLimit')(e.target.value)} /></label></fieldset>
      <fieldset className="cki-fs"><legend>At the venue</legend>
        {box('selfCheckIn', 'People can check themselves in', 'On the event day only: they scan the venue’s QR code (print it from “Venue check-in”) and type the email they were invited with.')}</fieldset>
      {error && <p className="cki-error" role="alert">{error}</p>}
    </div></Modal>;
}

function GuestDialog({ callId, onClose, onDone }: { callId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: '', email: '', phone: '', organization: '', lang: 'en' }); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const field = (k: 'name' | 'email' | 'phone' | 'organization', label: string, type = 'text', max = 160) => <label className="field"><span>{label}</span><input className="input" type={type} maxLength={max} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  async function save() { setBusy(true); setError(''); try { await post(`/apply/calls/${callId}/checkin/guests`, f); onDone(); } catch (e) { setError(errText(e)); setBusy(false); } }
  return <Modal size="sm" title="Add a guest" onClose={() => !busy && onClose()} footer={<><button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
    <button type="button" className="btn btn-primary" disabled={busy || f.name.trim().length < 2 || !f.email.includes('@')} onClick={() => void save()}>{busy ? 'Adding…' : 'Add guest'}</button></>}>
    <div className="modal-b stack">
      {field('name', 'Full name', 'text', 120)}{field('email', 'Email', 'email', 200)}{field('phone', 'Phone (optional)', 'tel', 40)}{field('organization', 'Organisation (optional)')}
      <label className="field"><span>Language of their emails</span><select className="select" value={f.lang} onChange={(e) => setF({ ...f, lang: e.target.value })}>{Object.entries(LANG).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <small className="muted">Added guests are approved. They get the check-in email with everyone else.</small>
      {error && <p className="cki-error" role="alert">{error}</p>}
    </div></Modal>;
}

const svgOf = (text: string) => { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 6, margin: 2, scalable: true }); };

/** The guest registration link, or the venue's self check-in code: copy, print as a poster, or replace. */
function LinkDialog({ callId, which, ev, title, onClose, onChanged, onEdit }: { callId: string; which: 'guest' | 'venue'; ev: Ev; title: string; onClose: () => void; onChanged: () => void; onEdit: () => void }) {
  const toast = useToast(); const [busy, setBusy] = useState(false);
  const url = ev.links[which], live = which === 'guest' ? ev.guestsOpen : ev.selfCheckIn;
  const svg = useMemo(() => svgOf(url), [url]);
  const words = which === 'guest'
    ? { title: 'Guest registration', head: ['Register as a guest', 'Inscription des invités', 'تسجيل الضيوف'], text: 'Share this link with the people you want to invite as guests. It is not on the website. Anyone with the link can register until the event starts.' }
    : { title: 'Venue check-in', head: ['Check in here', 'Enregistrez-vous ici', 'سجّل حضورك هنا'], text: 'Print this QR code for the welcome desk. On the event day, people scan it and type the email they were invited with.' };
  function poster() {
    const w = window.open('', '_blank'); if (!w) { toast('Allow pop-ups to print the poster.', true); return; }
    const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(words.title)}</title><style>body{margin:0;font:18px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#111;text-align:center}
main{padding:48px 32px}h1{font-size:40px;margin:0 0 6px}h2{font-size:28px;margin:0 0 4px;font-weight:600}p{margin:6px 0;color:#444}.qr{width:420px;max-width:80vw;margin:28px auto}.qr svg{width:100%;height:auto}@page{size:A4;margin:12mm}</style></head>
<body><main><p>${esc(title)}</p>${words.head.map((h, i) => (i ? `<h2${i === 2 ? ' dir="rtl"' : ''}>${esc(h)}</h2>` : `<h1>${esc(h)}</h1>`)).join('')}<div class="qr">${svg}</div><p>${which === 'venue' ? 'Scan · Scannez · امسح' : esc(url)}</p></main></body></html>`);
    w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
  }
  async function renew() {
    if (!confirm(`Make a new ${which === 'guest' ? 'registration link' : 'venue code'}? The old one stops working at once, including printed posters.`)) return;
    setBusy(true); try { await post(`/apply/calls/${callId}/checkin/links/${which}`, {}); toast('New link made. The old one no longer works.'); onChanged(); } catch (e) { toast(errText(e), true); } finally { setBusy(false); }
  }
  return <Modal size="sm" title={words.title} onClose={onClose} footer={<><button type="button" className="btn" disabled={busy} onClick={() => void renew()}>Make a new link</button><button type="button" className="btn btn-primary" onClick={onClose}>Done</button></>}>
    <div className="modal-b stack">
      {!live && <div className="cki-off"><b>Off.</b> {which === 'guest' ? 'Guests can’t register yet.' : 'Self check-in is not open.'} <button type="button" className="btn btn-sm" onClick={onEdit}>Turn on in event settings</button></div>}
      <p className="cki-note">{words.text}</p>
      <div className="cki-qr" role="img" aria-label="QR code" dangerouslySetInnerHTML={{ __html: svg }} />
      <div className="cki-url"><input className="input" readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label="Link" />
        <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(url).then(() => toast('Link copied.'), () => toast('Copy the link from the box.', true))}>Copy</button></div>
      <button type="button" className="btn" onClick={poster}><Icon n="qr" />Print poster</button>
    </div></Modal>;
}

/** The last step before check-in emails or reminders go out: how many, in which languages, and the email itself. */
function SendDialog({ callId, mail, rows, all, onClose, onDone }: { callId: string; mail: 'invite' | 'reminder'; rows: Person[]; all: boolean; onClose: () => void; onDone: (n: number, skipped: number) => void }) {
  const langs = ['en', 'fr', 'ar'].map((l) => [l, rows.filter((r) => (LANG[r.lang] ? r.lang : 'en') === l).length] as const).filter(([, n]) => n);
  const [lang, setLang] = useState<string>(langs[0]?.[0] ?? 'en'); const [pv, setPv] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  useEffect(() => { let on = true; setPv(null); api<Preview>(`/apply/calls/${callId}/checkin/preview?kind=${mail}&lang=${lang}`).then((x) => { if (on) setPv(x); }).catch((e) => { if (on) setError(errText(e)); }); return () => { on = false; }; }, [callId, lang, mail]);
  async function go() {
    setBusy(true); setError('');
    try { const r = await post<{ queued: number; skipped: number }>(`/apply/calls/${callId}/checkin/${mail === 'invite' ? 'send' : 'remind'}`, all ? { all: true } : { ids: rows.map((p) => p.id) }); onDone(r.queued, r.skipped); }
    catch (e) { setError(errText(e)); setBusy(false); }
  }
  return <Modal title={`${mail === 'invite' ? 'Send the check-in email to' : 'Remind'} ${people(rows.length)}?`} onClose={() => !busy && onClose()} footer={<><button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
    <button type="button" className="btn btn-primary" disabled={busy || !pv || !rows.length} onClick={() => void go()}>{busy ? 'Sending…' : `Send to ${people(rows.length)}`}</button></>}>
    <div className="modal-b stack">
      <p className="cki-note">{mail === 'invite' ? 'Each person gets one email in their language, with a private link to confirm and their QR code. Nobody gets it twice.' : 'Only people who got the check-in email and have not answered. Each person can be reminded once.'}</p>
      {langs.length > 1 && <div className="cki-langs" role="group" aria-label="Preview language">{langs.map(([l, n]) => <button key={l} type="button" aria-pressed={lang === l} className={`btn btn-sm${lang === l ? ' on' : ''}`} onClick={() => setLang(l)}>{LANG[l]} ({n})</button>)}</div>}
      {pv ? <><div className="cki-subject"><span>Subject</span><b dir="auto">{pv.subject}</b><Link to={`/studio/apply/calls/${callId}/emails?tab=templates`}>Edit text</Link></div>
        {pv.html ? <iframe className="cki-mail" title="How the email will look" sandbox="" srcDoc={pv.html} /> : <pre className="cki-mail" dir="auto">{pv.text}</pre>}</> : !error && <div className="skeleton" style={{ height: 380 }} />}
      {error && <p className="cki-error" role="alert">{error}</p>}
    </div></Modal>;
}

type ScanRes = { result: 'ok' | 'already' | 'not_approved' | 'not_selected' | 'other_event' | 'unknown' | 'error'; person?: { id: string; name: string; kind: string; organization: string; rsvp: string; checkedInAt: string | null }; event?: string; message?: string };
const RESULT: Record<ScanRes['result'], [string, 'ok' | 'warn' | 'bad']> = {
  ok: ['Checked in', 'ok'], already: ['Already checked in', 'warn'], not_approved: ['Guest not approved', 'bad'], not_selected: ['No longer selected', 'bad'],
  other_event: ['This code is for another event', 'bad'], unknown: ['Not a check-in code for this event', 'bad'], error: ['Could not check in', 'bad'],
};

/** The door: the camera reads QR codes (the browser's own reader where there is one, else jsQR), each read checks the
 *  person in at once and shows the result in large type. A name search covers people without their code. */
function Scanner({ callId, data, onClose, reload }: { callId: string; data: Data; onClose: () => void; reload: () => Promise<void> }) {
  const toast = useToast();
  const video = useRef<HTMLVideoElement>(null); const canvas = useRef<HTMLCanvasElement>(null); const search = useRef<HTMLInputElement>(null);
  const [cam, setCam] = useState<'starting' | 'on' | 'off'>('starting'); const [camErr, setCamErr] = useState('');
  const [res, setRes] = useState<ScanRes | null>(null); const [find, setFind] = useState('');
  const last = useRef({ code: '', at: 0 }); const busy = useRef(false);
  const tz = data.call.timeZone;
  const handle = useCallback(async (code: string) => {
    const now = Date.now();
    if (busy.current || (code === last.current.code && now - last.current.at < 5000)) return;
    last.current = { code, at: now }; busy.current = true;
    try { const r = await post<ScanRes>(`/apply/calls/${callId}/checkin/scan`, { code }); setRes(r); navigator.vibrate?.(r.result === 'ok' ? 90 : [70, 60, 70]); void reload(); }
    catch (e) { setRes({ result: 'error', message: errText(e) }); }
    finally { setTimeout(() => { busy.current = false; }, 1200); }
  }, [callId, reload]);
  useEffect(() => {
    let stop = false, timer = 0, stream: MediaStream | null = null;
    type Detector = { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
    const Native = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    let det: Detector | null = null; try { det = Native ? new Native({ formats: ['qr_code'] }) : null; } catch { det = null; }
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setCam('off'); setCamErr('This browser can’t use the camera here. Use the name search.'); return; }
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }); }
      catch { setCam('off'); setCamErr('The camera is not available. Allow camera access for Studio in the browser, or use the name search.'); return; }
      if (stop) { stream.getTracks().forEach((t) => t.stop()); return; }
      const v = video.current!; v.srcObject = stream; await v.play().catch(() => {}); setCam('on');
      const tick = async () => {
        if (stop) return;
        if (!busy.current && v.readyState >= 2 && v.videoWidth) {
          let code: string | null = null;
          if (det) { try { code = (await det.detect(v))[0]?.rawValue ?? null; } catch { det = null; } }
          else {
            const c = canvas.current!, w = Math.min(720, v.videoWidth), hh = Math.round((v.videoHeight * w) / v.videoWidth);
            c.width = w; c.height = hh; const ctx = c.getContext('2d', { willReadFrequently: true })!; ctx.drawImage(v, 0, 0, w, hh);
            code = jsQR(ctx.getImageData(0, 0, w, hh).data, w, hh, { inversionAttempts: 'dontInvert' })?.data ?? null;
          }
          if (code) await handle(code);
        }
        timer = window.setTimeout(() => void tick(), 180);
      };
      void tick();
    })();
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [handle]);
  useEffect(() => { if (cam === 'off') search.current?.focus(); }, [cam]);   // no camera: the name search is the way in
  const q = find.trim().toLowerCase();
  const matches = q.length >= 2 ? data.people.filter((p) => expected(p) && `${p.name} ${p.email} ${p.organization}`.toLowerCase().includes(q)).slice(0, 6) : [];
  async function byHand(p: Person) {
    try { await put(`/apply/calls/${callId}/checkin/people/${p.id}`, { arrived: true }); setRes({ result: p.checkedInAt ? 'already' : 'ok', person: { ...p, checkedInAt: p.checkedInAt ?? new Date().toISOString() } }); setFind(''); void reload(); }
    catch (e) { toast(errText(e), true); }
  }
  const tone = res ? RESULT[res.result][1] : null;
  return <Modal wide title={<>Scan QR codes <span className="cki-count">{data.counts.arrived} of {data.counts.expected} arrived</span></>} onClose={onClose}
    footer={<button type="button" className="btn btn-primary" onClick={onClose}>Done</button>}>
    <div className="modal-b cki-scan">
      <div className={`cki-cam${cam === 'on' ? ' is-on' : ''}`}>
        <video ref={video} muted playsInline aria-label="Camera" />
        <canvas ref={canvas} hidden />
        {cam === 'on' && <span className="cki-frame" aria-hidden="true" />}
        {cam === 'starting' && <p className="cki-cam-msg">Starting the camera…</p>}
        {cam === 'off' && <p className="cki-cam-msg">{camErr}</p>}
      </div>
      <div className="cki-side">
        <div className={`cki-res${tone ? ` is-${tone}` : ''}`} role="status" aria-live="assertive">
          {res ? <><b>{RESULT[res.result][0]}</b>
            {res.person && <span className="cki-res-name">{res.person.name}</span>}
            {res.person && <small>{res.person.kind === 'guest' ? 'Guest' : 'Participant'}{res.person.organization ? ` · ${res.person.organization}` : ''}</small>}
            {res.result === 'already' && res.person?.checkedInAt && <small>at {at(res.person.checkedInAt, tz)}</small>}
            {res.result === 'ok' && res.person?.rsvp === 'not_coming' && <small>Had said they can’t come.</small>}
            {res.result === 'other_event' && res.event && <small>{res.event}</small>}
            {res.message && <small>{res.message}</small>}</>
            : <><b>Ready</b><small>Hold the person’s QR code in front of the camera.</small></>}
        </div>
        <label className="field"><span>No code? Find by name</span><input ref={search} className="input" type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name, email or organisation" /></label>
        {matches.length > 0 && <ul className="cki-matches">{matches.map((p) => <li key={p.id}><span><b>{p.name}</b><small>{p.kind === 'guest' ? 'Guest' : 'Participant'}{p.organization ? ` · ${p.organization}` : ''}</small></span>
          {p.checkedInAt ? <em>In at {at(p.checkedInAt, tz)}</em> : <button type="button" className="btn btn-sm btn-primary" onClick={() => void byHand(p)}>Check in</button>}</li>)}</ul>}
      </div>
    </div></Modal>;
}
