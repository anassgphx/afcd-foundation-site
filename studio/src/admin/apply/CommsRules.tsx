// Communication centre → Automatic: what Studio does by itself. Each rule is one sentence with a switch; it says who is
// next and when. Rules are built from a ready one, show exactly whom they would write to, and switch on only after the
// number of people written to at once is confirmed.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, del, post, put, ApiError } from '../api.ts';
import { Icon, Link, Modal, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { Dot, Paper, Switch, Write, langName, useTop, type Seen } from './CommsParts.tsx';
import { AUD, HOLE, LANGS, errText, n, people as pp, when, type Aud, type Control, type Lang, type Person, type Variants, at as when_ } from './comms.ts';

type Trig = 'enters' | 'no_answer' | 'silence' | 'event' | 'received' | 'unanswered';
type Set_ = { audience?: Aud; amount?: number; unit?: 'hours' | 'days'; times?: number; when?: 'before' | 'after'; hour?: number; existing?: boolean; onlyComing?: boolean; people?: string[] };
type Next = { who: string; name: string; reference: string; lang: Lang; at: string };
type Rule = { id: string; trigger: Trig; name: string; settings: Set_; variants: Variants; enabled: boolean; rev: number; by: string | null; updatedAt: string; sent: number; lastSent: string | null; answers: number; planned: number; next: Next | null };
type Recipe = { id: string; trigger: Trig; name: string; why: string; settings: Set_; variants: Variants };
type Brakes = { paused: boolean; fromHour: number; toHour: number; weekends: boolean; dailyMax: number };
type Data = { brakes: Brakes; open: boolean; today: number; recipes: Recipe[]; rules: Rule[]; mailbox: { on: boolean }; mailReady: boolean; timeZone: string; eventDate: string | null;
  builtIn: { receipt: boolean; stages: string[]; stageKeys: { key: string; status: string; label: string }[]; checkin: { date: string; on: boolean } | null } };
type Draft = { id?: string; rev: number; trigger: Trig; name: string; settings: Set_; variants: Variants; enabled: boolean };

const ICON: Record<Trig, string> = { enters: 'users', no_answer: 'bell', silence: 'clock', event: 'calendar', received: 'mail', unanswered: 'alert' };
const KIND: [Trig, string, string][] = [['enters', 'Someone joins a group', 'Next steps some time after the result'], ['no_answer', 'Someone hasn’t answered Yes or No', 'A reminder with the same buttons'], ['event', 'Before or after the event', 'Practical information, thanks'], ['silence', 'Someone has heard nothing for a while', 'A sign of life while you decide'], ['received', 'Someone writes to us', '“We have your email”'], ['unanswered', 'An email waits too long', 'A note to your colleagues, not to the person']];
const wait = (s: Set_) => n(s.amount ?? 1, s.unit === 'hours' ? 'hour' : 'day'), grp = (s: Set_) => `“${AUD[s.audience ?? 'all']}”`;
/** The rule as one sentence. */
function says(t: Trig, s: Set_): string {
  if (t === 'enters') return `${wait(s)} after someone ${s.audience === 'selected' || s.audience === 'waitlisted' || s.audience === 'not_selected' ? `is told they are on ${grp(s)}` : s.audience === 'review' || s.audience === 'all' ? 'applies' : `joins ${grp(s)}`}, send this email once.`;
  if (t === 'no_answer') return `When someone hasn’t pressed Yes or No, ask again every ${s.amount === 1 ? (s.unit === 'hours' ? 'hour' : 'day') : wait(s)}, ${s.times === 1 ? 'once' : `at most ${s.times ?? 1} times`}. Stops when they answer or write to you.`;
  if (t === 'silence') return `When someone on ${grp(s)} has heard nothing for ${wait(s)}, send this email, ${s.times === 1 || !s.times ? 'once' : `at most ${s.times} times`}.`;
  if (t === 'event') return `${wait(s)} ${s.when === 'after' ? 'after' : 'before'} the event at ${String(s.hour ?? 10).padStart(2, '0')}:00, write to ${s.onlyComing ? 'people who said they are coming' : `everyone on ${grp(s)} who didn’t say no`}.`;
  if (t === 'received') return 'When someone writes to you, confirm at once. At most one a day per person, never to automatic replies.';
  return `When an email has waited ${wait(s)} for an answer, tell the colleague in charge${s.people?.length ? ` and ${n(s.people.length, 'other', 'others')}` : ''}.`;
}

export function CommsRules({ callId, c }: { callId: string; c: Control }) {
  const toast = useToast(), base = `/apply/calls/${callId}/comms/rules`;
  const [d, setD] = useState<Data | null>(null), [edit, setEdit] = useState<Draft | null>(null), [limits, setLimits] = useState(false), [busy, setBusy] = useState(''), [sure, setSure] = useState<{ r: Rule; now: number; list: Next[] } | null>(null);
  const load = useCallback(() => api<Data>(base).then(setD).catch((e) => toast(errText(e), true)), [base]);
  useEffect(() => { void load(); }, [load]);
  async function flip(r: Rule, confirm?: number) {
    setBusy(r.id);
    try { await put(`${base}/${r.id}`, { trigger: r.trigger, name: r.name, settings: r.settings, variants: r.variants, enabled: !r.enabled, rev: r.rev, ...(confirm !== undefined ? { confirm } : {}) }); toast(r.enabled ? 'Off. Nothing more leaves from this rule.' : 'On. Studio takes care of it.'); setSure(null); await load(); }
    catch (e) { if (e instanceof ApiError && e.details?.[0]?.path === 'confirm') { const p = await post(`${base}/preview?rule=${r.id}`, { trigger: r.trigger, name: r.name, settings: r.settings, variants: r.variants, enabled: true }).catch(() => null); setSure({ r, now: Number(e.details[0].message), list: p?.people ?? [] }); } else toast(errText(e), true); } finally { setBusy(''); }
  }
  async function brakes(b: Brakes, msg: string) { setBusy('brakes'); try { await put(`${base}/settings`, b); toast(msg); setLimits(false); await load(); } catch (e) { toast(errText(e), true); } finally { setBusy(''); } }
  async function builtin(key: string) { if (!d) return; setBusy(key); try { if (key === 'receipt') await put(`/apply/calls/${callId}/receipts`, { enabled: !d.builtIn.receipt }); else { const s = d.builtIn.stages; await put(`/apply/calls/${callId}/auto-emails`, { stages: s.includes(key) ? s.filter((x) => x !== key) : [...s, key] }); } await load(); } catch (e) { toast(errText(e), true); } finally { setBusy(''); } }
  if (!d) return <Loading />;
  if (edit) return <Editor callId={callId} c={c} d={d} start={edit} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await load(); }} />;
  const on = d.rules.filter((r) => r.enabled), b = d.brakes, used = new Set(d.rules.map((r) => r.name));
  const card = (r: Rule) => <article key={r.id} className={`cc-rule${r.enabled ? ' on' : ''}`}><span className="cc-ri"><Icon n={ICON[r.trigger]} /></span>
    <div><h4>{r.name}</h4><p>{says(r.trigger, r.settings)}</p>
      <small>{!r.enabled ? 'Off' : b.paused ? 'Paused with everything else' : r.next ? <><b>Next:</b> {r.next.name}, {new Date(r.next.at) <= new Date() ? 'in the next minutes' : when_(r.next.at, d.timeZone)}{r.planned > 1 ? ` · ${r.planned - 1} more after that` : ''}</> : r.trigger === 'received' || r.trigger === 'unanswered' ? (d.mailbox.on ? 'Watching the mailbox' : 'Works once the mailbox is connected') : 'Nobody is due now'}{r.trigger !== 'unanswered' && r.sent > 0 && <> · {n(r.sent, 'email')} sent{r.answers ? `, ${r.answers} answered` : ''}</>}</small></div>
    <button type="button" className="btn btn-sm" onClick={() => setEdit({ id: r.id, rev: r.rev, trigger: r.trigger, name: r.name, settings: r.settings, variants: r.variants, enabled: r.enabled })}>Change</button><Switch on={r.enabled} label={r.name} busy={busy === r.id} onClick={() => void flip(r)} /></article>;
  return <>
    <section className={`cc-run${b.paused ? ' off' : ''}`}><span className="cc-ri"><Icon n={b.paused ? 'lock' : 'spark'} /></span><div><b>{b.paused ? 'Everything automatic is paused' : on.length ? `${n(on.length, 'rule')} working for you` : 'Nothing is automatic yet'}</b>
      <span>{b.paused ? 'No rule sends anything until you start them again.' : `Emails leave between ${b.fromHour}:00 and ${b.toHour}:00${b.weekends ? '' : ', not at weekends'}, at most ${b.dailyMax} a day. ${d.today} in the last 24 hours.`}</span></div>
      <button type="button" className="btn" onClick={() => setLimits(true)}>Hours and limits</button>{(on.length > 0 || b.paused) && <button type="button" className={`btn${b.paused ? ' btn-primary' : ''}`} disabled={busy === 'brakes'} onClick={() => void brakes({ ...b, paused: !b.paused }, b.paused ? 'Running again' : 'Paused')}>{b.paused ? 'Start again' : 'Pause everything'}</button>}</section>
    {d.rules.length > 0 && <><h3 className="cc-h">Your rules</h3><section className="card cc-rules">{[...on, ...d.rules.filter((r) => !r.enabled)].map(card)}</section></>}
    <h3 className="cc-h">Ready to use<button type="button" className="cc-link" onClick={() => setEdit({ rev: 0, trigger: 'enters', name: '', settings: { audience: 'selected', amount: 1, unit: 'days' }, variants: {}, enabled: false })}>Make my own</button></h3>
    <div className="cc-recipes">{d.recipes.filter((r) => !used.has(r.name)).map((r) => <button key={r.id} type="button" onClick={() => setEdit({ rev: 0, trigger: r.trigger, name: r.name, settings: r.settings, variants: r.variants, enabled: false })}><span className="cc-ri"><Icon n={ICON[r.trigger]} /></span><b>{r.name}</b><span>{r.why}</span><em>Set it up</em></button>)}</div>
    <h3 className="cc-h">When an application moves</h3>
    <section className="card cc-rules"><article className="cc-rule"><span className="cc-ri"><Icon n="check" /></span><div><h4>Application received</h4><p>Sent at once to everyone who applies.</p></div><Link className="btn btn-sm" to={`/studio/apply/calls/${callId}/emails?tab=templates`}>Text</Link><Switch on={d.builtIn.receipt} label="Application received" busy={busy === 'receipt'} onClick={() => void builtin('receipt')} /></article>
      {d.builtIn.stageKeys.map((s) => <article key={s.key} className="cc-rule"><span className="cc-ri"><Icon n="layers" /></span><div><h4>{s.label}</h4><p>Sent when an application moves to this step.</p></div><Link className="btn btn-sm" to={`/studio/apply/calls/${callId}/emails?tab=templates`}>Text</Link><Switch on={d.builtIn.stages.includes(s.key)} label={s.label} busy={busy === s.key} onClick={() => void builtin(s.key)} /></article>)}
      {d.builtIn.checkin && <article className="cc-rule"><span className="cc-ri"><Icon n="qr" /></span><div><h4>Check-in email with the QR code</h4><p>{d.builtIn.checkin.on ? 'Leaves by itself 48 hours before the event.' : 'Off: sent by hand from the Check-in tab.'}</p></div><Link className="btn btn-sm" to={`/studio/apply/calls/${callId}/checkin`}>Check-in tab</Link></article>}</section>
    <p className="cc-fine">Results are never sent by a rule. Selected, waiting list and not selected emails always leave from your hand.</p>
    {limits && <Limits b={b} tz={d.timeZone} busy={busy === 'brakes'} onClose={() => setLimits(false)} onSave={(x) => void brakes(x, 'Saved')} />}
    {sure && <Sure now={sure.now} list={sure.list} name={sure.r.name} busy={!!busy} onClose={() => setSure(null)} onYes={() => void flip(sure.r, sure.now)} />}
  </>;
}
function Sure({ now, list, name, busy, onClose, onYes }: { now: number; list: Next[]; name: string; busy: boolean; onClose: () => void; onYes: () => void }) {
  return <Modal size="sm" title={`Write to ${pp(now)} now?`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Not yet</button><button type="button" className="btn btn-primary" disabled={busy} onClick={onYes}>Switch on, write to {now}</button></>}><div className="modal-b"><p>“{name}” already applies to {pp(now)}. Their emails leave as soon as you switch it on, within your hours and limits.</p><ul className="cc-names">{list.slice(0, 8).map((x) => <li key={x.who}>{x.name} <small>{x.reference}</small></li>)}{now > 8 && <li className="muted">and {now - 8} more</li>}</ul></div></Modal>;
}
function Limits({ b, tz, busy, onClose, onSave }: { b: Brakes; tz: string; busy: boolean; onClose: () => void; onSave: (b: Brakes) => void }) {
  const [x, setX] = useState(b), h = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  return <Modal size="sm" title="Hours and limits" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy || x.toHour <= x.fromHour || x.dailyMax < 1 || x.dailyMax > 400} onClick={() => onSave(x)}>Save</button></>}><div className="modal-b cc-form">
    <div className="cc-2"><label className="field"><span>From</span><select className="select" value={x.fromHour} onChange={(e) => setX({ ...x, fromHour: Number(e.target.value) })}>{h(0, 23).map((i) => <option key={i} value={i}>{i}:00</option>)}</select></label><label className="field"><span>To</span><select className="select" value={x.toHour} onChange={(e) => setX({ ...x, toHour: Number(e.target.value) })}>{h(1, 24).map((i) => <option key={i} value={i}>{i}:00</option>)}</select></label></div>
    <label className="cc-ck"><input type="checkbox" checked={x.weekends} onChange={(e) => setX({ ...x, weekends: e.target.checked })} />Also on Saturday and Sunday</label>
    <label className="field"><span>At most this many a day</span><input className="input" type="number" min={1} max={400} value={x.dailyMax} onChange={(e) => setX({ ...x, dailyMax: Number(e.target.value) })} /></label><p className="cc-fine">Times are in {tz.replace('_', ' ')}. What is over the limit leaves the next day. These limits are for rules only, not for emails you send yourself.</p></div></Modal>;
}

