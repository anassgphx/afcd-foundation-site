// Audit 2026-12 regressions (docs/audit-2026-12.md). Each test reproduces one finding:
//  A-01 the program guard must check ids in a JSON body even when the request does not say it is JSON;
//  A-02 a proposed decision cannot be approved once its application has left the decidable stages (e.g. withdrawn);
//  A-03 a queued decision email is not sent if its decision no longer stands (reopened / withdrawn).
// No real email is sent: the sender is replaced by a fake that records messages.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyDecisions, applyMessages, applySubmissions, projects, users } from '../src/server/db/schema.ts';
import { saveMailSettings, setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { processQueue } from '../src/server/modules/apply/messages.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
let sent: SendInput[] = [];
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
type Client = Awaited<ReturnType<typeof client>>;

async function openCall(mgr: Client, rev: Client, slug: string, projectSlug: string | null) {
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

describe('audit 2026-12: Apply regressions', () => {
  beforeEach(async () => {
    sent = [];
    setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    h = await makeApp();
    for (const [e, r] of [['admin@afcd.test', 'super_admin'], ['mgr@afcd.test', 'application_manager'], ['mgr2@afcd.test', 'application_manager'], ['rev@afcd.test', 'content_reviewer'], ['lab@afcd.test', 'application_manager']] as const) await addUser(h.db, e, r);
    await h.db.insert(projects).values({ slug: 'leadership-lab', name: 'Leadership Lab' });
  });
  const smtpOn = async () => {
    const [u] = await h!.db.select().from(users).where(eq(users.email, 'mgr@afcd.test'));
    await saveMailSettings(h!.db, h!.cfg, { id: u.id, email: u.email }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
  };

  it('A-01: a program-limited manager cannot reach another program by sending JSON without the JSON content type', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test'), admin = await client(h!.app, 'admin@afcd.test');
    await openCall(mgr, rev, 'lab-2099', 'leadership-lab');
    await openCall(mgr, rev, 'eco-2099', 'eco-citizen');
    const sEco = await apply('eco-2099', 'eco@example.org');
    const [labUser] = await h!.db.select().from(users).where(eq(users.email, 'lab@afcd.test'));
    const [labProject] = await h!.db.select().from(projects).where(eq(projects.slug, 'leadership-lab'));
    expect((await admin.put(`/apply/access/${labUser.id}`, { projectIds: [labProject.id] })).status).toBe(200);
    const L = await client(h!.app, 'lab@afcd.test');
    const body = { ids: [sEco], to: 'withdrawn', reason: 'Not mine to change', confirm: 1 };
    // with the JSON content type the guard refuses (as before)
    expect((await L.post('/apply/submissions/bulk-status', body)).status).toBe(404);
    // the same JSON sent as text/plain must be refused too, and nothing may change
    const r = await L.raw('POST', '/apply/submissions/bulk-status', body, { 'Content-Type': 'text/plain' });
    expect(r.status).toBe(404);
    const [s] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.id, sEco));
    expect(s.status).toBe('submitted');
    // and without any content type
    const r2 = await h!.app.request('/studio/api/apply/submissions/bulk-status', { method: 'POST', headers: { Cookie: L.cookie, Origin: 'http://localhost:4400', 'X-CSRF-Token': L.csrf }, body: JSON.stringify(body) });
    expect([403, 404]).toContain(r2.status);
    expect((await h!.db.select().from(applySubmissions).where(eq(applySubmissions.id, sEco)))[0].status).toBe('submitted');
  });

  it('A-02: a proposed decision cannot be approved after its application was withdrawn', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test'), m2 = await client(h!.app, 'mgr2@afcd.test');
    const callId = await openCall(mgr, rev, 'youth-2099', null);
    const sid = await apply('youth-2099', 'one@example.org');
    expect((await mgr.post('/apply/decisions', { ids: [sid], outcome: 'selected', reason: 'Strong fit', confirm: 1 })).body.proposed).toBe(1);
    expect((await mgr.post(`/apply/submissions/${sid}/status`, { to: 'withdrawn', reason: 'The applicant withdrew' })).status).toBe(200);
    const [d] = (await mgr.get(`/apply/decisions?call=${callId}&status=proposed`)).body as { id: string }[];
    const r = await m2.post('/apply/decisions/decide', { ids: [d.id], approve: true, confirm: 1 });
    expect(r.status).toBe(409);
    const [s] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.id, sid));
    expect(s.status).toBe('withdrawn');
  });

  it('A-03: a queued decision email is cancelled, not sent, when the decision no longer stands', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test'), m2 = await client(h!.app, 'mgr2@afcd.test');
    const callId = await openCall(mgr, rev, 'youth-2099', null);
    const sid = await apply('youth-2099', 'two@example.org');
    await mgr.post('/apply/decisions', { ids: [sid], outcome: 'selected', reason: 'Strong fit', confirm: 1 });
    const [p] = (await mgr.get(`/apply/decisions?call=${callId}&status=proposed`)).body as { id: string }[];
    expect((await m2.post('/apply/decisions/decide', { ids: [p.id], approve: true, confirm: 1 })).status).toBe(200);
    // queued while email sending is not set up yet: the message waits
    expect((await mgr.post('/apply/messages/decisions', { callId, decisionIds: [p.id], confirm: 1 })).body.queued).toBe(1);
    // the decision is reopened before the email leaves
    expect((await mgr.post(`/apply/submissions/${sid}/status`, { to: 'under_evaluation', reason: 'Reopened after an appeal' })).status).toBe(200);
    expect((await h!.db.select().from(applyDecisions).where(eq(applyDecisions.id, p.id)))[0].status).toBe('withdrawn');
    await smtpOn();
    await processQueue(h!.db, h!.cfg);
    expect(sent).toHaveLength(0);
    const [m] = await h!.db.select().from(applyMessages).where(eq(applyMessages.decisionId, p.id));
    expect(m.status).toBe('cancelled');
    expect(m.lastError).toMatch(/decision/i);
    expect((await h!.db.select().from(applyDecisions).where(eq(applyDecisions.id, p.id)))[0].notifiedAt).toBeNull();
  });
});

import { pageTitle } from '../src/server/modules/apply/render.ts';
describe('audit 2026-12: Apply page title', () => {
  it('W-02: does not repeat the brand when the SEO title already names AFCD', () => {
    expect(pageTitle({ seoTitle: 'Apply to Youth-Green Inno-Hub | AFCD Foundation', title: 'Youth-Green Inno-Hub' })).toBe('Apply to Youth-Green Inno-Hub | AFCD Foundation');
    expect(pageTitle({ seoTitle: 'Green jobs for young people', title: 'Inno-Hub' })).toBe('Green jobs for young people · Apply · AFCD Foundation');
    expect(pageTitle({ seoTitle: '', title: 'Inno-Hub' })).toBe('Inno-Hub · Apply · AFCD Foundation');
    expect(pageTitle({ seoTitle: null, title: 'Line\nbreak <b>' })).toBe('Line break  b · Apply · AFCD Foundation');
  });
});
