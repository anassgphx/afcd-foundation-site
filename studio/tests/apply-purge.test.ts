// AFCD Apply → deleting an archived call for good: Super Administrator only, the reference typed to confirm; the call and
// everything tied to it is erased; other calls are untouched; the audit log keeps one line without personal data.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyCalls, applyDecisions, applyDrafts, applyFormVersions, applyForms, applyMessages, applySubmissionEvents, applySubmissions, auditLog, users } from '../src/server/db/schema.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';

async function call(mgr: Awaited<ReturnType<typeof client>>, rev: Awaited<ReturnType<typeof client>>, slug: string) {
  const id = (await mgr.post('/apply/calls', { title: `Call ${slug}`, slug, summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
  const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
  await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
  await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' }); await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' }); await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' });
  await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
  for (const email of ['a@example.org', 'b@example.org']) {
    let token = '';
    const req = async (method: string, path: string, body?: unknown) => (await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })).json() as any;
    token = (await req('POST', `/calls/${slug}/drafts`, {})).token;
    await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: 'Test', email, city: 'Ait Ourir', age: 25, motivation: 'Test motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true } });
    await req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
  }
  return id;
}

describe('apply: delete a call for good', () => {
  beforeEach(async () => { h = await makeApp(); await addUser(h.db, 'admin@afcd.test', 'super_admin'); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); });

  it('erases an archived call and everything tied to it, and nothing else', async () => {
    const admin = await client(h!.app, 'admin@afcd.test'), mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
    const gone = await call(mgr, rev, 'gone-call'), kept = await call(mgr, rev, 'kept-call');
    const [one] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.callId, gone));
    const [u] = await h!.db.select().from(users).where(eq(users.email, 'admin@afcd.test'));
    await h!.db.insert(applyDecisions).values({ submissionId: one.id, callId: gone, outcome: 'selected', reason: 'Strong', proposedBy: u.id });
    await h!.db.insert(applyMessages).values({ callId: gone, submissionId: one.id, kind: 'custom', dedupeKey: 'x', toEmail: 'a@example.org', subject: 'Hi', body: 'Hi', lang: 'en' } as never);
    const [c] = await h!.db.select().from(applyCalls).where(eq(applyCalls.id, gone));

    expect((await admin.post(`/apply/calls/${gone}/purge`, { confirm: c.reference })).status).toBe(409);   // not archived yet
    await h!.db.update(applyCalls).set({ status: 'archived' }).where(eq(applyCalls.id, gone));
    expect((await mgr.get(`/apply/calls/${gone}/purge`)).status).toBe(403);                               // not a Super Administrator
    expect((await mgr.post(`/apply/calls/${gone}/purge`, { confirm: c.reference })).status).toBe(403);
    const pre = (await admin.get(`/apply/calls/${gone}/purge`)).body;
    expect(pre).toMatchObject({ reference: c.reference, applications: 2, decisions: 1, emails: 1, formVersions: 1 });
    expect((await admin.post(`/apply/calls/${gone}/purge`, { confirm: 'AFCD-0000-000' })).status).toBe(422);

    const done = await admin.post(`/apply/calls/${gone}/purge`, { confirm: c.reference.toLowerCase() });
    expect(done.status).toBe(200); expect(done.body).toMatchObject({ ok: true, applications: 2 });
    for (const [t, col] of [[applyCalls, applyCalls.id], [applySubmissions, applySubmissions.callId], [applyDrafts, applyDrafts.callId], [applyForms, applyForms.callId], [applyFormVersions, applyFormVersions.callId], [applyDecisions, applyDecisions.callId], [applyMessages, applyMessages.callId]] as const)
      expect(await h!.db.select().from(t as never).where(eq(col as never, gone))).toHaveLength(0);
    expect(await h!.db.select().from(applySubmissionEvents).where(eq(applySubmissionEvents.submissionId, one.id))).toHaveLength(0);
    // the other call is untouched
    expect(await h!.db.select().from(applySubmissions).where(eq(applySubmissions.callId, kept))).toHaveLength(2);
    const log = (await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.call.purge')))[0];
    expect(log.summary).toContain(c.reference); expect(log.summary).toContain('2 applications');
    expect(JSON.stringify(log)).not.toContain('a@example.org');
  });
});
