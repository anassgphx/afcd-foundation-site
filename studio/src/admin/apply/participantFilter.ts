// AFCD Apply → Participants tab: the rules of its filter (no React here, so they can be tested alone). The list is already
// on the page, so everything is worked out in the browser. It filters people, not applications: a team member only has
// the answers that are theirs (name, email, phone, age); the lead's gender or town is never taken for the member's.
import { OTHER_PERSON, profileOf, type Profile } from '../../server/modules/apply/report-shared.ts';

export type FilterCol = { key: string; label: string; type?: string; kind?: string; options?: string[]; removed?: boolean };
export type FilterRow = { who: string; id: string; name: string; email: string; reference: string; role: string; status: string; lang: string; score: number | null;
  phones: string[]; age?: string; group: string | null; told: boolean; last?: string; values: Record<string, string>; lists?: Record<string, string[]> };
/** One condition: some choices (or none of them, with `not`), a range, or words in the answer. */
export type Cond = { in?: string[]; not?: boolean; min?: number; max?: number; text?: string };
/** `whole`: when one person matches, show their whole team. */
export type FilterState = { q: string; by: Record<string, Cond>; whole: boolean };
export type Choice = { value: string; label: string };
export type Facet = { key: string; label: string; type: 'choice' | 'range' | 'text'; pinned: boolean; choices: Choice[]; of: (r: FilterRow) => string[]; num?: (r: FilterRow) => number | null };

export const EMPTY: FilterState = { q: '', by: {}, whole: false };
export const NONE = '';   // the choice "No answer"
/** Capitals, accents and extra spaces do not count: "marrakech " and "Marrakéch" are one town. */
export const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const LANGS: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const PINNED: Profile[] = ['gender', 'age', 'region', 'town'];
const number = (s: string) => { const t = s.trim().replace(',', '.'); return t && Number.isFinite(Number(t)) ? Number(t) : null; };
const clean = (label: string) => label.replace(/\s+/g, ' ').trim();

/** What this list can be filtered by, the most useful first. A question nobody answered, or with one same answer for everyone, is left out. */
export function facetsOf(rows: FilterRow[], cols: FilterCol[], groups: { id: string; name: string }[], mail: boolean): Facet[] {
  const out: Facet[] = [];
  const add = (key: string, label: string, of: Facet['of'], pinned: boolean, order: Choice[] = [], none = 'No answer') => {
    const seen = new Map<string, Map<string, number>>(); let empty = 0;
    for (const r of rows) { const v = of(r); if (!v.length) empty++; for (const x of v) { const m = seen.get(norm(x)) ?? new Map(); seen.set(norm(x), m.set(clean(x), (m.get(clean(x)) ?? 0) + 1)); } }
    // each choice is written the way most people wrote it
    const found = [...seen].map(([value, m]) => ({ value, label: [...m].sort((a, b) => b[1] - a[1])[0][0] }));
    const known = order.filter((o) => seen.has(o.value));
    const choices = [...known, ...found.filter((f) => !known.some((k) => k.value === f.value)).sort((a, b) => a.label.localeCompare(b.label))];
    if (empty && choices.length) choices.push({ value: NONE, label: none });
    if (choices.length > 1) out.push({ key, label, type: 'choice', pinned, choices, of });
  };
  const fixed = (...l: string[]) => l.map((label) => ({ value: norm(label), label }));
  add('$role', 'Role', (r) => [r.role], true, fixed('Individual', 'Lead', 'Member'));
  if (rows.some((r) => r.score !== null)) out.push({ key: '$score', label: 'Score', type: 'range', pinned: true, choices: [], of: () => [], num: (r) => r.score });
  if (mail) add('$mail', 'Email', (r) => [...(r.email ? [r.last ? 'Emailed' : 'Never emailed'] : ['No email address']), ...(r.last === 'failed' ? ['Last email not delivered'] : []),
    ...(r.status === 'selected' && r.email ? [r.told ? 'Told they are selected' : 'Not told yet'] : [])], true, fixed('Not told yet', 'Told they are selected', 'Never emailed', 'Emailed', 'Last email not delivered', 'No email address'));
  if (groups.length) { const name = new Map(groups.map((g) => [g.id, g.name])); add('$group', 'Group', (r) => { const g = r.group && name.get(r.group); return g ? [g] : []; }, true, fixed(...groups.map((g) => g.name)), 'No group'); }
  add('$status', 'List', (r) => [r.status === 'selected' ? 'Selected' : 'Waiting list'], true, fixed('Selected', 'Waiting list'));
  const seen = new Set<Profile>();
  for (const c of cols) {
    if (c.type === 'phone' || c.type === 'email' || rows.every((r) => !r.values[c.key])) continue;
    const p = OTHER_PERSON.test(c.label) ? null : profileOf(c.label, c.key), first = !!p && !seen.has(p); if (p) seen.add(p);
    const pinned = first && PINNED.includes(p!), own = first && p === 'age';
    const label = clean(c.label), text = (r: FilterRow) => (own && r.role === 'Member' ? r.age ?? '' : r.values[c.key] ?? '');
    if (c.kind === 'number') { out.push({ key: c.key, label, type: 'range', pinned, choices: [], of: () => [], num: (r) => number(text(r)) }); continue; }
    const asked = own ? rows : rows.filter((r) => r.role !== 'Member');   // the people this question was put to
    if (new Set(asked.map((r) => norm(text(r)))).size < 2) continue;   // everyone gave the same answer (a consent, say): nothing to filter
    if (rows.every((r) => norm(r.role === 'Member' ? r.name : r.values[c.key] ?? '') === norm(r.name))) continue;   // the "Full name" question: the search box finds names
    const answers = new Set(rows.map((r) => norm(text(r))).filter(Boolean)), given = rows.filter((r) => text(r)).length;
    // written answers become a list when people gave the same ones (towns), else they are searched by words
    if (c.type === 'long_text' || (c.kind === 'text' && !pinned && answers.size > Math.max(12, given * 0.6))) out.push({ key: c.key, label, type: 'text', pinned, choices: [], of: (r) => (text(r) ? [text(r)] : []) });
    else add(c.key, label, (r) => (r.role !== 'Member' && r.lists?.[c.key]) || (text(r) ? [text(r)] : []), pinned, (c.options ?? []).map((o) => ({ value: norm(o), label: clean(o) })));
  }
  add('$lang', 'Language of the form', (r) => [LANGS[r.lang] ?? r.lang], false, fixed('English', 'French', 'Arabic'));
  return out;
}

