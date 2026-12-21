// AFCD Apply → the faults found by the code review of 10 December 2026, one test each. All data is fake; no email is sent.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyAccess, applyAssignments, applyDrafts, applyFormVersions, applyMessages, applyReminders, applySubmissions, projects, users } from '../src/server/db/schema.ts';
import { setSender, saveMailSettings, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { purgeExpiredDrafts } from '../src/server/modules/apply/applicant.ts';
import { runReminders } from '../src/server/modules/apply/reminders.ts';
import { processQueue } from '../src/server/modules/apply/messages.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
const DAY = 864e5;
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const ANSWERS = (email: string) => ({ full_name: 'Test Applicant', email, city: 'Ait Ourir', age: 25, motivation: 'Test motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true });
const RUBRIC = [{ id: 'motivation', label: 'Motivation', weight: 100, min: 1, max: 5 }];

describe('apply: review fixes', () => {
  let sent: SendInput[], id: string, mgr: Awaited<ReturnType<typeof client>>, ids: Record<string, string>;
  beforeEach(async () => {
    h = await makeApp();
    for (const [e, r] of [['mgr@afcd.test', 'application_manager'], ['mgr2@afcd.test', 'application_manager'], ['rev@afcd.test', 'content_reviewer'], ['r1@afcd.test', 'application_reviewer'], ['r2@afcd.test', 'application_reviewer']] as const) await addUser(h.db, e, r);
    ids = Object.fromEntries((await h.db.select().from(users)).map((u) => [u.email, u.id]));
    sent = []; setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    await saveMailSettings(h.db, h.cfg, { id: ids['mgr@afcd.test'], email: 'mgr@afcd.test' }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
    mgr = await client(h.app, 'mgr@afcd.test'); const rev = await client(h.app, 'rev@afcd.test');
    id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' }); await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' });
    await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
  });
  function pub() {
    let token = '';
    const req = async (method: string, path: string, body?: unknown) => {
      const r = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: 'http://localhost:4321', 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json().catch(() => null) as any };
    };
    return { req, set: (t: string) => { token = t; } };
  }
  async function start(answers: Record<string, unknown> | null, lang = 'en') {
    const p = pub(); const s = await p.req('POST', '/calls/youth-2099/drafts', { lang }); p.set(s.body.token);
    if (answers) expect((await p.req('PUT', '/drafts/me', { rev: 1, answers })).status).toBe(200);
    return { ...p, id: s.body.draft.id as string };
  }
  let n = 0;
  async function apply(email: string, lang = 'en') {
    const p = await start(ANSWERS(email), lang);
    const r = await p.req('POST', '/drafts/me/submit', { idempotencyKey: `review-fix-key-${n++}-abcdefgh` });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    return (await h!.db.select().from(applySubmissions).where(eq(applySubmissions.reference, r.body.reference)))[0];
  }
  const draft = async (x: string) => (await h!.db.select().from(applyDrafts).where(eq(applyDrafts.id, x)))[0];
  const messages = () => h!.db.select().from(applyMessages);

  it('keeps a draft until the deadline once a reminder is promised, whatever is saved later', async () => {
    const close = new Date('2099-02-15T00:00:00Z').getTime();
    const a = await start({ full_name: 'Someone' }), b = await start({ full_name: 'Someone else' });
    await a.req('POST', '/drafts/me/resume-link', { email: 'a@example.org', remind: true });
    await b.req('POST', '/drafts/me/resume-link', { email: 'b@example.org' });
    expect((await draft(a.id)).expiresAt.getTime()).toBeGreaterThan(close);
    await a.req('PUT', '/drafts/me', { rev: 2, answers: { full_name: 'Someone', city: 'Ait Ourir' } });
    expect((await draft(a.id)).expiresAt.getTime()).toBeGreaterThan(close);
    await purgeExpiredDrafts(h!.db, h!.cfg, new Date(Date.now() + 40 * DAY));
    expect(await draft(a.id)).toBeTruthy(); expect(await draft(b.id)).toBeUndefined();
    sent.length = 0;
    expect((await runReminders(h!.db, h!.cfg, new Date('2099-02-14T10:00:00Z'))).sent).toBe(1);
    expect(sent[0].to).toBe('a@example.org');
  });

  it('also keeps drafts whose reminder was promised before, and opening a link counts as activity', async () => {
    const a = await start({ full_name: 'Someone' });
    await h!.db.insert(applyReminders).values({ draftId: a.id, email: 'a@example.org', consentAt: new Date() });
    await runReminders(h!.db, h!.cfg);
    expect((await draft(a.id)).expiresAt.getUTCFullYear()).toBe(2099);
    const b = await start({ full_name: 'Someone else' });
    await h!.db.update(applyDrafts).set({ expiresAt: new Date(Date.now() + DAY) }).where(eq(applyDrafts.id, b.id));
    await b.req('POST', '/drafts/me/resume-link', { email: 'b@example.org' });
    expect((await pub().req('POST', '/resume', { token: /#resume=([A-Za-z0-9_-]{43})/.exec(sent.at(-1)!.text)![1] })).status).toBe(200);
    expect((await draft(b.id)).expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
  });

  it('counts the same drafts everywhere: not those of people who only opened the form', async () => {
    await start(null); await start({ full_name: 'Someone' });
    expect((await mgr.get(`/apply/submissions/counts?call=${id}`)).body.drafts).toBe(1);
    expect((await mgr.get('/apply/submissions/by-call')).body[id].drafts).toBe(1);
    expect((await mgr.get(`/apply/calls/${id}/analytics/funnel`)).body.drafts).toBe(1);
    expect(JSON.stringify((await mgr.get('/apply/intake')).body)).toContain('"drafts":1');
  });

  it('gives each application its own number after one is erased', async () => {
    await apply('a@example.org'); const b = await apply('b@example.org'); const c = await apply('c@example.org');
    await h!.db.delete(applySubmissions).where(eq(applySubmissions.id, b.id));
    const d = await apply('d@example.org');
    expect(c.reference).toMatch(/-0003$/); expect(d.reference).toMatch(/-0004$/);
  });

  it('writes the link emails in the applicant’s language', async () => {
    const a = await start({ full_name: 'Someone' }, 'fr');
    await a.req('POST', '/drafts/me/resume-link', { email: 'a@example.org' });
    expect(sent.at(-1)!.subject).toBe('Continuez votre candidature : Youth Programme 2099');
    expect(sent.at(-1)!.text).toContain('72 heures'); expect(sent.at(-1)!.text).not.toMatch(/\{[trhu]\}/);
    await mgr.put(`/apply/calls/${id}/submission-settings`, { maxApplications: null, onePerEmail: false, allowEdits: true });
    const s = await apply('b@example.org', 'ar');
    await pub().req('POST', '/calls/youth-2099/edit-link', { email: 'b@example.org', reference: s.reference });
    expect(sent.at(-1)!.subject).toMatch(/^عدّل طلبك/); expect(sent.at(-1)!.text).toContain(s.reference); expect(sent.at(-1)!.text).toContain('#resume=');
  });

  it('keeps a staff correction when the applicant submits changes started before it', async () => {
    await mgr.put(`/apply/calls/${id}/submission-settings`, { maxApplications: null, onePerEmail: false, allowEdits: true });
    const s = await apply('typo@example.org');
    await pub().req('POST', '/calls/youth-2099/edit-link', { email: 'typo@example.org', reference: s.reference });
    const p = pub(); const o = await p.req('POST', '/resume', { token: /#resume=([A-Za-z0-9_-]{43})/.exec(sent.at(-1)!.text)![1] });
    p.set(o.body.token);
    expect((await mgr.post(`/apply/submissions/${s.id}/applicant`, { email: 'right@example.org', reason: 'Typo' })).status).toBe(200);
    expect((await p.req('PUT', '/drafts/me', { rev: o.body.draft.rev, answers: ANSWERS('typo@example.org') })).status).toBe(409);   // the open window must reload
    expect((await p.req('POST', '/drafts/me/submit', { idempotencyKey: 'review-fix-resubmit-1234' })).status).toBeLessThan(300);
    expect((await h!.db.select().from(applySubmissions).where(eq(applySubmissions.id, s.id)))[0].applicantEmail).toBe('right@example.org');
  });

  async function rubric() {
    await mgr.put(`/apply/calls/${id}/rubric`, { criteria: RUBRIC, settings: { mode: 'single', reviewersPerApplication: 1, blind: true, disagreementPoints: 20 }, rev: 0 });
    await mgr.post(`/apply/calls/${id}/rubric/publish`);
  }
  const assign = (sub: string, who: string[]) => mgr.post(`/apply/calls/${id}/assignments`, { submissionIds: [sub], reviewerIds: who.map((w) => ids[w]) });

  it('shows reviewers names and files, even under a rubric published as blind', async () => {
    await rubric(); const s = await apply('a@example.org');
    const [v] = await h!.db.select().from(applyFormVersions).where(eq(applyFormVersions.id, s.versionId));
    const def = structuredClone(v.definition) as any;
    def.pages[0].fields.push({ id: 'q_who', type: 'short_text', label: { en: 'Your name and surname' } }, { id: 'q_marked', type: 'short_text', applicant: 'name', label: { en: 'Who are you?' } }, { id: 'cv', type: 'file', label: { en: 'CV' } });
    await h!.db.update(applyFormVersions).set({ definition: def }).where(eq(applyFormVersions.id, v.id));
    await h!.db.update(applySubmissions).set({ answers: { ...(s.answers as object), q_who: 'Secret Person', q_marked: 'Secret Person', cv: [{ id: 'x', name: 'CV_Secret_Person.pdf', bytes: 1, mime: 'application/pdf' }] } }).where(eq(applySubmissions.id, s.id));
    expect((await assign(s.id, ['r1@afcd.test'])).body.created).toBe(1);
    const r1 = await client(h!.app, 'r1@afcd.test'); const a = (await r1.get('/apply/my-reviews')).body[0].id;
    await r1.post(`/apply/reviews/${a}/coi`, { hasConflict: false });
    const view = (await r1.get(`/apply/reviews/${a}`)).body;
    expect(view.application.answers.q_who).toBe('Secret Person'); expect(view.application.answers.q_marked).toBe('Secret Person');
    expect(JSON.stringify(view.application.answers.cv)).toContain('CV_Secret_Person.pdf'); expect(view.application.answers.motivation).toBeTruthy();
  });

  it('keeps a declared conflict: it cannot be removed, and that reviewer is not chosen again', async () => {
    await rubric(); const s = await apply('a@example.org'); await assign(s.id, ['r1@afcd.test']);
    const r1 = await client(h!.app, 'r1@afcd.test'); const a = (await r1.get('/apply/my-reviews')).body[0].id;
    await r1.post(`/apply/reviews/${a}/coi`, { hasConflict: true, note: 'A cousin' });
    expect((await mgr.raw('DELETE', `/apply/assignments/${a}`)).status).toBe(409);
    expect((await assign(s.id, ['r1@afcd.test'])).body).toEqual({ created: 0, notEnoughReviewers: 1 });
    expect((await assign(s.id, ['r1@afcd.test', 'r2@afcd.test'])).body.created).toBe(1);
  });

  it('does not offer or assign a reviewer who cannot see the call', async () => {
    await rubric(); const s = await apply('a@example.org');
    const [p] = await h!.db.select().from(projects).limit(1);
    await h!.db.insert(applyAccess).values({ userId: ids['r1@afcd.test'], projectId: p.id });
    const names = (x: { id: string }[]) => x.map((u) => u.id);
    expect(names((await mgr.get('/apply/reviewers')).body)).toContain(ids['r1@afcd.test']);
    const pool = names((await mgr.get(`/apply/reviewers?call=${id}`)).body);
    expect(pool).not.toContain(ids['r1@afcd.test']); expect(pool).toContain(ids['r2@afcd.test']);
    expect((await assign(s.id, ['r1@afcd.test'])).status).toBe(422);
    expect(await h!.db.select().from(applyAssignments)).toHaveLength(0);
  });

  it('does not tell someone they were shortlisted after they were moved back, and does when they return', async () => {
    const s = await apply('a@example.org');
    await mgr.put(`/apply/calls/${id}/auto-emails`, { stages: ['stage_shortlisted'] });
    const to = (x: string) => mgr.post(`/apply/submissions/${s.id}/status`, { to: x, reason: 'Corrected' });
    await to('shortlisted'); await to('under_evaluation');
    expect((await processQueue(h!.db, h!.cfg)).sent).toBe(0);
    expect((await messages()).map((m) => m.status)).toEqual(['cancelled']);
    await to('shortlisted');
    expect((await processQueue(h!.db, h!.cfg, new Date(Date.now() + 1000))).sent).toBe(1);
    await to('under_evaluation'); await to('shortlisted');   // already told once
    expect((await processQueue(h!.db, h!.cfg, new Date(Date.now() + 1000))).sent).toBe(0);
    expect(await messages()).toHaveLength(1);
  });

  it('sends a decision email that was cancelled before', async () => {
    const s = await apply('a@example.org');
    await mgr.post('/apply/decisions', { ids: [s.id], outcome: 'selected', reason: 'Strong', confirm: 1 });
    const [d] = (await mgr.get(`/apply/decisions?call=${id}`)).body;
    await (await client(h!.app, 'mgr2@afcd.test')).post('/apply/decisions/decide', { ids: [d.id], approve: true, confirm: 1 });
    const queue = () => mgr.post('/apply/messages/decisions', { callId: id, decisionIds: [d.id], confirm: 1 });
    expect((await queue()).body.queued).toBe(1);
    await mgr.post(`/apply/messages/${(await messages())[0].id}/cancel`);
    expect((await queue()).body).toMatchObject({ queued: 1, skippedNoEmail: 0 });
    expect((await processQueue(h!.db, h!.cfg, new Date(Date.now() + 1000))).sent).toBe(1);
    expect((await queue()).status).toBe(409);
    expect(sent).toHaveLength(1);
  });
});
