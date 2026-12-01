// AFCD Apply → the applicant's status page: a private signed link in the receipt email; three steps only (Received →
// Under review → Decision); the decision shows only once its email has been sent; a wrong link learns nothing.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyDecisions, applySubmissions, users } from '../src/server/db/schema.ts';
import { saveMailSettings, setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { processQueue } from '../src/server/modules/apply/messages.ts';
import { statusToken } from '../src/server/modules/apply/status.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const pub = async (body: unknown) => { const r = await h!.app.request('/apply/v1/status', { method: 'POST', headers: { Origin: SITE, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; };

describe('apply: applicant status page', () => {
  beforeEach(async () => { h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); });

  it('links from the receipt, shows three steps, and the decision only after its email', async () => {
    const sent: SendInput[] = [];
    setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    const [u] = await h!.db.select().from(users).where(eq(users.email, 'mgr@afcd.test'));
    await saveMailSettings(h!.db, h!.cfg, { id: u.id, email: u.email }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
    const id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
    const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' }); await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' }); await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' });
    let token = '';
    const req = async (method: string, path: string, body?: unknown) => (await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })).json() as any;
    token = (await req('POST', '/calls/youth-2099/drafts', {})).token;
    await req('PUT', '/drafts/me', { rev: 1, lang: 'fr', answers: { full_name: 'Test', email: 'a@example.org', city: 'Ait Ourir', age: 25, motivation: 'Test motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true } });
    await req('POST', '/drafts/me/submit', { idempotencyKey: 'key-status-abcdefgh' });
    const [s] = await h!.db.select().from(applySubmissions);

    // the receipt carries the private link, with a button in the applicant's language
    (h!.cfg as { publicSiteUrl: string }).publicSiteUrl = 'https://afcd.test/';   // email buttons need https
    await processQueue(h!.db, h!.cfg);
    const receipt = sent.find((m) => m.to === 'a@example.org')!;
    const link = `apply-youth-2099.html#status=${statusToken(h!.cfg, s.id)}`;
    expect(`${receipt.text}\n${receipt.html ?? ''}`).toContain(`https://afcd.test/${link}`);
    expect(`${receipt.text}\n${receipt.html ?? ''}`).toContain('Suivre ma candidature');

    const t = statusToken(h!.cfg, s.id);
    expect((await pub({ token: t })).body).toMatchObject({ reference: s.reference, step: 'received', outcome: null, title: { en: 'Youth Programme 2099' }, lang: 'fr' });
    expect((await pub({ token: `${s.id}.${'x'.repeat(32)}` })).status).toBe(404);   // tampered
    expect((await pub({ token: 'nonsense' })).status).toBe(404);
    // eligibility, review, shortlist all read "Under review"
    for (const st of ['eligibility_review', 'shortlisted', 'interview'] as const) {
      await h!.db.update(applySubmissions).set({ status: st }).where(eq(applySubmissions.id, s.id));
      expect((await pub({ token: t })).body.step).toBe('review');
    }
    // approved "Selected" but the email not sent yet: still "Under review"
    await h!.db.update(applySubmissions).set({ status: 'selected' }).where(eq(applySubmissions.id, s.id));
    const [d] = await h!.db.insert(applyDecisions).values({ submissionId: s.id, callId: id, outcome: 'selected', reason: 'Strong', proposedBy: u.id, status: 'approved', decidedBy: u.id, decidedAt: new Date() }).returning();
    expect((await pub({ token: t })).body).toMatchObject({ step: 'review', outcome: null });
    await h!.db.update(applyDecisions).set({ notifiedAt: new Date() }).where(eq(applyDecisions.id, d.id));
    expect((await pub({ token: t })).body).toMatchObject({ step: 'decision', outcome: 'selected' });
    // a deleted application: the link stops working
    await h!.db.update(applySubmissions).set({ deletedAt: new Date() }).where(eq(applySubmissions.id, s.id));
    expect((await pub({ token: t })).status).toBe(404);
  });
});
