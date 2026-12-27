// Follow-up → one form: its questions, when it is sent, who answers, and its email. Saved with one button; people who
// already answered keep the meaning of their answers (the server refuses a change that would alter it).
import { useMemo, useState } from 'react';
import { put } from '../api.ts';
import { Icon, Modal } from '../ui.tsx';
import { Check, type Act } from './FollowUp.tsx';
import { DEFAULT_EMAIL, dirOf } from './followup-email.ts';
import { audience, KIND, LANGS, t, type FForm, type L10n, type Lang, type PFQuestion, type PFTiming } from './followup-types.ts';

const TYPE: [PFQuestion['type'], string][] = [['scale', 'Scale 1 to 5'], ['choice', 'One choice'], ['multi', 'Several choices'], ['yesno', 'Yes or no'], ['text', 'Short text'], ['long', 'Long text'], ['number', 'Number'], ['date', 'Date']];
const nid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
const clean = (l: L10n): L10n => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, (v ?? '').trim()]).filter(([, v]) => v));
type Draft = Pick<FForm, 'title' | 'intro' | 'groups' | 'questions' | 'pairId' | 'timing' | 'auto' | 'hideNames' | 'qrOpen' | 'email'>;

export function FormEditor({ act, f, onClose }: { act: Act; f: FForm; onClose: () => void }) {
  const { d } = act, k = KIND[f.kind];
  const [v, setV] = useState<Draft>(() => structuredClone({ title: f.title, intro: f.intro, groups: f.groups, questions: f.questions, pairId: f.pairId, timing: f.timing, auto: f.auto, hideNames: f.hideNames, qrOpen: f.qrOpen, email: f.email }));
  const [tab, setTab] = useState<'q' | 'when' | 'mail'>('q'), [lang, setLang] = useState<Lang>('en'), [busy, setBusy] = useState(false);
  const first = useMemo(() => JSON.stringify(v), []), dirty = JSON.stringify(v) !== first;
  const up = (p: Partial<Draft>) => setV((x) => ({ ...x, ...p })), qs = v.questions, setQ = (i: number, p: Partial<PFQuestion>) => up({ questions: qs.map((q, j) => (j === i ? { ...q, ...p } : q)) });
  const swap = (i: number, by: number) => { const n = [...qs]; [n[i], n[i + by]] = [n[i + by], n[i]]; up({ questions: n }); };
  const pair = d.forms.find((x) => x.id === v.pairId), repeated = pair ? (pair.questions.filter((q) => q.repeat)) : [];
  const canPair = d.forms.filter((x) => x.id !== f.id && x.pairId !== f.id && x.kind !== 'logistics'), first1 = f.kind === 'pre' || f.kind === 'session';
  const missing = (l: Lang) => [v.title, ...qs.flatMap((q) => [q.label, ...(q.options ?? []).map((o) => o.label)])].filter((x) => t(x) && !x[l]?.trim()).length;
  const close = () => { if (!dirty || confirm('Leave without saving your changes?')) onClose(); };
  async function save() {
    setBusy(true);
    const email = Object.fromEntries(Object.entries(v.email).filter(([, m]) => m && (m.subject.trim() || m.body.trim())));
    const ok = await act.run(() => put(`${act.base}/forms/${f.id}`, { ...v, email, title: clean(v.title), intro: clean(v.intro), questions: qs.map((q) => ({ ...q, label: clean(q.label), ...(q.options ? { options: q.options.map((o) => ({ ...o, label: clean(o.label) })) } : {}) })), rev: f.rev }), 'Saved.');
    setBusy(false); if (ok) onClose();
  }
  const text = (l: L10n, set: (x: L10n) => void) => ({ value: l[lang] ?? '', dir: dirOf(lang), onChange: (e: { target: { value: string } }) => set({ ...l, [lang]: e.target.value }), placeholder: lang === 'en' ? undefined : t(l) });
  const time = (p: Partial<PFTiming>) => up({ timing: { ...v.timing, ...p } }), on = v.timing.on;

  return <Modal title={<span className="fo-mt" style={{ '--k': k.colour } as React.CSSProperties}><Icon n={k.icon} /><bdi>{t(v.title) || k.label}</bdi>{!t(v.title).startsWith(k.label) && <small>{k.label}</small>}</span>} onClose={close} footer={<><button type="button" className="btn" onClick={close}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy || !dirty} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button></>}>
    <div className="modal-b stack fo-ed">
      <div className="fo-bar"><div className="seg" role="group" aria-label="Part of the form">{([['q', 'Questions'], ['when', 'When and who'], ['mail', 'Email']] as const).map(([x, l]) => <button key={x} type="button" className={x === tab ? 'on' : ''} aria-pressed={x === tab} onClick={() => setTab(x)}>{l}</button>)}</div><span className="fo-grow" />
        {tab !== 'when' && <div className="seg" role="group" aria-label="Language you are writing">{LANGS.map(([x, l]) => <button key={x} type="button" className={x === lang ? 'on' : ''} aria-pressed={x === lang} onClick={() => setLang(x)}>{l}{tab === 'q' && missing(x) > 0 && <i className="fo-miss" title={`${missing(x)} texts not translated: people see another language there`} />}</button>)}</div>}</div>

      {tab === 'q' && <>
        <div className="fo-two"><label className="field"><span>Name of the form</span><input className="input" maxLength={160} {...text(v.title, (x) => up({ title: x }))} /></label>
          <label className="field"><span>Text at the top <em>(optional)</em></span><textarea className="textarea" rows={1} maxLength={1500} {...text(v.intro, (x) => up({ intro: x }))} /></label></div>
        {repeated.length > 0 && <div className="fo-rep"><b>Asked again from “<bdi>{t(pair!.title)}</bdi>”</b><ul>{repeated.map((q) => <li key={q.id} dir="auto">{t(q.label)}</li>)}</ul><small>Same words before and after, so the answers can be compared. Change them in that form.</small></div>}
        <ol className="fo-qs">{qs.map((q, i) => { const choice = q.type === 'choice' || q.type === 'multi'; return <li key={q.id} className="fo-q">
          <div className="fo-q1"><span className="fo-n">{i + 1}</span><textarea className="textarea" rows={1} maxLength={400} aria-label={`Question ${i + 1}`} {...text(q.label, (x) => setQ(i, { label: x }))} placeholder={lang === 'en' ? 'Write the question' : t(q.label) || 'Write the question'} />
            <select className="select" aria-label="Type of answer" value={q.type} onChange={(e) => { const type = e.target.value as PFQuestion['type'], c = type === 'choice' || type === 'multi'; setQ(i, { type, options: c ? q.options ?? [{ id: nid(), label: { en: 'Option 1' } }, { id: nid(), label: { en: 'Option 2' } }] : undefined, ...(type !== 'scale' ? { repeat: undefined } : {}) }); }}>{TYPE.map(([x, l]) => <option key={x} value={x}>{l}</option>)}</select></div>
          {choice && <ul className="fo-os">{q.options!.map((o, j) => <li key={o.id}><input className="input" maxLength={160} aria-label={`Option ${j + 1}`} {...text(o.label, (x) => setQ(i, { options: q.options!.map((y, z) => (z === j ? { ...y, label: x } : y)) }))} />
            <button type="button" className="btn btn-ghost icon-btn" aria-label={`Remove option ${j + 1}`} disabled={q.options!.length < 3} onClick={() => setQ(i, { options: q.options!.filter((_, z) => z !== j) })}><Icon n="x" /></button></li>)}
            <li><button type="button" className="btn btn-sm btn-ghost" onClick={() => setQ(i, { options: [...q.options!, { id: nid(), label: {} }] })}><Icon n="plus" />Add an option</button></li></ul>}
          <div className="fo-q2"><label><input type="checkbox" checked={!!q.required} onChange={(e) => setQ(i, { required: e.target.checked || undefined })} />Must be answered</label>
            {first1 && q.type === 'scale' && <label title="The form that is compared with this one asks it again"><input type="checkbox" checked={!!q.repeat} onChange={(e) => setQ(i, { repeat: e.target.checked || undefined })} />Ask again at the end</label>}
            <span className="fo-grow" />
            <button type="button" className="btn btn-ghost icon-btn" aria-label="Move up" disabled={i === 0} onClick={() => swap(i, -1)}><Icon n="chev" style={{ transform: 'rotate(-90deg)' }} /></button>
            <button type="button" className="btn btn-ghost icon-btn" aria-label="Move down" disabled={i === qs.length - 1} onClick={() => swap(i, 1)}><Icon n="chev" style={{ transform: 'rotate(90deg)' }} /></button>
            <button type="button" className="btn btn-ghost icon-btn" aria-label="Duplicate" title="Duplicate" onClick={() => up({ questions: [...qs.slice(0, i + 1), { ...structuredClone(q), id: nid() }, ...qs.slice(i + 1)] })}><Icon n="layers" /></button>
            <button type="button" className="btn btn-ghost icon-btn" aria-label="Delete the question" title="Delete" onClick={() => { if (!f.answered || confirm('People already answered this question. Delete it, and its answers leave the tables?')) up({ questions: qs.filter((_, j) => j !== i) }); }}><Icon n="x" /></button></div></li>; })}</ol>
        <button type="button" className="btn fo-add" onClick={() => up({ questions: [...qs, { id: nid(), type: 'scale', label: {} }] })}><Icon n="plus" />Add a question</button></>}

      {tab === 'when' && <>
        <fieldset className="fo-fs"><legend>When</legend>
          <select className="select" aria-label="When" value={on} onChange={(e) => { const x = e.target.value as PFTiming['on']; up({ timing: x === 'before' ? { on: x, days: 7, time: '09:00' } : x === 'after' ? { on: x, days: 0, time: '17:00' } : x === 'date' ? { on: x, date: d.dates.startDate ?? undefined, time: '17:00' } : { on: x }, ...(x === 'manual' ? { auto: false } : {}) }); }}>
            <option value="selected">With the selection email</option><option value="before">Before the programme starts</option><option value="date">On a date</option><option value="after">When the programme ends, or later</option><option value="manual">Only when I send it</option></select>
          {(on === 'before' || on === 'after') && <div className="fo-two"><label className="field"><span>Days {on === 'before' ? 'before the first day' : 'after the last day'}</span><input className="input" type="number" min={0} max={365} value={v.timing.days ?? 0} onChange={(e) => time({ days: Math.max(0, Math.min(365, Math.round(Number(e.target.value) || 0))) })} /></label><label className="field"><span>Time</span><input className="input" type="time" value={v.timing.time ?? '09:00'} onChange={(e) => time({ time: e.target.value || '09:00' })} /></label></div>}
          {on === 'date' && <div className="fo-two"><label className="field"><span>Day</span><input className="input" type="date" value={v.timing.date ?? ''} onChange={(e) => time({ date: e.target.value || undefined })} /></label><label className="field"><span>Time</span><input className="input" type="time" value={v.timing.time ?? '17:00'} onChange={(e) => time({ time: e.target.value || '17:00' })} /></label></div>}
          {on !== 'manual' && <Check on={v.auto} set={(x) => up({ auto: x })} title="Send it by itself at that moment" text={on === 'selected' ? 'The button is added to the “you are selected” email. People already told get a separate email.' : 'Off: nothing goes out until you press Send.'} />}
          {(on === 'before' && !d.dates.startDate || on === 'after' && !d.dates.endDate) && <p className="fo-warn">The programme’s {on === 'before' ? 'first' : 'last'} day is not set yet. Set it on the Plan.</p>}</fieldset>
        <fieldset className="fo-fs"><legend>Who answers</legend>
          <Check on={!v.groups} set={(x) => up({ groups: x ? null : d.groups.map((g) => g.id) })} disabled={!d.groups.length} title="Everyone" text={d.groups.length ? 'All groups, and people without a group' : 'Add groups to choose between them'} />
          {v.groups && <div className="fo-pick">{d.groups.map((g) => <label key={g.id} className={v.groups!.includes(g.id) ? 'on' : ''}><input type="checkbox" checked={v.groups!.includes(g.id)} onChange={(e) => up({ groups: e.target.checked ? [...v.groups!, g.id] : v.groups!.filter((x) => x !== g.id) })} />{g.name}</label>)}</div>}
          {v.groups && !v.groups.length && <p className="fo-warn">{audience(v, d.groups)}</p>}</fieldset>
        {(f.kind === 'post' || f.kind === 'session') && <label className="field"><span>Compare with</span><select className="select" value={v.pairId ?? ''} onChange={(e) => up({ pairId: e.target.value || null })}><option value="">Nothing</option>{canPair.map((x) => <option key={x.id} value={x.id}>{t(x.title)}</option>)}</select><small>Its questions marked “Ask again at the end” are asked here too.</small></label>}
        <Check on={v.qrOpen} set={(x) => up({ qrOpen: x })} title="Can be answered with a QR code in the room" text="People scan it and give their email address." />
        <Check on={v.hideNames} set={(x) => up({ hideNames: x })} disabled={f.hideNames && f.answered > 0} title="Hide names" text="More honest opinions. You see the answers without names, once five people answered. You still see who has not answered. It can’t be switched off after the first answer." /></>}

      {tab === 'mail' && (() => { const own = v.email[lang], std = DEFAULT_EMAIL(f.kind, lang), m = own ?? std, set = (p: Partial<typeof std>) => up({ email: { ...v.email, [lang]: { ...m, ...p } } }); return <>
        <label className="field"><span>Subject</span><input className="input" dir={dirOf(lang)} maxLength={200} value={m.subject} onChange={(e) => set({ subject: e.target.value })} /></label>
        <label className="field"><span>Message</span><textarea className="textarea" rows={9} dir={dirOf(lang)} maxLength={5000} value={m.body} onChange={(e) => set({ body: e.target.value })} /><small>{'{{name}}, {{programme}}, {{form}} and {{contact_email}} are filled in for each person. The button to the form is added below the message.'}</small></label>
        {own && <button type="button" className="btn btn-sm fo-add" onClick={() => { const { [lang]: _, ...rest } = v.email; up({ email: rest }); }}><Icon n="undo" />Back to the standard text</button>}
        {on === 'selected' && v.auto && <p className="fo-p">With the selection email, that email’s own text is used and the button is added to it. This message is for people who were told before.</p>}</>; })()}
    </div></Modal>;
}
