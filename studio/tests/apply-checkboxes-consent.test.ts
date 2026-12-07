// AFCD Apply → (1) a multiple-choice question can become checkboxes after applicants answered it: each answer already
// given reads as one ticked box (table, filters, Analytics, exports, the public form), and its "Go to section" jumps go;
// (2) the applicant's own words for "Other" are kept by the server (drafts and submissions); (3) the consent question
// links the Privacy Policy and the Terms in English, French and Arabic.
import { describe, it, expect, afterEach } from 'vitest';
import { makeApp, addUser, client, ORIGIN } from './helpers.ts';
import { breakingChanges, checkAnswer, evaluate, typeKeepsAnswers, type Field, type FormDef } from '../src/server/modules/apply/engine.ts';
import { sanitizeAnswers } from '../src/server/modules/apply/applicant.ts';
import { answer } from '../src/server/modules/apply/export.ts';
import { setJump, syncJumps, jumpsFor } from '../src/admin/apply/goto.ts';
import { legalParts, unnamed } from '../src/public/legal.ts';

const opt = (value: string, en: string) => ({ value, label: { en } });
const situation: Field = { id: 'situation', type: 'single_choice', label: { en: 'Which option best describes your current situation?' },
  config: { options: [opt('student', 'University student'), opt('graduate', 'Recent graduate'), opt('option_6', 'Other')] } };
const asBoxes = (f: Field): Field => ({ ...f, type: 'multi_choice' });
const form = (fields: Field[], pages = 1): FormDef => ({ schema: 1, settings: { languages: ['en'], reviewStep: true, confirmation: { en: 'Thanks' } }, rules: [],
  pages: [{ id: 'p1', title: { en: 'About you' }, fields }, ...Array.from({ length: pages - 1 }, (_x, i) => ({ id: `p${i + 2}`, title: { en: `Section ${i + 2}` }, fields: [] }))] });

describe('multiple choice → checkboxes', () => {
  it('keeps the answers: allowed after opening, never the other way', () => {
    expect(typeKeepsAnswers('single_choice', 'multi_choice')).toBe(true);
    expect(typeKeepsAnswers('multi_choice', 'single_choice')).toBe(false);
    expect(breakingChanges(form([situation]), form([asBoxes(situation)]))).toEqual([]);
    expect(breakingChanges(form([asBoxes(situation)]), form([situation]))).toHaveLength(1);
  });
  it('a single answer given before counts as one ticked box', () => {
    const f = asBoxes(situation);
    expect(checkAnswer(f, 'student', true)).toBeNull();
    expect(checkAnswer(f, 'Freelancer', true)).toBeNull();                       // its "Other" text
    expect(checkAnswer(f, 'nope\nline', true)?.en).toContain('Other');
    expect(sanitizeAnswers(form([f]), { situation: 'graduate' }, new Map())).toEqual({ situation: ['graduate'] });
    expect(sanitizeAnswers(form([f]), { situation: 'Freelancer' }, new Map())).toEqual({ situation: ['Freelancer'] });
    expect(answer(f, 'student')).toBe('University student');
    expect(answer(f, 'Freelancer')).toBe('Other: Freelancer');
    expect(answer(f, ['student', 'Freelancer'])).toBe('University student, Other: Freelancer');
    const ev = evaluate({ ...form([f]), rules: [{ id: 'r', when: { field: 'situation', op: 'includes', value: 'student' }, then: [{ type: 'require', field: 'situation' }] }] }, { situation: 'student' });
    expect(ev.required.has('situation')).toBe(true);
  });
  it('drops its “Go to section” jumps (several answers cannot pick one section)', () => {
    const d = form([situation], 3);
    setJump(d, 'situation', 'student', 'p3'); setJump(d, 'situation', 'graduate', 'p2');
    expect(jumpsFor(d, 'situation').size).toBe(2);
    d.pages[0].fields[0] = asBoxes(situation); syncJumps(d);
    expect(d.rules).toEqual([]);
  });
});

describe('“Other” in your own words', () => {
  it('is kept by the server: built in, or an option labelled Other; one line, 200 characters', () => {
    const builtIn: Field = { id: 'a', type: 'single_choice', label: { en: 'A' }, config: { allowOther: true, options: [opt('x', 'X')] } };
    const boxes: Field = { id: 'c', type: 'multi_choice', label: { en: 'C' }, config: { allowOther: true, options: [opt('x', 'X')] } };
    const plain: Field = { id: 'p', type: 'single_choice', label: { en: 'P' }, config: { options: [opt('x', 'X')] } };
    const d = form([builtIn, situation, boxes, plain]);
    expect(sanitizeAnswers(d, { a: '  Mine ', situation: 'Freelancer', c: ['x', 'Spanish', 'Berber'], p: 'Not an option' }, new Map()))
      .toEqual({ a: 'Mine', situation: 'Freelancer', c: ['x', 'Spanish'] });
    expect((sanitizeAnswers(d, { a: 'y'.repeat(500) }, new Map()).a as string).length).toBe(200);
    expect(sanitizeAnswers(d, { a: 'two\nlines', situation: '   ' }, new Map())).toEqual({ a: 'two lines' });
  });
});

