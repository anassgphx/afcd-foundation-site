// AFCD Apply → Participants tab: the filter, on one line above the list. A search box, one Filter button, and what is chosen
// as small labels. The button opens a single panel: what to filter by on the left, its answers on the right, so several
// conditions can be set without closing it. The list follows at once. Rules in participantFilter.ts.
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../ui.tsx';
import { EMPTY, active, countsOf, isOn, sayCond, type Cond, type Facet, type FilterCol, type FilterRow, type FilterState } from './participantFilter.ts';
import './participant-filter.css';

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
/** With several choices, the first one and how many more, so a label stays short. */
const brief = (f: Facet, c: Cond) => (c.in && c.in.length > 1 ? `${sayCond(f, { ...c, in: c.in.slice(0, 1) })} +${c.in.length - 1}` : sayCond(f, c));

export function ParticipantFilter({ rows, shown, facets, cols, state, onChange }: { rows: FilterRow[]; shown: FilterRow[]; facets: Facet[]; cols: FilterCol[]; state: FilterState; onChange: (s: FilterState) => void }) {
  const [open, setOpen] = useState(false); const [at, setAt] = useState(''); const [find, setFind] = useState('');
  const wrap = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null);
  const on = isOn(state), set = (key: string, c: Cond | null) => { const by = { ...state.by }; if (c && active(c)) by[key] = c; else delete by[key]; onChange({ ...state, by }); };
  const used = facets.filter((f) => active(state.by[f.key])), wide = () => window.matchMedia('(min-width: 641px)').matches;
  const show = (key?: string) => { setFind(''); setAt(key ?? (wide() ? used[0]?.key ?? facets[0]?.key ?? '' : '')); setOpen(true); };
  const close = () => { setOpen(false); btn.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    pop.current?.focus({ preventScroll: true });
    const away = (e: Event) => { const t = e.target as Node; if (t.isConnected && !wrap.current?.contains(t)) setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('focusin', away);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('focusin', away); };
  }, [open]);
  const f = facets.find((x) => x.key === at), seen = new Set(shown.map((r) => r.who)), apps = new Set(shown.map((r) => r.id));
  const mates = on && !state.whole ? rows.filter((r) => apps.has(r.id) && !seen.has(r.who)).length : 0;
  const looked = facets.filter((x) => x.label.toLowerCase().includes(find.trim().toLowerCase())), main = looked.filter((x) => x.pinned), rest = looked.filter((x) => !x.pinned);
  const item = (x: Facet) => <li key={x.key}><button type="button" className={x.key === at ? 'on' : ''} aria-pressed={x.key === at} title={x.label} onClick={() => setAt(x.key)}><span dir="auto">{x.label}</span>{active(state.by[x.key]) && <i aria-label="In use" />}<Icon n="chev" /></button></li>;
  return <section className="card pfb" aria-label="Filter the participants" ref={wrap} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); close(); } }}>
    <label className="pfb-q"><Icon n="search" /><span className="sr-only">Search the participants</span>
      <input type="search" value={state.q} placeholder="Search name, email, phone or answer" onChange={(e) => onChange({ ...state, q: e.target.value })} /></label>
    <button type="button" className={`btn pfb-btn${used.length ? ' on' : ''}`} ref={btn} aria-expanded={open} aria-haspopup="dialog" onClick={() => (open ? close() : show())}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M7 12h10M10 17h4" /></svg>Filter{used.length > 0 && <b>{used.length}</b>}</button>
    <div className="pfb-tags">{used.map((x) => <span key={x.key} className="pfb-tag"><button type="button" title={`${x.label}: ${sayCond(x, state.by[x.key])}`} onClick={() => show(x.key)}><span>{x.label}</span> <b>{brief(x, state.by[x.key]!)}</b></button>
      <button type="button" className="pfb-x" aria-label={`Remove the filter ${x.label}`} onClick={() => set(x.key, null)}><Icon n="x" /></button></span>)}</div>
    {on && <button type="button" className="pfb-clear" onClick={() => onChange(EMPTY)}>Clear</button>}
    <p className="pfb-n" role="status">{on ? <><b>{shown.length}</b> of {rows.length}</> : <><b>{rows.length}</b> {rows.length === 1 ? 'person' : 'people'}</>}</p>
    {open && <div className={`pfb-pop${f ? ' has' : ''}`} role="dialog" aria-label="Filter" tabIndex={-1} ref={pop}>
      <div className="pfb-by">{facets.length > 10 && <input className="input" type="search" aria-label="Find a question" placeholder="Find a question" value={find} onChange={(e) => setFind(e.target.value)} />}
        <div className="pfb-scroll"><ul>{main.map(item)}</ul>{rest.length > 0 && <><h3>Other questions</h3><ul>{rest.map(item)}</ul></>}{!looked.length && <p className="pfb-nil">Nothing found</p>}</div></div>
      <div className="pfb-in">{f ? <><header><button type="button" className="pfb-back" aria-label="Back to all filters" onClick={() => setAt('')}><Icon n="chev" /></button><b dir="auto">{f.label}</b>{active(state.by[f.key]) && <button type="button" className="pfb-clear" onClick={() => set(f.key, null)}>Clear</button>}</header>
        <Edit key={f.key} f={f} c={state.by[f.key] ?? {}} counts={f.type === 'choice' ? countsOf(rows, f, facets, cols, state) : null} onSet={(x) => set(f.key, x)} /></> : null}</div>
      <footer>{mates > 0 || state.whole ? <label className="ap-check"><input type="checkbox" checked={state.whole} onChange={(e) => onChange({ ...state, whole: e.target.checked })} />Show whole teams{mates > 0 && <span className="muted">+{mates}</span>}</label> : <span />}
        <button type="button" className="btn btn-primary" onClick={close}>Show {people(shown.length)}</button></footer>
    </div>}
  </section>;
}

