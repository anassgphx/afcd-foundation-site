// AFCD Apply form builder (P1): linear scale, rating and time questions, checked the same way in the browser and on the
// server; and "Compare versions", which says in words what changed between two forms, matching questions by ID.
import { describe, it, expect } from 'vitest';
import { analyze, checkAnswer, type Field, type FormDef } from '../src/server/modules/apply/engine.ts';
import { parseForm } from '../src/server/modules/apply/definition.ts';
import { sanitizeAnswers } from '../src/server/modules/apply/applicant.ts';
import { compareForms } from '../src/server/modules/apply/compare.ts';

const scale: Field = { id: 'agree', type: 'linear_scale', label: { en: 'How much do you agree?' }, required: true, config: { min: 0, max: 10, minLabel: { en: 'Not at all' }, maxLabel: { en: 'Fully' } } };
const rating: Field = { id: 'stars', type: 'rating', label: { en: 'Rate it' }, required: true, config: { max: 5 } };
const time: Field = { id: 'at', type: 'time', label: { en: 'Preferred time' } };
const form = (fields: Field[], extra: Partial<FormDef> = {}): FormDef => ({ schema: 1, settings: { languages: ['en'], reviewStep: true, confirmation: { en: 'Thanks' } }, rules: [],
  pages: [{ id: 'p1', title: { en: 'About you' }, fields }], ...extra });

describe('new question types', () => {
  it('accepts only whole numbers in range for scales and ratings, and HH:MM times', () => {
    expect(checkAnswer(scale, 0, true)).toBeNull(); expect(checkAnswer(scale, 10, true)).toBeNull();
    expect(checkAnswer(scale, 11, true)?.en).toBe('Choose a value from 0 to 10.');
    expect(checkAnswer(scale, 2.5, true)?.fr).toBe('Choisissez une valeur de 0 à 10.');
    expect(checkAnswer(rating, 0, true)?.en).toBe('Choose a value from 1 to 5.'); expect(checkAnswer(rating, 5, true)).toBeNull();
    expect(checkAnswer(time, '09:30', false)).toBeNull(); expect(checkAnswer(time, '24:00', false)?.en).toBe('Enter a time like 14:30.'); expect(checkAnswer(time, '', false)).toBeNull();
  });
  it('stores them in a form definition, and the form check catches impossible ranges', () => {
    expect(parseForm(form([scale, rating, time])).ok).toBe(true);
    const bad = analyze(form([{ ...scale, config: { min: 3, max: 12 } }, { ...rating, config: { max: 2 } }]));
    expect(bad.filter((i) => i.level === 'error').map((i) => i.message)).toEqual(expect.arrayContaining([expect.stringContaining('a scale starts at 0 or 1'), expect.stringContaining('a rating has 3 to 10 stars')]));
  });
  it('keeps only well-formed answers on the server', () => {
    expect(sanitizeAnswers(form([scale, rating, time]), { agree: '7', stars: 4, at: '14:05', extra: 'x' }, new Map())).toEqual({ agree: 7, stars: 4, at: '14:05' });
    expect(sanitizeAnswers(form([scale, rating, time]), { agree: 'lots', stars: 4.5, at: '2pm' }, new Map())).toEqual({});
  });
});

describe('compare versions', () => {
  it('describes renamed, retyped, added and removed questions, options, rules and settings', () => {
    const city: Field = { id: 'city', type: 'single_choice', label: { en: 'City' }, required: true, config: { options: [{ value: 'rak', label: { en: 'Marrakech' } }, { value: 'aga', label: { en: 'Agadir' } }] } };
    const a = form([city, { id: 'age', type: 'number', label: { en: 'Age' } }, { id: 'old', type: 'short_text', label: { en: 'Old question' } }]);
    const b = form([{ ...city, label: { en: 'Town or city' }, required: false, config: { options: [{ value: 'rak', label: { en: 'Marrakesh' } }, { value: 'fes', label: { en: 'Fes' } }] } },
      { id: 'age', type: 'linear_scale', label: { en: 'Age' }, config: { min: 1, max: 5 } }, rating],
      { rules: [{ id: 'r1', name: 'Show rating', when: { all: [] }, then: [] }], settings: { languages: ['en', 'fr'], reviewStep: false, confirmation: { en: 'Thanks' } } });
    const c = compareForms(a, b);
    const of = (id: string) => c.find((x) => x.id === id)!;
    expect(of('city')).toMatchObject({ kind: 'changed', label: 'Town or city' });
    expect(of('city').details).toEqual(expect.arrayContaining(['Question: “City” → “Town or city”', 'Now optional', 'Option added: “Fes”', 'Option renamed: “Marrakech” → “Marrakesh”', 'Option removed: “Agadir”']));
    expect(of('age').details[0]).toBe('Type: Number → Linear scale');
    expect(of('stars')).toMatchObject({ kind: 'added', details: ['Rating on page “About you”'] });
    expect(of('old')).toMatchObject({ kind: 'removed' });
    expect(of('r1')).toMatchObject({ what: 'rule', kind: 'added' });
    expect(c.find((x) => x.what === 'settings')!.details).toEqual(['Languages: en → en, fr', 'Review step removed']);
    expect(compareForms(a, a)).toEqual([]);
  });
});

describe('time to complete', () => {
  it('estimates from the questions, rounds up, and lets the team set its own figure', async () => {
    const { estimateMinutes, formMinutes } = await import('../src/server/modules/apply/engine.ts');
    const short = form([{ id: 'name', type: 'short_text', label: { en: 'Name' } }, { id: 'mail', type: 'email', label: { en: 'Email' } }]);
    expect(estimateMinutes(short)).toBe(2);                     // 20 + 12 s + review step 30 s → 62 s → 2 min
    const essay = form([{ id: 'why', type: 'long_text', label: { en: 'Why?' }, config: { minWords: 150, maxWords: 200 } }, { id: 'cv', type: 'file', label: { en: 'CV' } }]);
    expect(estimateMinutes(essay)).toBe(8);                     // 150 words × 2.4 s + an upload + the review step = 450 s
    const big = form(Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, type: 'long_text' as const, label: { en: `Q${i}` }, config: { minWords: 100 } })));
    expect(estimateMinutes(big) % 5).toBe(0);                   // above 10 minutes, rounded to 5
    expect(formMinutes({ ...short, settings: { ...short.settings, minutes: 15 } })).toBe(15);
    expect(parseForm({ ...short, settings: { ...short.settings, minutes: 15 } }).ok).toBe(true);
    expect(parseForm({ ...short, settings: { ...short.settings, minutes: 0 } }).ok).toBe(false);
  });
});
