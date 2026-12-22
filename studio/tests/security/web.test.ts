// Security audit, phase 3: CSRF, clickjacking and browser headers, error leaks, and security logging. Fake data only.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client, ORIGIN, PW } from '../helpers.ts';
import { auditLog } from '../../src/server/db/schema.ts';
import { DrizzleQueryError } from 'drizzle-orm';
import { redactQueryError } from '../../src/server/http.ts';
import type { H } from './fixtures.ts';

let h: H | undefined;
afterEach(async () => { vi.restoreAllMocks(); await h?.close(); h = undefined; });

async function setup() {
  h = await makeApp();
  await addUser(h.db, 'admin@example.test', 'super_admin');
  await addUser(h.db, 'editor@example.test', 'content_editor');
  return { admin: await client(h.app, 'admin@example.test'), ed: await client(h.app, 'editor@example.test') };
}

describe('CSRF', () => {
  it('a signed-in change needs the CSRF token and Studio’s own origin', async () => {
    const { admin } = await setup();
    const body = JSON.stringify({ email: 'csrf@example.test', name: 'Csrf Person', role: 'read_only', password: 'a long fake password 9' });
    const send = (headers: Record<string, string>) => h!.app.request('/studio/api/users', { method: 'POST', headers: { Cookie: admin.cookie, ...headers }, body });
    expect((await send({ 'Content-Type': 'application/json', Origin: ORIGIN })).status).toBe(403);                                         // no token
    expect((await send({ 'Content-Type': 'application/json', Origin: ORIGIN, 'X-CSRF-Token': 'guess' })).status).toBe(403);                // wrong token
    expect((await send({ 'Content-Type': 'application/json', Origin: 'https://evil.example', 'X-CSRF-Token': admin.csrf })).status).toBe(403);   // other site
    expect((await send({ 'Content-Type': 'text/plain', Origin: 'https://evil.example' })).status).toBe(403);                               // a plain HTML form
    expect((await send({ 'Content-Type': 'application/json', Origin: ORIGIN, 'X-CSRF-Token': admin.csrf })).status).toBe(201);
  });

  it('a page on another site cannot sign someone in or out', async () => {
    const { ed } = await setup();
    const login = await h!.app.request('/studio/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ email: 'editor@example.test', password: PW }) });
    expect(login.status).toBe(403);
    const out = await h!.app.request('/studio/api/auth/logout', { method: 'POST', headers: { Cookie: ed.cookie, Origin: 'https://evil.example' } });
    expect(out.status).toBe(403);
    expect((await ed.get('/me')).status).toBe(200);
  });

  it('the session cookie is HttpOnly, SameSite=Strict and limited to /studio', async () => {
    h = await makeApp();
    await addUser(h.db, 'editor@example.test', 'content_editor');
    const r = await h.app.request('/studio/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email: 'editor@example.test', password: PW }) });
    const c = r.headers.get('set-cookie')!;
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=Strict/i);
    expect(c).toMatch(/Path=\/studio/);
  });

  it('the API answers no other origin (no CORS headers)', async () => {
    const { ed } = await setup();
    const r = await h!.app.request('/studio/api/me', { headers: { Cookie: ed.cookie, Origin: 'https://evil.example' } });
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(r.headers.get('access-control-allow-credentials')).toBeNull();
  });
});

describe('Clickjacking and browser headers', () => {
  it('Studio cannot be framed by another site and sends the hardening headers', async () => {
    const { ed } = await setup();
    for (const path of ['/studio/api/me', '/studio/api/public-config']) {
      const r = await h!.app.request(path, { headers: { Cookie: ed.cookie } });
      expect(r.headers.get('x-frame-options'), path).toBe('SAMEORIGIN');
      expect(r.headers.get('content-security-policy'), path).toMatch(/frame-ancestors 'self'/);
      expect(r.headers.get('content-security-policy'), path).toMatch(/script-src 'self'(;|$)/);    // no inline scripts, no eval
      expect(r.headers.get('content-security-policy'), path).toMatch(/object-src 'none'/);
      expect(r.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(r.headers.get('referrer-policy'), path).toBe('same-origin');
    }
  });
});

describe('Error leaks', () => {
  it('S-05 (fixed): a malformed id is a 404, and nothing is logged', async () => {
    const { admin } = await setup();
    const logged: unknown[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { logged.push(...a); });
    const r = await admin.get('/projects/not-a-uuid');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'Not found.' });
    expect(logged).toHaveLength(0);
  });

  it('S-05 (fixed): other database errors are logged without the query parameters', () => {
    const err = new DrizzleQueryError('select * from apply_submissions where applicant_email = $1', ['private.person@example.org'], Object.assign(new Error('boom'), { code: '57014', detail: 'Key (email)=(private.person@example.org)' }));
    const out = redactQueryError(err) as Error & { cause: Record<string, unknown> };
    const text = `${out.message}\n${out.stack}\n${JSON.stringify(out.cause)}`;
    expect(text).not.toContain('private.person@example.org');
    expect(out.message).toContain('params: [redacted]');
    expect(out.cause).toEqual({ code: '57014', message: 'boom' });
    expect(redactQueryError('plain')).toBe('plain');
  });

  it('unknown routes and bad JSON give short answers without stack traces', async () => {
    const { admin } = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const bad = await h!.app.request('/studio/api/users', { method: 'POST', headers: { Cookie: admin.cookie, Origin: ORIGIN, 'X-CSRF-Token': admin.csrf, 'Content-Type': 'application/json' }, body: '{"email":' });
    const missing = await h!.app.request('/studio/api/does-not-exist', { headers: { Cookie: admin.cookie } });
    for (const r of [bad, missing]) expect(await r.text()).not.toMatch(/at .*\.ts:\d+|node_modules|stack|drizzle|pglite/i);
    expect(missing.status).toBe(404);
  });

  it('S-06 (fixed): the audit log never returns more than 200 rows, whatever limit is sent', async () => {
    const { admin } = await setup();
    await h!.db.insert(auditLog).values(Array.from({ length: 230 }, (_, i) => ({ action: 'test.row', summary: `fake ${i}` })));
    expect((await admin.get('/audit?limit=500')).body).toHaveLength(200);
    for (const bad of ['abc', '-5', '0', 'Infinity', '1e9', ''])
      expect((await admin.get(`/audit?limit=${bad}`)).body.length, bad).toBeLessThanOrEqual(200);
    expect((await admin.get('/audit?limit=7')).body).toHaveLength(7);
  });

  it('S-10 (fixed): workflow routes check sign-in before reading the body', async () => {
    h = await makeApp();
    for (const p of ['/projects/00000000-0000-4000-8000-000000000000/transition', '/pages/00000000-0000-4000-8000-000000000000/transition', '/seo/schema/transition', '/translations/fr/transition', '/about/mission/transition']) {
      const r = await h.app.request(`/studio/api${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ action: 'nonsense' }) });
      expect(r.status, p).toBe(401);
    }
  });
});

describe('Security logging', () => {
  it('records sign-ins, failures, account changes and exports with the IP, and never a password', async () => {
    const { admin } = await setup();
    await h!.app.request('/studio/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'X-Forwarded-For': '198.51.100.20' }, body: JSON.stringify({ email: 'editor@example.test', password: 'not-the-password-xyz' }) });
    await admin.post('/users', { email: 'logged@example.test', name: 'Logged Person', role: 'read_only', password: 'secret long password 77' });
    await h!.app.request('/studio/api/inbox/export.csv', { headers: { Cookie: admin.cookie } });
    const rows = await h!.db.select().from(auditLog);
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['auth.login', 'auth.login_failed', 'users.create', 'inbox.export']));
    expect(rows.find((r) => r.action === 'auth.login_failed')!.ip).toBe('198.51.100.20');
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain('not-the-password-xyz');
    expect(dump).not.toContain('secret long password 77');
    expect(dump).not.toContain(PW);
  });

  it('fix B: a refused action (403) is recorded with who, what and the IP, once per 10 minutes per page', async () => {
    const { ed } = await setup();
    expect((await ed.get('/users')).status).toBe(403);
    expect((await ed.get('/users')).status).toBe(403);           // the same refusal again: not recorded twice
    expect((await h!.app.request('/studio/api/settings/backups', { headers: { Cookie: ed.cookie, 'X-Forwarded-For': '198.51.100.31' } })).status).toBe(403);
    const rows = await h!.db.select().from(auditLog).where(eq(auditLog.action, 'auth.permission_denied'));
    expect(rows.map((r) => r.entityId).sort()).toEqual(['GET /studio/api/settings/backups', 'GET /studio/api/users']);
    expect(rows.every((r) => r.actorEmail === 'editor@example.test')).toBe(true);
    expect(rows.find((r) => r.entityId!.endsWith('backups'))!.ip).toBe('198.51.100.31');
    // signed-out requests (401) and cross-site requests are not logged as refusals
    await h!.app.request('/studio/api/users');
    expect(await h!.db.select().from(auditLog).where(eq(auditLog.action, 'auth.permission_denied'))).toHaveLength(2);
  });

  it('no one can edit or delete audit entries through the API', async () => {
    const { admin } = await setup();
    const [row] = await h!.db.select().from(auditLog).limit(1);
    for (const m of ['PUT', 'PATCH', 'DELETE'] as const) expect([404, 405]).toContain((await admin.raw(m, `/audit/${row.id}`, m === 'DELETE' ? undefined : { summary: 'x' })).status);
    expect([404, 405]).toContain((await admin.raw('DELETE', '/audit')).status);
  });
});
