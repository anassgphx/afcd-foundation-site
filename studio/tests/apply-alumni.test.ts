// AFCD Apply → alumni (0046): one person's applications linked across calls by email, the Alumni page, and selected
// participants joining the mailing list only when they ticked the form's newsletter question. A user limited to some
// programs never sees or learns about applications outside them.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyFormVersions, applySubmissions, auditLog, newsletterSubscribers, projects, users } from '../src/server/db/schema.ts';
import type { FormDef } from '../src/server/modules/apply/engine.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const ORIGIN = 'http://localhost:4400';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
type C = Awaited<ReturnType<typeof client>>;

async function openCall(mgr: C, rev: C, slug: string, projectSlug: string | null) {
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
async function apply(slug: string, email: string, name = 'Test Applicant', newsletter = true) {
  let token = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  token = (await req('POST', `/calls/${slug}/drafts`, {})).body.token;
  await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: name, email, city: 'Ait Ourir', age: 25, motivation: 'Test motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true } });
  const r = await req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
  expect(r.status).toBe(200);
  const [s] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.reference, r.body.reference));
  // the newsletter question: the template has none, so the test form's own consent question stands in for it below
  await h!.db.update(applySubmissions).set({ answers: { ...s.answers, consent_truth: newsletter } }).where(eq(applySubmissions.id, s.id));
  return s.id;
}
/** Marks the call's published form's "consent_truth" question as the newsletter consent (as the builder would). */
async function markNewsletter(callId: string) {
  const [v] = await h!.db.select().from(applyFormVersions).where(eq(applyFormVersions.callId, callId));
  const def = structuredClone(v.definition) as FormDef;
  for (const p of def.pages) for (const f of p.fields) if (f.id === 'consent_truth') f.applicant = 'newsletter';
  await h!.db.update(applyFormVersions).set({ definition: def }).where(eq(applyFormVersions.id, v.id));
}
const select = (...ids: string[]) => Promise.all(ids.map((id) => h!.db.update(applySubmissions).set({ status: 'selected' }).where(eq(applySubmissions.id, id))));

