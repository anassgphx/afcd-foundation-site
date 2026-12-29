// Small pieces the communication centre's tabs share: the language tabs with subject and message, the email as people
// see it, and the dialog that shows one email in full.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api.ts';
import { Icon, Modal } from '../ui.tsx';
import { radioKeys, radioTab } from '../focus.ts';
import { EmailEditor, type EmailEditorHandle } from './EmailEditor.tsx';
import { AUD, DOT, HOLE, LANGS, errText, type Aud, type Lang, type Variants, at as when_ } from './comms.ts';

export const Dot = ({ a }: { a: Aud }) => <i className="cc-dot" style={{ background: DOT[a] }} aria-hidden="true" />;
export const GroupName = ({ a }: { a: Aud }) => <span className="cc-gn"><Dot a={a} />{AUD[a]}</span>;
export const Switch = ({ on, label, busy, onClick }: { on: boolean; label: string; busy?: boolean; onClick: () => void }) => <button type="button" role="switch" aria-checked={on} aria-label={label} className="cm-switch" disabled={busy} onClick={onClick}><span /></button>;

/** A choice of a few options shown side by side. */
export function Seg<K extends string>({ value, options, onChange, label }: { value: K; options: [K, ReactNode][]; onChange: (k: K) => void; label: string }) {
  return <div className="cc-seg" role="radiogroup" aria-label={label} onKeyDown={radioKeys}>{options.map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={value === k} tabIndex={radioTab(value === k)} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{l}</button>)}</div>;
}

/** Subject and message in each language. `counts` says how many people read each one. */
export function Write({ value, onChange, pictures, counts, lang, setLang }: { value: Variants; onChange: (v: Variants) => void; pictures: Record<string, string>; counts?: Partial<Record<Lang, number>>; lang: Lang; setLang: (l: Lang) => void }) {
  const ed = useRef<EmailEditorHandle>(null), sub = useRef<HTMLInputElement>(null), last = useRef<'s' | 'b'>('b');
  const cur = value[lang] ?? { subject: '', body: '' }, dir = lang === 'ar' ? 'rtl' as const : 'ltr' as const, hole = `${cur.subject}\n${cur.body}`.match(HOLE)?.[0];
  const set = (p: Partial<typeof cur>) => onChange({ ...value, [lang]: { ...cur, ...p } });
  const insert = (k: string) => { const x = `{{${k}}}`, el = sub.current; if (last.current === 's' && el) { const at = el.selectionStart ?? cur.subject.length; set({ subject: cur.subject.slice(0, at) + x + cur.subject.slice(el.selectionEnd ?? at) }); el.focus(); } else ed.current?.insert(x); };
  return <div className="cc-write">
    <div className="cc-langs" role="tablist" aria-label="Language">{LANGS.map(([l, name]) => { const v = value[l], full = !!(v?.subject.trim() && v?.body.trim()), c = counts?.[l]; return <button key={l} type="button" role="tab" aria-selected={lang === l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>
      {name}{c !== undefined && <em>{c}</em>}{!full && <small>empty</small>}{full && HOLE.test(`${v!.subject}\n${v!.body}`) && <small className="warn">to fill in</small>}</button>; })}</div>
    <label className="field"><span>Subject</span><input ref={sub} className="input" dir={dir} maxLength={200} value={cur.subject} onFocus={() => { last.current = 's'; }} onChange={(e) => set({ subject: e.target.value.replace(/[\r\n]/g, ' ') })} /></label>
    <EmailEditor handle={ed} name="Message" dir={dir} lang={lang} value={cur.body} pictures={pictures} onFocus={() => { last.current = 'b'; }} onChange={(b) => set({ body: b })} />
    <div className="cc-ins"><small>Add</small>{[['applicant_name', 'Their name'], ['reference', 'Application number'], ['call_title', 'Programme name']].map(([k, l]) => <button key={k} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(k)}>{l}</button>)}</div>
    {hole && <p className="cc-note warn"><Icon n="alert" />Fill in or remove {hole}. It can’t be sent before.</p>}
  </div>;
}

export type Seen = { subject: string; html?: string; text: string; to?: string; name?: string; lang?: Lang };
/** The email as it arrives, on a phone or a computer. The frame runs no scripts and opens nothing. */
export function Paper({ v, bar }: { v: Seen | null; bar?: ReactNode }) {
  const [d, setD] = useState<'phone' | 'computer'>('phone');
  return <div className="cc-paper"><div className="cc-paper-b">{bar}<span className="cc-sp" /><Seg label="Preview size" value={d} onChange={setD} options={[['phone', 'Phone'], ['computer', 'Computer']]} /></div>
    <div className={`cc-frame is-${d}`}><div className="cc-frame-h"><b dir="auto">{v?.subject || 'No subject yet'}</b>{v?.to && <small>To {v.name ? `${v.name}, ` : ''}{v.to}</small>}</div>
      {!v ? <div className="skeleton" style={{ height: 420 }} /> : v.html ? <iframe title="The email as they see it" sandbox="" srcDoc={v.html} /> : <pre dir="auto">{v.text}</pre>}</div></div>;
}

/** One email, whole, exactly as it was sent. */
export function EmailDialog({ callId, id, onClose }: { callId: string; id: string; onClose: () => void }) {
  const [v, setV] = useState<(Seen & { status: string; sentAt: string | null; next: string; error: string | null }) | null>(null), [err, setErr] = useState('');
  useEffect(() => { api(`/apply/calls/${callId}/comms/email/${id}`).then(setV).catch((e) => setErr(errText(e))); }, [id]);
  return <Modal title="The email" onClose={onClose}><div className="modal-b cc-ed">{err ? <p className="cc-note bad">{err}</p> : <><Paper v={v} bar={v && <small className="muted">{v.status === 'sent' ? `Sent ${when_(v.sentAt)}` : v.status === 'queued' ? `Leaves ${when_(v.next)}` : v.status === 'cancelled' ? 'Never sent' : v.status === 'failed' ? 'Could not be sent' : 'Being sent'}</small>} />{v?.error && <p className="cc-note warn">{v.error}</p>}</>}</div></Modal>;
}
/** A language inside an English sentence. */
export const langName = (l: string) => ({ en: 'English', fr: 'French', ar: 'Arabic' })[l] ?? l;
/** Brings a screen that replaces another into view, below the top bar. */
export function useTop<E extends HTMLElement>(ready = true) { const r = useRef<E>(null); useEffect(() => { if (ready) r.current?.scrollIntoView({ block: 'start' }); }, [ready]); return r; }
