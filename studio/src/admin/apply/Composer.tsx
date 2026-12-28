// AFCD Apply → the email composer, opened from an applicant's Email button or from the bulk toolbar. Every template is
// listed (grouped by the stage it is written for) whatever stage the applicant is at, plus a blank email. Picking one
// fills the subject and message in the applicant's language; staff edit before sending and see the real branded email
// (desktop or phone) filled in for that applicant. One email per applicant through the outbox, never a shared list.
// Sending a template again is allowed with a warning; a decision email needs the matching approved decision.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, post, ApiError } from '../api.ts';
import { Icon, fmtDate, useToast } from '../ui.tsx';
import { isTopDialog, radioKeys, radioTab, useDialogFocus } from '../focus.ts';
import { StatusBadge, stageLabel } from './badges.tsx';
import { EmailEditor, type EmailEditorHandle, type EmailForm } from './EmailEditor.tsx';
import { chunks, okHref, formOf } from '../../server/modules/settings/email-markup.ts';
import './composer.css';
import { OUTCOMES } from '../../server/modules/apply/stages.ts';

type Lang = 'en' | 'fr' | 'ar';
type Variant = { subject: string; body: string };
type Tpl = { key: string; label: string; group: string; stage: string | null; variants: Record<Lang, Variant>; source: string };
type Rcpt = { id: string; submissionId: string; reference: string; name: string; email: string; validEmail: boolean; lang: Lang; status: string; callId: string; inBin: boolean; decision: string | null; sent: Record<string, string> };
type Ctx = { variables: Record<string, string>; calls: { id: string; reference: string; title: string }[]; sharedTemplates: boolean; templates: Tpl[]; recipients: Rcpt[]; pictures: Record<string, string>; forms: EmailForm[] };
type Preview = { to: string; lang: Lang; subject: string; html?: string; text: string; unknown: string[] };

