// AFCD Apply → what changed between two versions of a form, in words, for the builder's "Compare versions" view.
// Questions are matched by their stable ID (answers are stored under it), so a renamed question shows as renamed, not
// as one removed and one added. Pure: used by Studio in the browser and by tests.
import { FIELD_TYPES, allFields, t, type Field, type FormDef, type Lang } from './engine.ts';

export type Change = { what: 'page' | 'question' | 'rule' | 'settings'; kind: 'added' | 'removed' | 'changed'; id: string; label: string; details: string[] };

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const q = (s: string) => `“${s}”`;
const langs = (a: Lang | undefined, b: Lang | undefined, name: string) => {
  const out: string[] = [];
  for (const l of ['en', 'fr', 'ar'] as const) if ((a?.[l] ?? '') !== (b?.[l] ?? '')) out.push(l === 'en' ? `${name}: ${q(a?.en ?? '')} → ${q(b?.en ?? '')}` : `${name} in ${l === 'fr' ? 'French' : 'Arabic'} changed`);
  return out;
};

function fieldDetails(a: Field, b: Field, pageA: string, pageB: string): string[] {
  const d: string[] = [];
  if (a.type !== b.type) d.push(`Type: ${FIELD_TYPES[a.type]?.label ?? a.type} → ${FIELD_TYPES[b.type]?.label ?? b.type}`);
  d.push(...langs(a.label, b.label, 'Question'));
  if (!same(a.help, b.help)) d.push('Help text changed');
  if (!!a.required !== !!b.required) d.push(b.required ? 'Now required' : 'Now optional');
  if (!!a.private !== !!b.private) d.push(b.private ? 'Now marked sensitive' : 'No longer sensitive');
  if (pageA !== pageB) d.push(`Moved to page ${q(pageB)}`);
  const oa = a.config?.options ?? [], ob = b.config?.options ?? [];
  for (const o of ob) { const was = oa.find((x) => x.value === o.value); if (!was) d.push(`Option added: ${q(t(o.label))}`); else if (!same(was.label, o.label)) d.push(`Option renamed: ${q(t(was.label))} → ${q(t(o.label))}`); }
  for (const o of oa) if (!ob.some((x) => x.value === o.value)) d.push(`Option removed: ${q(t(o.label))}`);
  const ra = a.config?.rows ?? [], rb = b.config?.rows ?? [];
  for (const o of rb) { const was = ra.find((x) => x.value === o.value); if (!was) d.push(`Row added: ${q(t(o.label))}`); else if (!same(was.label, o.label)) d.push(`Row renamed: ${q(t(was.label))} → ${q(t(o.label))}`); }
  for (const o of ra) if (!rb.some((x) => x.value === o.value)) d.push(`Row removed: ${q(t(o.label))}`);
  if (oa.length && ob.length && oa.every((o) => ob.some((x) => x.value === o.value)) && !same(oa.map((o) => o.value).filter((v) => ob.some((x) => x.value === v)), ob.map((o) => o.value).filter((v) => oa.some((x) => x.value === v)))) d.push('Options reordered');
  const { options: _a, rows: _ra, ...ca } = a.config ?? {}, { options: _b, rows: _rb, ...cb } = b.config ?? {};
  const keys = new Set([...Object.keys(ca), ...Object.keys(cb)]);
  const NAMES: Record<string, string> = { minLength: 'Min. characters', maxLength: 'Max. characters', minWords: 'Min. words', maxWords: 'Max. words', min: 'Minimum', max: 'Maximum', step: 'Step',
    minDate: 'Earliest date', maxDate: 'Latest date', minSelected: 'Choose at least', maxSelected: 'Choose at most', allowOther: '“Other” option', accept: 'Accepted files', maxMb: 'Max. size (MB)',
    maxFiles: 'Max. files', expr: 'Calculation', decimals: 'Decimals', unit: 'Unit', text: 'Text', minLabel: 'Start label', maxLabel: 'End label' };
  for (const k of keys) {
    const x = (ca as Record<string, unknown>)[k], y = (cb as Record<string, unknown>)[k];
    if (same(x, y)) continue;
    const show = (v: unknown) => (v === undefined ? 'none' : typeof v === 'object' ? (Array.isArray(v) ? v.join(', ') : 'set') : String(v));
    d.push(['expr', 'text', 'minLabel', 'maxLabel'].includes(k) ? `${NAMES[k] ?? k} changed` : `${NAMES[k] ?? k}: ${show(x)} → ${show(y)}`);
  }
  if (!same(a.appearance, b.appearance)) d.push('Appearance changed');
  return d;
}

