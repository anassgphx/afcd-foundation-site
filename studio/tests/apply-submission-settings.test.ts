// AFCD Apply, how a call takes applications (0042): an optional maximum, one application per email address, and
// changes to a submitted application until the deadline through a single-use link sent to the address it was made with.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyCalls, applyDrafts, applySubmissionEvents, applySubmissions, auditLog, users } from '../src/server/db/schema.ts';
import { setSender, saveMailSettings, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { purgeExpiredDrafts } from '../src/server/modules/apply/applicant.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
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

describe('apply: how a call takes applications', () => {
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'scorer@afcd.test', 'application_reviewer');
  });

  it('lets only call managers change the settings, checks them, and records each change', async () => {
    const { id, mgr } = await openCall();
    const scorer = await client(h!.app, 'scorer@afcd.test');
    expect((await scorer.put(`/apply/calls/${id}/submission-settings`, { maxApplications: 2, onePerEmail: true, allowEdits: true })).status).toBe(403);
    expect((await mgr.put(`/apply/calls/${id}/submission-settings`, { maxApplications: 0, onePerEmail: true, allowEdits: true })).status).toBe(422);
    const r = await mgr.put(`/apply/calls/${id}/submission-settings`, { maxApplications: 2, onePerEmail: false, allowEdits: false });
    expect(r.body).toEqual({ maxApplications: 2, onePerEmail: false, allowEdits: false });
    expect((await mgr.get(`/apply/calls/${id}`)).body).toMatchObject({ maxApplications: 2, onePerEmail: false, allowEdits: false });
    const a = await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.submission_settings'));
    expect(a[0].summary).toContain('at most 2 applications');
  });

  it('stops taking applications at the maximum, and says so', async () => {
    const { id, mgr } = await openCall();
    await mgr.put(`/apply/calls/${id}/submission-settings`, { maxApplications: 2, onePerEmail: false, allowEdits: false });
    const waiting = pub(); waiting.set((await waiting.req('POST', '/calls/youth-2099/drafts', {})).body.token);   // started before the call filled up
    expect((await apply('a@example.org')).status).toBe(200);
    expect((await apply('b@example.org')).status).toBe(200);
    expect((await pub().req('GET', '/calls/youth-2099')).body.call.state).toBe('full');
    const third = await apply('c@example.org');
    expect(third.status).toBe(409); expect(third.body.error).toContain('as many applications');
    await waiting.req('PUT', '/drafts/me', { rev: 1, answers: ANSWERS('d@example.org') });
    expect((await waiting.req('POST', '/drafts/me/submit', { idempotencyKey: 'key-waiting-abcdefgh1234' })).status).toBe(409);
    expect(await h!.db.select().from(applySubmissions)).toHaveLength(2);
    // raising the maximum opens the form again
    await mgr.put(`/apply/calls/${id}/submission-settings`, { maxApplications: null, onePerEmail: false, allowEdits: false });
    expect((await pub().req('GET', '/calls/youth-2099')).body.call.state).toBe('open');
  });

  it('refuses a second application from the same email, in the applicant’s language, but not after a withdrawal', async () => {
    const { id, mgr } = await openCall();
    expect((await apply('same@example.org')).status).toBe(200);
    expect((await apply('Same@Example.org')).status).toBe(200);            // off by default
    await mgr.put(`/apply/calls/${id}/submission-settings`, { maxApplications: null, onePerEmail: true, allowEdits: false });
    const dup = await apply('SAME@example.org');
    expect(dup.status).toBe(409);
    expect(dup.body.details[0]).toMatchObject({ path: 'duplicate' });
    expect(dup.body.details[0].messages.fr).toContain('déjà été reçue');
    expect((await apply('other@example.org')).status).toBe(200);
    await h!.db.update(applySubmissions).set({ status: 'withdrawn' }).where(eq(applySubmissions.applicantEmail, 'same@example.org'));
    expect((await apply('same@example.org')).status).toBe(200);
  });

  it('lets an applicant change a submitted application through a link sent to their own address, until the deadline', async () => {
    const { id, mgr } = await openCall();
    const sent: SendInput[] = [];
    setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    const [mgrUser] = await h!.db.select().from(users).where(eq(users.email, 'mgr@afcd.test'));
    await saveMailSettings(h!.db, h!.cfg, { id: mgrUser.id, email: 'mgr@afcd.test' },
      { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
    const ref = (await apply('me@example.org')).body.reference as string;
    const ask = (email: string, reference = ref) => pub().req('POST', '/calls/youth-2099/edit-link', { email, reference });

    expect((await ask('me@example.org')).status).toBe(409);                 // the call does not allow changes yet
    await mgr.put(`/apply/calls/${id}/submission-settings`, { maxApplications: null, onePerEmail: false, allowEdits: true });
    expect((await pub().req('GET', '/calls/youth-2099')).body.call.allowEdits).toBe(true);

    // a wrong address or reference gets the same answer, and no email
    expect((await ask('someone@example.org')).body).toEqual({ ok: true, expiresInHours: 72 });
    expect((await ask('me@example.org', 'AFCD-2099-999-0001')).body).toEqual({ ok: true, expiresInHours: 72 });
    expect(sent).toHaveLength(0);
    expect((await ask('ME@example.org', ref.toLowerCase())).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('me@example.org');
    const link = /#resume=([A-Za-z0-9_-]{43})/.exec(`${sent[0].text}`)![1];

    const p = pub();
    const opened = await p.req('POST', '/resume', { token: link });
    expect(opened.status).toBe(200);
    expect(opened.body.draft.editing).toEqual({ reference: ref });
    expect(opened.body.draft.answers.city).toBe('Ait Ourir');
    expect((await pub().req('POST', '/resume', { token: link })).status).toBe(404);   // single use
    p.set(opened.body.token);
    const changed = { ...ANSWERS('me@example.org', 'Tahannaout') };
    expect((await p.req('PUT', '/drafts/me', { rev: opened.body.draft.rev, answers: changed })).status).toBe(200);
    // nothing changes for staff until the changes are submitted
    expect((await h!.db.select().from(applySubmissions).where(eq(applySubmissions.reference, ref)))[0].answers).toMatchObject({ city: 'Ait Ourir' });
    const done = await p.req('POST', '/drafts/me/submit', { idempotencyKey: 'key-edit-abcdefgh12345' });
    expect(done.body).toMatchObject({ reference: ref, edited: true });
    const [s] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.reference, ref));
    expect(s.answers).toMatchObject({ city: 'Tahannaout' });
    expect(await h!.db.select().from(applySubmissions)).toHaveLength(1);     // the same application, not a second one
    const ev = (await h!.db.select().from(applySubmissionEvents).where(eq(applySubmissionEvents.submissionId, s.id))).find((e) => e.kind === 'edited')!;
    expect(ev.meta).toMatchObject({ fields: ['city'], previous: { city: 'Ait Ourir' } });
    expect((await p.req('PUT', '/drafts/me', { rev: 99, answers: changed })).status).toBe(404);   // the link's session is over

    // once review has moved on, or the call stops allowing changes, no new link opens it
    await h!.db.update(applySubmissions).set({ status: 'shortlisted' }).where(eq(applySubmissions.id, s.id));
    await ask('me@example.org');
    expect(sent).toHaveLength(1);
    const audits = (await h!.db.select().from(auditLog)).filter((a) => a.action.startsWith('apply.edit_link') || a.action === 'apply.submission.edited').map((a) => a.summary).join(' ');
    expect(audits).not.toContain('me@example.org');
  });

  it('gives an unfinished change back to the application when the link’s time runs out', async () => {
    const { id, mgr } = await openCall();
    const sent: SendInput[] = [];
    setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    const [mgrUser] = await h!.db.select().from(users).where(eq(users.email, 'mgr@afcd.test'));
    await saveMailSettings(h!.db, h!.cfg, { id: mgrUser.id, email: 'mgr@afcd.test' },
      { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
    await mgr.put(`/apply/calls/${id}/submission-settings`, { maxApplications: 1, onePerEmail: false, allowEdits: true });
    const ref = (await apply('me@example.org')).body.reference as string;
    await pub().req('POST', '/calls/youth-2099/edit-link', { email: 'me@example.org', reference: ref });
    const p = pub();
    const opened = await p.req('POST', '/resume', { token: /#resume=([A-Za-z0-9_-]{43})/.exec(`${sent[0].text}`)![1] });
    expect(opened.status).toBe(200);                                         // a full call still accepts changes
    const [d] = await h!.db.select().from(applyDrafts).where(eq(applyDrafts.status, 'editing'));
    await purgeExpiredDrafts(h!.db, h!.cfg, new Date(d.expiresAt.getTime() + 1000));
    const [after] = await h!.db.select().from(applyDrafts).where(eq(applyDrafts.id, d.id));
    expect(after.status).toBe('submitted');
    expect((await h!.db.select().from(applySubmissions))[0].answers).toMatchObject({ city: 'Ait Ourir' });
    expect((await h!.db.select().from(applyCalls))[0].allowEdits).toBe(true);
  });
});
