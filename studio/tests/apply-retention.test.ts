// AFCD Apply → data retention (0048): a period per call (12 months by default), 5 years for selected people, warnings 30
// days ahead, a flag (recorded once) when the date has passed, postponing with a reason. Nothing is ever deleted.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyCalls, applySubmissions, auditLog } from '../src/server/db/schema.ts';
import { datesOf, runRetention, retentionDue } from '../src/server/modules/apply/retention.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';

async function setup() {
  const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
  const id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
  const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
  await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
  await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' });
  await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
  await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' });
  await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
  for (const email of ['a@example.org', 'b@example.org', 'c@example.org']) {
    let token = '';
    const req = async (method: string, path: string, body?: unknown) => (await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })).json() as any;
    token = (await req('POST', '/calls/youth-2099/drafts', {})).token;
    await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: 'Test', email, city: 'Ait Ourir', age: 25, motivation: 'Test motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true } });
    await req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
  }
  const [one] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.applicantEmail, 'a@example.org'));
  await h!.db.update(applySubmissions).set({ status: 'selected' }).where(eq(applySubmissions.id, one.id));
  return { id, mgr };
}

describe('apply: data retention', () => {
  beforeEach(async () => { h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'view@afcd.test', 'application_viewer'); });

  it('starts at the deadline, warns, flags once, can be postponed, and never deletes', async () => {
    const { id, mgr } = await setup();
    let r = (await mgr.get(`/apply/calls/${id}/retention`)).body;
    expect(r).toMatchObject({ months: 12, state: 'none', applications: 2, alumni: 1, dueAt: null });   // open: no date yet
    // the call ends (deadline 15 Feb 2099)
    await h!.db.update(applyCalls).set({ status: 'closed' }).where(eq(applyCalls.id, id));
    r = (await mgr.get(`/apply/calls/${id}/retention`)).body;
    expect(r.dueAt.slice(0, 10)).toBe('2100-02-15'); expect(r.alumniDueAt.slice(0, 10)).toBe('2104-02-15');
    const view = await client(h!.app, 'view@afcd.test');
    expect((await view.put(`/apply/calls/${id}/retention`, { months: 24 })).status).toBe(403);
    expect((await mgr.put(`/apply/calls/${id}/retention`, { months: 18 })).status).toBe(422);
    expect((await mgr.put(`/apply/calls/${id}/retention`, { months: 24 })).body.dueAt.slice(0, 10)).toBe('2101-02-15');
    await mgr.put(`/apply/calls/${id}/retention`, { months: 12 });

    const [call] = await h!.db.select().from(applyCalls).where(eq(applyCalls.id, id));
    expect((await retentionDue(h!.db, null, new Date('2100-01-01T00:00:00Z'))).length).toBe(0);
    expect((await retentionDue(h!.db, null, new Date('2100-01-20T00:00:00Z')))[0]).toMatchObject({ state: 'soon', applications: 2 });
    // past the date: flagged once, recorded, nothing deleted
    expect(await runRetention(h!.db, new Date('2100-03-01T00:00:00Z'))).toBe(1);
    expect(await runRetention(h!.db, new Date('2100-03-02T00:00:00Z'))).toBe(0);
    const logs = await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.retention_due'));
    expect(logs).toHaveLength(1); expect(logs[0].summary).toContain('2 applications'); expect(logs[0].summary).toContain('Nothing was deleted');
    expect(await h!.db.select().from(applySubmissions)).toHaveLength(3);
    expect(datesOf(call).dueAt!.toISOString().slice(0, 10)).toBe('2100-02-15');

    // postponing needs a later date and a reason, and is recorded
    expect((await mgr.post(`/apply/calls/${id}/retention/postpone`, { until: '2100-06-01', reason: '' })).status).toBe(422);
    expect((await mgr.post(`/apply/calls/${id}/retention/postpone`, { until: '2026-01-01', reason: 'Too early' })).status).toBe(422);
    const held = (await mgr.post(`/apply/calls/${id}/retention/postpone`, { until: '2100-09-01', reason: 'Follow-up survey of this cohort' })).body;
    expect(held.dueAt.slice(0, 10)).toBe('2100-09-01'); expect(held.hold).toMatchObject({ reason: 'Follow-up survey of this cohort', by: 'mgr@afcd.test' });
    expect((await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.retention_postpone')))[0].summary).toContain('2100-09-01');
    const cancelled = (await mgr.post(`/apply/calls/${id}/retention/postpone`, { until: null, reason: 'Survey cancelled' })).body;
    expect(cancelled.hold).toBeNull(); expect(cancelled.dueAt.slice(0, 10)).toBe('2100-02-15');
    // the overview lists it for those who can see it
    expect((await mgr.get('/apply/overview')).body.retention).toEqual(expect.any(Array));
  });
});
