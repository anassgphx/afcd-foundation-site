// Applications → Follow-up → one programme: what selected people are asked, from the selection email to the end of the
// programme. Plan (the forms in order), Groups, Answers and Analytics. Nothing is emailed until a form is turned on.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, del, post, postDownload, put } from '../api.ts';
import { Icon, Link, Modal, useCan, useToast } from '../ui.tsx';
import { TableSkeleton, useUrlState } from '../DataTable.tsx';
import { Attention, Empty } from './kit.tsx';
import { Menu } from './Menu.tsx';
import { FormEditor } from './FollowUpForm.tsx';
import { AnswersView, GroupsView } from './FollowUpPeople.tsx';
import { FollowUpAnalytics } from './FollowUpAnalytics.tsx';
import { audience, at, dayText, errText, KIND, LANGS, people, plural, t, whenText, type FForm, type FView, type Kind, type Lang, type Thumb } from './followup-types.ts';
import './followup.css';

export type Act = { d: FView; can: { plan: boolean; mail: boolean; export: boolean }; base: string; reload: () => Promise<void>; run: (fn: () => Promise<unknown>, done?: string) => Promise<boolean>; undo: (text: string, fn: () => Promise<unknown>) => void; open: (x: Dialog) => void };
export type Dialog = null | { k: 'edit'; id: string; fresh?: boolean } | { k: 'add'; kind?: Kind } | { k: 'dates' } | { k: 'send'; id: string; mail: 'send' | 'remind'; people?: string[]; who?: string } | { k: 'qr'; id: string } | { k: 'page'; id: string } | { k: 'del'; id: string };
const VIEWS = [['plan', 'Plan'], ['groups', 'Groups'], ['answers', 'Answers'], ['analytics', 'Analytics']] as const;

export function ProgrammeFollowUp({ callId }: { callId: string }) {
  const can = useCan(), toast = useToast(), base = `/apply/calls/${callId}/follow-up`;
  const [d, setD] = useState<FView | null>(null); const [error, setError] = useState('');
  const [st, set] = useUrlState({ view: 'plan', form: '', by: 'group', show: 'overview' });
  const [dialog, open] = useState<Dialog>(null); const [undo, setUndo] = useState<{ text: string; fn: () => Promise<unknown> } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const reload = useCallback(() => api<FView>(base).then((x) => { setD(x); setError(''); }).catch((e) => setError(errText(e))), [base]);
  useEffect(() => { void reload(); return () => clearTimeout(timer.current); }, [reload]);
  const sending = !!d?.forms.some((f) => f.sending);
  useEffect(() => { if (!sending) return; const h = setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, 15_000); return () => clearInterval(h); }, [sending, reload]);
  if (!d) return error ? <Attention tone="bad" icon="alert" title="This programme could not be loaded" action={<button type="button" className="btn btn-sm" onClick={() => void reload()}>Try again</button>}>{error}</Attention> : <div className="card"><TableSkeleton /></div>;
  const act: Act = { d, base, reload, open, can: { plan: can('apply.call.manage'), mail: can('apply.message'), export: can('apply.export') },
    run: async (fn, done) => { try { await fn(); if (done) toast(done); await reload(); return true; } catch (e) { toast(errText(e), true); return false; } },
    undo: (text, fn) => { clearTimeout(timer.current); setUndo({ text, fn }); timer.current = setTimeout(() => setUndo(null), 10_000); } };
  const f = dialog && 'id' in dialog ? d.forms.find((x) => x.id === dialog.id) : undefined, close = () => open(null);
  const facts = [people(d.people.length), d.groups.length ? plural(d.groups.length, 'group') : '', plural(d.forms.length, 'form')].filter(Boolean);
  return <div className="fo">
    <header className="fo-head"><ProgrammeLogo thumb={d.call.thumb} /><div><nav aria-label="Back"><Link to="/studio/apply/follow-up"><Icon n="chev" />All programmes</Link></nav><h1 dir="auto">{d.call.title}</h1><p>{facts.join(', ')}</p></div></header>
    <div className="fo-bar">
      <div className="seg" role="group" aria-label="Follow-up">{VIEWS.map(([k, l]) => <button key={k} type="button" className={st.view === k ? 'on' : ''} aria-pressed={st.view === k} onClick={() => set('view', k)}>{l}</button>)}</div>
      <span className="fo-grow" />
      {act.can.export && d.forms.length > 0 && <button type="button" className="btn" onClick={() => void postDownload(`${base}/export`, {}).catch((e) => toast(errText(e), true))}><Icon n="download" />Excel</button>}
      {act.can.plan && st.view === 'plan' && d.forms.length > 0 && <AddMenu act={act} />}
    </div>
    {st.view === 'groups' ? <GroupsView act={act} /> : st.view === 'answers' ? <AnswersView act={act} form={st.form} setForm={(x) => set('form', x)} />
      : st.view === 'analytics' ? <FollowUpAnalytics base={base} by={st.by} setBy={(x) => set('by', x)} show={st.show} setShow={(x) => set('show', x)} /> : <Plan act={act} toAnswers={(id) => { set('form', id); set('view', 'answers'); }} />}
    {dialog?.k === 'add' && <AddDialog act={act} kind={dialog.kind ?? 'session'} onClose={close} />}
    {dialog?.k === 'dates' && <DatesDialog act={act} onClose={close} />}
    {dialog?.k === 'edit' && f && <FormEditor key={f.id} act={act} f={f} onClose={close} />}
    {dialog?.k === 'send' && f && <SendDialog act={act} f={f} mail={dialog.mail} only={dialog.people} who={dialog.who} onClose={close} />}
    {dialog?.k === 'qr' && f && <QrDialog act={act} f={f} onClose={close} />}
    {dialog?.k === 'page' && f && <PageDialog act={act} f={f} onClose={close} />}
    {dialog?.k === 'del' && f && <DeleteForm act={act} f={f} onClose={close} />}
    {undo && <div className="fo-undo" role="status"><span>{undo.text}</span><button type="button" onClick={() => { const fn = undo.fn; setUndo(null); void act.run(fn, 'Restored.'); }}>Undo</button></div>}
  </div>;
}

