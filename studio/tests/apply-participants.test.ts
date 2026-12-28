// AFCD Apply → a call's participants: the applicants with an approved "Selected" decision (and the waiting list), taken
// from their applications; exported through the audited export, and printing recorded too. Never sensitive answers.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client, ORIGIN } from './helpers.ts';
import { applySubmissions, auditLog } from '../src/server/db/schema.ts';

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

describe('apply: participants', () => {
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'viewer@afcd.test', 'application_viewer');
  });

  it('lists the selected applicants by name, with the waiting list apart, and answers written as labels', async () => {
    const { id, mgr } = await openCall();
    for (const e of ['zara@example.org', 'adam@example.org', 'wait@example.org', 'no@example.org']) expect((await apply(e)).status).toBe(200);
    const set = async (email: string, status: string, name: string) => h!.db.update(applySubmissions).set({ status: status as 'selected', applicantName: name }).where(eq(applySubmissions.applicantEmail, email));
    await set('zara@example.org', 'selected', 'Zara Amrani'); await set('adam@example.org', 'selected', 'Adam Idrissi'); await set('wait@example.org', 'waitlisted', 'Wafae Lahlou');
    const r = await mgr.get(`/apply/calls/${id}/participants`);
    expect(r.status).toBe(200);
    expect(r.body.selected.map((p: { name: string }) => p.name)).toEqual(['Adam Idrissi', 'Zara Amrani']);
    expect(r.body.waitlisted.map((p: { name: string }) => p.name)).toEqual(['Wafae Lahlou']);
    expect(r.body.selected[0].values.availability).toBe('Saturday');            // the option's label, not its value
    expect(r.body.columns.some((c: { type?: string }) => c.type === 'file')).toBe(false);
    expect(r.body.columns.find((c: { key: string }) => c.key === 'full_name')).toBeTruthy();
    // a viewer may read the list but not export or print it
    const viewer = await client(h!.app, 'viewer@afcd.test');
    expect((await viewer.get(`/apply/calls/${id}/participants`)).status).toBe(200);
    expect((await viewer.post(`/apply/calls/${id}/participants/printed`, { count: 2, columns: [], waitlist: false })).status).toBe(403);
  });

  it('exports and prints the list, each recorded in the audit log', async () => {
    const { id, mgr } = await openCall();
    for (const e of ['a@example.org', 'b@example.org']) await apply(e);
    await h!.db.update(applySubmissions).set({ status: 'selected' }).where(eq(applySubmissions.applicantEmail, 'a@example.org'));
    const res = await h!.app.request(`/studio/api/apply/calls/${id}/responses/export`, { method: 'POST', headers: { Cookie: mgr.cookie, Origin: ORIGIN, 'X-CSRF-Token': mgr.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'csv', kind: 'participants', keys: ['$reference', '$name', '$email', 'city'], statuses: ['selected'], sort: { key: '$name', dir: 'asc' } }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toMatch(/-participants-\d{4}-\d{2}-\d{2}\.csv/);
    const csv = await res.text();
    expect(csv).toContain('a@example.org'); expect(csv).not.toContain('b@example.org');
    expect((await mgr.post(`/apply/calls/${id}/participants/printed`, { count: 1, columns: ['Town or city'], waitlist: false })).status).toBe(200);
    const log = (await h!.db.select().from(auditLog)).map((a) => a.summary);
    expect(log.some((s) => s.startsWith('Exported the participant list'))).toBe(true);
    expect(log.some((s) => s.startsWith('Printed the participant list') && s.includes('1 person'))).toBe(true);
  });

  it('exports only the people the list’s filter shows, one person of a team included', async () => {
    const { id, mgr } = await openCall();
    for (const e of ['a@example.org', 'b@example.org']) await apply(e);
    await h!.db.update(applySubmissions).set({ status: 'selected' });
    const mate = { key: 't1', name: 'Mate One', email: 'mate@example.org', phone: '0600000000', age: '18 to 25', source: 'form' as const };
    await h!.db.update(applySubmissions).set({ team: [mate] }).where(eq(applySubmissions.applicantEmail, 'a@example.org'));
    const list = (await mgr.get(`/apply/calls/${id}/participants`)).body.selected as { id: string; email: string; lists: Record<string, string[]> }[];
    expect(list[0].lists.availability).toEqual(['Saturday']);
    const lead = list.find((p) => p.email === 'a@example.org')!.id;
    const send = (extra: object) => mgr.raw('POST', `/apply/calls/${id}/responses/export`, { format: 'csv', kind: 'participants', keys: ['$reference', '$name', '$email'], sort: { key: '$name', dir: 'asc' }, ids: [lead], ...extra });
    const res = await h!.app.request(`/studio/api/apply/calls/${id}/responses/export`, { method: 'POST', headers: { Cookie: mgr.cookie, Origin: ORIGIN, 'X-CSRF-Token': mgr.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'csv', kind: 'participants', keys: ['$reference', '$name', '$email'], sort: { key: '$name', dir: 'asc' }, ids: [lead], people: [`${lead}:t1`] }) });
    const csv = await res.text(); expect(csv).toContain('mate@example.org'); expect(csv).not.toContain('a@example.org'); expect(csv).not.toContain('b@example.org');
    expect((await send({ people: [`${lead}:gone`] })).status).toBe(409);                       // someone who has left the team
    expect((await send({ kind: 'applications', people: [`${lead}:`] })).status).toBe(422);
    expect((await h!.db.select().from(auditLog)).some((a) => a.summary.includes('1 of 2 people, chosen with the list’s filter'))).toBe(true);
  });
});
