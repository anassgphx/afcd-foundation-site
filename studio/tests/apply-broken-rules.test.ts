// AFCD Apply form engine: which rules use a question, and which point to questions that were deleted (the builder offers
// to remove them in one click, and asks before deleting a question rules use).
import { describe, it, expect } from 'vitest';
import { analyze, brokenRuleIds, rulesUsing, type FormDef } from '../src/server/modules/apply/engine.ts';

const def = (): FormDef => ({ schema: 1, settings: { languages: ['en'], reviewStep: false, confirmation: { en: 'Thanks' } }, pages: [{ id: 'p1', title: { en: 'About you' }, fields: [
  { id: 'age', type: 'number', label: { en: 'Age' } }, { id: 'volunteered', type: 'yes_no', label: { en: 'Volunteered?' } }, { id: 'volunteer_details', type: 'long_text', label: { en: 'Tell us' } },
  { id: 'city', type: 'short_text', label: { en: 'City' } }] }],
  rules: [
    { id: 'age_rule', name: 'Age 18–30', when: { all: [{ field: 'age', op: 'lt', value: 18 }] }, then: [{ type: 'eligibility', result: 'ineligible', reason: { en: 'Too young' } }] },
    { id: 'vol_rule', name: 'Details when volunteered', when: { all: [{ field: 'volunteered', op: 'is_true' }] }, then: [{ type: 'show', target: { kind: 'field', id: 'volunteer_details' } }] },
  ] } as unknown as FormDef);

describe('apply engine: rules and deleted questions', () => {
  it('finds the rules that check or change a question', () => {
    expect(rulesUsing(def(), 'age').map((r) => r.id)).toEqual(['age_rule']);
    expect(rulesUsing(def(), 'volunteer_details').map((r) => r.id)).toEqual(['vol_rule']);
    expect(rulesUsing(def(), 'city')).toEqual([]);
  });
  it('lists each rule left pointing to a deleted question once', () => {
    const d = def();
    d.pages[0].fields = d.pages[0].fields.filter((f) => f.id === 'city');
    expect(brokenRuleIds(analyze(d)).sort()).toEqual(['age_rule', 'vol_rule']);
    expect(brokenRuleIds(analyze(def()))).toEqual([]);
  });
});