export function ProgrammeLogo({ thumb }: { thumb: Thumb }) {
  return <span className="fo-logo">{thumb ? <img src={thumb.url} alt="" className={thumb.kind} /> : <Icon n="users" />}</span>;
}

// ---------------------------------------------------------------- the plan
function AddMenu({ act }: { act: Act }) {
  return <Menu button={{ className: 'btn btn-primary', children: <><Icon n="plus" />Add a form</> }} label="Add a form">
    {(Object.keys(KIND) as Kind[]).map((k) => <button key={k} type="button" role="menuitem" onClick={() => act.open({ k: 'add', kind: k })}><Icon n={KIND[k].icon} style={{ color: KIND[k].colour }} /><span className="fo-mi"><b>{KIND[k].label}</b><small>{KIND[k].help}</small></span></button>)}
  </Menu>;
}
function Plan({ act, toAnswers }: { act: Act; toAnswers: (id: string) => void }) {
  const { d, can, run, base } = act, { startDate: s, endDate: e } = d.dates;
  const dates = <section className="card fo-dates"><Icon n="calendar" /><div><b>{s || e ? `${s ? dayText(s) : 'First day not set'} → ${e ? dayText(e) : 'last day not set'}` : 'When does the programme take place?'}</b>
    {!(s && e) && <small>Studio needs the first and last day to send forms “before” and “after” by itself.</small>}</div>
    {can.plan && <button type="button" className="btn btn-sm" onClick={() => act.open({ k: 'dates' })}>{s || e ? 'Change dates' : 'Set the dates'}</button>}</section>;
  if (!d.forms.length) return <>{dates}<Empty icon="log" tone="violet" title="No form yet" action={can.plan && <span className="fo-acts"><button type="button" className="btn btn-primary" onClick={() => void run(async () => { for (const kind of ['logistics', 'pre', 'session', 'post']) await post(`${base}/forms`, { kind }); }, 'Four forms added. They stay off until you turn them on.')}>Start with the usual four</button><AddMenu act={act} /></span>}>
    Logistics, a pre-evaluation, one session evaluation and a post-evaluation, each with a few questions you can change. Nothing is sent until you turn a form on.</Empty></>;
  const move = (i: number, by: number) => { const ids = d.forms.map((f) => f.id); [ids[i], ids[i + by]] = [ids[i + by], ids[i]]; void run(() => put(`${base}/order`, { forms: ids })); };
  return <>{dates}
    {!d.people.length && <Attention tone="info" icon="users" title="Nobody is selected yet">People appear here as soon as they are selected. You can prepare the forms now.</Attention>}
    {!d.mailReady && <Attention tone="warn" icon="mail" title="Emails can’t be sent now">Email sending isn’t set up. An administrator can set it up in Inbox → Settings.</Attention>}
    <ol className="fo-plan">{d.forms.map((f, i) => <FormRow key={f.id} act={act} f={f} up={i > 0 ? () => move(i, -1) : undefined} down={i < d.forms.length - 1 ? () => move(i, 1) : undefined} toAnswers={() => toAnswers(f.id)} />)}</ol></>;
}
const STATUS = { draft: ['Draft', 'neutral'], live: ['On', 'ok'], closed: ['Closed', 'neutral'] } as const;