describe('consent links', () => {
  const both = ['privacy', 'terms'] as const;
  it('links the words naming each page, in English, French and Arabic', () => {
    const en = legalParts('I have read the Privacy Notice and the Terms and Conditions. I agree to the terms.', [...both]);
    expect(en.filter((p) => p.kind).map((p) => [p.kind, p.text])).toEqual([['privacy', 'Privacy Notice'], ['terms', 'Terms and Conditions']]);
    expect(en.map((p) => p.text).join('')).toBe('I have read the Privacy Notice and the Terms and Conditions. I agree to the terms.');
    const fr = legalParts('J’ai lu l’Avis de confidentialité et les Conditions générales.', [...both]);
    expect(fr.filter((p) => p.kind).map((p) => p.text)).toEqual(['Avis de confidentialité', 'Conditions générales']);
    const ar = legalParts('قرأت إشعار الخصوصية والشروط والأحكام.', [...both]);
    expect(ar.filter((p) => p.kind).map((p) => p.text)).toEqual(['إشعار الخصوصية', 'الشروط والأحكام']);
  });
  it('offers a page the text does not name, and only pages that are published', () => {
    const old = legalParts('I have read the privacy notice and agree to my data being used for this application.', [...both]);
    expect(old.find((p) => p.kind === 'privacy')?.text).toBe('privacy notice');
    expect(unnamed(old, [...both])).toEqual(['terms']);
    expect(legalParts('I agree.', ['privacy'])).toEqual([{ text: 'I agree.' }]);
    expect(legalParts('the Terms and Conditions', [])).toEqual([{ text: 'the Terms and Conditions' }]);   // Terms not published: plain text
  });
});

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';

describe('checkboxes after applications came in, end to end', () => {
  it('keeps typed “Other” answers, publishes the change, and filters, counts and exports old and new answers', async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    const mgr = await client(h.app, 'mgr@afcd.test'), rev = await client(h.app, 'rev@afcd.test');
    const id = (await mgr.post('/apply/calls', { title: 'Boxes 2099', slug: 'boxes-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
    const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    const def = structuredClone(f.definition); def.pages[0].fields.push(situation);
    const saved = await mgr.put(`/apply/calls/${id}/form`, { definition: def, rev: f.rev }); expect(saved.status).toBe(200);
    expect((await mgr.post(`/apply/calls/${id}/form/publish`, { rev: saved.body.rev })).status).toBe(200);
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' }); await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' }); await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
    const apply = async (email: string, sit: unknown) => {
      let token = '';
      const req = async (method: string, path: string, body?: unknown) => { const res = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json().catch(() => null) as any }; };
      token = (await req('POST', '/calls/boxes-2099/drafts', {})).body.token;
      const put = await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: 'Test Applicant', email, city: 'Ait Ourir', age: 25, motivation: 'Test motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true, situation: sit } });
      expect(put.body.answers.situation).toEqual(sit);                                   // the draft keeps it, "Other" words included
      return req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
    };
    expect((await apply('a@example.org', 'student')).status).toBe(200);
    expect((await apply('b@example.org', 'Freelancer')).status).toBe(200);
    // the question becomes checkboxes, on an open call
    const cur = (await mgr.get(`/apply/calls/${id}/form`)).body.form;
    const next = structuredClone(cur.definition); next.pages[0].fields.find((x: Field) => x.id === 'situation').type = 'multi_choice';
    const s2 = await mgr.put(`/apply/calls/${id}/form`, { definition: next, rev: cur.rev }); expect(s2.status).toBe(200);
    const pub = await mgr.post(`/apply/calls/${id}/form/publish`, { rev: s2.body.rev }); expect(pub.status).toBe(200);
    expect((await apply('c@example.org', ['graduate', 'student', 'Volunteer'])).status).toBe(200);
    // table and filters: an old single answer is one chip and matches its option
    const n = async (value: string[], op = 'includes_any') => (await mgr.post(`/apply/calls/${id}/responses`, { filter: { all: [{ key: 'situation', op, value }] } })).body.total;
    expect(await n(['student'])).toBe(2);
    expect(await n(['graduate'])).toBe(1);
    expect(await n(['student'], 'includes_all')).toBe(2);
    expect(await n(['student', 'graduate'], 'includes_all')).toBe(1);
    expect(await n(['student'], 'includes_none')).toBe(1);
    const rows = (await mgr.post(`/apply/calls/${id}/responses`, { filter: { all: [] } })).body.rows as { email: string; answers: Record<string, unknown> }[];
    expect(rows.find((r) => r.email === 'a@example.org')!.answers.situation).toEqual(['student']);
    expect(rows.find((r) => r.email === 'b@example.org')!.answers.situation).toEqual(['Freelancer']);
    // analytics counts every box, old answers included
    const q = (await mgr.post(`/apply/calls/${id}/analytics`, { filter: { all: [] } })).body.questions.find((x: { key: string }) => x.key === 'situation');
    expect(q.buckets.find((b: { value: string }) => b.value === 'student').n).toBe(2);
    expect(q.buckets.find((b: { value: string }) => b.value === 'Freelancer').n).toBe(1);
    // export writes words, "Other" with its text
    const res = await h.app.request(`/studio/api/apply/calls/${id}/responses/export`, { method: 'POST', headers: { Cookie: mgr.cookie, Origin: ORIGIN, 'X-CSRF-Token': mgr.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'csv', keys: ['$email', 'situation'], filter: { all: [] } }) });
    const csv = await res.text();
    expect(csv).toContain('Other: Freelancer'); expect(csv).toContain('"Recent graduate, University student, Other: Volunteer"');
  });
});