describe('apply: alumni', () => {
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'admin@afcd.test', 'super_admin'); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    await addUser(h.db, 'lab@afcd.test', 'application_viewer');
    await h.db.insert(projects).values([{ slug: 'leadership-lab', name: 'Leadership Lab' }, { slug: 'green-schools', name: 'Green Schools' }]);
  });

  it('links one person’s applications across calls, lists alumni, and stays within a user’s programs', async () => {
    const admin = await client(h!.app, 'admin@afcd.test'), mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
    const lab1 = await openCall(mgr, rev, 'lab-one', 'leadership-lab'), lab2 = await openCall(mgr, rev, 'lab-two', 'leadership-lab'), green = await openCall(mgr, rev, 'green-one', 'green-schools');
    const a1 = await apply('lab-one', 'amina@example.org', 'Amina B'), b1 = await apply('lab-one', 'youssef@example.org', 'Youssef K');
    const a2 = await apply('lab-two', 'amina@example.org', 'Amina Benali'), g1 = await apply('green-one', 'amina@example.org', 'Amina Benali');
    await select(a1, b1, g1);

    // the drawer: the other applications of the same email, the badge in lists
    const rel = await mgr.get(`/apply/submissions/${a2}/related`);
    expect(rel.status).toBe(200);
    expect(rel.body.items.map((x: { id: string }) => x.id).sort()).toEqual([a1, g1].sort());
    expect(rel.body.selected).toBe(2);
    expect(rel.body.items.find((x: { id: string }) => x.id === g1)).toMatchObject({ program: 'Green Schools', callReference: expect.any(String), status: 'selected' });
    expect((await mgr.get(`/apply/submissions/${b1}/related`)).body).toEqual({ items: [], selected: 0 });
    const list = (await mgr.get(`/apply/submissions?call=${lab2}`)).body.items;
    expect(list.find((x: { id: string }) => x.id === a2).past).toBe(true);
    const table = (await mgr.post(`/apply/calls/${lab1}/responses`, {})).body.rows;
    expect(table.find((x: { id: string }) => x.id === a1).past).toBe(true);    // selected in Green Schools too
    expect(table.find((x: { id: string }) => x.id === b1).past).toBe(false);   // only selected here

    // the Alumni page: one row per person, cohorts across programs, filters
    const al = (await mgr.get('/apply/alumni')).body;
    expect(al.total).toBe(2); expect(al.repeat).toBe(1);
    const amina = al.people.find((p: { email: string }) => p.email === 'amina@example.org');
    expect(amina).toMatchObject({ name: 'Amina Benali', applications: 3 });
    expect(amina.cohorts.map((c: { program: string }) => c.program).sort()).toEqual(['Green Schools', 'Leadership Lab']);
    expect(al.programs.map((p: { name: string }) => p.name)).toEqual(['Green Schools', 'Leadership Lab']);
    expect(al.years).toEqual([2099]);
    const [labP] = await h!.db.select().from(projects).where(eq(projects.slug, 'leadership-lab'));
    expect((await mgr.get(`/apply/alumni?program=${labP.id}`)).body.people.map((p: { email: string }) => p.email).sort()).toEqual(['amina@example.org', 'youssef@example.org']);
    expect((await mgr.get('/apply/alumni?q=youss')).body.total).toBe(1);
    expect((await mgr.get('/apply/alumni?year=2030')).body.total).toBe(0);
    expect((await mgr.get('/apply/alumni?year=abc')).status).toBe(422);
    // the town from the latest application, tidied so spellings match; the towns offered; the calls and first year
    const [b1row] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.id, b1));
    await h!.db.update(applySubmissions).set({ answers: { ...b1row.answers, city: '  ait   ourir ' } }).where(eq(applySubmissions.id, b1));
    const al2 = (await mgr.get('/apply/alumni')).body;
    expect(al2.towns).toEqual(['Ait Ourir']);
    expect(al2.people.map((p: { town: string }) => p.town)).toEqual(['Ait Ourir', 'Ait Ourir']);
    expect(al2).toMatchObject({ calls: 2, since: 2099 });
    expect((await mgr.get('/apply/alumni?town=Ait%20Ourir')).body.total).toBe(2);
    expect((await mgr.get('/apply/alumni?town=Rabat')).body).toMatchObject({ total: 0, towns: ['Ait Ourir'] });

    // export (CSV, audited) needs exporting rights; a viewer can look but not export
    const csv = await h!.app.request('/studio/api/apply/alumni/export.csv', { headers: { Cookie: mgr.cookie, Origin: ORIGIN } });
    expect(csv.status).toBe(200);
    const text = await csv.text();
    expect(text).toContain('amina@example.org'); expect(text).toContain('Green Schools');
    expect(text.split('\n')[0]).toContain('Town'); expect(text).toContain('Ait Ourir');
    expect((await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.alumni.export')))[0].summary).toBe('Exported the alumni list (2 people)');
    const view = await client(h!.app, 'lab@afcd.test');
    expect((await h!.app.request('/studio/api/apply/alumni/export.csv', { headers: { Cookie: view.cookie, Origin: ORIGIN } })).status).toBe(403);
    expect((await mgr.post('/apply/alumni/printed', { count: 2 })).status).toBe(200);

    // limited to Leadership Lab: Green Schools disappears everywhere, even as a hint
    const [labUser] = await h!.db.select().from(users).where(eq(users.email, 'lab@afcd.test'));
    await admin.put(`/apply/access/${labUser.id}`, { projectIds: [labP.id] });
    const v = await client(h!.app, 'lab@afcd.test');
    const relV = (await v.get(`/apply/submissions/${a2}/related`)).body;
    expect(relV.items.map((x: { id: string }) => x.id)).toEqual([a1]);
    expect((await v.get(`/apply/submissions/${g1}/related`)).status).toBe(404);
    expect((await v.post(`/apply/calls/${lab1}/responses`, {})).body.rows.find((x: { id: string }) => x.id === a1).past).toBe(false);
    const alV = (await v.get('/apply/alumni')).body;
    expect(alV.programs.map((p: { name: string }) => p.name)).toEqual(['Leadership Lab']);
    expect(alV.people.find((p: { email: string }) => p.email === 'amina@example.org').cohorts).toHaveLength(1);
    expect(alV.people.find((p: { email: string }) => p.email === 'amina@example.org').applications).toBe(2);
    void green;
  });

  it('adds selected participants to the mailing list only when they ticked the newsletter question', async () => {
    const admin = await client(h!.app, 'admin@afcd.test'), mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
    const id = await openCall(mgr, rev, 'lab-one', 'leadership-lab');
    const yes = await apply('lab-one', 'yes@example.org', 'Salma Yes'), no = await apply('lab-one', 'no@example.org', 'Omar No', false);
    const onList = await apply('lab-one', 'onlist@example.org'), gone = await apply('lab-one', 'gone@example.org'), notSel = await apply('lab-one', 'notsel@example.org');
    await select(yes, no, onList, gone);
    await h!.db.insert(newsletterSubscribers).values([
      { email: 'onlist@example.org', status: 'subscribed', tags: ['volunteers'], consentAt: new Date() },
      { email: 'gone@example.org', status: 'unsubscribed', consentAt: new Date(), unsubscribedAt: new Date() }]);

    // an applications manager has no say over the mailing list
    expect((await mgr.post(`/apply/calls/${id}/participants/mailing`, { dryRun: true })).status).toBe(403);
    // no question marked yet: nobody can be added
    const none = (await admin.post(`/apply/calls/${id}/participants/mailing`, { dryRun: false })).body;
    expect(none).toMatchObject({ noQuestion: true, add: 0, tag: 0, declined: 4 });
    expect(await h!.db.select().from(newsletterSubscribers)).toHaveLength(2);

    await markNewsletter(id);
    const dry = (await admin.post(`/apply/calls/${id}/participants/mailing`, { dryRun: true })).body;
    expect(dry).toMatchObject({ participants: 4, noQuestion: false, add: 1, tag: 1, declined: 1, unsubscribed: 1, already: 0, dryRun: true });
    expect(dry.tags[0]).toBe('alumni'); expect(dry.tags[1]).toMatch(/^afcd-\d{4}-\d{3}$/);
    expect(await h!.db.select().from(newsletterSubscribers)).toHaveLength(2);   // a dry run changes nothing

    const done = (await admin.post(`/apply/calls/${id}/participants/mailing`, { dryRun: false })).body;
    expect(done).toMatchObject({ add: 1, tag: 1, dryRun: false });
    const [salma] = await h!.db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, 'yes@example.org'));
    expect(salma).toMatchObject({ status: 'subscribed', name: 'Salma Yes', source: 'application', tags: dry.tags });
    expect(salma.consent).toMatchObject({ method: 'application', by: 'admin@afcd.test', text: expect.any(String) });
    expect(salma.consent!.note).toMatch(/^AFCD-/);
    const [kept] = await h!.db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, 'onlist@example.org'));
    expect(kept.tags).toEqual(['volunteers', ...dry.tags]);
    const [still] = await h!.db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, 'gone@example.org'));
    expect(still.status).toBe('unsubscribed');
    expect(await h!.db.select().from(newsletterSubscribers).where(and(eq(newsletterSubscribers.email, 'no@example.org')))).toHaveLength(0);
    expect(await h!.db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, 'notsel@example.org'))).toHaveLength(0);
    expect((await h!.db.select().from(auditLog).where(eq(auditLog.action, 'mailing.alumni_add')))[0].summary).toContain('1 new, 1 tagged');

    // twice: nothing more to do
    expect((await admin.post(`/apply/calls/${id}/participants/mailing`, { dryRun: false })).body).toMatchObject({ add: 0, tag: 0, already: 2 });
    void notSel;
  });
});
