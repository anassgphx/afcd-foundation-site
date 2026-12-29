// Communication centre → Replies: the emails people send back. Three parts: who is waiting, the whole correspondence as
// emails (from, to, date, subject, files, the older email folded away), and what the team needs to know about the person.
// Answers are written like in a mail program, leave as a real email in the same thread, and can be taken back for a moment.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, del, post, put } from '../api.ts';
import { Avatar, Icon, Link, Modal, useMe, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { EmailEditor, type EmailEditorHandle } from './EmailEditor.tsx';
import { EmailDialog, GroupName, Seg, langName } from './CommsParts.tsx';
import { MailboxDialog } from './CommsMailbox.tsx';
import { HOLE, LANGS, errText, go, kb, since, when, type Control, type FileOut, type Lang, type Mailbox, type Person, at as when_ } from './comms.ts';

type T = { who: string; name: string; email: string; reference: string; status: string; state: 'open' | 'waiting' | 'done'; snoozed: boolean; snoozeUntil: string | null; unread: boolean; owner: { id: string; name: string } | null; mine: boolean; waitingSince: string | null; lastAt: string; subject: string; snippet: string; files: number; count: number; search: string };
type Item = { type: 'in'; id: string; at: string; name: string; email: string; subject: string; text: string; quoted: string; auto: boolean; unverified: boolean; otherAddress: boolean; leftOut: { name: string; why: string }[]; files: FileOut[] }
  | { type: 'out'; id: string; at: string; by: string | null; label: string; kind: string; subject: string; email: string; text: string; status: string; error: string | null; returned: boolean; question: string | null; answer: string | null; files: FileOut[] }
  | { type: 'note'; id: string; at: string; by: string | null; text: string } | { type: 'answer'; id: string; at: string; by: string | null; text: string; answer: string };
type Conv = { person: Person; state: string; ownerId: string | null; snoozeUntil: string | null; waitingSince: string | null; items: Item[]; subject: string; others: { who: string; name: string; lead: boolean }[]; from: string };
type Saved = { id: string; title: string; texts: Partial<Record<Lang, string>>; own: boolean; everyCall: boolean };
const VIEWS: [string, string, (t: T) => boolean][] = [['open', 'To answer', (t) => t.state === 'open' && !t.snoozed], ['mine', 'Mine', (t) => t.mine && t.state !== 'done'], ['waiting', 'Waiting for them', (t) => t.state === 'waiting' || t.snoozed], ['done', 'Done', (t) => t.state === 'done'], ['all', 'All', () => true]];
const DAY = 864e5;

export function CommsReplies({ callId, c, reload }: { callId: string; c: Control; reload: () => Promise<unknown> }) {
  const toast = useToast(), base = `/apply/calls/${callId}/comms`;
  const [d, setD] = useState<{ threads: T[]; mailbox: Mailbox; team: { id: string; name: string }[]; mailReady: boolean } | null>(null), [view, setView] = useState('open'), [q, setQ] = useState('');
  const [who, setWho] = useState(() => new URLSearchParams(location.search).get('who') ?? ''), [box, setBox] = useState(false);
  const load = useCallback(() => api(`${base}/threads`).then(setD).catch((e) => toast(errText(e), true)), [base]);
  useEffect(() => { void load(); const t = setInterval(() => { if (!document.hidden) void load(); }, 30_000); return () => clearInterval(t); }, [load]);
  useEffect(() => { const f = () => setWho(new URLSearchParams(location.search).get('who') ?? ''); window.addEventListener('popstate', f); window.addEventListener('studio:nav', f); return () => { window.removeEventListener('popstate', f); window.removeEventListener('studio:nav', f); }; }, []);
  const open = (w: string) => { history.replaceState(null, '', go(callId, 'replies', w ? `&who=${w}` : '')); setWho(w); };
  // the whole mail window in view, however long the call's header above it is
  const win = useRef<HTMLDivElement>(null); useEffect(() => { if (who && d) win.current?.scrollIntoView({ block: 'start' }); }, [who, !!d]);
  const rows = (d?.threads ?? []).filter(VIEWS.find((x) => x[0] === view)![2]).filter((t) => !q.trim() || `${t.name} ${t.email} ${t.search}`.toLowerCase().includes(q.trim().toLowerCase()));
  // J and K go through the list, as in the Inbox; never while someone is writing
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input,textarea,select,[contenteditable],[role=dialog]')) return; if (e.key !== 'j' && e.key !== 'k') return; const i = rows.findIndex((t) => t.who === who), x = rows[e.key === 'j' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1)]; if (x) { e.preventDefault(); open(x.who); } }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); });
  const changed = async (next?: boolean) => { const at = rows.findIndex((t) => t.who === who), to = next ? rows[at + 1] ?? rows[at - 1] : undefined; await Promise.all([load(), reload()]); if (next) open(to?.who ?? ''); };
  if (!d) return <Loading />;
  const mb = d.mailbox;
  return <>
    {!mb.on ? <div className="cc-mb"><Icon n="mail" /><div><b>Emails people send back don’t arrive here yet</b><span>{c.canConnect ? 'Connect the mailbox people answer to, and their emails appear on this page.' : 'An administrator can connect the mailbox people answer to.'} You can already write to anyone from their name.</span></div>{c.canConnect && <button type="button" className="btn btn-primary" onClick={() => setBox(true)}>Connect the mailbox</button>}</div>
      : mb.error ? <div className="cc-mb bad"><Icon n="alert" /><div><b>New emails are not arriving</b><span>{mb.error}{mb.lastOkAt ? ` Last read ${when_(mb.lastOkAt)}.` : ''}</span></div>{c.canConnect && <button type="button" className="btn" onClick={() => setBox(true)}>Fix it</button>}</div> : null}
    <div ref={win} className={`cc-rp card${who ? ' open' : ''}`}>
      <aside className="cc-rl" aria-label="Conversations">
        <div className="cc-rl-h"><input className="input" type="search" placeholder="Search name, number or words" aria-label="Search conversations" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="cc-views" role="group" aria-label="Show">{VIEWS.map(([k, l, f]) => { const x = d.threads.filter(f).length; return <button key={k} type="button" aria-pressed={view === k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}{x > 0 && k !== 'all' && k !== 'done' && <em>{x}</em>}</button>; })}</div></div>
        <ul>{rows.map((t) => <li key={t.who}><button type="button" className={`cc-row${t.who === who ? ' on' : ''}${t.unread ? ' new' : ''}`} aria-current={t.who === who} onClick={() => open(t.who)}>
          <span className="cc-row-1"><b>{t.name}</b><time>{when(t.lastAt).replace(/^Today /, '')}</time></span><span className="cc-row-2" dir="auto">{t.subject || 'No subject'}</span><span className="cc-row-3" dir="auto">{t.snippet || '…'}</span>
          <span className="cc-row-4">{t.state === 'open' && !t.snoozed ? <i className={Date.now() - new Date(t.waitingSince ?? 0).getTime() > DAY ? 'late' : ''}>Waiting {since(t.waitingSince)}</i> : <i className="q">{t.snoozed ? `Back ${when_(t.snoozeUntil)}` : t.state === 'waiting' ? 'Waiting for them' : 'Done'}</i>}{t.files > 0 && <i className="q">{t.files === 1 ? '1 file' : `${t.files} files`}</i>}{t.owner && <i className="q">{t.mine ? 'You' : t.owner.name}</i>}</span></button></li>)}
          {!rows.length && <li className="cc-none">{q ? 'Nothing matches your search.' : view === 'open' ? (d.threads.length ? 'All answered. Well done.' : 'No emails from people yet.') : 'Nothing here.'}</li>}</ul>
        {mb.on && !mb.error && <p className="cc-rl-f"><i />Reading {mb.user}{c.canConnect && <button type="button" className="cc-link" onClick={() => setBox(true)}>Settings</button>}</p>}
      </aside>
      {who ? <Conversation key={who} callId={callId} who={who} team={d.team} mailReady={d.mailReady} sig={d.threads.find((t) => t.who === who)?.count ?? 0} onBack={() => open('')} onChanged={changed} open={open} />
        : <div className="cc-cv cc-pickone"><Icon n="mail" /><b>Choose a conversation</b><span>Every email to and from a person is kept together, whoever wrote it.</span></div>}
    </div>
    {box && <MailboxDialog onClose={() => { setBox(false); void load(); void reload(); }} />}
  </>;
}

function Conversation({ callId, who, team, mailReady, sig, onBack, onChanged, open }: { callId: string; who: string; team: { id: string; name: string }[]; mailReady: boolean; sig: number; onBack: () => void; onChanged: (next?: boolean) => Promise<void>; open: (w: string) => void }) {
  const toast = useToast(), me = useMe(), url = `/apply/calls/${callId}/comms/threads/${who}`;
  const [v, setV] = useState<Conv | null>(null), [err, setErr] = useState(''), [wide, setWide] = useState<Set<string>>(new Set()), [mail, setMail] = useState(''), [mode, setMode] = useState<'' | 'reply' | 'note'>(''), [undo, setUndo] = useState<{ id: string; until: number } | null>(null), [back, setBack] = useState<{ subject: string; body: string; files: FileOut[] } | null>(null), [info, setInfo] = useState(false);
  const mails = useRef<HTMLDivElement>(null), first = useRef(true), count = v?.items.length ?? 0;
  const load = useCallback(() => api<Conv>(url).then((x) => { setV(x); if (first.current) { first.current = false; const list = x.items.filter((i) => i.type === 'in' || i.type === 'out'), lastIn = list.findLastIndex((i) => i.type === 'in'); setWide(new Set(list.slice(lastIn >= 0 ? lastIn : -1).map((i) => i.id))); } }).catch((e) => setErr(errText(e))), [url]);
  useEffect(() => { void load(); }, [load, sig]);
  // start at the newest email (its top, however long it is), also when a new one arrives; only the mails scroll, not the page
  useEffect(() => { const box = mails.current, all = box?.querySelectorAll<HTMLElement>(':scope > *'), el = all?.[all.length - 1]; if (box && el) box.scrollTop = el.offsetTop - box.offsetTop; }, [count]);
  const [, tick] = useState(0);
  useEffect(() => { if (!undo) return; const t = setInterval(() => { if (Date.now() >= undo.until) { setUndo(null); void load(); } else tick((x) => x + 1); }, 1000); return () => clearInterval(t); }, [undo]);
  async function set(b: object, msg: string, next = false) { try { await put(url, b); toast(msg); await onChanged(next); if (!next) await load(); } catch (e) { toast(errText(e), true); } }
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input,textarea,select,[contenteditable],[role=dialog]')) return; if (e.key === 'r' && v?.person.canEmail) { e.preventDefault(); setMode('reply'); } if (e.key === 'n') { e.preventDefault(); setMode('note'); } if (e.key === 'e' && v && v.state === 'open') { e.preventDefault(); void set({ state: 'done' }, 'Marked as done', true); } }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); });
  async function takeBack() { if (!undo) return; try { const r = await post(`${url}/undo/${undo.id}`); setBack(r); setMode('reply'); setUndo(null); await load(); await onChanged(); } catch (e) { toast(errText(e), true); setUndo(null); } }
  if (err) return <div className="cc-cv cc-pickone"><Icon n="alert" /><b>{err}</b><button type="button" className="btn" onClick={onBack}>Back to the list</button></div>;
  if (!v) return <div className="cc-cv"><Loading /></div>;
  const p = v.person, flip = (id: string) => setWide((x) => { const y = new Set(x); if (y.has(id)) y.delete(id); else y.add(id); return y; });
  return <>
    <section className="cc-cv" aria-label={`Conversation with ${p.name}`}>
      <header className="cc-cv-h"><button type="button" className="btn btn-ghost icon-btn cc-back" aria-label="Back to the list" onClick={onBack}><Icon n="chev" style={{ transform: 'rotate(180deg)' }} /></button>
        <div><h2>{p.name}</h2><small>{p.canEmail ? p.email : 'No email address'}</small></div>
        <select className="select" aria-label="Who answers this person" value={v.ownerId ?? ''} onChange={(e) => void set({ ownerId: e.target.value || null }, e.target.value ? `Given to ${team.find((t) => t.id === e.target.value)?.name}` : 'Nobody in charge')}><option value="">Nobody in charge</option>{team.map((t) => <option key={t.id} value={t.id}>{t.id === me.user.id ? `${t.name} (you)` : t.name}</option>)}</select>
        {v.state === 'open' ? <><select className="select cc-later" aria-label="Put aside until" value="" onChange={(e) => e.target.value && void set({ snoozeHours: Number(e.target.value) }, 'Put aside. It comes back by itself.', true)}><option value="">Later…</option><option value="4">In 4 hours</option><option value="24">Tomorrow</option><option value="72">In 3 days</option><option value="168">In a week</option></select>
          <button type="button" className="btn" title="E" onClick={() => void set({ state: 'done' }, 'Marked as done', true)}><Icon n="check" />Done</button></> : v.state !== 'none' && <button type="button" className="btn" onClick={() => void set({ state: 'open' }, 'Back in “To answer”')}>Open again</button>}
        <button type="button" className="btn btn-ghost icon-btn cc-infob" aria-label="About this person" aria-expanded={info} onClick={() => setInfo(!info)}><Icon n="user" /></button></header>
      <div className="cc-mails" ref={mails}>
        {!v.items.length && <p className="cc-none">No emails with this person yet.</p>}
        {v.items.map((i) => i.type === 'note' ? <div key={i.id} className="cc-nt"><small><Icon n="lock" />Note for the team · {i.by ?? 'Someone'} · {when(i.at)}</small><p dir="auto">{i.text}</p></div>
          : i.type === 'answer' ? <p key={i.id} className="cc-ev"><Icon n={i.answer === 'yes' ? 'checkcircle' : 'x'} /><span>{i.by ? `${i.by} noted: ` : ''}<b>{i.text}</b> {i.answer === 'yes' ? 'Yes' : 'No'}</span><time>{when(i.at)}</time></p>
          : <article key={i.id} className={`cc-m is-${i.type}${wide.has(i.id) ? '' : ' shut'}`}>
            <button type="button" className="cc-m-h" aria-expanded={wide.has(i.id)} onClick={() => flip(i.id)}><Avatar name={i.type === 'in' ? i.name : i.by ?? 'AFCD'} className="avatar cc-av" />
              <span className="cc-m-f"><b>{i.type === 'in' ? i.name : i.by ?? 'AFCD Studio'}</b>{wide.has(i.id) ? <small>{i.type === 'in' ? `${i.email} to ${v.from}` : `${v.from} to ${i.email}`}</small> : <small dir="auto">{i.text.replace(/\s+/g, ' ').slice(0, 140)}</small>}</span>
              <span className="cc-m-d"><time>{when(i.at)}</time>{i.type === 'out' && <small className={i.status === 'failed' || i.returned ? 'bad' : ''}>{i.returned ? 'Came back' : i.status === 'sent' ? i.label : i.status === 'failed' ? 'Not sent' : 'On its way'}</small>}{i.type === 'in' && i.auto && <small>Automatic reply</small>}{!wide.has(i.id) && i.files.length > 0 && <small>{i.files.length === 1 ? '1 file' : `${i.files.length} files`}</small>}</span></button>
            {wide.has(i.id) && <div className="cc-m-b">
              <h3 dir="auto">{i.subject || 'No subject'}</h3>
              {i.type === 'in' && i.unverified && <p className="cc-note bad"><Icon n="alert" /><span><b>This may not really be from {i.email}.</b> The sender could not be verified. Don’t share anything private.</span></p>}
              {i.type === 'in' && i.otherAddress && !i.unverified && <p className="cc-note"><Icon n="mail" />Written from another address than the one in their application.</p>}
              <div className="cc-txt" dir="auto">{i.text || (i.files.length ? '' : 'This email has no text.')}</div>
              {i.type === 'in' && i.quoted && <Quoted text={i.quoted} />}
              {(i.files.length > 0 || (i.type === 'in' && i.leftOut.length > 0)) && <Files callId={callId} files={i.files} leftOut={i.type === 'in' ? i.leftOut : []} />}
              {i.type === 'out' && <footer>{i.error && (i.status === 'failed' || i.returned) && <small className="bad">{i.error}</small>}{i.question && <small>{i.answer ? `They answered: ${i.answer === 'yes' ? 'Yes' : 'No'}` : 'With Yes / No buttons, no answer yet'}</small>}<button type="button" className="cc-link" onClick={() => setMail(i.id)}>See it as they got it</button></footer>}
            </div>}</article>)}
      </div>
      {undo && <div className="cc-undo" role="status"><span>Your answer leaves in {Math.max(0, Math.ceil((undo.until - Date.now()) / 1000))} s</span><button type="button" className="btn btn-sm" onClick={() => void takeBack()}><Icon n="undo" />Undo</button></div>}
      {mode === 'reply' ? <Reply callId={callId} url={url} v={v} start={back} mailReady={mailReady} onClose={() => { setMode(''); setBack(null); }} onSent={async (id, sec, then) => { setMode(''); setBack(null); setUndo({ id, until: Date.now() + sec * 1000 }); await load(); await onChanged(); void then; }} />
        : mode === 'note' ? <Note url={url} onClose={() => setMode('')} onSaved={async () => { setMode(''); await load(); }} />
        : <div className="cc-acts">{p.canEmail ? <button type="button" className="btn btn-primary" disabled={!mailReady} title="R" onClick={() => setMode('reply')}><Icon n="undo" />{v.items.some((i) => i.type === 'in') ? 'Reply' : `Write to ${p.name.split(' ')[0]}`}</button> : <span className="cc-note"><Icon n="phone" />No email address. Call them, then add a note.</span>}<button type="button" className="btn" title="N" onClick={() => setMode('note')}><Icon n="lock" />Add a note</button></div>}
    </section>
    <About callId={callId} v={v} show={info} onClose={() => setInfo(false)} open={open} onChanged={async () => { await load(); await onChanged(); }} />
    {mail && <EmailDialog callId={callId} id={mail} onClose={() => setMail('')} />}
  </>;
}
function Quoted({ text }: { text: string }) { const [o, setO] = useState(false); return <div className="cc-q"><button type="button" aria-expanded={o} onClick={() => setO(!o)}>{o ? 'Hide the earlier email' : 'Show the earlier email'}</button>{o && <pre dir="auto">{text}</pre>}</div>; }
function Files({ callId, files, leftOut }: { callId: string; files: FileOut[]; leftOut: { name: string; why: string }[] }) {
  const href = (f: FileOut, inline = false) => `/studio/api/apply/calls/${callId}/comms/files/${f.id}${inline ? '?inline=1' : ''}`, see = (f: FileOut) => f.mime === 'application/pdf' || /^image\/(jpeg|png|webp)$/.test(f.mime);
  return <ul className="cc-files">{files.map((f) => <li key={f.id}><Icon n={f.mime.startsWith('image/') ? 'image' : 'log'} /><span><b dir="auto">{f.name}</b><small>{kb(f.bytes)}</small></span>{see(f) && <a className="btn btn-sm" href={href(f, true)} target="_blank" rel="noreferrer">Open</a>}<a className="btn btn-sm icon-btn" href={href(f)} download aria-label={`Download ${f.name}`}><Icon n="download" /></a></li>)}
    {leftOut.map((f, i) => <li key={i} className="off"><Icon n="alert" /><span><b dir="auto">{f.name}</b><small>Not kept: {f.why}</small></span></li>)}</ul>;
}

function Reply({ callId, url, v, start, mailReady, onClose, onSent }: { callId: string; url: string; v: Conv; start: { subject: string; body: string; files: FileOut[] } | null; mailReady: boolean; onClose: () => void; onSent: (id: string, sec: number, then: string) => Promise<void> }) {
  const toast = useToast(), p = v.person, store = `cc-draft:${callId}:${p.who}`, kept = !start ? sessionStorage.getItem(store) : null, base = `/apply/calls/${callId}/comms`;
  const [subject, setSubject] = useState(start?.subject ?? v.subject), [body, setBody] = useState(start?.body ?? kept ?? ''), [files, setFiles] = useState<FileOut[]>(start?.files ?? []), [saved, setSaved] = useState<Saved[]>([]), [busy, setBusy] = useState(''), [mine, setMine] = useState(false), [subj, setSubj] = useState(!v.items.some((i) => i.type === 'in'));
  const ed = useRef<EmailEditorHandle>(null), pick = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null), hole = `${subject}\n${body}`.match(HOLE)?.[0];
  const list = () => api<{ replies: Saved[] }>(`${base}/saved`).then((r) => setSaved(r.replies)).catch(() => {});
  useEffect(() => { void list(); const t = setTimeout(() => { ed.current?.focus(); box.current?.closest('.cc-rp')?.scrollIntoView({ block: 'start' }); }, 60); return () => clearTimeout(t); }, []);
  // what is being written survives a look at another person, in this tab only
  useEffect(() => { if (body.trim()) sessionStorage.setItem(store, body); else sessionStorage.removeItem(store); }, [body]);
  const use = (id: string) => { const s = saved.find((x) => x.id === id), t = (s?.texts[p.lang] ?? s?.texts.en ?? Object.values(s?.texts ?? {})[0])?.replaceAll('{{applicant_name}}', p.name).replaceAll('{{reference}}', p.reference); if (!t) return; setBody(body.trim() ? `${body.trimEnd()}\n\n${t}` : t); if (s && !s.texts[p.lang]) toast(`There is no ${langName(p.lang)} version of this text.`, true); setTimeout(() => ed.current?.focus(), 30); };
  async function add(fs: FileList | File[] | null) { for (const f of Array.from(fs ?? [])) { setBusy('file'); try { const r = await api<FileOut>(`${url}/files?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f, headers: { 'Content-Type': 'application/octet-stream' } }); setFiles((x) => [...x, r]); } catch (e) { toast(`${f.name}: ${errText(e)}`, true); } } setBusy(''); if (pick.current) pick.current.value = ''; }
  async function send(then: 'done' | 'waiting') { if (busy || !body.trim() || hole || !mailReady) return; setBusy(then); try { const r = await post(`${url}/reply`, { subject, body, files: files.map((f) => f.id), then }); sessionStorage.removeItem(store); await onSent(r.id, r.undoSeconds, then); } catch (e) { toast(errText(e), true); setBusy(''); } }
  const close = async () => { for (const f of files) await del(`${base}/files/${f.id}`).catch(() => {}); onClose(); };
  return <div ref={box} className="cc-reply" onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void send('done'); } }} onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void add(e.dataTransfer.files); } }}>
    <div className="cc-reply-h"><dl><dt>To</dt><dd><b>{p.name}</b> <span className="muted">{p.email}</span></dd><dt>Subject</dt><dd>{subj ? <input className="input" aria-label="Subject" dir="auto" maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value.replace(/[\r\n]/g, ' '))} /> : <><span dir="auto">{subject}</span> <button type="button" className="cc-link" onClick={() => setSubj(true)}>Change</button></>}</dd></dl>
      <select className="select" aria-label="Ready replies" value="" onChange={(e) => (e.target.value === 'edit' ? setMine(true) : use(e.target.value))}><option value="">Ready replies…</option>{saved.some((s) => s.own) && <optgroup label="Yours">{saved.filter((s) => s.own).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</optgroup>}<optgroup label="From Studio">{saved.filter((s) => !s.own).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</optgroup><option value="edit">Add or change…</option></select>
      <button type="button" className="btn btn-ghost icon-btn" aria-label="Close" onClick={() => void close()}><Icon n="x" /></button></div>
    <EmailEditor handle={ed} name="Your answer" dir={p.lang === 'ar' ? 'rtl' : 'ltr'} lang={p.lang} value={body} pictures={{}} onChange={setBody} />
    <p className="cc-fine">Signed with your name{v.items.some((i) => i.type === 'in') ? ', with their email quoted under it' : ''}.</p>
    {files.length > 0 && <ul className="cc-files">{files.map((f) => <li key={f.id}><Icon n="log" /><span><b dir="auto">{f.name}</b><small>{kb(f.bytes)}</small></span><button type="button" className="btn btn-sm icon-btn" aria-label={`Remove ${f.name}`} onClick={async () => { await del(`${base}/files/${f.id}`).catch(() => {}); setFiles((x) => x.filter((y) => y.id !== f.id)); }}><Icon n="x" /></button></li>)}</ul>}
    {hole && <p className="cc-note warn"><Icon n="alert" />Fill in or remove {hole} before sending.</p>}
    <div className="cc-reply-f"><input ref={pick} type="file" multiple hidden onChange={(e) => void add(e.target.files)} /><button type="button" className="btn" disabled={!!busy} onClick={() => pick.current?.click()}><Icon n="upload" />{busy === 'file' ? 'Adding…' : 'Attach'}</button><span className="cc-sp" />
      <button type="button" className="btn" disabled={!!busy || !body.trim() || !!hole} onClick={() => void send('waiting')} title="Stays in “Waiting for them” until they answer">Send, wait for answer</button><button type="button" className="btn btn-primary" disabled={!!busy || !body.trim() || !!hole} title="⌘ or Ctrl + Enter" onClick={() => void send('done')}><Icon n="send" />{busy === 'done' ? 'Sending…' : 'Send and close'}</button></div>
    {mine && <SavedDialog base={base} list={saved.filter((s) => s.own && !s.everyCall)} current={body} lang={p.lang} onClose={() => { setMine(false); void list(); }} />}
  </div>;
}
function SavedDialog({ base, list, current, lang, onClose }: { base: string; list: Saved[]; current: string; lang: Lang; onClose: () => void }) {
  const toast = useToast(), [id, setId] = useState(''), [title, setTitle] = useState(''), [l, setL] = useState<Lang>(lang), [t, setT] = useState<Partial<Record<Lang, string>>>({ [lang]: current }), [busy, setBusy] = useState(false);
  const pick = (x: string) => { setId(x); const s = list.find((y) => y.id === x); setTitle(s?.title ?? ''); setT(s?.texts ?? { [lang]: current }); };
  async function save() { setBusy(true); try { const b = { title, texts: Object.fromEntries(Object.entries(t).filter(([, x]) => x?.trim())) }; if (id) await put(`${base}/saved/${id}`, b); else await post(`${base}/saved`, b); toast('Saved'); onClose(); } catch (e) { toast(errText(e), true); setBusy(false); } }
  return <Modal title="Your ready replies" onClose={onClose} footer={<>{id && <button type="button" className="btn btn-danger" onClick={async () => { try { await del(`${base}/saved/${id}`); toast('Deleted'); onClose(); } catch (e) { toast(errText(e), true); } }}>Delete</button>}<span className="cc-sp" /><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy || title.trim().length < 2 || !Object.values(t).some((x) => x?.trim())} onClick={() => void save()}>Save</button></>}>
    <div className="modal-b cc-form">{list.length > 0 && <label className="field"><span>Text</span><select className="select" value={id} onChange={(e) => pick(e.target.value)}><option value="">A new one</option>{list.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label>}
      <label className="field"><span>Name <em>(only the team sees it)</em></span><input className="input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} /></label>
      <Seg label="Language" value={l} onChange={setL} options={LANGS.map(([k, x]) => [k, x])} /><textarea className="textarea" rows={8} aria-label="Text" dir={l === 'ar' ? 'rtl' : 'ltr'} value={t[l] ?? ''} maxLength={5000} onChange={(e) => setT({ ...t, [l]: e.target.value })} /><p className="cc-fine">Write {'{{applicant_name}}'} where their name should be.</p></div></Modal>;
}
function Note({ url, onClose, onSaved }: { url: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast(), [t, setT] = useState(''), [busy, setBusy] = useState(false);
  return <div className="cc-reply is-note"><textarea className="textarea" rows={3} autoFocus aria-label="Note for the team" placeholder="Only the team sees notes. The person never does." value={t} maxLength={5000} onChange={(e) => setT(e.target.value)} />
    <div className="cc-reply-f"><span className="cc-sp" /><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy || !t.trim()} onClick={async () => { setBusy(true); try { await post(`${url}/note`, { body: t }); await onSaved(); } catch (e) { toast(errText(e), true); setBusy(false); } }}>Save note</button></div></div>;
}

function About({ callId, v, show, onClose, open, onChanged }: { callId: string; v: Conv; show: boolean; onClose: () => void; open: (w: string) => void; onChanged: () => Promise<void> }) {
  const toast = useToast(), p = v.person, [busy, setBusy] = useState(false), offer = p.audience === 'waitlisted' && p.offer;
  async function mark(question: 'coming' | 'place', answer: 'yes' | 'no') { setBusy(true); try { await post(`/apply/calls/${callId}/comms/answer`, { who: p.who, question, answer }); toast('Answer noted'); await onChanged(); } catch (e) { toast(errText(e), true); } finally { setBusy(false); } }
  const yn = (q: 'coming' | 'place', cur: string | null) => <span className="cc-yn"><button type="button" className={`btn btn-sm${cur === 'yes' ? ' on' : ''}`} aria-pressed={cur === 'yes'} disabled={busy} onClick={() => void mark(q, 'yes')}>Yes</button><button type="button" className={`btn btn-sm${cur === 'no' ? ' on' : ''}`} aria-pressed={cur === 'no'} disabled={busy} onClick={() => void mark(q, 'no')}>No</button></span>;
  return <aside className={`cc-ab${show ? ' show' : ''}`} aria-label="About this person"><div className="cc-ab-h"><b>About {p.name.split(' ')[0]}</b><button type="button" className="btn btn-ghost icon-btn" aria-label="Close" onClick={onClose}><Icon n="x" /></button></div>
    <dl><dt>Group</dt><dd>{p.audience ? <GroupName a={p.audience} /> : 'Withdrew their application'}</dd><dt>Result</dt><dd>{p.told ? `Told ${when_(p.told)}` : p.telling ? 'On its way' : ['selected', 'waitlisted', 'not_selected'].includes(p.audience) ? <b className="warn">Not told yet</b> : 'No result yet'}</dd><dt>Language</dt><dd>{langName(p.lang)}</dd><dt>Application</dt><dd>{p.reference}{p.lead && <small>in the team of {p.lead}</small>}</dd><dt>Emails from us</dt><dd>{p.emails}</dd></dl>
    {p.audience === 'selected' && <div className="cc-ab-q"><b>Are they coming?</b><small>{p.coming ? (p.asked?.via === 'link' ? 'They answered in the email.' : 'Noted by the team.') : p.asked ? `Asked ${when_(p.asked.at)}${p.asked.reminders ? `, ${p.asked.reminders} reminder${p.asked.reminders === 1 ? '' : 's'}` : ''}. No answer yet.` : 'Not asked yet.'}{p.coming ? '' : ' If they told you, note it here.'}</small>{yn('coming', p.coming)}</div>}
    {offer && <div className="cc-ab-q"><b>Offered a free place</b><small>{offer.answer ? `They said ${offer.answer}.` : 'No answer yet.'}</small>{yn('place', offer.answer)}</div>}
    <Link className="btn" to={`/studio/apply/calls/${callId}/applicants?app=${p.submissionId}`}>Open the application</Link>
    {v.others.length > 0 && <div className="cc-ab-t"><b>Same team</b>{v.others.map((o) => <button key={o.who} type="button" className="cc-link" onClick={() => open(o.who)}>{o.name}{o.lead ? ' (lead)' : ''}</button>)}</div>}
    <p className="cc-keys"><kbd>R</kbd> reply <kbd>N</kbd> note <kbd>E</kbd> done <kbd>J</kbd><kbd>K</kbd> next, previous</p></aside>;
}