export const active = (c: Cond | undefined) => !!c && (!!c.in?.length || c.min !== undefined || c.max !== undefined || !!c.text?.trim());
export const isOn = (s: FilterState) => !!s.q.trim() || Object.values(s.by).some(active);

function meets(r: FilterRow, f: Facet, c: Cond) {
  if (f.type === 'range') { const n = f.num!(r); return n !== null && (c.min === undefined || n >= c.min) && (c.max === undefined || n <= c.max); }
  const v = f.of(r).map(norm);
  if (f.type === 'text') { const has = norm(c.text ?? '').split(' ').every((w) => v.some((x) => x.includes(w))); return c.not ? !has : has; }
  const has = v.length ? v.some((x) => c.in!.includes(x)) : c.in!.includes(NONE);
  return c.not ? !has : has;
}
const digits = (s: string) => s.replace(/\D/g, '');
/** Every word must be found in the name, email, reference or a short answer; a phone number is found with or without spaces or its 0 / +212. */
function found(r: FilterRow, q: string, short: string[]) {
  const text = norm([r.name, r.email, r.reference, ...short.map((k) => r.values[k] ?? '')].join(' '));
  if (norm(q).split(' ').every((w) => text.includes(w))) return true;
  const d = /^[\d\s+().-]+$/.test(q.trim()) ? digits(q).replace(/^(00)?212|^0/, '') : '';
  return d.length >= 3 && r.phones.some((p) => digits(p).includes(d));
}
const shortKeys = (cols: FilterCol[]) => cols.filter((c) => c.type !== 'long_text' && c.type !== 'consent').map((c) => c.key);

/** The people who meet every condition, in the list's order. `skip` leaves one condition out, to count its choices. */
export function filterRows(rows: FilterRow[], facets: Facet[], cols: FilterCol[], s: FilterState, skip?: string): FilterRow[] {
  const conds = facets.filter((f) => f.key !== skip && active(s.by[f.key])), q = s.q.trim(), short = q ? shortKeys(cols) : [];
  const hit = rows.filter((r) => (!q || found(r, q, short)) && conds.every((f) => meets(r, f, s.by[f.key])));
  if (!s.whole || skip) return hit;
  const teams = new Set(hit.map((r) => r.id)); return rows.filter((r) => teams.has(r.id));
}
/** How many people each choice would give, with the other conditions kept. */
export function countsOf(rows: FilterRow[], facet: Facet, facets: Facet[], cols: FilterCol[], s: FilterState): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of filterRows(rows, facets, cols, s, facet.key)) { const v = new Set(facet.of(r).map(norm)); for (const x of v.size ? v : [NONE]) m.set(x, (m.get(x) ?? 0) + 1); }
  return m;
}
/** A condition in words: "Marrakech or Safi", "not Female", "70 or more". */
export function sayCond(f: Facet, c: Cond): string {
  if (f.type === 'range') return c.min !== undefined && c.max !== undefined ? `${c.min} to ${c.max}` : c.min !== undefined ? `${c.min} or more` : `${c.max} or less`;
  if (f.type === 'text') return `${c.not ? 'without' : 'with'} “${c.text!.trim()}”`;
  return `${c.not ? 'not ' : ''}${c.in!.map((v) => f.choices.find((x) => x.value === v)?.label ?? v).join(' or ')}`;
}
/** The whole filter in words, for the printed sheet. */
export const sayFilter = (facets: Facet[], s: FilterState) => [...(s.q.trim() ? [`Search “${s.q.trim()}”`] : []), ...facets.filter((f) => active(s.by[f.key])).map((f) => `${f.label}: ${sayCond(f, s.by[f.key])}`)].join('; ');
