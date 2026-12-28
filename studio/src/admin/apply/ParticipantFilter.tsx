// AFCD Apply → Participants tab: the filter bar above the list. A search box, a button for each thing people are filtered
// by most, and every other question of the form under "More filters". The list follows at once; each choice says how many
// people it would give. Rules in participantFilter.ts.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../ui.tsx';
import { EMPTY, active, countsOf, isOn, sayCond, type Cond, type Facet, type FilterCol, type FilterRow, type FilterState } from './participantFilter.ts';
import './participant-filter.css';

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

export function ParticipantFilter({ rows, shown, facets, cols, state, onChange }: { rows: FilterRow[]; shown: FilterRow[]; facets: Facet[]; cols: FilterCol[]; state: FilterState; onChange: (s: FilterState) => void }) {
  const [open, setOpen] = useState(''); const [extra, setExtra] = useState<string[]>([]);
  const on = isOn(state), set = (key: string, c: Cond | null) => { const by = { ...state.by }; if (c && active(c)) by[key] = c; else delete by[key]; onChange({ ...state, by }); };
  const bar = facets.filter((f) => f.pinned || extra.includes(f.key) || active(state.by[f.key])), more = facets.filter((f) => !bar.includes(f));
  const seen = new Set(shown.map((r) => r.who)), apps = new Set(shown.map((r) => r.id));
  const mates = on && !state.whole ? rows.filter((r) => apps.has(r.id) && !seen.has(r.who)).length : 0;
  return <section className="card pfb" aria-label="Filter the participants">
    <div className="pfb-top">
      <label className="pfb-q"><Icon n="search" /><span className="sr-only">Search the participants</span>
        <input className="input" type="search" value={state.q} placeholder="Name, email, phone, reference or answer" onChange={(e) => onChange({ ...state, q: e.target.value })} /></label>
      <p className="pfb-n" role="status">{on ? <><b>{shown.length}</b> of {people(rows.length)}</> : <><b>{rows.length}</b> {rows.length === 1 ? 'person' : 'people'}</>}</p>
      {on && <button type="button" className="btn btn-sm" onClick={() => { onChange(EMPTY); setExtra([]); }}>Clear all</button>}
    </div>
    <div className="pfb-row">
      {bar.map((f) => { const c = state.by[f.key], yes = active(c);
        return <Pop key={f.key} open={open === f.key} onOpen={(v) => setOpen(v ? f.key : '')} label={f.label} on={yes} onClear={yes ? () => set(f.key, null) : undefined}
          button={<><span className="pfb-l">{f.label}</span>{yes && <b>{sayCond(f, c)}</b>}</>}>
          <Edit f={f} c={c ?? {}} counts={open === f.key && f.type === 'choice' ? countsOf(rows, f, facets, cols, state) : null} onSet={(x) => set(f.key, x)} /></Pop>; })}
      {more.length > 0 && <Pop open={open === '+'} onOpen={(v) => setOpen(v ? '+' : '')} label="More filters" plain button={<><Icon n="plus" />More filters</>}>
        <More facets={more} onPick={(k) => { setExtra([...extra, k]); setOpen(k); }} /></Pop>}
    </div>
    {on && (mates > 0 || state.whole) && <label className="ap-check pfb-whole"><input type="checkbox" checked={state.whole} onChange={(e) => onChange({ ...state, whole: e.target.checked })} />
      Show whole teams{mates > 0 && <span className="muted">{people(mates)} from these teams {mates === 1 ? 'is' : 'are'} hidden</span>}</label>}
  </section>;
}

/** A button and the small panel it opens. Escape, Tab out or a click elsewhere closes it; on a phone it comes from the bottom. */
function Pop({ open, onOpen, button, label, on, plain, onClear, children }: { open: boolean; onOpen: (v: boolean) => void; button: ReactNode; label: string; on?: boolean; plain?: boolean; onClear?: () => void; children: ReactNode }) {
  const wrap = useRef<HTMLDivElement>(null), pop = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null); const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (!open || !pop.current) { setShift(0); return; }
    const r = pop.current.getBoundingClientRect(), wide = document.documentElement.clientWidth;
    if (wide > 640 && r.right > wide - 12) setShift(wide - 12 - r.right);
    pop.current.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) onOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('focusin', away);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('focusin', away); };
  }, [open]);   // eslint-disable-line react-hooks/exhaustive-deps
  return <div className={`pfb-f${on ? ' on' : ''}${plain ? ' plain' : ''}`} ref={wrap} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); onOpen(false); btn.current?.focus(); } }}>
    <button type="button" className="pfb-b" ref={btn} aria-expanded={open} aria-haspopup="dialog" onClick={() => onOpen(!open)}>{button}{!onClear && !plain && <Icon n="chev" />}</button>
    {onClear && <button type="button" className="pfb-x" aria-label={`Remove the filter ${label}`} onClick={() => { onClear(); btn.current?.focus(); }}><Icon n="x" /></button>}
    {open && <div className="pfb-pop" role="dialog" aria-label={label} ref={pop} style={shift ? { transform: `translateX(${shift}px)` } : undefined}>
      <header><b>{label}</b><button type="button" className="btn btn-ghost btn-sm" onClick={() => { onOpen(false); btn.current?.focus(); }}>Done</button></header>{children}</div>}
  </div>;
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

function More({ facets, onPick }: { facets: Facet[]; onPick: (key: string) => void }) {
  const [find, setFind] = useState('');
  const list = useMemo(() => facets.filter((f) => f.label.toLowerCase().includes(find.trim().toLowerCase())), [facets, find]);
  return <>
    {facets.length > 8 && <input className="input" type="search" aria-label="Find a question" placeholder="Find a question" value={find} onChange={(e) => setFind(e.target.value)} />}
    <ul className="pfb-list">{list.map((f) => <li key={f.key}><button type="button" title={f.label} onClick={() => onPick(f.key)}><span dir="auto">{f.label}</span></button></li>)}{!list.length && <li className="muted pfb-nil">Nothing found</li>}</ul>
  </>;
}
