// Security test fixtures (docs/security). Fake data only: *@example.test staff, *@example.org applicants.
// Builds two programs, an open call in each, one application per call and the staff roles the tests need.
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { makeApp, addUser, client } from '../helpers.ts';
import { applyAccess, applySubmissions, projects, users } from '../../src/server/db/schema.ts';

export type H = Awaited<ReturnType<typeof makeApp>>;
export type C = Awaited<ReturnType<typeof client>>;
export const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';

export async function openCall(h: H, mgr: C, rev: C, slug: string, projectSlug: string | null) {
  const r = await mgr.post('/apply/calls', { title: `Call ${slug}`, slug, summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@example.test', projectSlug, privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' });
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

/** An applicant submits through the public API; returns the submission id. */
export async function apply(h: H, slug: string, email: string, name = 'Fake Applicant') {
  let token = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await h.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  token = (await req('POST', `/calls/${slug}/drafts`, {})).body.token;
  await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: name, email, city: 'Ait Ourir', age: 25, motivation: 'Fake motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true } });
  const r = await req('POST', '/drafts/me/submit', { idempotencyKey: `sec-${Math.random().toString(36).slice(2)}-abcdefgh` });
  expect(r.status).toBe(200);
  const [s] = await h.db.select().from(applySubmissions).where(eq(applySubmissions.reference, r.body.reference));
  return s.id;
}

/**
 * Two programs (eco-citizen from the seed, leadership-lab added here), one open call and one application each.
 * `lab` is an application manager limited to Leadership Lab; `labview` an applications viewer limited the same way.
 */
export async function twoPrograms() {
  const h = await makeApp();
  for (const [e, r] of [['admin@example.test', 'super_admin'], ['webadmin@example.test', 'website_admin'], ['mgr@example.test', 'application_manager'],
    ['rev@example.test', 'content_reviewer'], ['lab@example.test', 'application_manager'], ['labview@example.test', 'application_viewer'],
    ['editor@example.test', 'content_editor'], ['media@example.test', 'media_manager'], ['viewer@example.test', 'application_viewer']] as const) await addUser(h.db, e, r);
  await h.db.insert(projects).values({ slug: 'leadership-lab', name: 'Leadership Lab' });
  const mgr = await client(h.app, 'mgr@example.test'), rev = await client(h.app, 'rev@example.test');
  const eco = await openCall(h, mgr, rev, 'eco-2099', 'eco-citizen');
  const lab = await openCall(h, mgr, rev, 'lab-2099', 'leadership-lab');
  const sEco = await apply(h, 'eco-2099', 'eco.applicant@example.org', 'Eco Applicant');
  const sLab = await apply(h, 'lab-2099', 'lab.applicant@example.org', 'Lab Applicant');
  const [labProject] = await h.db.select().from(projects).where(eq(projects.slug, 'leadership-lab'));
  for (const email of ['lab@example.test', 'labview@example.test']) {
    const [u] = await h.db.select().from(users).where(eq(users.email, email));
    await h.db.insert(applyAccess).values({ userId: u.id, projectId: labProject.id });
  }
  return { h, mgr, rev, eco, lab, sEco, sLab, as: (email: string) => client(h.app, email) };
}

export const statusOf = async (h: H, id: string) => (await h.db.select().from(applySubmissions).where(eq(applySubmissions.id, id)))[0];
