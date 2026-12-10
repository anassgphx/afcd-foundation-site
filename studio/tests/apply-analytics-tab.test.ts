// AFCD Apply → the Analytics tab: name, email and phone answers never leave the server for it, whatever the question's
// type or language; a filtered question keeps its other values; charts line up with and without a filter. All data is fake.
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyFormVersions, applySubmissions } from '../src/server/db/schema.ts';
import { isPersonal } from '../src/server/modules/apply/personal.ts';
import type { Field, FormDef } from '../src/server/modules/apply/engine.ts';

let h: Awaited<ReturnType<typeof makeApp>>; let mgr: Awaited<ReturnType<typeof client>>; let id = '';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const SECRET = ['Salma Amrani', 'Karim Idrissi', '0612345678', '+212 6 98 76 54 32', 'salma@example.org', 'second@example.org', 'عمر التازي', 'other@example.org'];
type App = { lang: string; elig: string; status: string; town: string; age: number; gender: string; topics: string[]; why: string };
const APPS: App[] = [
  { lang: 'en', elig: 'eligible', status: 'submitted', town: 'Marrakech', age: 20, gender: 'f', topics: ['water', 'waste'], why: 'I want to help my village.' },
  { lang: 'ar', elig: 'ineligible', status: 'under_evaluation', town: 'Safi', age: 24, gender: 'f', topics: ['water'], why: 'أريد أن أساعد قريتي على حماية الماء.' },
  { lang: 'fr', elig: 'ineligible', status: 'not_selected', town: 'marrakech', age: 31, gender: 'm', topics: ['waste'], why: 'Je veux protéger l’environnement.' },
  { lang: 'ar', elig: 'not_assessed', status: 'submitted', town: 'مراكش', age: 20, gender: 'm', topics: [], why: '' },
];

beforeAll(async () => {
  h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager');
  mgr = await client(h.app, 'mgr@afcd.test');
  id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
  const form = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
  const def = JSON.parse(JSON.stringify(form.definition));
  const text = (fid: string, en: string, extra = {}) => ({ id: fid, type: 'short_text', label: { en, ...extra }, required: false });
  def.pages[1].fields.push(
    { id: 'gender', type: 'single_choice', label: { en: 'Gender' }, required: false, config: { options: [{ value: 'f', label: { en: 'Female' } }, { value: 'm', label: { en: 'Male' } }, { value: 'x', label: { en: 'Other' } }] } },
    { id: 'topics', type: 'multi_choice', label: { en: 'Topics' }, required: false, config: { options: [{ value: 'water', label: { en: 'Water' } }, { value: 'waste', label: { en: 'Waste' } }] } },
    text('q7', 'Second participant’s full name'), text('q8', 'Contact', { ar: 'رقم الهاتف' }), text('q9', 'Autre adresse', { fr: 'Adresse e-mail du binôme' }), text('q10', 'Team name'),
    { id: 'q11', type: 'number', label: { en: 'WhatsApp number' }, required: false });
  const saved = await mgr.put(`/apply/calls/${id}/form`, { definition: def, rev: form.rev });
  expect(saved.status).toBe(200);
  expect((await mgr.post(`/apply/calls/${id}/form/publish`, { rev: saved.body.rev })).status).toBe(200);
  const [v] = await h.db.select().from(applyFormVersions).where(eq(applyFormVersions.callId, id));
  await h.db.insert(applySubmissions).values(APPS.map((a, i) => ({ callId: id, versionId: v.id, reference: `AFCD-2099-001-${String(i + 1).padStart(4, '0')}`, idempotencyKey: `synthetic-${i}-0123456789`, lang: a.lang,
    answers: { full_name: i % 2 ? SECRET[1] : SECRET[0], email: SECRET[4], q7: SECRET[6], q8: i % 2 ? SECRET[2] : SECRET[3], q9: SECRET[5], q10: `Team ${i}`, q11: 612345678, city: a.town, age: a.age, gender: a.gender, ...(a.topics.length ? { topics: a.topics } : {}), ...(a.why ? { motivation: a.why } : {}) },
    applicantName: i % 2 ? SECRET[1] : SECRET[0], applicantEmail: `${i}${SECRET[4]}`, status: a.status as never, eligibility: a.elig as never, submittedAt: new Date(`2026-12-0${8 + (i % 2)}T10:00:00Z`),
    eligibilityAuto: { result: 'not_assessed' as const, reasons: [], rules: [], formVersion: 1 } })));
  // someone typed an address where the town goes
  await h.db.update(applySubmissions).set({ answers: { city: SECRET[7], age: 22 } }).where(eq(applySubmissions.reference, 'AFCD-2099-001-0004'));
}, 60_000);
afterAll(async () => { await h?.close(); });
type Q = { key: string; answered: number; missing: number; chart: string; buckets?: { value: string; n: number }[]; top?: { value: string; n: number }[]; bins?: { from: number; n: number }[] };
const get = async (filter?: unknown) => (await mgr.post(`/apply/calls/${id}/analytics`, { ...(filter ? { filter } : {}), facets: true })).body;
const q = (d: { questions: Q[] }, key: string) => d.questions.find((x) => x.key === key)!;

