// AFCD Apply → choice grid questions: one answer per row, stored as "row:column" pairs, so the responses table filters
// them, Analytics counts each pair and exports write "Row: Column". Checked on the server like every other answer.
import { describe, it, expect, afterEach } from 'vitest';
import { makeApp, addUser, client, ORIGIN } from './helpers.ts';
import { analyze, checkAnswer, choiceList, optionLabel, type Field, type FormDef } from '../src/server/modules/apply/engine.ts';
import { parseForm } from '../src/server/modules/apply/definition.ts';
import { sanitizeAnswers } from '../src/server/modules/apply/applicant.ts';
import { compareForms } from '../src/server/modules/apply/compare.ts';

const opt = (value: string, en: string) => ({ value, label: { en } });
const grid: Field = { id: 'skills', type: 'grid', label: { en: 'Rate your skills' }, required: true,
  config: { rows: [opt('writing', 'Writing'), opt('speaking', 'Public speaking')], options: [opt('low', 'Beginner'), opt('mid', 'Intermediate'), opt('high', 'Advanced')] } };
const form = (fields: Field[]): FormDef => ({ schema: 1, settings: { languages: ['en'], reviewStep: true, confirmation: { en: 'Thanks' } }, rules: [], pages: [{ id: 'p1', title: { en: 'About you' }, fields }] });

describe('choice grid', () => {
  it('offers every row × column, labelled “Row: Column”', () => {
    expect(choiceList(grid).map((o) => o.value)).toEqual(['writing:low', 'writing:mid', 'writing:high', 'speaking:low', 'speaking:mid', 'speaking:high']);
    expect(optionLabel(grid, 'speaking:high')).toBe('Public speaking: Advanced');
  });
  it('wants one answer per row, and every row when required', () => {
    expect(checkAnswer(grid, ['writing:mid', 'speaking:high'], true)).toBeNull();
    expect(checkAnswer(grid, ['writing:mid'], true)?.en).toBe('Answer every row.');
    expect(checkAnswer({ ...grid, required: false }, ['writing:mid'], false)).toBeNull();
    expect(checkAnswer(grid, ['writing:mid', 'writing:low'], true)?.fr).toBe('Choisissez une réponse par ligne.');
    expect(checkAnswer(grid, ['writing:expert', 'speaking:low'], true)?.en).toBe('Choose one answer per row.');
  });
  it('keeps the last choice per row, in the form’s row order, and drops anything else', () => {
    expect(sanitizeAnswers(form([grid]), { skills: ['speaking:low', 'writing:low', 'writing:high', 'nope:low', 7] }, new Map())).toEqual({ skills: ['writing:high', 'speaking:low'] });
  });
  it('is checked as a form: rows needed, no “:” in values; compare lists row changes', () => {
    expect(parseForm(form([grid])).ok).toBe(true);
    expect(analyze(form([{ ...grid, config: { ...grid.config, rows: [] } }])).some((i) => i.message.includes('has no rows'))).toBe(true);
    const b = form([{ ...grid, config: { ...grid.config, rows: [opt('writing', 'Writing in English'), opt('listening', 'Listening')] } }]);
    expect(compareForms(form([grid]), b)[0].details).toEqual(['Row renamed: “Writing” → “Writing in English”', 'Row added: “Listening”', 'Row removed: “Public speaking”']);
  });
});

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';

describe('choice grid, end to end', () => {
  it('is submitted, filtered, counted in Analytics and exported as words', async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    const mgr = await client(h.app, 'mgr@afcd.test'), rev = await client(h.app, 'rev@afcd.test');
    const id = (await mgr.post('/apply/calls', { title: 'Grid 2099', slug: 'grid-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
    let f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    const def = structuredClone(f.definition); def.pages[0].fields.push(grid);
    const saved = await mgr.put(`/apply/calls/${id}/form`, { definition: def, rev: f.rev }); expect(saved.status).toBe(200);
    expect((await mgr.post(`/apply/calls/${id}/form/publish`, { rev: saved.body.rev })).status).toBe(200);
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' }); await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' }); await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
    const apply = async (email: string, skills: string[]) => {
      let token = '';
      const req = async (method: string, path: string, body?: unknown) => { const res = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json().catch(() => null) as any }; };
      token = (await req('POST', '/calls/grid-2099/drafts', {})).body.token;
      await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: 'Test Applicant', email, city: 'Ait Ourir', age: 25, motivation: 'Test motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true, skills } });
      return req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
    };
    expect((await apply('half@example.org', ['writing:low'])).status).toBe(422);          // required: every row
    expect((await apply('a@example.org', ['writing:high', 'speaking:low'])).status).toBe(200);
    expect((await apply('b@example.org', ['writing:high', 'speaking:high'])).status).toBe(200);
    // the responses table filters by a pair
    const filtered = await mgr.post(`/apply/calls/${id}/responses`, { filter: { all: [{ key: 'skills', op: 'includes_any', value: ['speaking:high'] }] } });
    expect(filtered.status).toBe(200); expect(filtered.body.total).toBe(1);
    // analytics: bars per pair
    const an = (await mgr.post(`/apply/calls/${id}/analytics`, { filter: { all: [] } })).body;
    const q = an.questions.find((x: { key: string }) => x.key === 'skills');
    expect(q.buckets.find((b: { value: string }) => b.value === 'writing:high')).toMatchObject({ label: 'Writing: Advanced', n: 2 });
    // export writes words
    const res = await h.app.request(`/studio/api/apply/calls/${id}/responses/export`, { method: 'POST', headers: { Cookie: mgr.cookie, Origin: ORIGIN, 'X-CSRF-Token': mgr.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'csv', keys: ['$email', 'skills'], filter: { all: [] } }) });
    expect(await res.text()).toContain('"Writing: Advanced, Public speaking: Beginner"');
  });
});
