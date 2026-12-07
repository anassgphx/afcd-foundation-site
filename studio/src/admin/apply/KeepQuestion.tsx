// Form builder: a question that applications already answer cannot be deleted once the call is open (their answers are
// stored under its ID and would be lost). Instead of a silent greyed-out bin, this says why and offers to hide it: an
// "always" rule keeps it out of the form for new applicants, the answers already given stay in Responses. A label that
// was cleared comes back from the published version, so the form can be published again.
import { Modal } from '../ui.tsx';
import type { FormDef, Lang, Rule } from '../../server/modules/apply/engine.ts';
import { t } from '../../server/modules/apply/engine.ts';
import { findField, slugId } from './Inspector.tsx';

/** Questions applications already answer: how many, and their label in the last published version. */
export type Kept = Record<string, { n: number; label: Lang }>;

const always = (r: Rule) => 'all' in r.when && r.when.all.length === 0;
/** Is the question hidden by a rule that always applies? */
export const hiddenForGood = (d: FormDef, id: string) =>
  d.rules.some((r) => always(r) && r.then.some((a) => a.type === 'hide' && a.target.kind === 'field' && a.target.id === id));

export const lockedWhy = (n: number) => `${n} application${n === 1 ? '' : 's'} already answer${n === 1 ? 's' : ''} this question, so it cannot be deleted. Click to hide it instead.`;

/** Adds the "always hide" rule (and brings back a cleared label). */
export function hideQuestion(x: FormDef, id: string, published?: Lang) {
  const f = findField(x, id); if (!f) return;
  if (published && !t(f.label).trim()) f.label = { ...published };
  if (hiddenForGood(x, id)) return;
  const rid = slugId(`hide_${id}`, new Set(x.rules.map((r) => r.id)), 'rule');
  x.rules.push({ id: rid, name: `Hidden: ${t(f.label).trim() || id}`.slice(0, 120), when: { all: [] }, then: [{ type: 'hide', target: { kind: 'field', id } }] });
}

export function KeepDialog({ d, id, kept, onHide, onClose }: { d: FormDef; id: string; kept?: Kept; onHide: () => void; onClose: () => void }) {
  const f = findField(d, id); const k = kept?.[id]; const n = k?.n ?? 0;
  const name = t(f?.label ?? { en: '' }).trim() || t(k?.label ?? { en: '' }).trim() || id;
  const hidden = hiddenForGood(d, id);
  const cleared = !!f && !t(f.label).trim() && !!k && !!t(k.label).trim();
  return <Modal size="sm" title={hidden ? 'This question is already hidden' : 'This question can’t be deleted'} onClose={onClose}
    footer={hidden && !cleared ? <button type="button" className="btn btn-primary" onClick={onClose}>OK</button>
      : <><button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={onHide}>{hidden ? 'Bring back its label' : 'Hide from the form'}</button></>}>
    <div className="modal-b stack">
      <p style={{ margin: 0 }}>“{name}” is answered in <b>{n} application{n === 1 ? '' : 's'}</b>. Deleting it would lose those answers, so it stays in the form.</p>
      {hidden
        ? <p style={{ margin: 0 }}>A rule already hides it: new applicants don’t see it, and the answers already given stay in Responses.</p>
        : <p style={{ margin: 0 }}>You can <b>hide it</b> instead: new applicants won’t see it, and the answers already given stay in Responses. To show it again, delete the rule “Hidden: …” in Logic.</p>}
      {cleared && <p className="muted" style={{ margin: 0 }}>Its label was cleared; it comes back as “{t(k!.label)}” so the form can be published.</p>}
      <p className="muted" style={{ margin: 0 }}>Questions no one has answered yet can be deleted as usual.</p>
    </div>
  </Modal>;
}