function Editor({ callId, c, d, start, onClose, onSaved }: { callId: string; c: Control; d: Data; start: Draft; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast(), base = `/apply/calls/${callId}/comms/rules`;
  const [x, setX] = useState<Draft>(start), [lang, setLang] = useState<Lang>('en'), [pics, setPics] = useState<Record<string, string>>({}), [team, setTeam] = useState<{ id: string; name: string }[]>([]), [p, setP] = useState<{ now: number; planned: number; people: Next[]; noEvent: boolean } | null>(null), [perr, setPerr] = useState(''), [busy, setBusy] = useState(''), [sure, setSure] = useState<number | null>(null), [gone, setGone] = useState(false);
  const s = x.settings, set = (q: Partial<Set_>) => setX({ ...x, settings: { ...s, ...q } }), mail = x.trigger !== 'unanswered';
  useEffect(() => { api<{ pictures: Record<string, string> }>(`/apply/email-templates?call=${callId}`).then((r) => setPics(r.pictures ?? {})).catch(() => {}); api<{ team: { id: string; name: string }[] }>(`/apply/calls/${callId}/comms/threads`).then((r) => setTeam(r.team)).catch(() => {}); }, []);
  const texts = Object.fromEntries(LANGS.filter(([l]) => x.variants[l]?.subject.trim() && x.variants[l]?.body.trim()).map(([l]) => [l, x.variants[l]])) as Variants, hole = Object.values(texts).map((v) => `${v!.subject}\n${v!.body}`.match(HOLE)?.[0]).find(Boolean);
  const payload = (enabled: boolean) => ({ trigger: x.trigger, name: x.name.trim(), settings: s, variants: mail ? texts : {}, enabled, rev: x.rev });
  const seq = useRef(0);
  useEffect(() => { const my = ++seq.current, t = setTimeout(() => { if (!mail || x.trigger === 'received' || !Object.keys(texts).length) { setP(null); setPerr(''); return; } post(`${base}/preview${x.id ? `?rule=${x.id}` : ''}`, { ...payload(false), name: x.name.trim().length > 2 ? x.name.trim() : 'New rule' }).then((r) => { if (my === seq.current) { setP(r); setPerr(''); } }).catch((e) => { if (my === seq.current) { setP(null); setPerr(errText(e)); } }); }, 400); return () => clearTimeout(t); }, [JSON.stringify([x.trigger, s, Object.keys(texts)])]);
  // the real email, for the next person the rule would write to (or anyone with an address)
  const [folk, setFolk] = useState<Person[]>([]), [pv, setPv] = useState<Seen | null>(null), sample = folk.find((y) => y.who === p?.people[0]?.who) ?? folk.find((y) => y.canEmail && y.audience === s.audience) ?? folk.find((y) => y.canEmail), cur = x.variants[lang], asks = x.trigger === 'no_answer' ? 'coming' : null;
  useEffect(() => { api<{ people: Person[] }>(`/apply/calls/${callId}/comms/people`).then((r) => setFolk(r.people)).catch(() => {}); }, []);
  const seen = useRef(0);
  useEffect(() => { if (!mail || !sample) return; const my = ++seen.current, t = setTimeout(() => { post(`/apply/calls/${callId}/comms/preview`, { who: sample.who, lang, subject: cur?.subject ?? '', body: cur?.body ?? '', question: asks, answerBy: null }).then((r) => { if (my === seen.current) setPv(r); }).catch(() => {}); }, 400); return () => clearTimeout(t); }, [sample?.who, lang, cur?.subject, cur?.body, mail, asks]);
  const top = useTop<HTMLDivElement>();
  const soon = !p?.people[0] || new Date(p.people[0].at).getTime() < Date.now() + 60_000;
  const missing = x.name.trim().length < 3 ? 'Give the rule a name.' : mail && !Object.keys(texts).length ? 'Write the email in at least one language.' : perr;
  async function save(enabled: boolean, confirm?: number) {
    setBusy(enabled ? 'on' : 'off');
    try { const b = { ...payload(enabled), ...(confirm !== undefined ? { confirm } : {}) }; if (x.id) await put(`${base}/${x.id}`, b); else await post(base, b); toast(enabled ? 'On. Studio takes care of it.' : 'Saved, switched off'); await onSaved(); }
    catch (e) { if (e instanceof ApiError && e.details?.[0]?.path === 'confirm') setSure(Number(e.details[0].message)); else { toast(errText(e), true); setSure(null); } } finally { setBusy(''); }
  }
  const num = (max: number) => <input className="input cc-num" type="number" min={1} max={max} aria-label="How many" value={s.amount ?? 1} onChange={(e) => set({ amount: Math.max(1, Math.min(max, Math.round(Number(e.target.value) || 1))) })} />;
  const unit = <select className="select" aria-label="Hours or days" value={s.unit ?? 'days'} onChange={(e) => set({ unit: e.target.value as 'hours' })}><option value="hours">hours</option><option value="days">days</option></select>;
  const aud = (ks: Aud[]) => <select className="select" aria-label="Group" value={s.audience ?? ks[0]} onChange={(e) => set({ audience: e.target.value as Aud })}>{ks.map((k) => <option key={k} value={k}>{AUD[k]}</option>)}</select>;
  const times = <select className="select" aria-label="How often" value={s.times ?? 1} onChange={(e) => set({ times: Number(e.target.value) })}>{[1, 2, 3, 4, 5].map((i) => <option key={i} value={i}>{i === 1 ? 'once' : `${i} times`}</option>)}</select>;
  const DEF: Record<Trig, Set_> = { enters: { audience: 'selected', amount: 1, unit: 'days' }, no_answer: { amount: 2, unit: 'days', times: 2 }, silence: { audience: 'review', amount: 14, unit: 'days', times: 1 }, event: { audience: 'selected', when: 'before', amount: 7, unit: 'days', hour: 10, onlyComing: true }, received: {}, unanswered: { amount: 24, unit: 'hours', people: [] } };
  const pick = (t: Trig) => { const r = d.recipes.find((y) => y.trigger === t); setX({ ...x, trigger: t, settings: DEF[t], variants: Object.values(x.variants).some((v) => v?.body.trim()) ? x.variants : r?.variants ?? {} }); };
  return <div ref={top} className="cc-compose"><header className="cc-top"><button type="button" className="btn btn-ghost icon-btn" aria-label="Back" onClick={onClose}><Icon n="chev" style={{ transform: 'rotate(180deg)' }} /></button><h2>{x.id ? 'Change the rule' : 'New rule'}</h2>
    {x.id && <button type="button" className="btn btn-danger" onClick={() => setGone(true)}>Delete</button>}<button type="button" className="btn" disabled={!!busy || !!missing} onClick={() => void save(false)}>{x.enabled ? 'Save and switch off' : 'Save, keep off'}</button><button type="button" className="btn btn-primary" disabled={!!busy || !!missing || !!hole || p?.noEvent} onClick={() => void save(true)}>{busy === 'on' ? 'One moment…' : x.enabled ? 'Save' : 'Switch on'}</button></header>
    <div className="cc-cols"><div className="cc-left">
      <section><h3>When this happens</h3><div className="cc-kinds" role="radiogroup" aria-label="When this happens">{KIND.map(([k, t, why]) => <button key={k} type="button" role="radio" aria-checked={x.trigger === k} className={x.trigger === k ? 'on' : ''} onClick={() => x.trigger !== k && pick(k)}><Icon n={ICON[k]} /><span><b>{t}</b><small>{why}</small></span></button>)}</div></section>
      <section><h3>Exactly</h3><div className="cc-say">
        {x.trigger === 'enters' && <><span>Wait</span>{num(720)}{unit}<span>after someone is on</span>{aud(['selected', 'waitlisted', 'not_selected', 'shortlisted', 'review'])}</>}
        {x.trigger === 'no_answer' && <><span>Ask again after</span>{num(90)}{unit}<span>, at most</span>{times}</>}
        {x.trigger === 'silence' && <><span>When someone on</span>{aud(['review', 'shortlisted', 'waitlisted', 'selected'])}<span>has heard nothing for</span>{num(90)}{unit}<span>, write</span>{times}</>}
        {x.trigger === 'event' && <>{num(60)}<span>days</span><select className="select" aria-label="Before or after" value={s.when ?? 'before'} onChange={(e) => set({ when: e.target.value as 'before' })}><option value="before">before</option><option value="after">after</option></select><span>the event, at</span><select className="select" aria-label="Hour" value={s.hour ?? 10} onChange={(e) => set({ hour: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, i) => <option key={i} value={i}>{i}:00</option>)}</select></>}
        {x.trigger === 'received' && <span>At once, at most one a day per person. Automatic replies never get one.</span>}
        {x.trigger === 'unanswered' && <><span>When an email has waited</span>{num(240)}{unit}<span>tell the colleague in charge</span></>}</div>
        {x.trigger === 'enters' && <label className="cc-ck"><input type="checkbox" checked={!!s.existing} onChange={(e) => set({ existing: e.target.checked })} />Also people who are already in this group</label>}
        {x.trigger === 'event' && <label className="cc-ck"><input type="checkbox" checked={!!s.onlyComing} onChange={(e) => set({ onlyComing: e.target.checked })} />Only people who said they are coming</label>}
        {x.trigger === 'enters' && ['selected', 'waitlisted', 'not_selected'].includes(s.audience ?? '') && <p className="cc-note"><Icon n="lock" />The wait starts when the result email has left. A rule never gives a result away.</p>}
        {x.trigger === 'event' && (d.eventDate ? <p className="cc-note"><Icon n="calendar" />The event starts {when_(d.eventDate, d.timeZone)}. If the date changes, the rule follows.</p> : <p className="cc-note warn"><Icon n="alert" />This call has no event date yet. Set it in the Check-in tab.</p>)}
        {x.trigger === 'unanswered' && <fieldset className="cc-team"><legend>Also tell</legend>{team.map((t) => <label key={t.id} className="cc-ck"><input type="checkbox" checked={!!s.people?.includes(t.id)} onChange={(e) => set({ people: e.target.checked ? [...(s.people ?? []), t.id] : (s.people ?? []).filter((y) => y !== t.id) })} />{t.name}</label>)}<p className="cc-fine">The note has application numbers and waiting times only, never what people wrote.</p></fieldset>}
        {(x.trigger === 'received' || x.trigger === 'unanswered') && !d.mailbox.on && <p className="cc-note warn"><Icon n="alert" />This starts working once the mailbox is connected (Replies).</p>}</section>
      {mail && <section><h3>The email</h3><Write value={x.variants} onChange={(v) => setX({ ...x, variants: v })} pictures={pics} lang={lang} setLang={setLang} />{x.trigger === 'no_answer' && <p className="cc-note"><Icon n="check" />The Yes and No buttons are added under your text.</p>}</section>}
      <section><h3>Name</h3><input className="input" aria-label="Name of the rule" placeholder="Only the team sees it" maxLength={120} value={x.name} onChange={(e) => setX({ ...x, name: e.target.value })} /></section>
    </div>
    <aside className="cc-right"><div className="cc-sum"><span className="cc-ri"><Icon n={ICON[x.trigger]} /></span><p>{says(x.trigger, s)}</p></div>
      {mail && x.trigger !== 'received' && <div className="cc-who"><h3>If you switch it on now</h3>{perr ? <p className="cc-note warn"><Icon n="alert" />{perr}</p> : !p ? <p className="muted">Working it out…</p> : <><p>{p.now ? <><b>{pp(p.now)}</b> would get it {soon ? 'straight away' : `first, ${when_(p.people[0].at, d.timeZone)}`}.</> : 'Nobody gets it straight away.'}{p.planned > p.now ? ` ${pp(p.planned - p.now)} later.` : ''}</p>
        <ul>{p.people.slice(0, 12).map((y) => <li key={y.who}><Dot a={s.audience ?? folk.find((z) => z.who === y.who)?.audience ?? 'all'} /><b>{y.name}</b><small>{langName(y.lang)}</small><time>{new Date(y.at) <= new Date(Date.now() + 60_000) ? 'now' : when(y.at, d.timeZone)}</time></li>)}{p.planned > 12 && <li className="muted">and {p.planned - 12} more</li>}</ul></>}</div>}
      <p className="cc-fine">{!c.mailReady ? 'Email sending is not set up yet.' : x.trigger === 'received' ? 'Leaves at once, at any hour.' : `Leaves between ${d.brakes.fromHour}:00 and ${d.brakes.toHour}:00, at most ${d.brakes.dailyMax} a day.`}</p>
      {mail && sample && <Paper v={pv} bar={<b>The email</b>} />}</aside></div>
    {(missing || hole) && <div className="cc-foot" role="status"><Icon n="alert" />{missing || `Fill in or remove ${hole} before switching it on.`}</div>}
    {sure !== null && <Sure now={sure} list={p?.people ?? []} name={x.name} busy={!!busy} onClose={() => setSure(null)} onYes={() => void save(true, sure)} />}
    {gone && <Modal size="sm" title="Delete this rule?" onClose={() => setGone(false)} footer={<><button type="button" className="btn" onClick={() => setGone(false)}>Keep it</button><button type="button" className="btn btn-danger" onClick={async () => { try { await del(`${base}/${x.id}`); toast('Deleted'); await onSaved(); } catch (e) { toast(errText(e), true); } }}>Delete</button></>}><div className="modal-b"><p>Emails it already sent stay in Sent.</p></div></Modal>}
  </div>;
}
