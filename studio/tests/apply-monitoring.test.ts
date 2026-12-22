// AFCD Apply → intake monitoring (0047): a call's target, pace and forecast; alert emails to chosen Studio users who can
// see the call, with counts only, sent when due and never twice too soon.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyCalls, applySubmissions, auditLog, projects, users } from '../src/server/db/schema.ts';
import { saveMailSettings, setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { runAlerts } from '../src/server/modules/apply/monitor.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
type C = Awaited<ReturnType<typeof client>>;

async function openCall(mgr: C, rev: C) {
  const r = await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', projectSlug: 'leadership-lab', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' });
  const id = r.body.id as string;
  const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
  await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
  await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' });
  await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
  expect((await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' })).body.status).toBe('open');
  await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
  return id;
}
async function apply(email: string) {
  let token = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  token = (await req('POST', '/calls/youth-2099/drafts', {})).body.token;
  await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: 'Test Applicant', email, city: 'Ait Ourir', age: 25, motivation: 'Test motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true } });
  expect((await req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` })).status).toBe(200);
}
const idOf = async (email: string) => (await h!.db.select().from(users).where(eq(users.email, email)))[0].id;

describe('apply: intake monitoring', () => {
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'admin@afcd.test', 'super_admin'); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    await addUser(h.db, 'view@afcd.test', 'application_viewer'); await addUser(h.db, 'other@afcd.test', 'application_viewer'); await addUser(h.db, 'editor@afcd.test', 'content_editor');
    await h.db.insert(projects).values([{ slug: 'leadership-lab', name: 'Leadership Lab' }, { slug: 'green-schools', name: 'Green Schools' }]);
  });

  it('shows intake against a target and checks who may change it and who may get alerts', async () => {
    const admin = await client(h!.app, 'admin@afcd.test'), mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
    const id = await openCall(mgr, rev);
    await h!.db.update(applyCalls).set({ places: 10 }).where(eq(applyCalls.id, id));
    for (const e of ['a@example.org', 'b@example.org', 'c@example.org']) await apply(e);

    const view = await client(h!.app, 'view@afcd.test');
    const seen = (await view.get(`/apply/calls/${id}/monitoring`)).body;
    expect(seen.people).toBeNull();                                   // a viewer sees intake, not who could get alerts
    expect(seen.intake).toMatchObject({ total: 3, week: 3, open: true, target: null, suggested: 30, state: 'none' });
    expect(seen.intake.pace).toBeGreaterThan(0);
    expect(seen.intake.forecast).toBeGreaterThan(3);
    expect((await view.put(`/apply/calls/${id}/monitoring`, { target: 30, recipients: [], weekly: false, behind: false })).status).toBe(403);

    const people = (await mgr.get(`/apply/calls/${id}/monitoring`)).body.people.map((p: { email: string }) => p.email);
    expect(people).toContain('view@afcd.test'); expect(people).not.toContain('editor@afcd.test');   // anyone who sees applications can be chosen (S-03: not content editors); nobody gets alerts unless chosen
    // limited to another program: cannot be chosen for this call
    const [green] = await h!.db.select().from(projects).where(eq(projects.slug, 'green-schools'));
    await admin.put(`/apply/access/${await idOf('other@afcd.test')}`, { projectIds: [green.id] });
    expect((await mgr.get(`/apply/calls/${id}/monitoring`)).body.people.map((p: { email: string }) => p.email)).not.toContain('other@afcd.test');
    expect((await mgr.put(`/apply/calls/${id}/monitoring`, { target: 30, recipients: [await idOf('other@afcd.test')], weekly: true, behind: false })).status).toBe(422);
    expect((await mgr.put(`/apply/calls/${id}/monitoring`, { target: null, recipients: [await idOf('view@afcd.test')], weekly: false, behind: true })).body.error).toContain('Set a target first');
    expect((await mgr.put(`/apply/calls/${id}/monitoring`, { target: 30, recipients: [], weekly: true, behind: false })).body.error).toContain('at least one person');

    expect((await mgr.put(`/apply/calls/${id}/monitoring`, { target: 1000, recipients: [], weekly: false, behind: false })).body.intake.state).toBe('on_track');   // decades to go
    await h!.db.update(applyCalls).set({ closesAt: new Date(Date.now() + 5 * 864e5) }).where(eq(applyCalls.id, id));
    const saved = (await mgr.put(`/apply/calls/${id}/monitoring`, { target: 1000, recipients: [await idOf('view@afcd.test')], weekly: true, behind: true })).body;
    expect(saved.settings).toMatchObject({ target: 1000, weekly: true, behind: true });
    expect(saved.intake.state).toBe('behind');
    expect(saved.intake.neededPerDay).toBeGreaterThan(0);
    expect((await mgr.put(`/apply/calls/${id}/monitoring`, { target: 2, recipients: [await idOf('view@afcd.test')], weekly: true, behind: true })).body.intake.state).toBe('reached');
    expect((await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.monitoring'))).length).toBe(3);
  });

  it('sends the weekly summary on Monday morning and the behind-target warning near the deadline, counts only, not twice', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
    const id = await openCall(mgr, rev);
    await apply('secret-person@example.org');
    const sent: SendInput[] = [];
    setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    const [u] = await h!.db.select().from(users).where(eq(users.email, 'admin@afcd.test'));
    await saveMailSettings(h!.db, h!.cfg, { id: u.id, email: u.email }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
    await mgr.put(`/apply/calls/${id}/monitoring`, { target: 500, recipients: [await idOf('view@afcd.test')], weekly: true, behind: true });

    const tuesday = new Date('2099-01-20T10:00:00Z');                 // far from the deadline, not a Monday: nothing
    expect(await runAlerts(h!.db, h!.cfg, tuesday)).toBe(0);
    const monday = new Date('2099-01-19T09:00:00Z');                  // 10:00 in Morocco
    expect(await runAlerts(h!.db, h!.cfg, monday)).toBe(1);
    expect(await runAlerts(h!.db, h!.cfg, new Date('2099-01-19T12:00:00Z'))).toBe(0);   // already sent this week
    expect(sent[0].to).toBe('view@afcd.test');
    expect(sent[0].subject).toContain('weekly applications summary');
    expect(sent[0].text).toContain('Applications: 1 of 500 (target)');
    expect(sent[0].text).not.toContain('secret-person');               // no personal data
    // two weeks before the deadline, far below target: the warning, then not again for three days
    const near = new Date('2099-02-05T10:00:00Z');
    expect(await runAlerts(h!.db, h!.cfg, near)).toBe(1);
    expect(sent[1].subject).toContain('behind its intake target');
    expect(await runAlerts(h!.db, h!.cfg, new Date('2099-02-06T10:00:00Z'))).toBe(0);
    expect(await runAlerts(h!.db, h!.cfg, new Date('2099-02-08T11:00:00Z'))).toBe(1);
    expect((await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.alert_sent'))).length).toBe(3);
    // the test email goes to the person asking only
    expect((await mgr.post(`/apply/calls/${id}/monitoring/test`)).body).toEqual({ ok: true, to: 'mgr@afcd.test' });
    expect(sent.at(-1)!.to).toBe('mgr@afcd.test');
    void applySubmissions;
  });
});
