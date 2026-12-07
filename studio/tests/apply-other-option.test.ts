// AFCD Apply → "Other, please specify" on choice questions: with allowOther, the applicant's own words are the answer
// (one line, 200 characters at most); without it, only the listed options are accepted.
import { describe, it, expect } from 'vitest';
import { breakingChanges, checkAnswer, isOtherLabel, optionLabel, OTHER_MAX, otherOptionOf, typeKeepsAnswers, type Field } from '../src/server/modules/apply/engine.ts';

const opts = [{ value: 'ba', label: { en: 'Bachelor' } }, { value: 'ma', label: { en: 'Master' } }];
const one = (allowOther: boolean): Field => ({ id: 'edu', type: 'single_choice', label: { en: 'Education' }, config: { options: opts, ...(allowOther ? { allowOther } : {}) } } as Field);
const many = (allowOther: boolean): Field => ({ id: 'langs', type: 'multi_choice', label: { en: 'Languages' }, config: { options: opts, ...(allowOther ? { allowOther } : {}) } } as Field);

describe('apply engine: Other, please specify', () => {
  it('one choice: an option, or the applicant’s own words when Other is on', () => {
    expect(checkAnswer(one(false), 'ba', true)).toBeNull();
    expect(checkAnswer(one(false), 'Medical student', true)?.en).toBe('Choose one of the options.');
    expect(checkAnswer(one(true), 'Medical student', true)).toBeNull();
    expect(checkAnswer(one(true), '   ', true)?.en).toContain('Other');
    expect(checkAnswer(one(true), 'x'.repeat(OTHER_MAX + 1), true)?.en).toContain('200');
    expect(checkAnswer(one(true), 'two\nlines', true)?.en).toContain('Other');
  });
  it('several choices: options plus at most one written answer', () => {
    expect(checkAnswer(many(true), ['ba', 'Tamazight'], true)).toBeNull();
    expect(checkAnswer(many(false), ['ba', 'Tamazight'], true)?.en).toBe('Choose from the options.');
    expect(checkAnswer(many(true), ['Tamazight', 'Spanish'], true)?.en).toBe('Choose from the options.');
    expect(checkAnswer(many(true), ['ba', ' '], true)?.en).toContain('Other');
  });
});

describe('apply engine: changing a question’s type', () => {
  const form = (type: Field['type'], extra: Partial<Field> = {}) => ({ schema: 1 as const, pages: [{ id: 'p', title: { en: 'P' }, fields: [{ id: 'q', type, label: { en: 'Question' }, ...extra } as Field] }], rules: [], settings: { languages: ['en' as const], reviewStep: true, confirmation: { en: 'Thanks' } } });
  it('keeps answers for the same type and for text read as short answer or paragraph', () => {
    expect(typeKeepsAnswers('single_choice', 'single_choice')).toBe(true);
    expect(typeKeepsAnswers('short_text', 'long_text')).toBe(true);
    expect(typeKeepsAnswers('email', 'short_text')).toBe(true);
    expect(typeKeepsAnswers('short_text', 'email')).toBe(false);
    expect(typeKeepsAnswers('single_choice', 'multi_choice')).toBe(true);    // one answer reads as one ticked box
    expect(typeKeepsAnswers('multi_choice', 'single_choice')).toBe(false);
    expect(typeKeepsAnswers('single_choice', 'short_text')).toBe(false);
  });
  it('only a change answers no longer fit blocks publishing once the call is open', () => {
    expect(breakingChanges(form('short_text'), form('long_text'))).toEqual([]);
    expect(breakingChanges(form('single_choice', { config: { options: opts } }), form('single_choice', { config: { options: opts }, appearance: { display: 'dropdown' } }))).toEqual([]);
    expect(breakingChanges(form('single_choice', { config: { options: opts } }), form('multi_choice', { config: { options: opts } }))).toEqual([]);
    expect(breakingChanges(form('multi_choice', { config: { options: opts } }), form('single_choice', { config: { options: opts } }))[0]).toMatch(/changed from/);
  });
});

describe('apply engine: an option labelled “Other” works like the built-in Other', () => {
  const edu: Field = { id: 'edu', type: 'single_choice', label: { en: 'Education level' }, required: true,
    config: { options: [{ value: 'master', label: { en: 'Master’s Degree' } }, { value: 'phd', label: { en: 'PhD' } }, { value: 'option_7', label: { en: 'Other' } }] } } as Field;
  const sit: Field = { id: 'sit', type: 'multi_choice', label: { en: 'Situation' },
    config: { options: [{ value: 'student', label: { en: 'University student' } }, { value: 'other', label: { en: 'Other (please specify)' } }] } } as Field;
  it('recognises Other, Autre and أخرى labels, alone or side by side, and nothing else', () => {
    for (const en of ['Other', 'other:', 'Other (please specify)', 'Others', 'Autre', 'Other / أخرى', 'أخرى', 'Other…']) expect(isOtherLabel({ en })).toBe(true);
    for (const en of ['Other studies', 'Brother', 'Another option', 'Other countries in Africa', '']) expect(isOtherLabel({ en })).toBe(false);
    expect(otherOptionOf(edu)).toBe('option_7');
    expect(otherOptionOf({ ...edu, type: 'short_text' } as Field)).toBeNull();
  });
  it('accepts the applicant’s own words, keeps old answers that are just the option, and asks for words when blank', () => {
    expect(checkAnswer(edu, 'Bachelor in law', true)).toBeNull();
    expect(checkAnswer(edu, 'option_7', true)).toBeNull();
    expect(checkAnswer(edu, '   ', true)?.en).toContain('Other');
    expect(checkAnswer(sit, ['student', 'Freelance designer'], false)).toBeNull();
    expect(checkAnswer(sit, ['student', 'a', 'b'], false)?.en).toBe('Choose from the options.');
  });
  it('shows an own answer as “Other: …” in the applicant’s language, options by their label', () => {
    expect(optionLabel(edu, 'Bachelor in law')).toBe('Other: Bachelor in law');
    expect(optionLabel(edu, 'Bachelor in law', 'fr')).toBe('Autre: Bachelor in law');
    expect(optionLabel(edu, 'phd')).toBe('PhD');
    expect(optionLabel({ ...edu, config: { options: [{ value: 'a', label: { en: 'A' } }] } } as Field, 'zzz')).toBe('zzz');
  });
});
