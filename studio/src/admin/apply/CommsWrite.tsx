// Communication centre → writing to a group: who, what, buttons to answer, when; with the real email next to it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, post } from '../api.ts';
import { Icon, Modal, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { Dot, GroupName, Paper, Seg, Write, langName, useTop, type Seen } from './CommsParts.tsx';
import { ASK, DECIDED, HOLE, LANGS, errText, localInput, n, people as pp, type Aud, type Control, type Lang, type Person, type Variants, at as when_ } from './comms.ts';

type Tpl = { key: string; label: string; variants: Record<Lang, { subject: string; body: string }> };
export type Start = { audience: Aud; filter?: string; key?: string; question?: 'coming' | 'place'; who?: string[] };
/** Which texts suit a group: its own first, then the ones for anyone. */
const FOR: Record<Aud, string[]> = {
  all: ['custom', 'reminder', 'missing_documents'], review: ['stage_under_evaluation', 'stage_eligibility_review', 'missing_documents', 'reminder'], shortlisted: ['stage_shortlisted', 'stage_interview', 'missing_documents'],
  selected: ['decision_selected', 'participant_info', 'participant_change', 'participant_reminder', 'participant_thanks'], waitlisted: ['decision_waitlisted'], not_selected: ['decision_not_selected'],
};
const DEC: Partial<Record<Aud, string>> = { selected: 'decision_selected', waitlisted: 'decision_waitlisted', not_selected: 'decision_not_selected' };
const FILTERS: Record<string, [string, (p: Person) => boolean]> = {
  untold: ['Not told yet', (p) => !p.told && !p.telling], told: ['Already told', (p) => !!p.told], quiet: ['Told, no answer yet', (p) => !!p.told && !p.coming], yes: ['Coming', (p) => p.coming === 'yes'], no: ['Not coming', (p) => p.coming === 'no'], everyone: ['All of them', () => true],
};
const filtersOf = (a: Aud) => (a === 'selected' ? ['untold', 'told', 'quiet', 'yes', 'no'] : DECIDED.includes(a) ? ['untold', 'told'] : ['everyone']);
const blank = (): Variants => ({ en: { subject: '', body: '' }, fr: { subject: '', body: '' }, ar: { subject: '', body: '' } });

export function CommsWrite({ callId, c, start, onClose, onSent }: { callId: string; c: Control; start: Start; onClose: () => void; onSent: () => void }) {
  const toast = useToast(), base = `/apply/calls/${callId}/comms`, tz = c.call.timeZone;
  const [all, setAll] = useState<Person[] | null>(null), [tpls, setTpls] = useState<Tpl[]>([]), [pics, setPics] = useState<Record<string, string>>({});
  const [aud, setAud] = useState<Aud>(start.audience), [filter, setFilter] = useState(start.filter ?? 'everyone'), [out, setOut] = useState<Set<string>>(new Set()), [only, setOnly] = useState<Set<string> | null>(start.who ? new Set(start.who) : null);
  const [key, setKey] = useState(''), [v, setV] = useState<Variants>(blank()), [dirty, setDirty] = useState(false), [lang, setLang] = useState<Lang>('en');
  const [q, setQ] = useState<'' | 'coming' | 'place'>(start.question ?? ''), [by, setBy] = useState(''), [later, setLater] = useState(false), [at, setAt] = useState('');
  const [picking, setPicking] = useState(false), [review, setReview] = useState(false), [busy, setBusy] = useState(''), [leave, setLeave] = useState(false), [pv, setPv] = useState<Seen | null>(null), [pvBad, setPvBad] = useState(''), [show, setShow] = useState(false), [pvWho, setPvWho] = useState('');

  useEffect(() => {
    api<{ people: Person[] }>(`${base}/people`).then((r) => setAll(r.people)).catch((e) => toast(errText(e), true));
    api<{ templates: Tpl[]; pictures: Record<string, string> }>(`/apply/email-templates?call=${callId}`).then((r) => { setTpls(r.templates); setPics(r.pictures ?? {}); const k = start.key ?? (start.question ? '' : start.filter === 'untold' ? DEC[start.audience] : ''); if (k) use(k, r.templates); }).catch(() => {});
    if (start.question) { setV(structuredClone(ASK[start.question])); setBy(localInput(new Date(Date.now() + 3 * 864e5), tz, '18:00')); }
  }, []);
  function use(k: string, list = tpls) { const t = list.find((x) => x.key === k); setKey(t ? k : ''); setV(t ? Object.fromEntries(LANGS.map(([l]) => [l, { subject: t.variants[l]?.subject ?? '', body: t.variants[l]?.body ?? '' }])) as Variants : blank()); setDirty(false); }
  function group(a: Aud) { setAud(a); setOut(new Set()); setOnly(null); const f = filtersOf(a), g = c.groups.find((x) => x.key === a); setFilter(DECIDED.includes(a) ? (g?.toTell ? 'untold' : 'told') : f[0]); setQ(''); if (!dirty) { const k = DECIDED.includes(a) && g?.toTell ? DEC[a]! : ''; if (k) use(k); else use(''); } }
  function ask(x: '' | 'coming' | 'place') { setQ(x); if (x && !by) setBy(localInput(new Date(Date.now() + 3 * 864e5), tz, '18:00')); if (x && !dirty && !key) { setV(structuredClone(ASK[x])); } }

  const pool = useMemo(() => (all ?? []).filter((p) => (aud === 'all' || p.audience === aud) && (FILTERS[filter]?.[1] ?? (() => true))(p)), [all, aud, filter]);
  const chosen = useMemo(() => pool.filter((p) => p.canEmail && (only ? only.has(p.who) : !out.has(p.who))), [pool, out, only]);
  const isDecision = !!key && Object.values(DEC).includes(key), untold = chosen.filter((p) => DECIDED.includes(p.audience) && !p.told);
  const counts = Object.fromEntries(LANGS.map(([l]) => [l, chosen.filter((p) => p.lang === l).length])) as Record<Lang, number>;
  const ready = (l: Lang) => !!(v[l]?.subject.trim() && v[l]?.body.trim()), sending = Object.fromEntries(LANGS.filter(([l]) => ready(l)).map(([l]) => [l, v[l]])) as Variants;
  const fallback = (sending.en ? 'en' : Object.keys(sending)[0]) as Lang | undefined, viaFallback = LANGS.filter(([l]) => counts[l] && !ready(l)).map(([l]) => l);
  useEffect(() => { const top = LANGS.map(([l]) => l).sort((a, b) => counts[b] - counts[a])[0]; if (chosen.length && !counts[lang]) setLang(top); }, [chosen.length]);
  const sample = chosen.find((p) => p.who === pvWho) ?? chosen.find((p) => p.lang === lang) ?? chosen[0];
  const hole = Object.values(sending).map((x) => `${x!.subject}\n${x!.body}`.match(HOLE)?.[0]).find(Boolean);
  // what stops the email, then the one thing that only needs attention: people whose result is not out yet
  const stops = !c.mailReady ? 'Email sending is not set up yet (Settings → Email).' : !all ? 'Loading people…' : !chosen.length ? (pool.length && !pool.some((p) => p.canEmail) ? 'None of these people has an email address.' : 'Choose at least one person.')
    : !Object.keys(sending).length ? 'Write the subject and the message.' : hole ? `Fill in or remove ${hole}.` : later && !at ? 'Choose when it leaves.' : pvBad;
  const early = !untold.length || isDecision ? '' : aud === 'all' ? `${pp(untold.length)} in this email ${untold.length === 1 ? 'has' : 'have'} a result but ${untold.length === 1 ? 'was' : 'were'} not told yet.` : `${pp(untold.length)} ${untold.length === 1 ? 'has' : 'have'} not been told the result yet. Send the decision email first.`;
  const problem = stops || early, blocking = !!stops || (!!early && (aud !== 'all' || !!q));

  // the real email, for one of the people chosen
  const seq = useRef(0);
  useEffect(() => {
    if (!sample) { setPv(null); return; }
    const l = ready(lang) ? lang : ready(sample.lang) ? sample.lang : fallback ?? lang, x = v[l] ?? { subject: '', body: '' }, my = ++seq.current;
    const t = setTimeout(() => { post(`${base}/preview`, { who: sample.who, lang: l, subject: x.subject, body: x.body, question: q || null, answerBy: q && by ? by : null }).then((r) => { if (my === seq.current) { setPv(r); setPvBad(r.unknown.length ? `“{{${r.unknown[0]}}}” is not something Studio can fill in.` : ''); } }).catch(() => {}); }, 350);
    return () => clearTimeout(t);
  }, [sample?.who, lang, JSON.stringify(v), q, by]);

  const payload = () => ({ audience: aud, people: chosen.map((p) => p.who), key: key || null, variants: sending, question: q || null, answerBy: q && by ? by : null, sendAt: later && at ? at : null, confirm: chosen.length });
  async function send() {
    setBusy('send');
    try { const r = await post(`${base}/send`, payload()); toast(`${n(r.queued, 'email')} ready. ${later ? `Leaves ${when_(r.leavesAt, tz)}` : `Leaves in ${c.holdMinutes} minutes`}: you can stop it in Sent until then.`); onSent(); }
    catch (e) { toast(errText(e), true); setReview(false); } finally { setBusy(''); }
  }
  async function test() { if (!sample) return; setBusy('test'); const l = ready(lang) ? lang : fallback ?? lang; try { const r = await post(`${base}/test`, { who: sample.who, lang: l, ...(v[l] ?? {}), question: q || null, answerBy: q && by ? by : null }); toast(`Test sent to ${r.to}. The buttons in a test open nothing.`); } catch (e) { toast(errText(e), true); } finally { setBusy(''); } }

  const top = useTop<HTMLDivElement>(!!all);
  if (!all) return <Loading />;
  const list = tpls.filter((t) => FOR[aud].includes(t.key));
  return <div ref={top} className={`cc-compose${show ? ' pv' : ''}`}>
    <header className="cc-top"><button type="button" className="btn btn-ghost icon-btn" aria-label="Back" onClick={() => (dirty ? setLeave(true) : onClose())}><Icon n="chev" style={{ transform: 'rotate(180deg)' }} /></button><h2>New email</h2>
      <button type="button" className="btn cc-pvb" onClick={() => setShow(!show)}>{show ? 'Write' : 'Preview'}</button><button type="button" className="btn" disabled={!!busy || !sample || !Object.keys(sending).length} onClick={() => void test()}>{busy === 'test' ? 'Sending…' : 'Send me a test'}</button>
      <button type="button" className="btn btn-primary" disabled={blocking || !!busy} onClick={() => setReview(true)}>Check and send</button></header>
    <div className="cc-cols">
      <div className="cc-left">
        <section><h3>Who gets it</h3>
          <div className="cc-pills" role="radiogroup" aria-label="Group">{c.groups.map((g) => <button key={g.key} type="button" role="radio" aria-checked={aud === g.key} disabled={!g.people} className={aud === g.key ? 'on' : ''} onClick={() => group(g.key)}><Dot a={g.key} />{g.label}<small>{g.people}</small></button>)}</div>
          {filtersOf(aud).length > 1 && <Seg label="Which of them" value={filter} onChange={(f) => { setFilter(f); setOut(new Set()); setOnly(null); if (!dirty && !q) use(f === 'untold' ? DEC[aud]! : ''); }} options={filtersOf(aud).map((f) => { const k = (all ?? []).filter((p) => (aud === 'all' || p.audience === aud) && FILTERS[f][1](p)).length; return [f, <>{FILTERS[f][0]} <em>{k}</em></>] as [string, React.ReactNode]; })} />}
          <div className="cc-count"><b>{pp(chosen.length)}</b><span>One private email each, in their language: {LANGS.filter(([l]) => counts[l]).map(([l]) => `${langName(l)} ${counts[l]}`).join(' · ') || 'nobody yet'}</span><button type="button" className="cc-link" onClick={() => setPicking(true)}>Choose people</button></div>
          {pool.some((p) => !p.canEmail) && <p className="cc-note"><Icon n="phone" />{pp(pool.filter((p) => !p.canEmail).length)} without an email address: {pool.filter((p) => !p.canEmail).slice(0, 4).map((p) => p.name).join(', ')}{pool.filter((p) => !p.canEmail).length > 4 ? '…' : ''}. Call them instead.</p>}
          {chosen.some((p) => p.returned) && <p className="cc-note warn"><Icon n="alert" />Emails to {chosen.filter((p) => p.returned).slice(0, 4).map((p) => p.name).join(', ')} came back before. Check the address.</p>}
        </section>
        <section><h3>The email</h3>
          <label className="field"><span>Start from</span><select className="select" value={key} onChange={(e) => use(e.target.value)}><option value="">{q ? 'The text for this question' : 'A blank email'}</option>{list.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></label>
          <Write value={v} onChange={(x) => { setV(x); setDirty(true); }} pictures={pics} counts={counts} lang={lang} setLang={setLang} />
          {viaFallback.length > 0 && fallback && <p className="cc-note"><Icon n="languages" />{viaFallback.map((l) => langName(l)).join(' and ')} readers get the {langName(fallback)} text, because theirs is empty.</p>}
        </section>
        {(aud === 'selected' || aud === 'waitlisted') && <section><h3>Buttons to answer</h3>
          <Seg label="Buttons" value={q || 'none'} onChange={(k) => ask(k === 'none' ? '' : k as 'coming' | 'place')} options={[['none', 'No buttons'], aud === 'selected' ? ['coming', 'Ask “Are you coming?”'] : ['place', 'Offer a free place']]} />
          {q && <><label className="field cc-by"><span>They can answer until <em>(optional)</em></span><input type="datetime-local" className="input" value={by} onChange={(e) => setBy(e.target.value)} /></label>
            <p className="cc-note"><Icon n="check" />{q === 'coming' ? 'People press “Yes, I’m coming” or “No, I can’t come”. The answer appears here at once, and in the Check-in list.' : 'People press Yes or No. A yes changes nothing by itself: you still approve their place as a decision.'}</p></>}
        </section>}
        <section><h3>When</h3><Seg label="When" value={later ? 'later' : 'now'} onChange={(k) => { setLater(k === 'later'); if (k === 'later' && !at) setAt(localInput(new Date(Date.now() + 864e5), tz, '10:00')); }} options={[['now', `In ${c.holdMinutes} minutes`], ['later', 'On a day I choose']]} />
          {later ? <label className="field cc-by"><span>Day and time <em>({tz.replace('_', ' ')})</em></span><input type="datetime-local" className="input" value={at} onChange={(e) => setAt(e.target.value)} /></label> : <p className="cc-fine">The {c.holdMinutes} minutes are your chance to stop it.</p>}</section>
      </div>
      <aside className="cc-right"><Paper v={pv} bar={chosen.length > 1 ? <select className="select" aria-label="Preview for" value={sample?.who ?? ''} onChange={(e) => { setPvWho(e.target.value); const p = chosen.find((x) => x.who === e.target.value); if (p && ready(p.lang)) setLang(p.lang); }}>{chosen.slice(0, 200).map((p) => <option key={p.who} value={p.who}>{p.name}</option>)}</select> : <b>Preview</b>} /></aside>
    </div>
    {problem && <div className="cc-foot" role="status"><Icon n="alert" />{problem}</div>}

    {picking && <Pick pool={pool} chosen={new Set(chosen.map((p) => p.who))} onClose={() => setPicking(false)} onSave={(s) => { setOnly(s); setPicking(false); }} />}
    {leave && <Modal size="sm" title="Leave this email?" onClose={() => setLeave(false)} footer={<><button type="button" className="btn" onClick={() => setLeave(false)}>Keep writing</button><button type="button" className="btn btn-danger" onClick={onClose}>Leave without sending</button></>}><div className="modal-b"><p>What you wrote is not saved.</p></div></Modal>}
    {review && <Modal title="Check before it goes" onClose={() => setReview(false)} footer={<><button type="button" className="btn" disabled={!!busy} onClick={() => setReview(false)}>Back</button><button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void send()}>{busy ? 'One moment…' : `Send ${n(chosen.length, 'email')}`}</button></>}>
      <div className="modal-b"><dl className="cc-dl"><dt>To</dt><dd><GroupName a={aud} /> {FILTERS[filter]?.[0] !== 'All of them' && <span className="muted">({FILTERS[filter]?.[0].toLowerCase()})</span>}<br /><b>{pp(chosen.length)}</b>, one private email each</dd>
        <dt>Languages</dt><dd>{LANGS.filter(([l]) => counts[l]).map(([l]) => `${counts[l]} in ${langName(ready(l) ? l : fallback!)}`).join(', ')}</dd><dt>Subject</dt><dd dir="auto">{pv?.subject}</dd>
        {q && <><dt>Buttons</dt><dd>{q === 'coming' ? 'Are you coming? Yes / No' : 'Free place: Yes / No'}{by ? `, until ${when_(new Date(by).toISOString())}` : ''}</dd></>}
        <dt>Leaves</dt><dd>{later ? at.replace('T', ' at ') : `In ${c.holdMinutes} minutes. You can stop it until then.`}</dd></dl>
        {untold.length > 0 && !isDecision && <p className="cc-note warn"><Icon n="alert" /><span>{pp(untold.length)} already {untold.length === 1 ? 'has' : 'have'} a result but {untold.length === 1 ? 'was' : 'were'} not told yet. Make sure this text gives nothing away.</span></p>}
        {isDecision && <p className="cc-note"><Icon n="check" />This is the official result email. Only approved decisions are sent.</p>}</div></Modal>}
  </div>;
}

/** Ticking people one by one. */
function Pick({ pool, chosen, onClose, onSave }: { pool: Person[]; chosen: Set<string>; onClose: () => void; onSave: (s: Set<string>) => void }) {
  const [s, setS] = useState(new Set(chosen)), [q, setQ] = useState(''), can = pool.filter((p) => p.canEmail), rows = pool.filter((p) => `${p.name} ${p.reference} ${p.email}`.toLowerCase().includes(q.trim().toLowerCase()));
  const flip = (w: string) => setS((x) => { const y = new Set(x); if (y.has(w)) y.delete(w); else y.add(w); return y; });
  return <Modal title="Choose people" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" onClick={() => onSave(s)}>Use {pp(s.size)}</button></>}>
    <div className="modal-b cc-pick"><div className="cc-pick-h"><input className="input" type="search" placeholder="Search a name or number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" /><button type="button" className="btn btn-sm" onClick={() => setS(s.size === can.length ? new Set() : new Set(can.map((p) => p.who)))}>{s.size === can.length ? 'Untick all' : 'Tick all'}</button></div>
      <ul>{rows.map((p) => <li key={p.who}><label className={p.canEmail ? '' : 'off'}><input type="checkbox" checked={s.has(p.who)} disabled={!p.canEmail} onChange={() => flip(p.who)} /><span><b>{p.name}</b><small>{p.canEmail ? p.email : 'No email address'} · {p.reference}{p.lead ? ` · with ${p.lead}` : ''}</small></span><small>{p.told ? `Told ${when_(p.told)}` : p.last ? `Last email ${when_(p.last.at)}` : 'No email yet'}</small></label></li>)}{!rows.length && <li className="muted">Nobody matches.</li>}</ul></div></Modal>;
}