function FormRow({ act, f, up, down, toAnswers }: { act: Act; f: FForm; up?: () => void; down?: () => void; toAnswers: () => void }) {
  const { d, can, run, base } = act, k = KIND[f.kind], url = `${base}/forms/${f.id}`, name = t(f.title), pair = d.forms.find((x) => x.id === f.pairId);
  const status = (s: string, msg: string) => void run(() => put(`${url}/status`, { status: s }), msg);
  const n = f.questions.length + f.repeated.length;
  const facts = [f.auto ? `Sent by itself: ${whenText(f).replace(/^./, (x) => x.toLowerCase())}` : f.timing.on === 'manual' ? 'Sent when you press Send' : `Planned: ${whenText(f).replace(/^./, (x) => x.toLowerCase())}, you send it`, audience(f, d.groups), plural(n, 'question')];
  const note = f.sending ? `${plural(f.sending, 'email')} being sent…` : f.failed ? `${plural(f.failed, 'email')} could not be sent` : f.auto && f.dateMissing ? f.dateMissing : f.auto && f.status === 'draft' ? 'Turn it on, or nothing is sent' : '';
  return <li className="card fo-row" style={{ '--k': k.colour } as React.CSSProperties}>
    <span className="fo-kind"><Icon n={k.icon} /></span>
    <div className="fo-main"><div className="fo-t"><button type="button" className="fo-name" onClick={() => act.open({ k: can.plan ? 'edit' : 'page', id: f.id })}><bdi>{name}</bdi></button><span className={`apo-pill apo-t-${STATUS[f.status][1]}`}>{STATUS[f.status][0]}</span></div>
      <p>{!name.startsWith(k.label) && <><b>{k.label}</b> · </>}{facts.join(' · ')}</p>{pair && <p>Compared with “<bdi>{t(pair.title)}</bdi>”</p>}{note && <p className="fo-warn">{note}</p>}</div>
    {f.status !== 'draft' ? <button type="button" className="fo-count" onClick={toAnswers} title="See the answers"><b>{f.answered}<small> / {f.asked}</small></b><span className="fo-meter"><i style={{ width: `${f.asked ? (f.answered / f.asked) * 100 : 0}%` }} /></span><small>answered</small></button> : <span className="fo-count is-off"><small>for {people(f.asked)}</small></span>}
    <div className="fo-acts">
      {f.status === 'draft' && can.plan && <button type="button" className="btn" onClick={() => status('live', `“${name}” is on.${f.auto ? ' Its email goes out by itself.' : ' Nothing is emailed until you press Send.'}`)}>Turn on</button>}
      {f.status === 'live' && can.mail && f.toInvite > 0 && <button type="button" className="btn btn-primary" onClick={() => act.open({ k: 'send', id: f.id, mail: 'send' })}><Icon n="send" />Send</button>}
      {f.status === 'live' && can.mail && !f.toInvite && f.toRemind > 0 && <button type="button" className="btn" onClick={() => act.open({ k: 'send', id: f.id, mail: 'remind' })}><Icon n="bell" />Remind {f.toRemind}</button>}
      <Menu float button={{ className: 'btn btn-ghost icon-btn', 'aria-label': `More actions for ${name}`, children: '⋯' }} label={`Actions for ${name}`}>
        {can.plan && <button type="button" role="menuitem" onClick={() => act.open({ k: 'edit', id: f.id })}><Icon n="edit" />Edit</button>}
        <button type="button" role="menuitem" onClick={() => act.open({ k: 'page', id: f.id })}><Icon n="eye" />Preview</button>
        {f.qrOpen && <button type="button" role="menuitem" onClick={() => act.open({ k: 'qr', id: f.id })}><Icon n="qr" />QR code for the room</button>}
        {f.status === 'live' && can.mail && f.toRemind > 0 && f.toInvite > 0 && <button type="button" role="menuitem" onClick={() => act.open({ k: 'send', id: f.id, mail: 'remind' })}><Icon n="bell" />Remind {people(f.toRemind)}</button>}
        {can.plan && <>
          <button type="button" role="menuitem" onClick={() => void run(() => post(`${url}/duplicate`), 'Copy added below.')}><Icon n="layers" />Duplicate</button>
          {up && <button type="button" role="menuitem" onClick={up}><Icon n="chev" style={{ transform: 'rotate(-90deg)' }} />Move up</button>}
          {down && <button type="button" role="menuitem" onClick={down}><Icon n="chev" style={{ transform: 'rotate(90deg)' }} />Move down</button>}
          {f.status === 'live' && (f.answered || f.invited ? <button type="button" role="menuitem" onClick={() => status('closed', 'Closed. People can no longer answer.')}><Icon n="lock" />Stop answers</button> : <button type="button" role="menuitem" onClick={() => status('draft', 'Turned off.')}><Icon n="eyeoff" />Turn off</button>)}
          {f.status === 'closed' && <button type="button" role="menuitem" onClick={() => status('live', 'Open again.')}><Icon n="undo" />Open again</button>}
          <button type="button" role="menuitem" className="fo-danger" onClick={() => act.open({ k: 'del', id: f.id })}><Icon n="x" />Delete</button></>}
      </Menu>
    </div></li>;
}

