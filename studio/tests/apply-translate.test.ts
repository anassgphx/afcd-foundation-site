// AFCD Apply → Translate view helpers: every applicant-facing text is listed, translations touch text only, and
// "English / Arabic" labels split into their two language fields without changing IDs, option values or answers.
import { describe, it, expect } from 'vitest';
import type { FormDef } from '../src/server/modules/apply/engine.ts';
import { entries, getLang, missing, setText, splitAll, splitBilingual, splittable } from '../src/admin/apply/translate.ts';

const form = (): FormDef => ({
  schema: 1,
  pages: [{ id: 'p1', title: { en: 'About you' }, description: { en: 'Tell us who you are.' }, fields: [
    { id: 'name', type: 'short_text', label: { en: 'Full name / الاسم الكامل' }, appearance: { placeholder: { en: 'First and last name' } } },
    { id: 'edu', type: 'single_choice', label: { en: 'Education', fr: 'Formation' }, help: { en: 'Highest level' }, config: { allowOther: true, options: [{ value: 'ba', label: { en: 'Bachelor - الإجازة' } }, { value: 'ma', label: { en: 'Master' } }] } },
    { id: 'ok', type: 'consent', label: { en: 'Consent' }, config: { text: { en: 'I agree.' } } },
    { id: 'sc', type: 'linear_scale', label: { en: 'Motivation' }, config: { min: 1, max: 5, minLabel: { en: 'Low' }, maxLabel: { en: 'High' } } },
  ] }],
  rules: [{ id: 'r1', when: { all: [] }, then: [{ type: 'message', message: { en: 'Note this.' } }, { type: 'eligibility', result: 'ineligible', reason: { en: 'Too young' } }] }],
  settings: { languages: ['en'], reviewStep: true, confirmation: { en: 'Thank you.' }, submitLabel: { en: 'Send' } },
});

describe('apply translate', () => {
  it('lists every applicant-facing text, in reading order', () => {
    const what = entries(form()).map((e) => e.path.join('.'));
    expect(what).toEqual([
      'pages.0.title', 'pages.0.description',
      'pages.0.fields.0.label', 'pages.0.fields.0.appearance.placeholder',
      'pages.0.fields.1.label', 'pages.0.fields.1.help', 'pages.0.fields.1.config.options.0.label', 'pages.0.fields.1.config.options.1.label',
      'pages.0.fields.2.label', 'pages.0.fields.2.config.text',
      'pages.0.fields.3.label', 'pages.0.fields.3.config.minLabel', 'pages.0.fields.3.config.maxLabel',
      'rules.0.then.0.message', 'rules.0.then.1.reason', 'settings.submitLabel', 'settings.confirmation',
    ]);
  });
  it('counts what is missing per language', () => {
    const d = form(); const n = entries(d).length;
    expect(missing(d, 'fr').length).toBe(n - 1);   // "Formation" is there
    expect(missing(d, 'ar').length).toBe(n);
  });
  it('sets and clears one language, leaving IDs and values alone', () => {
    const d = form(); const before = JSON.stringify({ ids: d.pages[0].fields.map((f) => f.id), v: d.pages[0].fields[1].config?.options?.map((o) => o.value) });
    setText(d, ['pages', 0, 'fields', 1, 'config', 'options', 1, 'label'], 'ar', 'الماستر');
    expect(getLang(d, ['pages', 0, 'fields', 1, 'config', 'options', 1, 'label'])).toEqual({ en: 'Master', ar: 'الماستر' });
    setText(d, ['pages', 0, 'fields', 1, 'config', 'options', 1, 'label'], 'ar', '  ');
    expect(getLang(d, ['pages', 0, 'fields', 1, 'config', 'options', 1, 'label'])).toEqual({ en: 'Master' });
    expect(JSON.stringify({ ids: d.pages[0].fields.map((f) => f.id), v: d.pages[0].fields[1].config?.options?.map((o) => o.value) })).toBe(before);
  });
  it('splits "English / Arabic" text either way round, and leaves other text', () => {
    expect(splitBilingual('Full name / الاسم الكامل')).toEqual({ en: 'Full name', ar: 'الاسم الكامل' });
    expect(splitBilingual('الإجازة - Bachelor')).toEqual({ en: 'Bachelor', ar: 'الإجازة' });
    expect(splitBilingual('Date of birth - day / month')).toBeNull();
    expect(splitBilingual('Programme AFCD / برنامج AFCD')).toEqual({ en: 'Programme AFCD', ar: 'برنامج AFCD' });
  });
  it('splitAll moves the Arabic half, turns Arabic on, and keeps existing Arabic', () => {
    const d = form(); d.pages[0].fields[0].label.ar = 'موجود';
    expect(splittable(d).map((e) => e.key)).toEqual(['pages.0.fields.1.config.options.0.label']);
    expect(splitAll(d)).toBe(1);
    expect(d.pages[0].fields[1].config?.options?.[0]).toEqual({ value: 'ba', label: { en: 'Bachelor', ar: 'الإجازة' } });
    expect(d.pages[0].fields[0].label).toEqual({ en: 'Full name / الاسم الكامل', ar: 'موجود' });
    expect(d.settings.languages).toEqual(['en', 'ar']);
  });
});
