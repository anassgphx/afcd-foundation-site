import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { makeApp, addUser, client, fakeRunner, projectInput } from './helpers.ts';
import { eq } from 'drizzle-orm';
import { applyAccess, applyCalls, formSubmissions, projects, publishJobs, users } from '../src/server/db/schema.ts';

let h: Awaited<ReturnType<typeof makeApp>>;
afterEach(async () => { await h?.close(); });

describe('top bar search and notifications', () => {
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'ed@afcd.test', 'content_editor'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'admin@afcd.test', 'website_admin'); await addUser(h.db, 'media@afcd.test', 'media_manager');
  });

  it('searches titles across modules, treats % and _ literally, and needs 2 characters', async () => {
    const ed = await client(h.app, 'ed@afcd.test');
    expect((await ed.get('/search?q=eco')).body.map((x: any) => [x.kind, x.title])).toContainEqual(['Project', 'Eco Citizen']);
    expect((await ed.get('/search?q=e')).body).toEqual([]);
    expect((await ed.get('/search?q=%25')).body).toEqual([]);
  });

  it('tells reviewers what waits for them and authors what came back, never their own submission', async () => {
    const ed = await client(h.app, 'ed@afcd.test'), rev = await client(h.app, 'rev@afcd.test'), admin = await client(h.app, 'admin@afcd.test');
    const { body: p } = await ed.post('/projects', projectInput());
    expect((await ed.post(`/projects/${p.id}/transition`, { action: 'submit' })).status).toBe(200);
    expect((await ed.get('/notifications')).body.filter((n: any) => n.kind === 'review')).toHaveLength(0);
    const notes = (await rev.get('/notifications')).body;
    expect(notes.find((n: any) => n.kind === 'review')).toMatchObject({ title: 'Project: Green Schools', href: `/studio/projects/${p.id}` });
    expect((await rev.post(`/projects/${p.id}/transition`, { action: 'request_changes', comment: 'Add results.' })).status).toBe(200);
    expect((await ed.get('/notifications')).body.find((n: any) => n.kind === 'changes')).toBeTruthy();
    // form messages: administrators only
    await h.db.insert(formSubmissions).values({ formKey: 'contact', email: 'x@example.org', name: 'X', status: 'new' });
    expect((await admin.get('/notifications')).body.find((n: any) => n.kind === 'forms').title).toBe('1 unread message in the Inbox');
    expect((await rev.get('/notifications')).body.find((n: any) => n.kind === 'forms')).toBeUndefined();
  });
});

