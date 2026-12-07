// AFCD Apply → once a call is open, questions that applications already answer keep their type and options, but can be
// deleted (their answers stay with the version they were given in) or hidden. Their IDs stay reserved: a new question
// never takes one. The builder learns how many applications answer each published question (counts only).
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { makeApp, addUser, client } from './helpers.ts';
import type { FormDef } from '../src/server/modules/apply/engine.ts';
import { deleteQuestion, hideQuestion, hiddenForGood, lockedWhy } from '../src/admin/apply/KeepQuestion.tsx';
import { applySubmissions } from '../src/server/db/schema.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';

async function openCall() {
  const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
  const id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
  const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
  await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
  await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' });
  await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
  expect((await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' })).body.status).toBe('open');
  return { id, mgr };
}
async function applyOnce() {
  let token = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  token = (await req('POST', '/calls/youth-2099/drafts', {})).body.token;
  expect((await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: 'Test Applicant', email: 'a@example.org', city: 'Ait Ourir', age: 25, motivation: 'Test motivation text. '.repeat(6),
    volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true } })).status).toBe(200);
  expect((await req('POST', '/drafts/me/submit', { idempotencyKey: 'key-keep-answered-abcdefgh' })).status).toBe(200);
}
const without = (d: FormDef, id: string): FormDef => ({ ...d, pages: d.pages.map((p) => ({ ...p, fields: p.fields.filter((f) => f.id !== id) })),
  rules: d.rules.filter((r) => !JSON.stringify(r).includes(`"${id}"`)) });

describe('questions applications already answer', () => {
  beforeEach(async () => { h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); });

  it('are counted for the builder; only they block a new version without them', async () => {
    const { id, mgr } = await openCall();
    await applyOnce();
    const x = (await mgr.get(`/apply/calls/${id}/form`)).body;
    expect(x.answered.motivation).toBe(1);
    expect(x.answered.volunteer_details).toBeUndefined();               // hidden for this applicant: no answer kept
    expect(x.publishedFields).toContain('volunteer_details');
    expect(x.publishedLabels.motivation.en).toBeTruthy();
    const def = x.form.definition as FormDef;

    expect(x.reservedIds).toContain('motivation');

    // changing the type of an answered question: refused, with the reason
    const retyped = structuredClone(def); retyped.pages.flatMap((p) => p.fields).find((f) => f.id === 'motivation')!.type = 'date';
    let rev = (await mgr.put(`/apply/calls/${id}/form`, { definition: retyped, rev: x.form.rev })).body.rev;
    const no = await mgr.post(`/apply/calls/${id}/form/publish`, { rev });
    expect(no.status).toBe(409);
    expect(JSON.stringify(no.body)).toMatch(/changed from/);

    // removing a question no one has answered: fine
    rev = (await mgr.put(`/apply/calls/${id}/form`, { definition: without(def, 'volunteer_details'), rev })).body.rev;
    const ok = await mgr.post(`/apply/calls/${id}/form/publish`, { rev });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);

    // hiding the answered one instead (its cleared label comes back from the published version): publishable
    const y = (await mgr.get(`/apply/calls/${id}/form`)).body;
    const d2 = structuredClone(y.form.definition) as FormDef;
    const m = d2.pages.flatMap((p) => p.fields).find((f) => f.id === 'motivation')!;
    m.label = { en: '' };
    hideQuestion(d2, 'motivation', y.publishedLabels.motivation);
    expect(m.label.en).toBe(y.publishedLabels.motivation.en);
    expect(hiddenForGood(d2, 'motivation')).toBe(true);
    hideQuestion(d2, 'motivation', y.publishedLabels.motivation);            // twice: still one rule
    expect(d2.rules.filter((r) => JSON.stringify(r).includes('"motivation"') && r.name?.startsWith('Hidden:'))).toHaveLength(1);
    rev = (await mgr.put(`/apply/calls/${id}/form`, { definition: d2, rev: y.form.rev })).body.rev;
    const hid = await mgr.post(`/apply/calls/${id}/form/publish`, { rev });
    expect(hid.status, JSON.stringify(hid.body)).toBe(200);

    // deleting the answered one, with its rules: published; the answer stays saved with the application
    const z = (await mgr.get(`/apply/calls/${id}/form`)).body;
    const d3 = structuredClone(z.form.definition) as FormDef;
    deleteQuestion(d3, 'motivation');
    expect(d3.pages.flatMap((p) => p.fields).some((f) => f.id === 'motivation')).toBe(false);
    expect(JSON.stringify(d3.rules)).not.toContain('"motivation"');
    rev = (await mgr.put(`/apply/calls/${id}/form`, { definition: d3, rev: z.form.rev })).body.rev;
    const del = await mgr.post(`/apply/calls/${id}/form/publish`, { rev });
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    const [s] = await h!.db.select().from(applySubmissions);
    expect(String(s.answers.motivation)).toMatch(/^Test motivation text/);
    const cols = (await mgr.get(`/apply/calls/${id}/responses/columns`)).body;
    const list = (Array.isArray(cols) ? cols : cols.columns) as { key: string; removed?: boolean }[];
    expect(list.find((c) => c.key === 'motivation')?.removed).toBe(true);     // Responses still lists it, marked removed

    // its ID stays reserved: a new question of another type may not take it
    const w = (await mgr.get(`/apply/calls/${id}/form`)).body;
    expect(w.reservedIds).toContain('motivation');
    const d4 = structuredClone(w.form.definition) as FormDef;
    d4.pages[0].fields.push({ id: 'motivation', type: 'number', label: { en: 'How many hours a week?' } });
    rev = (await mgr.put(`/apply/calls/${id}/form`, { definition: d4, rev: w.form.rev })).body.rev;
    const re = await mgr.post(`/apply/calls/${id}/form/publish`, { rev });
    expect(re.status).toBe(409);
    expect(JSON.stringify(re.body)).toMatch(/removed question of another type/);
  });

  it('say what deleting them means', () => {
    expect(lockedWhy(1)).toBe('1 application answers this question. You can delete it: their answers stay saved.');
    expect(lockedWhy(3)).toMatch(/^3 applications answer this question/);
  });
});
