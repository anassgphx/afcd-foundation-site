// AFCD Apply form builder, simple view: the form as one column of cards, like a familiar online form editor.
// Click a card to edit it in place: the question, its type (a menu with icons), its options, "Required".
// Sections are the form's pages. Rules, translations and validation limits stay in the advanced view,
// one click away from each card. Every edit goes through `change`, so undo/redo and saving work as before.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, Modal } from '../ui.tsx';
import type { Field, FieldType, FormDef, Issue } from '../../server/modules/apply/engine.ts';
import { FILE_TYPES, allFields, rulesUsing, typeKeepsAnswers } from '../../server/modules/apply/engine.ts';
import { FieldView } from './FieldView.tsx';
import { findField, slugId, type Sel } from './Inspector.tsx';
import { clearJumps, jumpsFor, setJump, targetsFor } from './goto.ts';
import { lockedWhy, type Kept } from './KeepQuestion.tsx';
import { Menu } from './Menu.tsx';
import type { Tone } from './kit.tsx';
import './kit.css';
import './simpleform.css';

type Change = (fn: (d: FormDef) => void, key?: string) => void;
const UNTITLED = 'Untitled question';
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

export function newField(type: FieldType, taken: Set<string>): Field {
  const label: Record<FieldType, string> = { short_text: 'Question', long_text: 'Question', email: 'Email', phone: 'Phone', url: 'Web address', number: 'Number', date: 'Date',
    single_choice: 'Question', multi_choice: 'Question', yes_no: 'Yes or no?', consent: 'I agree to…', file: 'Upload a file', statement: '', calculated: 'Total',
    linear_scale: 'How much do you agree?', rating: 'How would you rate it?', time: 'Time', grid: 'How much do you agree with each statement?', team: 'Your team members' };
  const id = slugId(type === 'statement' ? 'text_block' : label[type], taken, 'q');
  const f: Field = { id, type, label: { en: label[type] } };
  if (type === 'single_choice' || type === 'multi_choice') f.config = { options: [{ value: 'option_1', label: { en: 'Option 1' } }] };
  if (type === 'file') f.config = { accept: ['pdf'], maxMb: 5, maxFiles: 1 };
  if (type === 'statement') f.config = { text: { en: '' } };
  if (type === 'calculated') f.config = { expr: { op: 'sum', args: [0] }, decimals: 2 };
  if (type === 'consent') { f.required = true; f.config = { text: { en: '' } }; }
  if (type === 'linear_scale') f.config = { min: 1, max: 5, minLabel: { en: 'Not at all' }, maxLabel: { en: 'Very much' } };
  if (type === 'rating') f.config = { max: 5 };
  if (type === 'team') f.config = { minMembers: 1, maxMembers: 4, askPhone: 'optional' };
  if (type === 'grid') f.config = { rows: [{ value: 'row_1', label: { en: 'Statement 1' } }, { value: 'row_2', label: { en: 'Statement 2' } }], options: [{ value: 'disagree', label: { en: 'Disagree' } }, { value: 'neutral', label: { en: 'Neutral' } }, { value: 'agree', label: { en: 'Agree' } }] };
  return f;
}