// ---------------------------------------------------------------- dialogs
function Foot({ onClose, busy, label, onGo, danger, off }: { onClose: () => void; busy: boolean; label: string; onGo: () => void; danger?: boolean; off?: boolean }) {
  return <><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy || off} onClick={onGo}>{busy ? 'One moment…' : label}</button></>;
}
function AddDialog({ act, kind: k0, onClose }: { act: Act; kind: Kind; onClose: () => void }) {
  const [kind, setKind] = useState(k0), [title, setTitle] = useState(''), [date, setDate] = useState(''), [both, setBoth] = useState(false), [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); let id = '';
    const ok = await act.run(async () => { const r = await post<{ ids: string[] }>(`${act.base}/forms`, { kind, ...(title.trim() ? { title: title.trim() } : {}), ...(kind === 'session' ? { both, ...(date ? { date } : {}) } : {}) }); id = r.ids[0]; });
    setBusy(false); if (ok) act.open({ k: 'edit', id }); };
  return <Modal size="sm" title="Add a form" onClose={onClose} footer={<Foot onClose={onClose} busy={busy} label="Add" onGo={() => void go()} />}>
    <form className="modal-b stack" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <div className="fo-kinds" role="radiogroup" aria-label="Type">{(Object.keys(KIND) as Kind[]).map((x) => <label key={x} className={x === kind ? 'on' : ''} style={{ '--k': KIND[x].colour } as React.CSSProperties}><input type="radio" name="kind" checked={x === kind} onChange={() => setKind(x)} /><Icon n={KIND[x].icon} /><span><b>{KIND[x].label}</b><small>{KIND[x].help}</small></span></label>)}</div>
      <label className="field"><span>Name <em>(optional)</em></span><input className="input" value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'session' ? 'e.g. Leadership workshop' : KIND[kind].label} /></label>
      {kind === 'session' && <><label className="field"><span>Day of the session <em>(optional)</em></span><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <Check on={both} set={setBoth} title="Ask before and after this session" text="Adds two forms, so you can see what the session changed." /></>}
      <button type="submit" hidden />
    </form></Modal>;
}
export function Check({ on, set, title, text, disabled }: { on: boolean; set: (v: boolean) => void; title: string; text?: ReactNode; disabled?: boolean }) {
  return <label className="fo-check"><input type="checkbox" checked={on} disabled={disabled} onChange={(e) => set(e.target.checked)} /><span><b>{title}</b>{text && <small>{text}</small>}</span></label>;
}
function DatesDialog({ act, onClose }: { act: Act; onClose: () => void }) {
  const [s, setS] = useState(act.d.dates.startDate ?? ''), [e, setE] = useState(act.d.dates.endDate ?? ''), [busy, setBusy] = useState(false);
  const wait = act.d.forms.filter((f) => f.auto && f.status === 'live' && (f.timing.on === 'before' || f.timing.on === 'after')).length;
  const go = async () => { setBusy(true); const ok = await act.run(() => put(`${act.base}/dates`, { startDate: s || null, endDate: e || null }), 'Dates saved.'); setBusy(false); if (ok) onClose(); };
  return <Modal size="sm" title="Programme dates" onClose={onClose} footer={<Foot onClose={onClose} busy={busy} label="Save" onGo={() => void go()} />}><div className="modal-b stack">
    <div className="fo-two"><label className="field"><span>First day</span><input className="input" type="date" value={s} max={e || undefined} onChange={(x) => setS(x.target.value)} /></label><label className="field"><span>Last day</span><input className="input" type="date" value={e} min={s || undefined} onChange={(x) => setE(x.target.value)} /></label></div>
    {wait > 0 && <p className="fo-warn">{plural(wait, 'form')} that {wait === 1 ? 'is' : 'are'} on and sent by themselves will follow the new dates. If the moment has already passed, the email goes out within a minute.</p>}
  </div></Modal>;
}
function SendDialog({ act, f, mail, only, who, onClose }: { act: Act; f: FForm; mail: 'send' | 'remind'; only?: string[]; who?: string; onClose: () => void }) {
  const [lang, setLang] = useState<Lang>('en'), [pv, setPv] = useState<{ subject: string; html?: string; text: string } | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), toast = useToast();
  useEffect(() => { setPv(null); setErr(''); api(`${act.base}/forms/${f.id}/email?lang=${lang}&kind=${mail === 'remind' ? 'reminder' : 'invite'}`).then(setPv).catch((e) => setErr(errText(e))); }, [lang]);
  const n = only ? only.length : mail === 'send' ? f.toInvite : f.toRemind, early = mail === 'send' ? (only ? f.early.filter((x) => only.includes(x)) : f.early).length : 0;
  const go = async () => { setBusy(true); try { const r = await post<{ queued: number }>(`${act.base}/forms/${f.id}/${mail}`, only ? { people: only } : {}); toast(r.queued ? `${plural(r.queued, 'email')} on the way.` : 'Nobody to email: they already received it, answered, or have no email.'); await act.reload(); onClose(); } catch (e) { toast(errText(e), true); setBusy(false); } };
  return <Modal title={mail === 'send' ? `Send “${t(f.title)}”` : `Remind about “${t(f.title)}”`} onClose={onClose} footer={<Foot onClose={onClose} busy={busy} off={!n || !act.d.mailReady || f.status !== 'live'} label={mail === 'send' ? `${early ? 'Send anyway' : 'Send'} to ${people(n)}` : `Remind ${people(n)}`} onGo={() => void go()} />}><div className="modal-b stack">
    <p className="fo-p">{who ? <><b>{who}</b>: </> : ''}{mail === 'send' ? 'Everyone who has not received it yet gets one email, with their own link, in their language.' : 'Only people who received the form and have not answered. Once a day at most.'}{f.noEmail > 0 && mail === 'send' && !only ? ` ${people(f.noEmail)} without an email address can’t get it.` : ''}</p>
    {early > 0 && <p className="fo-warn" role="alert"><b>{early === 1 ? '1 person has' : `${early} people have`} not had the “you are selected” email from Studio.</b> This form would be how they find out. Send that email first, from the call’s Participants tab, unless you already told them another way.</p>}
    {f.status !== 'live' && <p className="fo-warn">Turn the form on first.</p>}
    <div className="seg" role="group" aria-label="Language of the example">{LANGS.map(([k, l]) => <button key={k} type="button" className={k === lang ? 'on' : ''} aria-pressed={k === lang} onClick={() => setLang(k)}>{l}</button>)}</div>
    {err ? <p className="fo-warn">{err}</p> : pv ? <><p className="fo-subject"><small>Subject</small><b dir="auto">{pv.subject}</b></p>{pv.html ? <iframe className="fo-frame" title="How the email will look" sandbox="" srcDoc={pv.html} /> : <pre className="fo-frame" dir="auto">{pv.text}</pre>}</> : <div className="skeleton" style={{ height: 380 }} />}
  </div></Modal>;
}
function PageDialog({ act, f, onClose }: { act: Act; f: FForm; onClose: () => void }) {
  const [lang, setLang] = useState<Lang>('en'), [html, setHtml] = useState(''), toast = useToast();
  useEffect(() => { api<{ html: string }>(`${act.base}/forms/${f.id}/page?lang=${lang}`).then((x) => setHtml(x.html)).catch((e) => toast(errText(e), true)); }, [lang]);
  return <Modal size="sm" title="What people see" onClose={onClose}><div className="modal-b stack">
    <div className="seg" role="group" aria-label="Language">{LANGS.map(([k, l]) => <button key={k} type="button" className={k === lang ? 'on' : ''} aria-pressed={k === lang} onClick={() => setLang(k)}>{l}</button>)}</div>
    {html ? <iframe className="fo-frame fo-phone" title="Preview of the form" sandbox="" srcDoc={html} /> : <div className="skeleton" style={{ height: 520 }} />}</div></Modal>;
}
function QrDialog({ act, f, onClose }: { act: Act; f: FForm; onClose: () => void }) {
  const [q, setQ] = useState<{ title: string; url: string; svg: string; open: boolean } | null>(null), toast = useToast();
  useEffect(() => { api(`${act.base}/forms/${f.id}/qr`).then(setQ).catch((e) => toast(errText(e), true)); }, []);
  return <Modal size="sm" title="QR code for the room" onClose={onClose} footer={q && <><button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(q.url).then(() => toast('Link copied.'), () => toast('Copy the link from the box.', true))}>Copy link</button><button type="button" className="btn btn-primary" onClick={() => printPage(q.title, (doc, body) => { const h = doc.createElement('h1'); h.textContent = q.title; h.dir = 'auto'; const box = doc.createElement('div'); box.className = 'qr'; box.innerHTML = q.svg; const p = doc.createElement('p'); p.textContent = 'Scan · Scannez · امسح'; body.append(h, box, p); body.className = 'poster'; })}>Print</button></>}><div className="modal-b stack">
    {f.status !== 'live' && <p className="fo-warn">The form is {f.status === 'draft' ? 'not on yet' : 'closed'}: people who scan it can’t answer.</p>}
    <p className="fo-p">Show or print it at the end of the session. People scan it and give the email address of their application. Each person can answer once.</p>
    {q ? <><div className="fo-qr" role="img" aria-label="QR code" dangerouslySetInnerHTML={{ __html: q.svg }} /><input className="input" readOnly value={q.url} aria-label="Link" onFocus={(e) => e.currentTarget.select()} /></> : <div className="skeleton" style={{ height: 260 }} />}</div></Modal>;
}
function DeleteForm({ act, f, onClose }: { act: Act; f: FForm; onClose: () => void }) {
  const [busy, setBusy] = useState(false), linked = act.d.forms.filter((x) => x.pairId === f.id), url = `${act.base}/forms/${f.id}`;
  const go = async () => { setBusy(true); const ok = await act.run(() => del(url)); setBusy(false); if (ok) { onClose(); act.undo(`“${t(f.title)}” deleted.`, () => post(`${url}/restore`)); } };
  return <Modal size="sm" title={`Delete “${t(f.title)}”?`} onClose={onClose} footer={<Foot danger onClose={onClose} busy={busy} label="Delete" onGo={() => void go()} />}><div className="modal-b">
    <p>{f.answered ? `${people(f.answered)} already answered. Their answers leave the tables and the analytics too.` : 'Nobody has answered it yet.'}{linked.length ? ` “${linked.map((x) => t(x.title)).join('”, “')}” will no longer repeat its questions.` : ''}{f.sending ? ' Emails still waiting are not sent.' : ''}</p></div></Modal>;
}