const LANGS: [Lang, string][] = [['en', 'English'], ['fr', 'Français'], ['ar', 'العربية']];
const BLANK = 'blank';
const PICKER: [string, string, string[]][] = [
  ['received', 'Received', ['receipt']],
  ['eligibility', 'Eligibility check', ['stage_eligibility_review', 'missing_documents']],
  ['review', 'In review', ['stage_under_evaluation']],
  ['shortlist', 'Shortlist and interview', ['stage_shortlisted', 'stage_interview']],
  ['reminder', 'Reminder', ['reminder']],
  ['decision', 'Decision', ['decision_selected', 'decision_waitlisted', 'decision_not_selected']],
  ['withdrawn', 'Withdrawn', ['stage_withdrawn']],
];
/** From the Participants tab: only the texts that make sense for people who were selected. */
const FOR_PEOPLE: [string, string, string[]][] = [
  ['participants', 'Participants', ['participant_info', 'participant_change', 'participant_reminder', 'participant_thanks']],
  ['decision', 'Decision', ['decision_selected', 'decision_waitlisted']],
];
const OUTCOME: Record<string, string> = { decision_selected: 'selected', decision_waitlisted: 'waitlisted', decision_not_selected: 'not_selected' };
const OUTCOME_LABEL: Record<string, string> = Object.fromEntries(Object.entries(OUTCOMES).map(([k, d]) => [k, d.label]));
const EARLY = ['submitted', 'eligibility_review', 'under_evaluation'];
const PLACEHOLDER = /\[[^\]\n]{2,120}\](?!\()/;
const errText = (e: unknown) => (e instanceof ApiError && e.details?.length ? `${e.message} ${e.details.map((d) => d.message).join(' ')}` : (e as Error).message);
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Whether a template suits an applicant: a decision email needs that approved decision; a stage email suits its stage. */
function fit(t: { key: string; stage: string | null }, r: Rcpt): 'ok' | 'fits' | 'off' | 'blocked' {
  const o = OUTCOME[t.key];
  if (o) return r.decision === o ? 'fits' : 'blocked';
  if (t.stage) return r.status === t.stage ? 'fits' : 'off';
  if (t.key === 'missing_documents') return EARLY.includes(r.status) ? 'fits' : 'ok';
  if (t.key === 'receipt') return r.status === 'submitted' ? 'fits' : 'ok';
  return 'ok';
}

/** `people` (Participants tab) writes to exactly these people, "<application>:<team member key>", instead of whole applications. */
export function Composer({ ids, people, initialKey, onClose, onDone }: { ids: string[]; people?: string[]; initialKey?: string; onClose: () => void; onDone: (msg: string) => void }) {
  const toast = useToast();
  const [ctx, setCtx] = useState<Ctx | null>(null); const [err, setErr] = useState('');
  const [ready, setReady] = useState<boolean | null>(null);
  const [key, setKey] = useState<string>(BLANK);
  const [drafts, setDrafts] = useState<Record<Lang, Variant>>({ en: { subject: '', body: '' }, fr: { subject: '', body: '' }, ar: { subject: '', body: '' } });
  const [dirty, setDirty] = useState(false);
  const [lang, setLang] = useState<Lang>('en');
  const [q, setQ] = useState(''); const [hi, setHi] = useState(0);
  const [device, setDevice] = useState<'desktop' | 'phone'>('desktop');
  const [pvFor, setPvFor] = useState<string>('');
  const [pv, setPv] = useState<Preview | null>(null); const [pvBusy, setPvBusy] = useState(false);
  const [confirming, setConfirming] = useState(false); const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<null | { queued: number; skippedNoEmail: number; sentBefore: number; skipped: number }>(null);
  const search = useRef<HTMLInputElement>(null); const subjectRef = useRef<HTMLInputElement>(null); const bodyRef = useRef<EmailEditorHandle>(null);
  const lastField = useRef<'subject' | 'body'>('body'); const doneBtn = useRef<HTMLButtonElement>(null); const shell = useRef<HTMLDivElement>(null); useDialogFocus(shell);

  // ------------------------------------------------------------ load
  useEffect(() => {
    api('/apply/overview').then((o) => setReady(o.outbox?.ready ?? null)).catch(() => {});
    post<Ctx>('/apply/messages/compose/context', { submissionIds: ids, ...(people ? { people } : {}) }).then((c) => {
      if (!people) c.templates = c.templates.filter((t) => t.group !== 'participants' || c.recipients.every((r) => r.status === 'selected'));
      else { const keep = FOR_PEOPLE.flatMap((g) => g[2]); c.templates = c.templates.filter((t) => keep.includes(t.key)); }
      setCtx(c);
      const live = c.recipients.filter((r) => !r.inBin);
      const counts = LANGS.map(([l]) => [l, live.filter((r) => r.lang === l).length] as const).sort((a, b) => b[1] - a[1]);
      const main = c.recipients.length === 1 ? c.recipients[0].lang : counts[0][1] ? counts[0][0] : 'en';
      setLang(main); setPvFor(live.find((r) => r.lang === main)?.id ?? live[0]?.id ?? '');
      // start from the template asked for, else (one applicant) the one written for where they are and not sent yet
      const one = c.recipients.length === 1 ? c.recipients[0] : null;
      const suggested = initialKey ?? (one ? c.templates.find((t) => fit(t, one) === 'fits' && t.key !== 'receipt' && !one.sent[t.key])?.key : undefined);
      const t = suggested ? c.templates.find((x) => x.key === suggested) : undefined;
      if (t) { setKey(t.key); setDrafts(structuredClone(t.variants)); }
    }).catch((e) => setErr(errText(e)));
  }, [ids.join(','), people?.join(',')]);
  useEffect(() => { if (ctx) { if (key === BLANK) search.current?.focus(); else focusBody(); } }, [!!ctx]);

  const noun = people ? 'participant' : 'applicant';
  const rcpts = ctx?.recipients ?? [];
  const live = rcpts.filter((r) => !r.inBin);
  const single = rcpts.length === 1 ? rcpts[0] : null;
  const tpl = ctx?.templates.find((t) => t.key === key) ?? null;
  // decision emails go only to applicants with that approved decision; the others are left out (and shown)
  const targets = useMemo(() => live.filter((r) => !tpl || fit(tpl, r) !== 'blocked'), [live, tpl]);
  const blocked = live.length - targets.length;
  const withEmail = targets.filter((r) => r.validEmail);
  const langsUsed = useMemo(() => (single ? [single.lang] : [...new Set(targets.map((r) => r.lang))]), [single, targets]);
  const tabs: Lang[] = single ? ['en', 'fr', 'ar'] : (LANGS.map(([l]) => l).filter((l) => langsUsed.includes(l)) as Lang[]);
  const filled = (v: Variant) => v.subject.trim() !== '' || v.body.trim() !== '';
  // what is sent: for one applicant, the version on screen; for several, each written version (others fall back to English)
  const sending: Partial<Record<Lang, Variant>> = single ? { [lang]: drafts[lang] } : Object.fromEntries(tabs.filter((l) => filled(drafts[l])).map((l) => [l, drafts[l]]));
  const fallback = !single ? tabs.filter((l) => !filled(drafts[l])) : [];
  const fallbackTo = (sending.en ? 'en' : (Object.keys(sending)[0] as Lang | undefined)) ?? 'en';
  const cur = drafts[lang];
  const problems = Object.entries(sending).flatMap(([l, v]) => {
    const out: string[] = []; const name = LANGS.find((x) => x[0] === l)![1]; const many = !single && tabs.length > 1;
    if (v!.subject.trim().length < 3) out.push(`Write a subject${many ? ` (${name})` : ''}.`);
    if (v!.body.trim().length < 10) out.push(`Write the message${many ? ` (${name})` : ''}.`);
    if (v!.body.length > 10000) out.push(`The message is too long${many ? ` (${name})` : ''}.`);
    const dead = chunks(v!.body).find((c) => c.kind === 'button' && !formOf(c.target) && !okHref(c.target)); if (dead?.kind === 'button') out.push(`Add the link of the button “${dead.label}”${many ? ` (${name})` : ''}.`);
    const hole = `${v!.subject}\n${v!.body}`.match(PLACEHOLDER)?.[0]; if (hole) out.push(`Fill in or remove ${hole}${many ? ` (${name})` : ''}.`);
    return out;
  });
  if (!Object.keys(sending).length) problems.push('Write the subject and the message.');
  if (pv?.unknown.length) problems.push(`Unknown variable: ${pv.unknown.map((x) => `{{${x}}}`).join(', ')}.`);
  if (!withEmail.length && ctx) problems.push(single ? `This ${noun} has no valid email address.` : 'None of them has a valid email address.');
  const sentBefore = tpl ? targets.filter((r) => r.sent[tpl.key]) : [];
  const offStage = tpl?.stage ? targets.filter((r) => r.status !== tpl.stage) : [];
  const canSend = !!ctx && !busy && !problems.length;

  // ------------------------------------------------------------ preview (debounced, stale answers dropped)
  const seq = useRef(0);
  useEffect(() => {
    if (!ctx || !pvFor) return;
    const n = ++seq.current; setPvBusy(true);
    const tm = setTimeout(() => {
      post<Preview>('/apply/messages/compose/preview', { submissionId: pvFor.split(':')[0], ...(people ? { member: pvFor.split(':')[1] ?? '' } : {}), lang, subject: cur.subject, body: cur.body })
        .then((r) => { if (n === seq.current) { setPv(r); setPvBusy(false); } }).catch(() => { if (n === seq.current) setPvBusy(false); });
    }, 280);
    return () => clearTimeout(tm);
  }, [ctx, pvFor, lang, cur.subject, cur.body]);
  // the preview follows the language tab: show someone who reads that language when there is one
  // and always someone who actually gets this email
  const targetIds = targets.map((r) => r.id).join(',');
  useEffect(() => {
    if (single || !targets.length) return;
    const now = targets.find((x) => x.id === pvFor);
    if (!now || now.lang !== lang) { const r = targets.find((x) => x.lang === lang) ?? now ?? targets[0]; if (r.id !== pvFor) setPvFor(r.id); }
  }, [lang, targetIds]);

  // ------------------------------------------------------------ actions
  // focus the message, with any "[fill this in]" text selected so staff type straight over it
  const focusBody = (blank = false) => {
    if (blank) { subjectRef.current?.focus(); return; }
    setTimeout(() => bodyRef.current?.focus(), 0);   // once the editor shows the new text
  };
  const pick = useCallback((k: string) => {
    if (!ctx || k === key) { subjectRef.current?.focus(); return; }
    if (dirty && !window.confirm('Replace your changes with this template?')) return;
    const t = ctx.templates.find((x) => x.key === k);
    setKey(k); setDirty(false); setConfirming(false);
    setDrafts(t ? structuredClone(t.variants) : { en: { subject: '', body: '' }, fr: { subject: '', body: '' }, ar: { subject: '', body: '' } });
    focusNext.current = true;
  }, [ctx, key, dirty]);
  const focusNext = useRef(false);
  useEffect(() => { if (focusNext.current) { focusNext.current = false; focusBody(key === BLANK); } }, [key, drafts]);
  const edit = (f: keyof Variant, v: string) => { setDrafts((d) => ({ ...d, [lang]: { ...d[lang], [f]: v } })); setDirty(true); setConfirming(false); };
  const insertVar = (name: string) => {
    const token = `{{${name}}}`;
    if (lastField.current === 'body') { bodyRef.current?.insert(token); return; }
    const el = subjectRef.current; if (!el) return;
    const a = el.selectionStart ?? el.value.length, b = el.selectionEnd ?? a;
    edit('subject', el.value.slice(0, a) + token + el.value.slice(b));
    setTimeout(() => { el.focus(); el.setSelectionRange(a + token.length, a + token.length); }, 0);
  };
  const reset = () => { if (!tpl) return; setDrafts((d) => ({ ...d, [lang]: { ...tpl.variants[lang] } })); };
  async function send() {
    if (!canSend) return;
    if (!single && !confirming) { setConfirming(true); return; }
    setBusy(true);
    try {
      const r = await post<{ queued: number; skippedNoEmail: number; sentBefore: number }>('/apply/messages/compose/send', { key: key === BLANK ? null : key, submissionIds: [...new Set(targets.map((x) => x.submissionId))], ...(people ? { people: targets.map((x) => x.id) } : {}), variants: sending, confirm: targets.length });
      setDone({ ...r, skipped: blocked + (rcpts.length - live.length) });
      onDone(r.queued ? `${plural(r.queued, 'email')} sent to the outbox.` : 'Nothing was queued.');
    } catch (e) { toast(errText(e), true); setConfirming(false); } finally { setBusy(false); }
  }
  useEffect(() => { if (done) doneBtn.current?.focus(); }, [done]);
  const close = useCallback(() => { if (busy) return; if (dirty && !done && !window.confirm('Close without sending? Your changes are lost.')) return; onClose(); }, [busy, dirty, done, onClose]);

  // ------------------------------------------------------------ templates list and keyboard
  const items = useMemo(() => {
    if (!ctx) return [] as { key: string; label: string; group: string; subject: string }[];
    const picker = people ? FOR_PEOPLE : [...PICKER, FOR_PEOPLE[0]], known = new Set(picker.flatMap((g) => g[2]));
    const all = [{ key: BLANK, label: 'Blank email', group: 'Start', subject: 'Write your own message' },
      ...picker.flatMap(([, g, ks]) => ks.map((k) => ctx.templates.find((t) => t.key === k)).filter(Boolean).map((t) => ({ key: t!.key, label: t!.label, group: g, subject: t!.variants[lang]?.subject ?? t!.variants.en.subject }))),
      ...ctx.templates.filter((t) => !known.has(t.key)).map((t) => ({ key: t.key, label: t.label, group: 'Other', subject: t.variants.en.subject }))];
    const s = q.trim().toLowerCase();
    return s ? all.filter((x) => `${x.label} ${x.group} ${x.subject}`.toLowerCase().includes(s)) : all;
  }, [ctx, q, lang]);
  useEffect(() => { setHi(0); }, [q]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const at = e.target as HTMLElement | null;
      if (e.key === 'Escape' && (!isTopDialog(shell.current) || at?.closest?.('.eme-pop'))) return;   // the picture picker or the link box closes first
      if (!isTopDialog(shell.current)) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (confirming) setConfirming(false); else close(); return; }
      if (done) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void send(); return; }
      const typing = /INPUT|TEXTAREA|SELECT/.test(at?.tagName ?? '') || !!at?.isContentEditable;
      if ((e.key === '/' && !typing) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !at?.closest?.('.eme'))) { e.preventDefault(); search.current?.focus(); search.current?.select(); }
    };
    window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true);
  });
  const listKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(items.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === 'Enter' && items[hi]) { e.preventDefault(); pick(items[hi].key); }
  };
  useEffect(() => { shell.current?.querySelector('.ecx-item.hi')?.scrollIntoView({ block: 'nearest' }); }, [hi]);

  // ------------------------------------------------------------ item badges
  const badge = (k: string) => {
    if (!ctx || k === BLANK) return null;
    const t = ctx.templates.find((x) => x.key === k)!;
    if (single) {
      const f = fit(t, single); const s = single.sent[k];
      return <>{f === 'blocked' && <em className="ecx-tag lock" title={`Needs an approved “${OUTCOME_LABEL[OUTCOME[k]]}” decision`}><Icon n="lock" />Needs the decision</em>}
        {f === 'fits' && <em className="ecx-tag fit">Fits this stage</em>}
        {s && <em className="ecx-tag sent" title={`Already sent ${fmtDate(s)}`}><Icon n="check" />Sent {new Date(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</em>}</>;
    }
    const ok = live.filter((r) => fit(t, r) !== 'blocked').length; const s = live.filter((r) => r.sent[k]).length; const fits = live.filter((r) => fit(t, r) === 'fits').length;
    return <>{ok < live.length && <em className={`ecx-tag ${ok ? '' : 'lock'}`}>{ok ? `For ${ok} of ${live.length}` : 'None has this decision'}</em>}
      {fits > 0 && fits === live.length && <em className="ecx-tag fit">Fits all</em>}
      {s > 0 && <em className="ecx-tag sent"><Icon n="check" />Sent to {s}</em>}</>;
  };
  const disabled = (k: string) => !!ctx && k !== BLANK && !live.some((r) => fit(ctx.templates.find((x) => x.key === k)!, r) !== 'blocked');

  const title = single ? <>Email <b>{single.name || single.reference}</b></> : <>Email <b>{plural(rcpts.length, noun)}</b></>;
  const pvR = rcpts.find((r) => r.id === pvFor);
  const kbd = isMac ? '⌘' : 'Ctrl';

  return createPortal(<div className="ecx-back" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
    <div className="ecx" role="dialog" aria-modal="true" aria-label={single ? `Email ${single.name}` : `Email the ${noun}s`} ref={shell} tabIndex={-1}>
      <header className="ecx-head">
        <div className="ecx-title"><span className="ecx-ico"><Icon n="mail" /></span><h2>{title}</h2>{tpl && !done && <span className="ecx-chip">{tpl.label}</span>}</div>
        <button type="button" className="adr-icon" onClick={close} aria-label="Close" title="Close (Esc)"><Icon n="x" /></button>
      </header>
      {err ? <div className="ecx-pad"><div className="notice n-warn"><div>{err}</div></div></div>
      : !ctx ? <div className="ecx-pad ecx-loading"><div className="skeleton" style={{ height: 18, width: '40%' }} /><div className="skeleton" style={{ height: 260 }} /></div>
      : done ? <div className="ecx-done" role="status">
          <div className="ecx-done-mark"><Icon n="check" /></div>
          <h3>{done.queued ? (single ? 'Sent to the outbox' : `${plural(done.queued, 'email')} sent to the outbox`) : 'Nothing was sent'}</h3>
          <p>{done.queued ? (ready === false ? 'Email sending is not set up yet: it waits in the outbox and goes out once it is (Settings → Email).' : 'It leaves within a minute, one separate email per person. Follow it in the Emails tab.') : `No ${noun} had a valid email address.`}</p>
          <ul>{single ? <li><span>To</span><b>{single.name}</b> · {single.email}</li> : <li><span>Recipients</span><b>{done.queued}</b> separate emails · nobody sees the others</li>}
            {tpl && <li><span>Template</span>{tpl.label}</li>}
            {done.sentBefore > 0 && <li><span>Again</span>{single ? 'They had received this template before.' : `${done.sentBefore} had received this template before.`}</li>}
            {done.skippedNoEmail > 0 && <li><span>Skipped</span>{plural(done.skippedNoEmail, noun)} without a valid email address</li>}
            {done.skipped > 0 && <li><span>Left out</span>{plural(done.skipped, noun)} (no matching decision, or in the bin)</li>}</ul>
          <button ref={doneBtn} type="button" className="btn btn-primary" onClick={onClose}>Done</button>
        </div>
      : <div className="ecx-grid">
        {/* ---------------- templates */}
        <aside className="ecx-list" aria-label="Templates">
          <div className="ecx-search"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.5" /><path d="m13.2 13.2 3.8 3.8" /></svg><input ref={search} type="search" placeholder="Search templates" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={listKey} aria-label="Search templates" aria-controls="ecx-items" /><kbd>/</kbd></div>
          {single && <div className="ecx-where"><small>Now</small><StatusBadge category="stage" status={single.status} size="sm" />{single.decision && <StatusBadge category="decision" status={single.decision} size="sm" />}</div>}
          <div id="ecx-items" className="ecx-items" role="listbox" aria-label="Templates" onKeyDown={listKey} tabIndex={-1}>
            {!items.length && <p className="ecx-empty">No template matches “{q}”.</p>}
            {items.map((it, i) => <div key={it.key}>
              {(i === 0 || items[i - 1].group !== it.group) && <h4>{it.group}</h4>}
              <button type="button" role="option" aria-selected={key === it.key} disabled={disabled(it.key)} className={`ecx-item${key === it.key ? ' on' : ''}${hi === i ? ' hi' : ''}`} onMouseEnter={() => setHi(i)} onClick={() => pick(it.key)}>
                <span className="ecx-item-t">{it.key === BLANK && <Icon n="edit" />}{it.label}</span>
                <span className="ecx-item-s">{it.subject}</span>
                <span className="ecx-tags">{badge(it.key)}</span>
              </button></div>)}
          </div>
          <p className="ecx-keys"><kbd>↑</kbd><kbd>↓</kbd> choose · <kbd>Enter</kbd> use · <kbd>{kbd}</kbd><kbd>Enter</kbd> send</p>
        </aside>

        {/* ---------------- editor */}
        <section className="ecx-edit" aria-label="Message">
          <div className="ecx-to">
            <small>To</small>
            {single ? <span className="ecx-rcpt"><b>{single.name || single.reference}</b><span className={single.validEmail ? '' : 'bad'}>{single.email || 'no email address'}</span><span className="mono">{single.reference}</span></span>
              : <span className="ecx-rcpt"><b>{plural(withEmail.length, noun)}</b><span>one separate email each · never CC</span>
                {LANGS.filter(([l]) => targets.some((r) => r.lang === l)).map(([l]) => <span key={l} className="ecx-lc">{l.toUpperCase()} {targets.filter((r) => r.lang === l).length}</span>)}</span>}
          </div>
          {!single && (blocked > 0 || rcpts.length > live.length || targets.length > withEmail.length) && <div className="ecx-note">{[
            blocked ? `${plural(blocked, noun)} without an approved “${OUTCOME_LABEL[OUTCOME[key]]}” decision ${blocked === 1 ? 'is' : 'are'} left out` : '',
            rcpts.length > live.length ? `${rcpts.length - live.length} in the bin left out` : '',
            targets.length > withEmail.length ? `${targets.length - withEmail.length} without a valid email address skipped` : ''].filter(Boolean).join(' · ')}.</div>}
          <div className="ecx-langs" role="tablist" aria-label="Language">
            {tabs.map((l) => <button key={l} type="button" role="tab" aria-selected={lang === l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>
              {LANGS.find((x) => x[0] === l)![1]}{single?.lang === l && <small>their language</small>}{!single && fallback.includes(l) && Object.keys(sending).length > 0 && <small>gets the {LANGS.find((x) => x[0] === fallbackTo)![1]} text</small>}</button>)}
            <span style={{ flex: 1 }} />
            {tpl && <button type="button" className="ecx-link" onClick={reset} title="Undo your changes in this language">Reset text</button>}
          </div>
          {single && lang !== single.lang && <div className="ecx-note warn">{single.name || `The ${noun}`} applied in {LANGS.find((x) => x[0] === single.lang)![1]}. This email goes in {LANGS.find((x) => x[0] === lang)![1]}.</div>}
          <label className="ecx-field"><span>Subject</span>
            <input ref={subjectRef} dir={lang === 'ar' ? 'rtl' : 'ltr'} className="input" maxLength={200} value={cur.subject} onFocus={() => { lastField.current = 'subject'; }} onChange={(e) => edit('subject', e.target.value.replace(/[\r\n]/g, ' '))} placeholder="Subject" /></label>
          <div className="ecx-field ecx-grow"><span>Message</span>
            <EmailEditor handle={bodyRef} name="Message" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang} value={cur.body} pictures={ctx.pictures} forms={ctx.forms} onFocus={() => { lastField.current = 'body'; }} onChange={(v) => edit('body', v)} /></div>
          <div className="ecx-vars" aria-label="Insert a variable"><small>Insert</small>{Object.entries(ctx.variables).map(([k, d]) => <button key={k} type="button" title={d} onMouseDown={(e) => e.preventDefault()} onClick={() => insertVar(k)}>{`{{${k}}}`}</button>)}</div>
          <div className="ecx-warns" aria-live="polite">
            {sentBefore.length > 0 && <div className="ecx-note warn"><Icon n="history" />{single ? `“${tpl!.label}” was already sent to them on ${fmtDate(single.sent[tpl!.key])}. You can send it again.` : `${plural(sentBefore.length, noun)} already received “${tpl!.label}”. They get it again.`}</div>}
            {offStage.length > 0 && <div className="ecx-note">{single ? <>Written for <b>{stageLabel(tpl!.stage!)}</b>; they are at <b>{stageLabel(single.status)}</b>. Check the text fits.</> : <>{plural(offStage.length, noun)} {offStage.length === 1 ? 'is' : 'are'} not at <b>{stageLabel(tpl!.stage!)}</b>. Check the text fits.</>}</div>}
            {ctx.sharedTemplates && <div className="ecx-note">These applications belong to {ctx.calls.length} calls: the texts are the Studio defaults, and {'{{call_title}}'} fills in each person’s call.</div>}
            {ready === false && <div className="ecx-note warn">Email sending is not set up yet: emails wait in the outbox until it is (Settings → Email).</div>}
          </div>
        </section>

        {/* ---------------- preview */}
        <section className="ecx-prev" aria-label="Preview">
          <div className="ecx-prev-bar">
            <div className="ecx-seg" role="radiogroup" aria-label="Preview size" onKeyDown={radioKeys}>
              <button type="button" role="radio" aria-checked={device === 'desktop'} tabIndex={radioTab(device === 'desktop')} className={device === 'desktop' ? 'on' : ''} onClick={() => setDevice('desktop')}><Icon n="monitor" />Desktop</button>
              <button type="button" role="radio" aria-checked={device === 'phone'} tabIndex={radioTab(device === 'phone')} className={device === 'phone' ? 'on' : ''} onClick={() => setDevice('phone')}><Icon n="side" />Phone</button>
            </div>
            {!single && <select className="select ecx-pvfor" value={pvFor} onChange={(e) => setPvFor(e.target.value)} aria-label="Preview for">
              {targets.map((r) => <option key={r.id} value={r.id}>{r.name || r.reference} · {r.lang.toUpperCase()}</option>)}</select>}
            <span className={`ecx-live${pvBusy ? ' busy' : ''}`}>{pvBusy ? 'Updating…' : 'Live preview'}</span>
          </div>
          <div className="ecx-mailhead">
            <div><span className="lbl">To</span>{pvR ? `${pvR.name} <${pvR.email}>` : '—'}</div>
            <div className="ecx-subj" dir={lang === 'ar' ? 'rtl' : 'ltr'}>{pv?.subject || <span className="muted">No subject</span>}</div>
          </div>
          <div className={`ecx-frame is-${device}`}>{!pv ? <div className="skeleton" style={{ height: '100%' }} /> : pv.html ? <iframe title="How the email will look" sandbox="" srcDoc={pv.html} /> : <pre>{pv.text}</pre>}</div>
          <p className="ecx-fine">Exactly what {single ? 'they' : 'this person'} will receive, with their details filled in.</p>
        </section>
      </div>}
      {ctx && !done && <footer className="ecx-foot">
        <div className="ecx-why" aria-live="polite">{problems[0] ? <span className="bad">{problems[0]}</span> : confirming ? <b>Send {plural(withEmail.length, 'separate email')}? Press Send again to confirm.</b> : <span>{single ? 'One email, to this person only.' : 'One email per person. Nobody sees the other recipients.'}</span>}</div>
        <button type="button" className="btn" onClick={confirming ? () => setConfirming(false) : close} disabled={busy}>{confirming ? 'Back' : 'Cancel'}</button>
        <button type="button" className={`btn btn-primary ecx-send${confirming ? ' sure' : ''}`} disabled={!canSend} onClick={() => void send()} title={`${kbd}+Enter`}>
          <Icon n="send" />{busy ? 'Sending…' : confirming ? `Confirm: send ${withEmail.length}` : single ? 'Send' : `Send ${plural(withEmail.length, 'email')}`}<kbd>{kbd}↵</kbd></button>
      </footer>}
    </div>
  </div>, document.body);
}
