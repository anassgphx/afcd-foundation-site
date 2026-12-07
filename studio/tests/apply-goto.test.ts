// AFCD Apply → "Go to section based on answer": each answer of a one-choice question can send the applicant to a later
// section. Jumps are plain skip rules, so the engine (and the server) run them; they follow edits to the form.
import { describe, it, expect } from 'vitest';
import { analyze, evaluate, type FormDef } from '../src/server/modules/apply/engine.ts';
import { clearJumps, jumpsFor, setJump, syncJumps, targetsFor } from '../src/admin/apply/goto.ts';

const form = (): FormDef => ({
  schema: 1,
  pages: [
    { id: 'about', title: { en: 'About you' }, fields: [
      { id: 'how', type: 'single_choice', label: { en: 'How are you applying?' }, required: true, config: { options: [{ value: 'solo', label: { en: 'Individually' } }, { value: 'team', label: { en: 'As part of a team' } }] } },
    ] },
    { id: 'team_application', title: { en: 'Team Application' }, fields: [{ id: 'team_name', type: 'short_text', label: { en: 'Team name' }, required: true }] },
    { id: 'consent', title: { en: 'Consent' }, fields: [{ id: 'ok', type: 'consent', label: { en: 'I agree' }, required: true, config: { text: { en: 'I agree.' } } }] },
  ],
  rules: [],
  settings: { languages: ['en'], reviewStep: true, confirmation: { en: 'Thanks' } },
});

describe('apply: go to section based on answer', () => {
  it('Individually → Consent, As part of a team → Team Application', () => {
    const d = form();
    expect(targetsFor(d, 'how').map((s) => [s.id, s.n])).toEqual([['team_application', 2], ['consent', 3]]);
    setJump(d, 'how', 'solo', 'consent');
    setJump(d, 'how', 'team', 'team_application');
    expect(analyze(d).filter((i) => i.level === 'error')).toEqual([]);
    expect(evaluate(d, { how: 'solo' }).path).toEqual(['about', 'consent']);
    expect(evaluate(d, { how: 'team' }).path).toEqual(['about', 'team_application', 'consent']);
    // answers of a section the applicant skipped are not kept
    expect(evaluate(d, { how: 'solo', team_name: 'Lions' }).values.team_name).toBeUndefined();
    expect([...jumpsFor(d, 'how')]).toEqual([['solo', 'consent'], ['team', 'team_application']]);
  });
  it('changing or resetting an answer replaces its jump; switching off removes them all', () => {
    const d = form();
    setJump(d, 'how', 'solo', 'consent'); setJump(d, 'how', 'solo', 'team_application');
    expect(d.rules.length).toBe(1); expect(jumpsFor(d, 'how').get('solo')).toBe('team_application');
    setJump(d, 'how', 'solo', null); expect(d.rules).toEqual([]);
    setJump(d, 'how', 'solo', 'consent'); setJump(d, 'how', 'team', 'team_application');
    clearJumps(d, 'how'); expect(d.rules).toEqual([]);
  });
  it('follows edits: a removed answer drops its jump, a moved question jumps from its new section, hand-made rules stay', () => {
    const d = form();
    setJump(d, 'how', 'solo', 'consent'); setJump(d, 'how', 'team', 'consent');
    d.rules.push({ id: 'rule_1', when: { field: 'how', op: 'equals', value: 'team' }, then: [{ type: 'skip_to', from: 'team_application', to: 'consent' }] });
    d.pages[0].fields[0].config!.options = d.pages[0].fields[0].config!.options!.filter((o) => o.value !== 'team');
    syncJumps(d);
    expect(d.rules.map((r) => r.id)).toEqual(['goto_1', 'rule_1']);
    const q = d.pages[0].fields.pop()!; d.pages[1].fields.unshift(q); syncJumps(d);
    expect((d.rules[0].then[0] as { from: string }).from).toBe('team_application');
    expect((d.rules[1].then[0] as { from: string }).from).toBe('team_application');
  });
});
