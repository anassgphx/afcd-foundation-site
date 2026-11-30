// AFCD Apply (P1): questions marked as the applicant's name/email/phone, and staff corrections of those details
// (audited, previous values kept in the activity, waiting emails redirected).
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client, ORIGIN } from './helpers.ts';
import { applyMessages, applySubmissionEvents, applySubmissions, auditLog } from '../src/server/db/schema.ts';
import { analyze, applicantField, type Field, type FormDef } from '../src/server/modules/apply/engine.ts';
import { applicantOf } from '../src/server/modules/apply/applicant.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const ANSWERS = (email: string, city = 'Ait Ourir') => ({ full_name: 'Test Applicant', email, city, age: 25, motivation: 'Test motivation text. '.repeat(6),
  volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true });

function pub() {
  let token = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  return { req, set: (t: string) => { token = t; } };
}

async function openCall() {
  const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
  const id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
  const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
  await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
  await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' });
  await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
  expect((await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' })).body.status).toBe('open');
  await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
  return { id, mgr };
}
async function apply(email: string) {
  const p = pub();
  const d = await p.req('POST', '/calls/youth-2099/drafts', {});
  if (d.status !== 201) return d;
  p.set(d.body.token);
  expect((await p.req('PUT', '/drafts/me', { rev: 1, answers: ANSWERS(email) })).status).toBe(200);
  return p.req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
}


const form = (fields: Field[]): FormDef => ({ schema: 1, settings: { languages: ['en'], reviewStep: true, confirmation: { en: 'Thanks' } }, rules: [], pages: [{ id: 'p1', title: { en: 'You' }, fields }] });

describe('applicant fields', () => {
  it('uses the questions marked as the applicant’s details, else the usual guess, and checks the marks', () => {
    const fields: Field[] = [{ id: 'contact', type: 'email', label: { en: 'Contact' } }, { id: 'work_email', type: 'email', label: { en: 'Work email' }, applicant: 'email' },
      { id: 'nom', type: 'short_text', label: { en: 'Nom' }, applicant: 'name' }, { id: 'full_name', type: 'short_text', label: { en: 'Full name' } }];
    expect(applicantOf(form(fields), { contact: 'a@example.org', work_email: 'B@Example.org', nom: 'Salma', full_name: 'Other' })).toEqual({ name: 'Salma', email: 'b@example.org' });
    expect(applicantField(form([{ id: 'contact', type: 'email', label: { en: 'Contact' } }]), 'email')?.id).toBe('contact');      // older forms
    const bad = analyze(form([{ id: 'a', type: 'email', label: { en: 'A' }, applicant: 'email' }, { id: 'b', type: 'email', label: { en: 'B' }, applicant: 'email' }, { id: 'c', type: 'number', label: { en: 'C' }, applicant: 'phone' }]));
    expect(bad.filter((i) => i.level === 'error').map((i) => i.message)).toEqual(expect.arrayContaining([expect.stringContaining('are both marked as the applicant’s email'), expect.stringContaining('cannot be the applicant’s phone')]));
  });
});

describe('correcting an applicant’s details', () => {
  beforeEach(async () => { h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'viewer@afcd.test', 'application_viewer'); });

  it('changes the details and the answers, keeps the previous values in the activity, and redirects waiting emails', async () => {
    const { id, mgr } = await openCall();
    expect((await apply('old@example.org')).status).toBe(200);
    const [s] = await h!.db.select().from(applySubmissions);
    expect((await mgr.post('/apply/messages/custom', { callId: id, submissionIds: [s.id], subject: 'Info session', body: 'Dear {{applicant_name}}, see you Saturday.', confirm: 1 })).status).toBe(200);
    const viewer = await client(h!.app, 'viewer@afcd.test');
    expect((await viewer.post(`/apply/submissions/${s.id}/applicant`, { email: 'new@example.org', reason: 'Typo' })).status).toBe(403);
    expect((await mgr.post(`/apply/submissions/${s.id}/applicant`, { email: 'not-an-email', reason: 'Typo' })).status).toBe(422);
    expect((await mgr.post(`/apply/submissions/${s.id}/applicant`, { email: 'new@example.org' })).status).toBe(422);       // a reason is required
    const r = await mgr.post(`/apply/submissions/${s.id}/applicant`, { name: 'Salma Idrissi', email: 'New@Example.org', reason: 'The applicant wrote with the right address' });
    expect(r.body).toEqual({ ok: true, changed: ['name', 'email'] });
    const [after] = await h!.db.select().from(applySubmissions);
    expect(after).toMatchObject({ applicantName: 'Salma Idrissi', applicantEmail: 'new@example.org' });
    expect(after.answers).toMatchObject({ full_name: 'Salma Idrissi', email: 'new@example.org' });
    expect((await h!.db.select().from(applyMessages))[0].toEmail).toBe('new@example.org');
    const [ev] = (await h!.db.select().from(applySubmissionEvents).where(eq(applySubmissionEvents.submissionId, s.id))).filter((e) => e.kind === 'corrected');
    expect(ev.meta).toEqual({ changes: { name: { from: 'Test Applicant', to: 'Salma Idrissi' }, email: { from: 'old@example.org', to: 'new@example.org' } } });
    const audit = (await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.submission.correct')))[0];
    expect(audit.summary).toMatch(/^Corrected the name, email of /); expect(JSON.stringify(audit)).not.toContain('new@example.org');
    expect((await mgr.post(`/apply/submissions/${s.id}/applicant`, { email: 'new@example.org', reason: 'Again' })).status).toBe(422);   // nothing changed
    await h!.db.update(applySubmissions).set({ deletedAt: new Date() }).where(eq(applySubmissions.id, s.id));
    expect((await mgr.post(`/apply/submissions/${s.id}/applicant`, { name: 'X Y', reason: 'In the bin' })).status).toBe(409);
  });
});

describe('one application as a document', () => {
  beforeEach(async () => { h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'viewer@afcd.test', 'application_viewer'); });

  it('writes answers as words, and records each print like an export', async () => {
    const { answerText } = await import('../src/admin/apply/printApplication.ts');
    const grid: Field = { id: 'g', type: 'grid', label: { en: 'Skills' }, config: { rows: [{ value: 'w', label: { en: 'Writing' } }, { value: 's', label: { en: 'Speaking' } }], options: [{ value: 'hi', label: { en: 'Advanced' } }] } };
    expect(answerText(grid, ['w:hi', 's:hi'])).toBe('Writing: Advanced\nSpeaking: Advanced');
    expect(answerText({ id: 'r', type: 'rating', label: { en: 'R' }, config: { max: 5 } }, 4)).toBe('4 / 5');
    expect(answerText({ id: 'c', type: 'consent', label: { en: 'C' } }, true)).toBe('Agreed');
    expect(answerText({ id: 'x', type: 'short_text', label: { en: 'X' } }, '')).toBe('—');
    await openCall(); await apply('doc@example.org');
    const [s] = await h!.db.select().from(applySubmissions);
    const mgr = await client(h!.app, 'mgr@afcd.test'), viewer = await client(h!.app, 'viewer@afcd.test');
    expect((await viewer.post(`/apply/submissions/${s.id}/printed`, { sensitive: false })).status).toBe(403);   // viewers cannot export
    expect((await mgr.post(`/apply/submissions/${s.id}/printed`, { sensitive: true })).status).toBe(200);
    const a = (await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.submission.print')))[0];
    expect(a.summary).toBe(`Printed ${s.reference} as a document, with sensitive answers`);
  });
});
