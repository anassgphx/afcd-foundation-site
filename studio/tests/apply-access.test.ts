// AFCD Apply → program-level access (0043): an applications user limited to some programs (projects) sees and acts on
// only the calls of those projects, everywhere: lists, counts, one call, one application, bulk actions, the responses
// table, emails and decisions. Calls of other programs answer "not found". Users without a limit see everything.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyAccess, applySubmissions, auditLog, projects, users } from '../src/server/db/schema.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';

async function openCall(mgr: Awaited<ReturnType<typeof client>>, rev: Awaited<ReturnType<typeof client>>, slug: string, projectSlug: string | null) {
  const r = await mgr.post('/apply/calls', { title: `Call ${slug}`, slug, summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', projectSlug, privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' });
  expect(r.status).toBe(201);
  const id = r.body.id as string;
  const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
  await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
  await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' });
  await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
  expect((await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' })).body.status).toBe('open');
  await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
  return id;
}
async function apply(slug: string, email: string) {
  let token = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  token = (await req('POST', `/calls/${slug}/drafts`, {})).body.token;
  await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: 'Test Applicant', email, city: 'Ait Ourir', age: 25, motivation: 'Test motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true } });
  const r = await req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
  expect(r.status).toBe(200);
  const [s] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.reference, r.body.reference));
  return s.id;
}

describe('apply: program-level access', () => {
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'admin@afcd.test', 'super_admin'); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    await addUser(h.db, 'lab@afcd.test', 'application_manager'); await addUser(h.db, 'view@afcd.test', 'application_viewer');
    await h.db.insert(projects).values({ slug: 'leadership-lab', name: 'Leadership Lab' });
  });

  it('limits a manager to the calls of their programs, everywhere, and leaves others unlimited', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test'), admin = await client(h!.app, 'admin@afcd.test');
    const eco = await openCall(mgr, rev, 'eco-2099', 'eco-citizen');
    const lab = await openCall(mgr, rev, 'lab-2099', 'leadership-lab');
    const none = await openCall(mgr, rev, 'none-2099', null);
    const sEco = await apply('eco-2099', 'eco@example.org'); const sLab = await apply('lab-2099', 'lab@example.org'); await apply('none-2099', 'none@example.org');

    // only an administrator sets the limit; it is recorded
    const [labUser] = await h!.db.select().from(users).where(eq(users.email, 'lab@afcd.test'));
    const [labProject] = await h!.db.select().from(projects).where(eq(projects.slug, 'leadership-lab'));
    expect((await mgr.put(`/apply/access/${labUser.id}`, { projectIds: [labProject.id] })).status).toBe(403);
    const set = await admin.put(`/apply/access/${labUser.id}`, { projectIds: [labProject.id] });
    expect(set.body).toMatchObject({ limitable: true, programs: [{ slug: 'leadership-lab' }] });
    expect((await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.access')))[0].summary).toContain('limited to Leadership Lab');
    const [adminUser] = await h!.db.select().from(users).where(eq(users.email, 'admin@afcd.test'));
    expect((await admin.put(`/apply/access/${adminUser.id}`, { projectIds: [labProject.id] })).status).toBe(422);   // administrators are never limited

    const L = await client(h!.app, 'lab@afcd.test');
    // lists and counts
    expect((await L.get('/apply/calls')).body.map((c: { id: string }) => c.id)).toEqual([lab]);
    expect((await mgr.get('/apply/calls')).body).toHaveLength(3);
    const subs = (await L.get('/apply/submissions')).body;
    expect(subs.total).toBe(1); expect(subs.items[0].id).toBe(sLab);
    expect((await L.get('/apply/submissions/counts')).body.total).toBe(1);
    expect(Object.keys((await L.get('/apply/submissions/by-call')).body)).toEqual([lab]);
    const ov = (await L.get('/apply/overview')).body;
    expect(ov.applications.total).toBe(1); expect(ov.kpis.open).toBe(1);
    expect(ov.trends.byCall.map((c: { id: string }) => c.id)).toEqual([lab]);
    expect((await L.get('/apply/forms')).body.map((f: { callId: string }) => f.callId)).toEqual([lab]);
    // one call, one application, in the address or the query
    expect((await L.get(`/apply/calls/${lab}`)).status).toBe(200);
    for (const id of [eco, none]) {
      expect((await L.get(`/apply/calls/${id}`)).status).toBe(404);
      expect((await L.post(`/apply/calls/${id}/responses`, { filter: { all: [] } })).status).toBe(404);
      expect((await L.get(`/apply/calls/${id}/participants`)).status).toBe(404);
    }
    expect((await L.get(`/apply/submissions/${sEco}`)).status).toBe(404);
    expect((await L.get(`/apply/submissions?call=${eco}`)).status).toBe(404);
    expect((await L.get(`/apply/messages?call=${eco}`)).status).toBe(404);
    // ids in the body: bulk actions, emails, decisions
    expect((await L.post('/apply/submissions/bulk-status', { ids: [sLab, sEco], to: 'withdrawn', reason: 'Testing access', confirm: 2 })).status).toBe(404);
    expect((await h!.db.select().from(applySubmissions).where(eq(applySubmissions.id, sLab)))[0].status).toBe('submitted');   // nothing changed
    expect((await L.post('/apply/messages/custom', { callId: eco, submissionIds: [sEco], subject: 'Hello', body: 'Hi', confirm: 1 })).status).toBe(404);
    expect((await L.post('/apply/decisions', { ids: [sEco], outcome: 'selected', reason: 'Strong', confirm: 1 })).status).toBe(404);
    expect((await L.post('/apply/submissions/bulk-status', { ids: [sLab], to: 'eligibility_review', reason: 'Checking', confirm: 1 })).status).toBe(200);
    // a new call must belong to one of their programs; shared default email texts are not theirs to change
    const draft = { title: 'Lab 2100', slug: 'lab-2100', summary: 'A programme.', description: DESC };
    expect((await L.post('/apply/calls', { ...draft, projectSlug: 'eco-citizen' })).status).toBe(422);
    expect((await L.post('/apply/calls', { ...draft, projectSlug: null })).status).toBe(422);
    expect((await L.post('/apply/calls', { ...draft, projectSlug: 'leadership-lab' })).status).toBe(201);
    expect((await L.put('/apply/email-templates/receipt', { variants: {} })).status).toBe(403);

    // a project someone is limited to cannot be deleted (that would widen their access)
    await h!.db.update(projects).set({ status: 'draft' }).where(eq(projects.id, labProject.id));
    expect((await admin.raw('DELETE', `/projects/${labProject.id}`)).body?.error ?? '').toMatch(/limited to this program/);
    // lifting the limit gives every call back
    await admin.put(`/apply/access/${labUser.id}`, { projectIds: [] });
    expect(await h!.db.select().from(applyAccess)).toHaveLength(0);
    expect((await L.get('/apply/calls')).body).toHaveLength(4);
  });
});