/** What to choose in one filter: a list of answers, a range, or words. */
function Edit({ f, c, counts, onSet }: { f: Facet; c: Cond; counts: Map<string, number> | null; onSet: (c: Cond) => void }) {
  const [find, setFind] = useState('');
  const sides = <div className="pfb-not" role="group" aria-label="Keep or leave out">{[[false, f.type === 'text' ? 'Contains' : 'Is'], [true, f.type === 'text' ? 'Does not contain' : 'Is not']].map(([v, l]) =>
    <button key={String(v)} type="button" className={!!c.not === v ? 'on' : ''} aria-pressed={!!c.not === v} onClick={() => onSet({ ...c, not: v as boolean })}>{l as string}</button>)}</div>;
  if (f.type === 'range') return <Range f={f} c={c} onSet={onSet} />;
  if (f.type === 'text') return <><input className="input" type="search" aria-label={`Words in ${f.label}`} placeholder="Words in the answer" value={c.text ?? ''} onChange={(e) => onSet({ ...c, text: e.target.value })} />{active(c) && sides}</>;
  const chosen = c.in ?? [], list = f.choices.filter((x) => x.label.toLowerCase().includes(find.trim().toLowerCase()));
  const flip = (v: string) => onSet({ ...c, in: chosen.includes(v) ? chosen.filter((x) => x !== v) : [...chosen, v] });
  return <>
    {f.choices.length > 8 && <input className="input" type="search" aria-label={`Find in ${f.label}`} placeholder="Find" value={find} onChange={(e) => setFind(e.target.value)} />}
    {active(c) && sides}
    <ul className="pfb-list">{list.map((x) => { const k = counts?.get(x.value) ?? 0, is = chosen.includes(x.value);
      return <li key={x.value}><label className={!k && !is ? 'zero' : ''}><input type="checkbox" checked={is} onChange={() => flip(x.value)} /><span dir="auto" className={x.value ? '' : 'none'}>{x.label}</span><em>{k}</em></label></li>; })}
      {!list.length && <li className="muted pfb-nil">Nothing found</li>}</ul>
  </>;
}

const SCORES: [string, Cond][] = [['70 or more', { min: 70 }], ['50 to 69.9', { min: 50, max: 69.9 }], ['Under 50', { max: 49.9 }]];
function Range({ f, c, onSet }: { f: Facet; c: Cond; onSet: (c: Cond) => void }) {
  const num = (v: string) => (v.trim() === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
  return <>
    {f.key === '$score' && <div className="pfb-quick">{SCORES.map(([l, x]) => { const is = c.min === x.min && c.max === x.max; return <button key={l} type="button" className={is ? 'on' : ''} aria-pressed={is} onClick={() => onSet(is ? {} : x)}>{l}</button>; })}</div>}
    <div className="pfb-range"><label>From<input className="input" type="number" step="any" value={c.min ?? ''} onChange={(e) => onSet({ ...c, min: num(e.target.value) })} /></label>
      <label>To<input className="input" type="number" step="any" value={c.max ?? ''} onChange={(e) => onSet({ ...c, max: num(e.target.value) })} /></label></div>
  </>;
}