describe('apply: the Analytics tab', () => {
  it('never sends names, phones or emails: charts, answers or split', async () => {
    const d = await get(); const raw = JSON.stringify(d);
    for (const s of [...SECRET, '612345678']) expect(raw.toLowerCase(), s).not.toContain(s.toLowerCase());
    expect(d.personal.map((p: { key: string }) => p.key)).toEqual(expect.arrayContaining(['full_name', 'email', 'q7', 'q8', 'q9', 'q11']));
    for (const k of ['full_name', 'email', 'q7', 'q8', 'q9', 'q11']) {
      expect(q(d, k), k).toBeUndefined();
      expect((await mgr.post(`/apply/calls/${id}/analytics/answers`, { key: k })).status, k).toBe(422);
    }
    expect(q(d, 'q10').answered).toBe(3);                                    // a team's name is not a person's
    const ans = (await mgr.post(`/apply/calls/${id}/analytics/answers`, { key: 'motivation' })).body;
    expect(ans.rows.map((r: { lang: string }) => r.lang).sort()).toEqual(['ar', 'en', 'fr']);
    expect(Object.keys(ans.rows[0]).sort()).toEqual(['id', 'lang', 'reference', 'submittedAt', 'text']);
    expect((await mgr.post(`/apply/calls/${id}/analytics/answers`, { key: 'motivation', search: 'قريتي' })).body.total).toBe(1);
    // the report's charts follow the same rule
    const rep = (await mgr.post(`/apply/calls/${id}/report`, {})).body;
    for (const s of SECRET) expect(JSON.stringify(rep.analytics)).not.toContain(s);
  });

  it('keeps a filtered question’s other values, and counts the rest over the filter', async () => {
    const d = await get({ all: [{ key: 'gender', op: 'is_any', value: ['f'] }] });
    expect(d.total).toBe(2); expect(d.everyone).toBe(4);
    expect(q(d, 'gender').buckets!.map((b) => b.n)).toEqual([2, 1, 0]);      // not cut down to Female
    expect(q(d, 'topics').buckets!.map((b) => b.n)).toEqual([2, 1]);
    const two = await get({ all: [{ key: 'gender', op: 'is_any', value: ['f'] }, { key: '$eligibility', op: 'is_any', value: ['eligible'] }] });
    expect(two.total).toBe(1);
    expect(q(two, 'gender').buckets!.map((b) => b.n)).toEqual([1, 0, 0]);    // its own chart still follows the other filter
    expect(two.byEligibility).toEqual({ eligible: 1, ineligible: 1 });
    // without `facets` (the report) the filter cuts every chart, its own included
    const plain = (await mgr.post(`/apply/calls/${id}/analytics`, { filter: { all: [{ key: 'gender', op: 'is_any', value: ['f'] }] } })).body;
    expect(q(plain, 'gender').buckets!.map((b) => b.n)).toEqual([2, 0, 0]);
  });

  it('lines charts up with and without a filter', async () => {
    const all = await get(), cut = await get({ all: [{ key: '$lang', op: 'is_any', value: ['ar'] }] });
    expect(q(cut, 'city').top!.map((t) => t.value)).toEqual(q(all, 'city').top!.map((t) => t.value));
    expect(q(cut, 'city').top!.find((t) => t.value === 'Marrakech')!.n).toBe(0);
    expect(q(cut, 'age').bins!.map((b) => b.from)).toEqual(q(all, 'age').bins!.map((b) => b.from));
    expect(q(cut, 'age').bins!.reduce((s, b) => s + b.n, 0)).toBe(2);
    expect(cut.byLang).toEqual({ en: 1, ar: 2, fr: 1 });
  });

  it('counts what is left to check only among applications not decided', async () => {
    expect((await get()).todo).toEqual({ eligible: 1, ineligible: 1, not_assessed: 1 });
    expect((await get({ all: [{ key: 'gender', op: 'is_any', value: ['x'] }] })).todo).toEqual({ eligible: 1, ineligible: 1, not_assessed: 1 });
  });
});

describe('apply: personal questions', () => {
  const def = { pages: [{ id: 'p', title: { en: 'P' }, fields: [] }], settings: {} } as unknown as FormDef;
  const is = (type: string, en: string, more: Record<string, unknown> = {}) => isPersonal({ id: 'q1', type, label: { en }, ...more } as unknown as Field, def);
  it.each([['short_text', 'Full name'], ['short_text', 'Your surname'], ['short_text', 'Nom et prénom'], ['short_text', 'الاسم الكامل'], ['short_text', 'Téléphone'], ['short_text', 'WhatsApp'], ['short_text', 'البريد الإلكتروني'],
    ['short_text', 'Name of the team leader'], ['long_text', 'Team members: names, emails and phones'], ['number', 'Phone number'], ['email', 'Anything'], ['phone', 'Anything']])('%s “%s” is private', (t, l) => expect(is(t, l)).toBe(true));
  it.each([['short_text', 'Team name'], ['short_text', 'Nom du projet'], ['short_text', 'اسم الفريق'], ['short_text', 'Town or city'], ['number', 'How many people have a phone?'], ['single_choice', 'Do you have a phone?'],
    ['long_text', 'How would you use mobile phones to help farmers in your region?'], ['short_text', 'النسبة المئوية']])('%s “%s” is not', (t, l) => expect(is(t, l)).toBe(false));
});
