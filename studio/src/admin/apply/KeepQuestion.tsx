// Form builder: deleting a question that applications already answer. It can go: the answers stay saved with the
// version of the form they were given in (the application's page, Responses, where it is marked "removed", and exports).
// Before it goes, a dialog says how many applications answer it and which rules (conditions, "go to section") go with it,
// and offers the softer choice: hide it from new applicants with an "always" rule. Its ID stays reserved, so a new
// question never takes it. Its type and options stay locked while it is in the form.
import { Modal } from '../ui.tsx';
import type { FormDef, Lang, Rule } from '../../server/modules/apply/engine.ts';
import { rulesUsing, t } from '../../server/modules/apply/engine.ts';
import { findField, slugId } from './Inspector.tsx';

/** Questions applications already answer: how many, and their label in the last published version. */
export type Kept = Record<string, { n: number; label: Lang }>;

const always = (r: Rule) => 'all' in r.when && r.when.all.length === 0;
/** Is the question hidden by a rule that always applies? */
export const hiddenForGood = (d: FormDef, id: string) =>
  d.rules.some((r) => always(r) && r.then.some((a) => a.type === 'hide' && a.target.kind === 'field' && a.target.id === id));

const apps = (n: number) => `${n} application${n === 1 ? '' : 's'}`;
export const lockedWhy = (n: number) => `${apps(n)} answer${n === 1 ? 's' : ''} this question. You can delete it: their answers stay saved.`;

/** Adds the "always hide" rule (and brings back a cleared label). */
export function hideQuestion(x: FormDef, id: string, published?: Lang) {
  const f = findField(x, id); if (!f) return;
  if (published && !t(f.label).trim()) f.label = { ...published };
  if (hiddenForGood(x, id)) return;
  const rid = slugId(`hide_${id}`, new Set(x.rules.map((r) => r.id)), 'rule');
  x.rules.push({ id: rid, name: `Hidden: ${t(f.label).trim() || id}`.slice(0, 120), when: { all: [] }, then: [{ type: 'hide', target: { kind: 'field', id } }] });
}

/** Takes the question out of the form, with every rule that uses it. */
export function deleteQuestion(x: FormDef, id: string) {
  const ids = new Set(rulesUsing(x, id).map((r) => r.id));
  for (const p of x.pages) p.fields = p.fields.filter((f) => f.id !== id);
  x.rules = x.rules.filter((r) => !ids.has(r.id));
}

export function KeepDialog({ d, id, kept, onDelete, onHide, onClose }: { d: FormDef; id: string; kept?: Kept; onDelete: () => void; onHide: () => void; onClose: () => void }) {
  const f = findField(d, id); const k = kept?.[id]; const n = k?.n ?? 0;
  const name = t(f?.label ?? { en: '' }).trim() || t(k?.label ?? { en: '' }).trim() || id;
  const hidden = hiddenForGood(d, id);
  const rules = rulesUsing(d, id).filter((r) => !(always(r) && r.then.every((a) => a.type === 'hide' && a.target.kind === 'field' && a.target.id === id)));
  return <Modal size="sm" title="Delete this question?" onClose={onClose}
    footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button>
      {!hidden && <button type="button" className="btn" onClick={onHide}>Hide it instead</button>}
      <button type="button" className="btn btn-danger" onClick={onDelete}>Delete question{rules.length ? ` and ${rules.length === 1 ? 'rule' : `${rules.length} rules`}` : ''}</button></>}>
    <div className="modal-b stack">
      <p style={{ margin: 0 }}><b>{apps(n)}</b> answered “{name}”. Deleting it removes it from the form for new applicants; <b>the answers already given stay saved</b> in those applications, in Responses (as a removed question) and in exports.</p>
      {rules.length > 0 && <><p style={{ margin: 0 }}>{rules.length === 1 ? 'This rule uses' : 'These rules use'} the question and {rules.length === 1 ? 'goes' : 'go'} with it:</p>
        <ul style={{ margin: 0, paddingLeft: 18 }}>{rules.map((r) => <li key={r.id}>{r.name || r.id}</li>)}</ul></>}
      {!hidden && <p className="muted" style={{ margin: 0 }}>Or hide it: it stays in the form for your records but new applicants don’t see it.</p>}
      <p className="muted" style={{ margin: 0 }}>Takes effect when you publish. You can undo with ⌘Z before that.</p>
    </div>
  </Modal>;
}