/** Prints from a hidden frame on this page (no pop-up to block); the content is added with text nodes by the caller. */
export function printPage(title: string, fill: (doc: Document, body: HTMLElement) => void) {
  document.getElementById('fo-print')?.remove();
  const frame = document.createElement('iframe'); frame.id = 'fo-print'; frame.title = 'For printing'; frame.setAttribute('aria-hidden', 'true'); frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const w = frame.contentWindow!, doc = frame.contentDocument!;
  doc.open(); doc.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><title></title></head><body></body></html>'); doc.close(); doc.title = title;
  const css = doc.createElement('style');
  css.textContent = '@page{size:A4;margin:12mm}@page wide{size:A4 landscape;margin:10mm}body{margin:0;font:9.5pt/1.4 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1C1917}body.wide{page:wide}h1{margin:0 0 4px;font-size:16pt}p{margin:0 0 10px;color:#57534E}table{width:100%;border-collapse:collapse}thead{display:table-header-group}tr{break-inside:avoid}th,td{padding:5px 7px;border-bottom:1px solid #D6D3D1;text-align:start;vertical-align:top;overflow-wrap:anywhere}th{font-size:8.5pt;border-bottom:1.5px solid #1C1917}.poster{text-align:center;padding-top:20mm}.poster h1{font-size:30pt}.qr{width:120mm;margin:12mm auto}.qr svg{width:100%;height:auto}.poster p{font-size:16pt}';
  doc.head.append(css); fill(doc, doc.body);
  w.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500)); setTimeout(() => { w.focus(); w.print(); }, 150);
}
export { at };