describe('dashboard overview', () => {
  it('summarises every module the user can read, in plain words', async () => {
    h = await makeApp();
    await addUser(h.db, 'admin@afcd.test', 'website_admin'); await addUser(h.db, 'media@afcd.test', 'media_manager');
    const admin = await client(h.app, 'admin@afcd.test'), mm = await client(h.app, 'media@afcd.test');
    const { status, body } = await admin.get('/overview');
    expect(status).toBe(200);
    expect(body.modules.map((m: any) => m.key)).toEqual(['projects', 'news', 'events', 'opportunities', 'publications', 'pillars', 'partners', 'team', 'pages']);
    expect(body.modules.find((m: any) => m.key === 'projects').live).toBe(1);
    expect(body.health.map((x: any) => x.key)).toEqual(['delivery', 'seo', 'media', 'forms', 'email']);
    expect(body.recent[0]).toMatchObject({ kind: 'Project', title: 'Eco Citizen' });
    expect(body.decisionCounts).toEqual({ review: 0, publish: 0, changes: 0, failed: 0 });
    expect(body.modules.find((m: any) => m.key === 'news').scheduled).toBe(0);
    const limited = (await mm.get('/overview')).body;
    expect(limited.health.map((x: any) => x.key)).not.toContain('forms');   // messages are personal data
  });

  it('says once per item what did not reach the website, and lets those who may publish try again', async () => {
    h = await makeApp();
    await addUser(h.db, 'admin@afcd.test', 'website_admin'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    const admin = await client(h.app, 'admin@afcd.test'), rev = await client(h.app, 'rev@afcd.test');
    const { body: p } = await admin.post('/projects', projectInput());
    await h.db.update(projects).set({ status: 'approved' }).where(eq(projects.id, p.id));
    const job = (over: Record<string, unknown>) => h.db.insert(publishJobs).values({ kind: 'publish_project', status: 'failed', entityId: p.id, error: 'boom', ...over });
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    await job({ createdAt: ago(30) }); await job({ createdAt: ago(20) }); await job({ createdAt: ago(10), error: 'project-x.html is missing from sitemap.xml.' });
    await job({ kind: 'rebuild', entityId: null, createdAt: ago(5) });

    const { problems } = (await admin.get('/overview')).body;
    expect(problems).toHaveLength(2);
    expect(problems.find((x: any) => x.what === 'rebuild')).toMatchObject({ title: '', count: 1, retry: null });
    const mine = problems.find((x: any) => x.what === 'project');
    expect(mine).toMatchObject({ title: 'Green Schools', count: 3, removing: false, error: 'project-x.html is missing from sitemap.xml.', href: `/studio/projects/${p.id}`, retry: `/projects/${p.id}/publish` });
    // a reviewer may not publish: no button
    expect((await rev.get('/overview')).body.problems.find((x: any) => x.what === 'project')).toMatchObject({ approvedAt: null, retry: null });
    // delivered since: no longer a problem
    await job({ status: 'succeeded', error: null });
    expect((await admin.get('/overview')).body.problems.map((x: any) => x.what)).toEqual(['rebuild']);
  });

  it('Publish again really publishes the item, and the problem goes away', async () => {
    let broken = true;
    h = await makeApp({ runner: async (...args) => { if (broken) throw new Error('build exploded'); return fakeRunner()(...args); } });
    await addUser(h.db, 'boss@afcd.test', 'super_admin');
    const boss = await client(h.app, 'boss@afcd.test');
    const { body: p } = await boss.post('/projects', projectInput());
    for (const action of ['submit', 'approve']) expect((await boss.post(`/projects/${p.id}/transition`, { action })).status).toBe(200);
    expect((await boss.post(`/projects/${p.id}/publish`, {})).status).toBeGreaterThanOrEqual(400);
    const [problem] = (await boss.get('/overview')).body.problems;
    expect(problem).toMatchObject({ title: 'Green Schools', what: 'project', retry: `/projects/${p.id}/publish` });
    broken = false;
    expect((await boss.post(problem.retry, {})).status).toBe(200);
    expect((await boss.get('/overview')).body.problems).toEqual([]);
  });

  it('a failed edit or removal is not offered as publishing', async () => {
    h = await makeApp();
    await addUser(h.db, 'admin@afcd.test', 'website_admin');
    const admin = await client(h.app, 'admin@afcd.test');
    const { body: p } = await admin.post('/projects', projectInput());
    await h.db.insert(publishJobs).values({ kind: 'unpublish_project', status: 'failed', entityId: p.id, error: 'boom' });
    expect((await admin.get('/overview')).body.problems[0]).toMatchObject({ removing: true, retry: null, approvedAt: null });
  });

  it('an open call for applications is coming up, with how many applications came in', async () => {
    h = await makeApp();
    await addUser(h.db, 'boss@afcd.test', 'super_admin'); await addUser(h.db, 'viewer@afcd.test', 'application_viewer'); await addUser(h.db, 'rev@afcd.test', 'application_reviewer');
    const call = async (reference: string, status: 'open' | 'draft', days: number) => (await h.db.insert(applyCalls).values({ reference, slug: reference.toLowerCase(), title: reference, status, closesAt: new Date(Date.now() + days * 864e5) }).returning())[0];
    const open = await call('OPEN-1', 'open', 12); await call('DRAFT-1', 'draft', 12); await call('FAR-1', 'open', 90); await call('PAST-1', 'open', -1);
    const boss = await client(h.app, 'boss@afcd.test');
    const calls = async (c: typeof boss) => (await c.get('/overview')).body.upcoming.filter((u: any) => u.kind === 'Call');
    expect(await calls(boss)).toEqual([expect.objectContaining({ title: 'OPEN-1', href: `/studio/apply/calls/${open.id}`, apps: 0 })]);
    // every Studio user sees the deadline and how many applications came in
    const r = await calls(await client(h.app, 'rev@afcd.test'));
    expect(r).toHaveLength(1); expect(r[0].apps).toBe(0);
    // someone limited to one program sees only its calls
    const [viewer] = await h.db.select().from(users).where(eq(users.email, 'viewer@afcd.test'));
    const [proj] = await h.db.select().from(projects).limit(1);
    await h.db.insert(applyAccess).values({ userId: viewer.id, projectId: proj.id });
    expect(await calls(await client(h.app, 'viewer@afcd.test'))).toEqual([]);
  });
});
