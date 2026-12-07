// AFCD Apply → "Go to section based on answer" in the form builder. Each jump is an ordinary rule the engine already runs:
// when <question> is <answer>, skip from the question's section to <section>. A rule of exactly that shape is a jump.
import type { Action, FormDef, Rule } from '../../server/modules/apply/engine.ts';

type Jump = { rule: Rule; field: string; value: string; from: string; to: string };

/** The rule is "when one question equals one answer, skip to one section", and nothing else. Jumps made here have IDs goto_N;
 *  a rule written by hand in the detailed view counts too when it skips from the question's own section. */
export function asJump(r: Rule): Jump | null {
  const w = r.when as { field?: string; op?: string; value?: unknown };
  if (r.then.length !== 1 || r.then[0].type !== 'skip_to' || typeof w.field !== 'string' || w.op !== 'equals' || typeof w.value !== 'string') return null;
  const a = r.then[0] as Extract<Action, { type: 'skip_to' }>;
  return { rule: r, field: w.field, value: w.value, from: a.from, to: a.to };
}

export const pageOfField = (d: FormDef, id: string) => d.pages.find((p) => p.fields.some((f) => f.id === id))?.id ?? null;

/** answer value → section it jumps to, for one question. */
export function jumpsFor(d: FormDef, field: string): Map<string, string> {
  const m = new Map<string, string>();
  const from = pageOfField(d, field);
  for (const r of d.rules) { const j = asJump(r); if (j && j.field === field && j.from === from && !m.has(j.value)) m.set(j.value, j.to); }
  return m;
}

/** The sections an answer can jump to: those after the question's own section (the engine only skips forward). `n` is 1-based. */
export const targetsFor = (d: FormDef, field: string) => { const i = d.pages.findIndex((p) => p.id === pageOfField(d, field)); return i < 0 ? [] : d.pages.slice(i + 1).map((p, k) => ({ id: p.id, n: i + 2 + k, p })); };

/** Send one answer to a section, or (to = null) back to "continue to the next section". */
export function setJump(d: FormDef, field: string, value: string, to: string | null): void {
  const from = pageOfField(d, field);
  d.rules = d.rules.filter((r) => { const j = asJump(r); return !(j && j.field === field && j.value === value && j.from === from); });
  if (!to || !from) return;
  const ids = new Set(d.rules.map((r) => r.id)); let n = 1; while (ids.has(`goto_${n}`)) n++;
  const f = d.pages.flatMap((p) => p.fields).find((x) => x.id === field);
  const opt = f?.config?.options?.find((o) => o.value === value), page = d.pages.find((p) => p.id === to);
  const name = `“${opt?.label.en ?? value}” → ${page?.title.en || to}`.slice(0, 120);
  d.rules.push({ id: `goto_${n}`, name, when: { field, op: 'equals', value }, then: [{ type: 'skip_to', from, to }] });
}

/** Remove every jump of one question (switching "Go to section based on answer" off). */
export function clearJumps(d: FormDef, field: string): void {
  const from = pageOfField(d, field);
  d.rules = d.rules.filter((r) => { const j = asJump(r); return !(j && j.field === field && j.from === from); });
}

/** After any edit: a jump whose question or answer is gone, or whose question no longer takes one choice (changed to
 *  checkboxes or another type), is removed, and a question moved to another section jumps from there. Rules written by
 *  hand in the detailed view are left to the form check. */
export function syncJumps(d: FormDef): void {
  d.rules = d.rules.filter((r) => {
    const j = asJump(r); if (!j || !/^goto_\d+$/.test(r.id)) return true;   // only the jumps made here
    const f = d.pages.flatMap((p) => p.fields).find((x) => x.id === j.field);
    if (!f) return false;
    if (f.type !== 'single_choice') return false;                              // checkboxes or another type: no jumps (several answers, or none to pick)
    if (!f.config?.options?.some((o) => o.value === j.value)) return false;
    const from = pageOfField(d, j.field)!;
    if (from !== j.from) (r.then[0] as Extract<Action, { type: 'skip_to' }>).from = from;
    return true;
  });
}