// ---------------------------------------------------------------- question types, as people name them
type Kind = 'short_text' | 'long_text' | 'radio' | 'multi_choice' | 'dropdown' | 'file' | 'date' | 'number' | 'email' | 'phone' | 'url' | 'yes_no' | 'consent' | 'linear_scale' | 'rating' | 'time' | 'grid' | 'team';
const P: Record<string, ReactNode> = {
  short_text: <path d="M4 10h16M4 15h9" />,
  long_text: <path d="M4 6h16M4 10h16M4 14h16M4 18h10" />,
  radio: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3.5" fill="currentColor" /></>,
  multi_choice: <><rect x="3.5" y="3.5" width="17" height="17" rx="2.5" /><path d="m8 12 3 3 5-6" /></>,
  dropdown: <><circle cx="12" cy="12" r="8.5" /><path d="m8.5 10.5 3.5 3.5 3.5-3.5" /></>,
  file: <><path d="M4 16.5A4.5 4.5 0 0 1 7.5 8a6 6 0 0 1 11.4 1.8A3.5 3.5 0 0 1 18 16.5" /><path d="M12 12v8M9 15l3-3 3 3" /></>,
  date: <><rect x="3.5" y="5" width="17" height="15.5" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /><rect x="13" y="13.5" width="3" height="3" fill="currentColor" stroke="none" /></>,
  number: <path d="M9 4 7 20M17 4l-2 16M4 9h16M3 15h16" />,
  email: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3.5 6.5 8.5 6.5 8.5-6.5" /></>,
  phone: <path d="M21 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 1.1 4.2 2 2 0 0 1 3.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L7 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z" />,
  url: <><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></>,
  yes_no: <><rect x="2.5" y="7" width="19" height="10" rx="5" /><circle cx="16.5" cy="12" r="3" fill="currentColor" /></>,
  consent: <><path d="M12 3 5 6v5c0 4.5 3 8.5 7 10 4-1.5 7-5.5 7-10V6z" /><path d="m9 12 2 2 4-4" /></>,
  statement: <path d="M4 7V5h11v2M9.5 5v14M13 12v-1.5h7V12M16.5 10.5V19" />,
  linear_scale: <><path d="M3 12h18" /><circle cx="5" cy="12" r="1.8" fill="currentColor" /><circle cx="12" cy="12" r="1.8" fill="currentColor" /><circle cx="19" cy="12" r="1.8" fill="currentColor" /></>,
  rating: <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />,
  time: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  grid: <><rect x="3.5" y="4" width="17" height="16" rx="2" /><path d="M3.5 9.5h17M3.5 14.5h17M10 4v16" /></>,
  team: <><circle cx="9" cy="8" r="3" /><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" /><circle cx="16.5" cy="9" r="2.5" /><path d="M15.5 14.2c2.4-.3 4.4 1.2 5 4.3" /></>,
  section: <><rect x="3.5" y="4" width="17" height="6" rx="1.5" /><rect x="3.5" y="14" width="17" height="6" rx="1.5" /></>,
  add: <><circle cx="12" cy="12" r="9" /><path d="M12 8v8M8 12h8" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>,
  trash: <><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13" /><path d="M10 11v6M14 11v6" /></>,
  more: <><circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="12" cy="19" r="1.6" fill="currentColor" stroke="none" /></>,
  grip: <><circle cx="8" cy="9" r="1.3" fill="currentColor" stroke="none" /><circle cx="12" cy="9" r="1.3" fill="currentColor" stroke="none" /><circle cx="16" cy="9" r="1.3" fill="currentColor" stroke="none" /><circle cx="8" cy="15" r="1.3" fill="currentColor" stroke="none" /><circle cx="12" cy="15" r="1.3" fill="currentColor" stroke="none" /><circle cx="16" cy="15" r="1.3" fill="currentColor" stroke="none" /></>,
  x: <path d="M6 6l12 12M18 6 6 18" />,
};
const G = ({ n, size = 20 }: { n: string; size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{P[n]}</svg>;

const KINDS: { k: Kind; label: string }[][] = [
  [{ k: 'short_text', label: 'Short answer' }, { k: 'long_text', label: 'Paragraph' }],
  [{ k: 'radio', label: 'Multiple choice' }, { k: 'multi_choice', label: 'Checkboxes' }, { k: 'dropdown', label: 'Drop-down' }],
  [{ k: 'file', label: 'File upload' }],
  [{ k: 'linear_scale', label: 'Linear scale' }, { k: 'rating', label: 'Rating' }, { k: 'grid', label: 'Choice grid' }],
  [{ k: 'date', label: 'Date' }, { k: 'time', label: 'Time' }, { k: 'number', label: 'Number' }],
  [{ k: 'email', label: 'Email' }, { k: 'phone', label: 'Phone' }, { k: 'url', label: 'Web address' }],
  [{ k: 'yes_no', label: 'Yes / No' }, { k: 'consent', label: 'Agreement (tick to accept)' }],
  [{ k: 'team', label: 'Team members' }],
];
const ALL_KINDS = KINDS.flat();
/** Each family of question types has a colour, so a form reads at a glance: text blue, choices violet, files green,
 *  scales amber, dates and numbers teal. */
const KIND_TONE: Record<string, Tone> = {
  short_text: 'info', long_text: 'info', email: 'info', phone: 'info', url: 'info',
  radio: 'violet', multi_choice: 'violet', dropdown: 'violet', yes_no: 'violet', grid: 'violet',
  file: 'ok', consent: 'ok', team: 'teal', linear_scale: 'warn', rating: 'warn', date: 'teal', time: 'teal', number: 'teal', statement: 'neutral', text: 'neutral',
};
const toneOfKind = (k: string | null) => KIND_TONE[k ?? 'statement'] ?? 'neutral';
/** A question type's icon in its family's colour. */
const KChip = ({ k, size = 18 }: { k: string; size?: number }) => <span className={`sf-kchip apo-t-${toneOfKind(k)}`} aria-hidden="true"><G n={k} size={size} /></span>;
const kindOfField = (f: Field): Kind | null => f.type === 'single_choice' ? (f.appearance?.display === 'dropdown' ? 'dropdown' : 'radio')
  : f.type === 'statement' || f.type === 'calculated' ? null : f.type as Kind;
const isChoice = (k: Kind | null) => k === 'radio' || k === 'multi_choice' || k === 'dropdown';
const typeOfKind = (k: Kind): FieldType => (k === 'radio' || k === 'dropdown' ? 'single_choice' : k);
const isText = (k: Kind | null) => k === 'short_text' || k === 'long_text';

/** Switches a question to another type, keeping what still makes sense (label, help, required, options between choice types). */
function setKind(f: Field, k: Kind) {
  const was = kindOfField(f);
  const options = f.config?.options;
  const type: FieldType = k === 'radio' || k === 'dropdown' ? 'single_choice' : k;
  f.type = type;
  const app = { ...(f.appearance ?? {}) }; delete app.display;
  if (k === 'dropdown') app.display = 'dropdown';
  f.appearance = Object.keys(app).length ? app : undefined;
  if (isChoice(k) && isChoice(was) && options?.length) {   // between choice types: keep the options and "Other"
    const keep = { ...(f.config ?? {}) }; if (k !== 'multi_choice') { delete keep.minSelected; delete keep.maxSelected; } f.config = keep;
  } else if (isText(k) && isText(was)) { /* short answer ↔ paragraph: keep the limits */ }
  else if (isChoice(k)) f.config = { options: [{ value: 'option_1', label: { en: 'Option 1' } }] };
  else if (k === 'file') f.config = { accept: ['pdf'], maxMb: 5, maxFiles: 1 };
  else if (k === 'consent') { f.config = { text: { en: '' } }; f.required = true; }
  else if (k === 'linear_scale') f.config = { min: 1, max: 5, minLabel: { en: 'Not at all' }, maxLabel: { en: 'Very much' } };
  else if (k === 'rating') f.config = { max: 5 };
  else if (k === 'team') f.config = { minMembers: 1, maxMembers: 4, askPhone: 'optional' };
  else if (k === 'grid') f.config = { rows: [{ value: 'row_1', label: { en: 'Statement 1' } }, { value: 'row_2', label: { en: 'Statement 2' } }], options: isChoice(was) && options?.length ? options : [{ value: 'disagree', label: { en: 'Disagree' } }, { value: 'neutral', label: { en: 'Neutral' } }, { value: 'agree', label: { en: 'Agree' } }] };
  else f.config = undefined;
  if (!f.appearance) delete f.appearance;
  if (!f.config) delete f.config;
}

/** `from` is set for a question applicants may already have answered: only types those answers still fit can be picked. */
function TypeMenu({ value, from, jumps = 0, onPick }: { value: Kind; from?: FieldType; jumps?: number; onPick: (k: Kind) => void }) {
  const cur = ALL_KINDS.find((x) => x.k === value)!;
  return <Menu list label="Question type" className="sf-type" popClass="sf-type-pop"
    button={{ className: 'sf-type-btn', children: <><KChip k={value} /><span>{cur.label}</span><Icon n="chev" width={14} height={14} style={{ transform: 'rotate(90deg)' }} /></> }}>
    {from && <p className="sf-type-note">Applicants may already have answered this question, so only types that keep their answers can be picked{from === 'single_choice' ? ' (with Checkboxes, an answer already given counts as one ticked box)' : ''}. For another type, add a new question.</p>}
    {jumps > 0 && <p className="sf-type-note">This question sends {jumps === 1 ? 'one answer' : `${jumps} answers`} to another section. Only Multiple choice and Drop-down can do that: another type removes {jumps === 1 ? 'that jump' : 'those jumps'}.</p>}
    {KINDS.map((g, i) => <div key={i} className="sf-type-g" role="group">{g.map((x) => { const off = !!from && !typeKeepsAnswers(from, typeOfKind(x.k));
      return <button key={x.k} type="button" role="option" aria-selected={x.k === value} disabled={off} className={`apo-t-${toneOfKind(x.k)}${x.k === value ? ' on' : ''}`} onClick={() => { if (x.k !== value) onPick(x.k); }}><KChip k={x.k} /><span>{x.label}</span></button>; })}</div>)}
  </Menu>;
}

type Option = { label: string; run: () => void; on?: boolean; disabled?: boolean };
function OptionsMenu({ items, label }: { items: (Option | false)[]; label: string }) {
  return <Menu label={label} button={{ className: 'sf-icon', 'aria-label': label, children: <G n="more" /> }}>
    {items.filter((x): x is Option => !!x).map((it) => <button key={it.label} type="button" role={it.on === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={it.on} disabled={it.disabled} onClick={it.run}>
      <span className="sf-tick" aria-hidden="true">{it.on ? '✓' : ''}</span>{it.label}</button>)}
  </Menu>;
}

// ---------------------------------------------------------------- the editor
export function SimpleEditor({ d, change, locked, kept, reserved, onLocked, sel, setSel, issues, ruled, onAdvanced }: {
  d: FormDef; change: Change; locked: Set<string>; kept?: Kept; reserved?: Set<string>; onLocked?: (id: string) => void; sel: Sel; setSel: (s: Sel) => void; issues: Issue[]; ruled: Set<string>;
  onAdvanced: (s: Sel) => void;
}) {
  const selId = sel?.kind === 'field' ? sel.id : null;
  const selPage = sel?.kind === 'page' ? sel.id : null;
  const [showHelp, setShowHelp] = useState<Set<string>>(new Set());
  const [focusOpt, setFocusOpt] = useState<string | null>(null);
  const [dropped, setDropped] = useState<Set<string>>(new Set());   // questions whose jumps went when their type changed (a note says so)
  const [jumpOn, setJumpOn] = useState<Set<string>>(new Set());   // "Go to section based on answer" switched on, before any jump is set
  const taken = () => new Set([...allFields(d).map((f) => f.id), ...(reserved ?? [])]);   // never an ID a published version used
  const pageOf = (id: string) => d.pages.find((p) => p.fields.some((f) => f.id === id));

  // new items go after the selected question, or at the end of the selected (or last) section
  function insert(f: Field) {
    change((x) => {
      const p = (selId && x.pages.find((pg) => pg.fields.some((y) => y.id === selId))) || (selPage && x.pages.find((pg) => pg.id === selPage)) || x.pages[x.pages.length - 1];
      const at = selId ? p.fields.findIndex((y) => y.id === selId) + 1 : p.fields.length;
      p.fields.splice(at, 0, f);
    });
    setSel({ kind: 'field', id: f.id });
  }
  /** "Add question" at the end of a section: the type is chosen first, the question lands at the end of that section. */
  function addTo(pageId: string, k: Kind | 'text') {
    const type: FieldType = k === 'text' ? 'statement' : k === 'radio' || k === 'dropdown' ? 'single_choice' : k;
    const f = newField(type, taken());
    if (k === 'text') f.label = { en: 'Title' };
    else if (['short_text', 'long_text', 'radio', 'multi_choice', 'dropdown'].includes(k)) { f.label = { en: UNTITLED }; f.id = slugId('question', taken(), 'q'); }
    if (k === 'dropdown') f.appearance = { display: 'dropdown' };
    change((x) => { x.pages.find((pg) => pg.id === pageId)!.fields.push(f); });
    setSel({ kind: 'field', id: f.id });
  }
  /** a new, empty section right after this one */
  function sectionAfter(pageId: string) {
    const id = slugId(`section_${d.pages.length + 1}`, new Set(d.pages.map((p) => p.id)), 'page');
    change((x) => { const i = x.pages.findIndex((p) => p.id === pageId); x.pages.splice(i + 1, 0, { id, title: { en: 'Untitled section' }, fields: [] }); });
    setSel({ kind: 'page', id });
    setTimeout(() => document.getElementById(`sf-sec-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }
  const dup = (f: Field) => {
    const c = clone(f); c.id = slugId(f.label.en || f.id, taken(), 'q');
    change((x) => { const p = x.pages.find((pg) => pg.fields.some((y) => y.id === f.id))!; p.fields.splice(p.fields.findIndex((y) => y.id === f.id) + 1, 0, c); });
    setSel({ kind: 'field', id: c.id });
  };
  // deleting a question that rules use: ask first, and take those rules away with it (no rule left pointing to nothing)
  const [del, setDel] = useState<{ f: Field; rules: { id: string; name: string }[] } | null>(null);
  const remove = (f: Field, withRules = false) => {
    if (locked.has(f.id)) { onLocked?.(f.id); return; }       // answered already: confirm (answers stay saved), or hide
    const using = rulesUsing(d, f.id);
    if (using.length && !withRules) { setDel({ f, rules: using.map((r) => ({ id: r.id, name: r.name || r.id })) }); return; }
    const ids = using.map((r) => r.id);
    const p = pageOf(f.id)!; const i = p.fields.findIndex((y) => y.id === f.id);
    change((x) => { for (const pg of x.pages) pg.fields = pg.fields.filter((y) => y.id !== f.id); if (ids.length) x.rules = x.rules.filter((r) => !ids.includes(r.id)); });
    const next = p.fields[i + 1] ?? p.fields[i - 1];
    setSel(next ? { kind: 'field', id: next.id } : { kind: 'page', id: p.id });
  };
  const edit = (id: string, fn: (f: Field) => void, key?: string) => change((x) => { const f = findField(x, id); if (f) fn(f); }, key);

  // drag a card by its handle; drop it before another card, or onto a section header (to the start of that section)
  const drag = useRef<string | null>(null); const [over, setOver] = useState('');
  function dropOn(target: { field?: string; page?: string }) {
    const src = drag.current; drag.current = null; setOver('');
    if (!src || src === target.field) return;
    change((x) => {
      const from = x.pages.find((p) => p.fields.some((f) => f.id === src))!; const [f] = from.fields.splice(from.fields.findIndex((y) => y.id === src), 1);
      if (target.page) { x.pages.find((p) => p.id === target.page)!.fields.unshift(f); return; }
      const to = x.pages.find((p) => p.fields.some((y) => y.id === target.field))!; to.fields.splice(to.fields.findIndex((y) => y.id === target.field), 0, f);
    });
  }
  const dropProps = (key: string, target: { field?: string; page?: string }) => ({
    onDragOver: (e: React.DragEvent) => { if (!drag.current) return; e.preventDefault(); setOver(key); },
    onDragLeave: () => setOver((o) => (o === key ? '' : o)),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); dropOn(target); },
  });
  const move = (id: string, dir: -1 | 1) => change((x) => {
    const pi = x.pages.findIndex((p) => p.fields.some((f) => f.id === id)); const fs = x.pages[pi].fields; const i = fs.findIndex((f) => f.id === id);
    const [f] = fs.splice(i, 1);
    if (i + dir < 0) { if (pi > 0) x.pages[pi - 1].fields.push(f); else fs.unshift(f); }
    else if (i + dir > fs.length) { if (pi < x.pages.length - 1) x.pages[pi + 1].fields.unshift(f); else fs.push(f); }
    else fs.splice(i + dir, 0, f);
  });
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (selId && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); move(selId, e.key === 'ArrowUp' ? -1 : 1); } };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  });

  const problems = (kind: 'field' | 'page', id: string) => issues.filter((i) => i.ref?.kind === kind && i.ref.id === id);

  return <div className="sf" onMouseDown={(e) => { if (e.target === e.currentTarget) setSel(null); }}>
    <div className="sf-col">
      {d.pages.map((p, pi) => <section key={p.id} id={`sf-sec-${p.id}`} className="sf-section" aria-label={`Section ${pi + 1}`}>
        {d.pages.length > 1 && <div className="sf-tab"><b>{pi + 1}</b>Section {pi + 1} of {d.pages.length}</div>}
        <div className={`sf-card sf-head apo-t-info${selPage === p.id ? ' on' : ''}${pi === 0 ? ' first' : ''}${over === `page:${p.id}` ? ' over' : ''}`} onMouseDown={() => setSel({ kind: 'page', id: p.id })} {...dropProps(`page:${p.id}`, { page: p.id })}>
          <input className="sf-h-title" value={p.title.en ?? ''} placeholder={pi === 0 ? 'Form title' : 'Untitled section'} aria-label={`Section ${pi + 1} title`}
            onChange={(e) => change((x) => { x.pages[pi].title = { ...x.pages[pi].title, en: e.target.value }; }, `${p.id}:title`)} />
          <textarea className="sf-h-desc" rows={1} value={p.description?.en ?? ''} placeholder={pi === 0 ? 'Form description' : 'Description (optional)'} aria-label={`Section ${pi + 1} description`}
            onChange={(e) => change((x) => { const v = e.target.value; if (v) x.pages[pi].description = { ...(x.pages[pi].description ?? { en: '' }), en: v }; else delete x.pages[pi].description; }, `${p.id}:desc`)}
            onInput={(e) => { const t = e.currentTarget; t.style.height = 'auto'; t.style.height = `${t.scrollHeight}px`; }} />
          {problems('page', p.id).map((i, n) => <p key={n} className={`sf-issue ${i.level}`}>{i.message}</p>)}
          {d.pages.length > 1 && <div className="sf-head-tools"><OptionsMenu label="Section options" items={[
            pi > 0 && { label: 'Move section up', run: () => change((x) => { [x.pages[pi - 1], x.pages[pi]] = [x.pages[pi], x.pages[pi - 1]]; }) },
            pi < d.pages.length - 1 && { label: 'Move section down', run: () => change((x) => { [x.pages[pi + 1], x.pages[pi]] = [x.pages[pi], x.pages[pi + 1]]; }) },
            { label: pi > 0 ? 'Delete section (its questions join the one above)' : 'Delete section (its questions join the next one)', run: () => change((x) => { const [q] = x.pages.splice(pi, 1); const into = x.pages[Math.max(0, pi - 1)]; if (pi > 0) into.fields.push(...q.fields); else into.fields.unshift(...q.fields); }) },
            { label: 'Show or skip this section with a rule…', run: () => onAdvanced({ kind: 'page', id: p.id }) },
          ]} /></div>}
        </div>

        {p.fields.map((f) => {
          const on = f.id === selId, k = kindOfField(f), isLocked = locked.has(f.id);
          const helpOpen = showHelp.has(f.id) || !!f.help?.en;
          const jumps = f.type === 'single_choice' ? jumpsFor(d, f.id) : null, targets = jumps ? targetsFor(d, f.id) : [];
          const jumping = !!jumps && (jumps.size > 0 || jumpOn.has(f.id));
          const jump = jumping ? { map: jumps!, targets, set: (value: string, to: string | null) => change((x) => setJump(x, f.id, value, to)) } : undefined;
          const probs = problems('field', f.id);
          return <div key={f.id} id={`sf-q-${f.id}`} className={`sf-card sf-q apo-t-${f.type === 'calculated' ? 'teal' : toneOfKind(k)}${on ? ' on' : ''}${over === `field:${f.id}` ? ' over' : ''}${probs.some((i) => i.level === 'error') ? ' bad' : ''}`}
            onMouseDown={() => { if (!on) setSel({ kind: 'field', id: f.id }); }} {...dropProps(`field:${f.id}`, { field: f.id })}>
            <div className="sf-grip" draggable aria-hidden="true" onDragStart={(e) => { drag.current = f.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', f.id); }} onDragEnd={() => { drag.current = null; setOver(''); }} title="Drag to move (or Alt+↑/↓)"><G n="grip" size={18} /></div>
            {!on ? <div className="sf-preview">
              <span className="sf-tags">{ruled.has(f.id) && <span className="sf-chip">Logic</span>}{k && <span title={ALL_KINDS.find((x) => x.k === k)?.label}><KChip k={k} size={16} /></span>}</span>
              {f.type === 'statement' ? <div className="sf-stmt"><b>{f.label.en || 'Title'}</b>{f.config?.text?.en && <p>{f.config.text.en}</p>}</div>
                : <FieldView f={f} value={undefined} lang="en" required={!!f.required} />}
              {probs.map((i, n) => <p key={n} className={`sf-issue ${i.level}`}>{i.message}</p>)}
            </div> : <div className="sf-edit">
              {f.type === 'statement' ? <>
                <input className="sf-q-input" autoFocus value={f.label.en ?? ''} placeholder="Title" aria-label="Title" onChange={(e) => edit(f.id, (g) => { g.label = { ...g.label, en: e.target.value }; }, `${f.id}:label`)} />
                <textarea className="sf-help" rows={2} value={f.config?.text?.en ?? ''} placeholder="Description (optional)" aria-label="Description"
                  onChange={(e) => edit(f.id, (g) => { g.config = { ...(g.config ?? {}), text: { ...(g.config?.text ?? { en: '' }), en: e.target.value } }; }, `${f.id}:text`)} />
              </> : <>
                <div className="sf-q-row">
                  <input className="sf-q-input" autoFocus={!f.label.en || f.label.en === UNTITLED} onFocus={(e) => { if (e.target.value === UNTITLED) e.target.select(); }} value={f.label.en ?? ''} placeholder="Question" aria-label="Question"
                    onChange={(e) => edit(f.id, (g) => { g.label = { ...g.label, en: e.target.value }; }, `${f.id}:label`)} />
                  {k ? <TypeMenu value={k} from={isLocked ? f.type : undefined} jumps={jumps?.size ?? 0} onPick={(nk) => { if (jumps?.size && nk !== 'radio' && nk !== 'dropdown') setDropped((s) => new Set(s).add(f.id)); edit(f.id, (g) => setKind(g, nk)); }} />
                    : <span className="sf-fixed">Calculated <button type="button" className="linkish" onClick={() => onAdvanced({ kind: 'field', id: f.id })}>settings</button></span>}
                </div>
                {helpOpen && <input className="sf-help" value={f.help?.en ?? ''} placeholder="Description" aria-label="Question description"
                  onChange={(e) => edit(f.id, (g) => { const v = e.target.value; if (v) g.help = { ...(g.help ?? { en: '' }), en: v }; else delete g.help; }, `${f.id}:help`)} />}
                <Body f={f} k={k} locked={isLocked} edit={edit} focusOpt={focusOpt} setFocusOpt={setFocusOpt} jump={jump} />
                {dropped.has(f.id) && f.type !== 'single_choice' && <p className="sf-jump-note sf-jump-gone">This question’s “Go to section” jumps were removed: with {k === 'multi_choice' ? 'checkboxes an applicant can pick several answers' : 'this type there are no answers to choose from'}, so every applicant continues to the next section. Undo brings them back.</p>}
              </>}
              {probs.map((i, n) => <p key={n} className={`sf-issue ${i.level}`}>{i.message}</p>)}
              <div className="sf-foot">
                {ruled.has(f.id) && <button type="button" className="sf-chip" onClick={() => onAdvanced({ kind: 'field', id: f.id })}>Logic</button>}
                <span style={{ flex: 1 }} />
                <button type="button" className="sf-icon" onClick={() => dup(f)} aria-label="Duplicate" title="Duplicate"><G n="copy" /></button>
                <button type="button" className={`sf-icon${isLocked ? ' sf-kept' : ''}`} onClick={() => remove(f)} aria-label="Delete" title={isLocked ? lockedWhy(kept?.[f.id]?.n ?? 0) : 'Delete'}><G n="trash" /></button>
                {f.type !== 'statement' && f.type !== 'calculated' && <><span className="sf-sep" />
                  <label className="sf-req"><span>Required</span><input type="checkbox" role="switch" checked={!!f.required} onChange={(e) => edit(f.id, (g) => { if (e.target.checked) g.required = true; else delete g.required; })} /><i aria-hidden="true" /></label></>}
                <OptionsMenu label="More options" items={[
                  f.type !== 'statement' && { label: 'Description', on: helpOpen, run: () => { if (helpOpen) { edit(f.id, (g) => { delete g.help; }); setShowHelp((s) => { const n = new Set(s); n.delete(f.id); return n; }); } else setShowHelp((s) => new Set(s).add(f.id)); } },
                  f.type === 'single_choice' && { label: targets.length ? 'Go to section based on answer' : 'Go to section based on answer (add a section after this one first)', on: jumping, disabled: !targets.length && !jumping,
                    run: () => { if (jumping) { change((x) => clearJumps(x, f.id)); setJumpOn((s) => { const n = new Set(s); n.delete(f.id); return n; }); } else setJumpOn((s) => new Set(s).add(f.id)); } },
                  { label: 'Move up', run: () => move(f.id, -1) }, { label: 'Move down', run: () => move(f.id, 1) },
                  { label: 'Show only when… (logic)', run: () => onAdvanced({ kind: 'field', id: f.id }) },
                  { label: 'More settings (limits, translations, ID)', run: () => onAdvanced({ kind: 'field', id: f.id }) },
                ]} />
              </div>
            </div>}
          </div>;
        })}
        {!p.fields.length && <div className={`sf-empty${over === `page:${p.id}:empty` ? ' over' : ''}`} {...dropProps(`page:${p.id}:empty`, { page: p.id })}>No questions in this section yet.</div>}
        <AddBar onPick={(k) => addTo(p.id, k)} onSection={() => sectionAfter(p.id)} />
      </section>)}
    </div>
    {del && <Modal size="sm" title="Delete this question and its rules?" onClose={() => setDel(null)} footer={<><button type="button" className="btn" onClick={() => setDel(null)}>Cancel</button>
      <button type="button" className="btn btn-danger" onClick={() => { const x = del; setDel(null); remove(x.f, true); }}>Delete question and {del.rules.length === 1 ? 'rule' : `${del.rules.length} rules`}</button></>}>
      <div className="modal-b stack"><p style={{ margin: 0 }}>“{del.f.label.en || del.f.id}” is used by {del.rules.length === 1 ? 'this rule' : 'these rules'}, which would stop working without it:</p>
        <ul style={{ margin: 0, paddingLeft: 18 }}>{del.rules.map((r) => <li key={r.id}>{r.name}</li>)}</ul>
        <p className="muted" style={{ margin: 0 }}>You can undo with ⌘Z.</p></div></Modal>}
  </div>;
}

/** The end of each section: "Add question" opens the question types (as in the type menu), plus a title block or a new section. */
function AddBar({ onPick, onSection }: { onPick: (k: Kind | 'text') => void; onSection: () => void }) {
  return <div className="sf-addbar">
    <Menu grid label="Question type" className="sf-add" popClass="sf-add-pop" button={{ className: 'sf-add-q', children: <><G n="add" size={18} />Add question</> }}>
      <div className="sf-add-grid" role="presentation">{ALL_KINDS.map((x) => <button key={x.k} type="button" role="menuitem" className={`apo-t-${toneOfKind(x.k)}`} onClick={() => onPick(x.k)}><KChip k={x.k} /><span>{x.label}</span></button>)}</div>
      <div className="sf-add-more" role="presentation"><button type="button" role="menuitem" onClick={() => onPick('text')}><KChip k="statement" />Title and text (no answer)</button></div>
    </Menu>
    <button type="button" className="sf-add-sec" onClick={onSection}><G n="section" size={16} />New section</button>
  </div>;
}

type Jumps = { map: Map<string, string>; targets: { id: string; n: number; p: FormDef['pages'][number] }[]; set: (value: string, to: string | null) => void };
/** One answer's "go to section" choice: next section (default) or any later one. */
const JumpPick = ({ value, jump }: { value: string; jump: Jumps }) => <select className="sf-jump" aria-label="After this answer" value={jump.map.get(value) ?? ''} onChange={(e) => jump.set(value, e.target.value || null)}>
  <option value="">Continue to next section</option>
  {jump.targets.map((s) => <option key={s.id} value={s.id}>Go to section {s.n}{s.p.title.en ? ` (${s.p.title.en})` : ''}</option>)}
  {jump.map.has(value) && !jump.targets.some((s) => s.id === jump.map.get(value)) && <option value={jump.map.get(value)}>Go to an earlier section (not possible)</option>}
</select>;

function Body({ f, k, locked, edit, focusOpt, setFocusOpt, jump }: { f: Field; k: Kind | null; locked: boolean; edit: (id: string, fn: (f: Field) => void, key?: string) => void;
  focusOpt: string | null; setFocusOpt: (v: string | null) => void; jump?: Jumps }) {
  if (isChoice(k)) {
    const opts = f.config?.options ?? [];
    const newValue = () => { const used = new Set(opts.map((o) => o.value)); let i = opts.length + 1; while (used.has(`option_${i}`)) i++; return `option_${i}`; };
    const add = (at: number) => { const v = newValue(); edit(f.id, (g) => { g.config = { ...(g.config ?? {}) }; g.config.options = [...(g.config.options ?? [])]; g.config.options.splice(at, 0, { value: v, label: { en: `Option ${at + 1}` } }); }); setFocusOpt(`${f.id}:${v}`); };
    return <div className="sf-opts">
      {opts.map((o, i) => <div key={o.value} className={`sf-opt${jump ? ' sf-opt-jump' : ''}`}>
        <span className="sf-opt-mark">{k === 'dropdown' ? `${i + 1}.` : <G n={k === 'radio' ? 'radio-off' : 'box-off'} />}</span>
        <input value={o.label.en ?? ''} aria-label={`Option ${i + 1}`} ref={(el) => { if (el && focusOpt === `${f.id}:${o.value}`) { el.focus(); el.select(); setFocusOpt(null); } }}
          onChange={(e) => edit(f.id, (g) => { const x = g.config!.options!.find((y) => y.value === o.value); if (x) x.label = { ...x.label, en: e.target.value }; }, `${f.id}:opt:${o.value}`)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(i + 1); } }} />
        {opts.length > 1 && <button type="button" className="sf-icon sm" aria-label={`Remove option ${i + 1}`} disabled={locked} title={locked ? 'In a published version: options cannot be removed, only renamed' : 'Remove'}
          onClick={() => edit(f.id, (g) => { g.config!.options = g.config!.options!.filter((y) => y.value !== o.value); })}><G n="x" size={16} /></button>}
        {jump && <JumpPick value={o.value} jump={jump} />}
      </div>)}
      {jump && f.config?.allowOther && <p className="sf-jump-note">An “Other” answer continues to the next section.</p>}
      {f.config?.allowOther && <div className="sf-opt sf-opt-other"><span className="sf-opt-mark">{k === 'dropdown' ? `${opts.length + 1}.` : <G n={k === 'radio' ? 'radio-off' : 'box-off'} />}</span>
        <span className="sf-other-l">Other: <i>the applicant writes their answer</i></span>
        <button type="button" className="sf-icon sm" aria-label="Remove “Other”" onClick={() => edit(f.id, (g) => { if (g.config) delete g.config.allowOther; })}><G n="x" size={16} /></button></div>}
      <div className="sf-opt add"><span className="sf-opt-mark">{k === 'dropdown' ? `${opts.length + (f.config?.allowOther ? 2 : 1)}.` : <G n={k === 'radio' ? 'radio-off' : 'box-off'} />}</span>
        <button type="button" className="sf-add-opt" onClick={() => add(opts.length)}>Add option</button>
        {!f.config?.allowOther && <>{' '}<span className="sf-or">or</span>{' '}<button type="button" className="sf-add-opt sf-add-other" onClick={() => edit(f.id, (g) => { g.config = { ...(g.config ?? {}), allowOther: true }; })}>add “Other”</button></>}</div>
    </div>;
  }
  if (k === 'short_text' || k === 'email' || k === 'phone' || k === 'url' || k === 'number' || k === 'date') {
    const ph = { short_text: 'Short answer text', email: 'name@example.org', phone: 'Phone number', url: 'https://…', number: 'Number', date: 'Day, month, year' }[k];
    return <div className="sf-line">{ph}</div>;
  }
  if (k === 'long_text') return <div className="sf-line long">Long answer text</div>;
  if (k === 'team') {
    // how many people besides the applicant, and what is asked of each: name and email always, phone and age as chosen
    const c = f.config ?? {}, lo = c.minMembers ?? (f.required ? 1 : 0), hi = c.maxMembers ?? 4;
    const set = (patch: Record<string, unknown>) => edit(f.id, (g) => { g.config = { ...(g.config ?? {}), ...patch }; });
    return <div className="sf-scale">
      <p className="sf-line" style={{ margin: 0 }}>Each team member: full name and email{c.askPhone && c.askPhone !== 'off' ? `, phone${c.askPhone === 'optional' ? ' (optional)' : ''}` : ''}{c.askAge ? ', age' : ''}. The applicant is the lead and is not counted.</p>
      <div className="sf-file-row"><label>Team members: from <select className="select" value={lo} onChange={(e) => set({ minMembers: Number(e.target.value), maxMembers: Math.max(hi, Number(e.target.value)) })}>{Array.from({ length: 11 }, (_, n) => <option key={n}>{n}</option>)}</select></label>
        <label>to <select className="select" value={hi} onChange={(e) => set({ maxMembers: Number(e.target.value), minMembers: Math.min(lo, Number(e.target.value)) })}>{Array.from({ length: 20 }, (_, n) => <option key={n + 1}>{n + 1}</option>)}</select></label>
        <label>Phone <select className="select" value={c.askPhone ?? 'off'} onChange={(e) => set({ askPhone: e.target.value })}><option value="off">Not asked</option><option value="optional">Optional</option><option value="required">Required</option></select></label>
        <label><input type="checkbox" checked={!!c.askAge} onChange={(e) => set({ askAge: e.target.checked || undefined })} /> Ask age</label></div>
    </div>;
  }
  if (k === 'time') return <div className="sf-line">Time (hh:mm)</div>;
  if (k === 'grid') {
    // rows and columns, each a short list edited in place; values stay stable once created (answers are stored by them)
    const list = (which: 'rows' | 'options', word: string) => {
      const items = f.config?.[which] ?? [];
      const add = () => edit(f.id, (g) => { const used = new Set((g.config?.[which] ?? []).map((o) => o.value)); let i = items.length + 1; while (used.has(`${word.toLowerCase()}_${i}`)) i++;
        g.config = { ...(g.config ?? {}), [which]: [...(g.config?.[which] ?? []), { value: `${word.toLowerCase()}_${i}`, label: { en: `${word} ${items.length + 1}` } }] }; });
      return <div className="sf-grid-list"><b>{word}s</b>{items.map((o, i) => <div key={o.value} className="sf-opt"><span className="sf-opt-mark">{i + 1}.</span>
        <input value={o.label.en ?? ''} aria-label={`${word} ${i + 1}`} onChange={(e) => edit(f.id, (g) => { const x = g.config![which]!.find((y) => y.value === o.value); if (x) x.label = { ...x.label, en: e.target.value }; }, `${f.id}:${which}:${o.value}`)} />
        {items.length > 1 && <button type="button" className="sf-icon sm" aria-label={`Remove ${word.toLowerCase()} ${i + 1}`} disabled={locked} onClick={() => edit(f.id, (g) => { g.config![which] = g.config![which]!.filter((y) => y.value !== o.value); })}><G n="x" size={16} /></button>}</div>)}
        <button type="button" className="sf-add-opt" onClick={add}>Add {word.toLowerCase()}</button></div>;
    };
    return <div className="sf-grid">{list('rows', 'Row')}{list('options', 'Column')}</div>;
  }
  if (k === 'linear_scale') {
    const c = f.config ?? {}, lo = c.min === 0 ? 0 : 1, hi = c.max ?? 5;
    const lab = (which: 'minLabel' | 'maxLabel', ph: string) => <input className="sf-scale-lab" value={c[which]?.en ?? ''} placeholder={ph} aria-label={ph}
      onChange={(e) => edit(f.id, (g) => { g.config = { ...(g.config ?? {}), [which]: e.target.value ? { ...(g.config?.[which] ?? { en: '' }), en: e.target.value } : undefined }; }, `${f.id}:${which}`)} />;
    return <div className="sf-scale">
      <div className="sf-file-row"><label>From <select className="select" value={lo} onChange={(e) => edit(f.id, (g) => { g.config = { ...(g.config ?? {}), min: Number(e.target.value) }; })}>{[0, 1].map((n) => <option key={n}>{n}</option>)}</select></label>
        <label>to <select className="select" value={hi} onChange={(e) => edit(f.id, (g) => { g.config = { ...(g.config ?? {}), max: Number(e.target.value) }; })}>{[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n}>{n}</option>)}</select></label></div>
      <div className="sf-scale-row">{lab('minLabel', 'Label (optional)')}<span className="sf-scale-dots">{Array.from({ length: hi - lo + 1 }, (_, i) => <span key={i}>{lo + i}</span>)}</span>{lab('maxLabel', 'Label (optional)')}</div>
    </div>;
  }
  if (k === 'rating') {
    const n = f.config?.max ?? 5;
    return <div className="sf-scale"><div className="sf-file-row"><label>Stars <select className="select" value={n} onChange={(e) => edit(f.id, (g) => { g.config = { ...(g.config ?? {}), max: Number(e.target.value) }; })}>{[3, 4, 5, 6, 7, 8, 9, 10].map((x) => <option key={x}>{x}</option>)}</select></label></div>
      <div className="sf-stars" aria-hidden="true">{'★'.repeat(n)}</div></div>;
  }
  if (k === 'yes_no') return <div className="sf-opts ro"><div className="sf-opt"><span className="sf-opt-mark"><G n="radio-off" /></span>Yes</div><div className="sf-opt"><span className="sf-opt-mark"><G n="radio-off" /></span>No</div></div>;
  if (k === 'consent') return <div className="sf-consent"><span className="sf-opt-mark"><G n="box-off" /></span>
    <textarea rows={2} value={f.config?.text?.en ?? ''} placeholder="What the applicant agrees to (optional: the question above is shown next to the tick box)" aria-label="Agreement text"
      onChange={(e) => edit(f.id, (g) => { g.config = { ...(g.config ?? {}), text: { ...(g.config?.text ?? { en: '' }), en: e.target.value } }; }, `${f.id}:text`)} /></div>;
  if (k === 'file') {
    const acc = f.config?.accept ?? [];
    return <div className="sf-file">
      <div className="sf-file-row"><span>Allowed files</span>{Object.entries(FILE_TYPES).map(([key, v]) => <label key={key} className={`sf-pill${acc.includes(key as never) ? ' on' : ''}`}>
        <input type="checkbox" checked={acc.includes(key as never)} onChange={(e) => edit(f.id, (g) => { const a = new Set(g.config?.accept ?? []); if (e.target.checked) a.add(key as never); else if (a.size > 1) a.delete(key as never); g.config = { ...(g.config ?? {}), accept: [...a] }; })} />
        {v.label.replace(/ \(.*\)$/, '')}</label>)}</div>
      <div className="sf-file-row"><label>Maximum size <select className="select" value={f.config?.maxMb ?? 5} onChange={(e) => edit(f.id, (g) => { g.config = { ...(g.config ?? {}), maxMb: Number(e.target.value) }; })}>{[...new Set([1, 2, 5, 10, 20, f.config?.maxMb ?? 5])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} MB</option>)}</select></label>
        <label>Number of files <select className="select" value={f.config?.maxFiles ?? 1} onChange={(e) => edit(f.id, (g) => { g.config = { ...(g.config ?? {}), maxFiles: Number(e.target.value) }; })}>{[...new Set([1, 2, 3, 5, 10, f.config?.maxFiles ?? 1])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}</select></label></div>
    </div>;
  }
  return null;
}
P['radio-off'] = <circle cx="12" cy="12" r="8.5" />;
P['box-off'] = <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" />;
