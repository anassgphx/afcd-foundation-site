// AFCD Apply → analytics across programs (P2): every call's applications grouped by program, with acceptance, repeat
// applicants, towns and languages, counts only, and limited to the programs a user may see.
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

describe('apply: analytics across programs', () => {
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'admin@afcd.test', 'super_admin'); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    await addUser(h.db, 'lab@afcd.test', 'application_manager');
    await h.db.insert(projects).values({ slug: 'leadership-lab', name: 'Leadership Lab' });
  });

  it('groups applications by program, counts people who applied twice, and respects program access', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test'), admin = await client(h!.app, 'admin@afcd.test');
    await openCall(mgr, rev, 'eco-2099', 'eco-citizen'); await openCall(mgr, rev, 'lab-2099', 'leadership-lab');
    const a1 = await apply('eco-2099', 'same@example.org'); await apply('eco-2099', 'b@example.org');
    await apply('lab-2099', 'same@example.org'); const a4 = await apply('lab-2099', 'c@example.org');
    await h!.db.update(applySubmissions).set({ status: 'selected', scoreBp: 8000 }).where(eq(applySubmissions.id, a1));
    await h!.db.update(applySubmissions).set({ status: 'not_selected', scoreBp: 6000 }).where(eq(applySubmissions.id, a4));
    const r = await mgr.get('/apply/analytics');
    expect(r.status).toBe(200);
    expect(r.body.totals).toMatchObject({ calls: 2, applications: 4, selected: 1, decided: 2, acceptance: 0.5, uniqueApplicants: 3, repeatApplicants: 1, meanScore: 70 });
    expect(r.body.programs.map((p: { name: string; applications: number }) => [p.name, p.applications])).toEqual([['Eco Citizen', 2], ['Leadership Lab', 2]]);
    expect(r.body.towns).toEqual([{ town: 'Ait Ourir', n: 4 }]);
    expect(JSON.stringify(r.body)).not.toContain('@example.org');
    // a period with no applications
    expect((await mgr.get('/apply/analytics?from=2000-01-01&to=2000-12-31')).body.totals.applications).toBe(0);
    expect((await mgr.get('/apply/analytics?from=yesterday')).status).toBe(422);
    // limited to one program, a manager sees only it
    const [labUser] = await h!.db.select().from(users).where(eq(users.email, 'lab@afcd.test'));
    const [lab] = await h!.db.select().from(projects).where(eq(projects.slug, 'leadership-lab'));
    await admin.put(`/apply/access/${labUser.id}`, { projectIds: [lab.id] });
    const L = (await (await client(h!.app, 'lab@afcd.test')).get('/apply/analytics')).body;
    expect(L.totals.applications).toBe(2); expect(L.programs.map((p: { name: string }) => p.name)).toEqual(['Leadership Lab']);
  });
});