/** The changes that turn `a` into `b`, pages first, then questions in `b`'s order, then removed ones, rules and settings. */
export function compareForms(a: FormDef, b: FormDef): Change[] {
  const out: Change[] = [];
  const pa = new Map(a.pages.map((p) => [p.id, p])), pb = new Map(b.pages.map((p) => [p.id, p]));
  for (const p of b.pages) {
    const was = pa.get(p.id);
    if (!was) out.push({ what: 'page', kind: 'added', id: p.id, label: t(p.title) || p.id, details: [] });
    else { const d = [...langs(was.title, p.title, 'Title'), ...(same(was.description, p.description) ? [] : ['Description changed'])]; if (d.length) out.push({ what: 'page', kind: 'changed', id: p.id, label: t(p.title) || p.id, details: d }); }
  }
  for (const p of a.pages) if (!pb.has(p.id)) out.push({ what: 'page', kind: 'removed', id: p.id, label: t(p.title) || p.id, details: [] });
  if (!same(a.pages.map((p) => p.id).filter((x) => pb.has(x)), b.pages.map((p) => p.id).filter((x) => pa.has(x)))) out.push({ what: 'page', kind: 'changed', id: '', label: 'Page order', details: ['Pages reordered'] });

  const pageOf = (d: FormDef) => new Map(d.pages.flatMap((p) => p.fields.map((f) => [f.id, t(p.title) || p.id] as const)));
  const fa = new Map(allFields(a).map((f) => [f.id, f])), pgA = pageOf(a), pgB = pageOf(b);
  for (const f of allFields(b)) {
    const was = fa.get(f.id);
    const label = t(f.label) || (f.type === 'statement' ? 'Text block' : f.id);
    if (!was) out.push({ what: 'question', kind: 'added', id: f.id, label, details: [`${FIELD_TYPES[f.type]?.label ?? f.type} on page ${q(pgB.get(f.id)!)}`] });
    else { const d = fieldDetails(was, f, pgA.get(f.id)!, pgB.get(f.id)!); if (d.length) out.push({ what: 'question', kind: 'changed', id: f.id, label, details: d }); }
  }
  const fb = new Set(allFields(b).map((f) => f.id));
  for (const f of allFields(a)) if (!fb.has(f.id)) out.push({ what: 'question', kind: 'removed', id: f.id, label: t(f.label) || f.id, details: [] });

  const ra = new Map(a.rules.map((r) => [r.id, r])), rb = new Map(b.rules.map((r) => [r.id, r]));
  for (const r of b.rules) { const was = ra.get(r.id); if (!was) out.push({ what: 'rule', kind: 'added', id: r.id, label: r.name || r.id, details: [] }); else if (!same(was, r)) out.push({ what: 'rule', kind: 'changed', id: r.id, label: r.name || r.id, details: [...(same(was.when, r.when) ? [] : ['Condition changed']), ...(same(was.then, r.then) ? [] : ['Actions changed']), ...(was.name !== r.name ? ['Renamed'] : [])] }); }
  for (const r of a.rules) if (!rb.has(r.id)) out.push({ what: 'rule', kind: 'removed', id: r.id, label: r.name || r.id, details: [] });

  const s: string[] = [];
  if (!same(a.settings.languages, b.settings.languages)) s.push(`Languages: ${a.settings.languages.join(', ')} → ${b.settings.languages.join(', ')}`);
  if (a.settings.reviewStep !== b.settings.reviewStep) s.push(b.settings.reviewStep ? 'Review step added' : 'Review step removed');
  if (!same(a.settings.confirmation, b.settings.confirmation)) s.push('Confirmation message changed');
  if (!same(a.settings.submitLabel, b.settings.submitLabel)) s.push('Submit button text changed');
  if (a.settings.minutes !== b.settings.minutes) s.push(`Time to complete: ${a.settings.minutes ?? 'estimated'} → ${b.settings.minutes ?? 'estimated'}`);
  if (s.length) out.push({ what: 'settings', kind: 'changed', id: '', label: 'Form settings', details: s });
  return out;
}
