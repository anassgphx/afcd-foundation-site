// AFCD Apply → stage emails sent automatically (0044): when the team moves an application to a stage the call has
// switched on, that stage's email is queued in the applicant's language, once, and never twice with one sent by hand.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyMessages, applySubmissions, auditLog } from '../src/server/db/schema.ts';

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

describe('apply: automatic stage emails', () => {
  beforeEach(async () => { h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'scorer@afcd.test', 'application_reviewer'); });

  it('queues the stage email when an application moves there, once, only for the stages switched on', async () => {
    const { id, mgr } = await openCall();
    await apply('a@example.org'); await apply('b@example.org');
    const [a, b] = await h!.db.select().from(applySubmissions).orderBy(applySubmissions.reference);
    const scorer = await client(h!.app, 'scorer@afcd.test');
    expect((await scorer.put(`/apply/calls/${id}/auto-emails`, { stages: ['stage_under_evaluation'] })).status).toBe(403);
    expect((await mgr.put(`/apply/calls/${id}/auto-emails`, { stages: ['decision_selected'] })).status).toBe(422);
    // off by default: moving sends nothing
    await mgr.post(`/apply/submissions/${a.id}/status`, { to: 'eligibility_review' });
    expect(await h!.db.select().from(applyMessages)).toHaveLength(0);
    expect((await mgr.put(`/apply/calls/${id}/auto-emails`, { stages: ['stage_under_evaluation', 'stage_eligibility_review'] })).body).toEqual({ stages: ['stage_eligibility_review', 'stage_under_evaluation'] });
    expect((await mgr.get(`/apply/calls/${id}`)).body.autoStageEmails).toEqual(['stage_eligibility_review', 'stage_under_evaluation']);
    await mgr.post(`/apply/submissions/${a.id}/status`, { to: 'under_evaluation' });
    await mgr.post('/apply/submissions/bulk-status', { ids: [b.id], to: 'under_evaluation', reason: 'Batch review', confirm: 1 });
    let msgs = await h!.db.select().from(applyMessages);
    expect(msgs.map((m) => [m.toEmail, m.kind, m.dedupeKey.split(':').slice(0, 2).join(':')]).sort()).toEqual([['a@example.org', 'stage', 'stage:stage_under_evaluation'], ['b@example.org', 'stage', 'stage:stage_under_evaluation']]);
    expect(msgs[0].subject).toContain('Youth Programme 2099');
    // back and forth: still once
    await mgr.post(`/apply/submissions/${a.id}/status`, { to: 'eligibility_review' });
    await mgr.post(`/apply/submissions/${a.id}/status`, { to: 'under_evaluation' });
    msgs = await h!.db.select().from(applyMessages);
    expect(msgs.filter((m) => m.dedupeKey.startsWith('stage:stage_under_evaluation')).length).toBe(2);
    expect(msgs.filter((m) => m.dedupeKey.startsWith('stage:stage_eligibility_review')).length).toBe(1);   // a's return to screening
    // the manual stage email for the same stage is not sent again either
    const manual = await mgr.post('/apply/messages/stage', { callId: id, key: 'stage_under_evaluation', submissionIds: [a.id, b.id], confirm: 2 });
    expect(manual.body.queued).toBe(0);
    expect((await h!.db.select().from(auditLog)).some((x) => x.action === 'apply.auto_stage_emails')).toBe(true);
  });
});
