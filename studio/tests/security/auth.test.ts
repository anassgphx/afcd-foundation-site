// Security audit, phase 3: authentication, rate limits, reset tokens and sessions. Fake data only.
// Already covered elsewhere (not repeated): the reset flow end to end (tests/account.test.ts: one use, expiry, hash only,
// signs out everywhere, 3 requests/hour) and the 7-day session cap (tests/session-max-age.test.ts).
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client, ORIGIN, PW } from '../helpers.ts';
import { auditLog, passwordResets, sessions, users } from '../../src/server/db/schema.ts';
import type { H } from './fixtures.ts';

let h: H;
beforeEach(async () => {
  h = await makeApp();
  await addUser(h.db, 'admin@example.test', 'super_admin');
  await addUser(h.db, 'editor@example.test', 'content_editor');
  await addUser(h.db, 'webadmin@example.test', 'website_admin');
});
afterEach(async () => { await h?.close(); });

const login = async (email: string, password: string, ip?: string) => (await h.app.request('/studio/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(ip ? { 'X-Forwarded-For': ip } : {}) }, body: JSON.stringify({ email, password }) })).status;
const pub = async (path: string, body: unknown) => { const r = await h.app.request(`/studio/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) as any }; };
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

describe('Sign-in rate limits', () => {
  it('locks an email after 5 failures in 15 minutes and records each failure with the IP', async () => {
    for (let i = 0; i < 5; i++) expect(await login('editor@example.test', `wrong-${i}`, '198.51.100.7')).toBe(401);
    expect(await login('editor@example.test', PW, '198.51.100.7')).toBe(429);       // even the right password
    const fails = await h.db.select().from(auditLog).where(eq(auditLog.action, 'auth.login_failed'));
    expect(fails).toHaveLength(5);
    expect(fails[0].ip).toBe('198.51.100.7');
    expect(JSON.stringify(fails)).not.toContain('wrong-');                          // the typed password is never logged
  });

  it('limits one IP to 25 failures across many emails', async () => {
    for (let i = 0; i < 25; i++) expect(await login(`nobody${i}@example.test`, 'x', '198.51.100.8')).toBe(401);
    expect(await login('admin@example.test', PW, '198.51.100.8')).toBe(429);
  });

  it('S-09 (fixed): a forged first address cannot escape the per-IP limit; the address the proxy added counts', async () => {
    for (let i = 0; i < 25; i++) await login(`nobody${i}@example.test`, 'x', `203.0.113.${i}, 198.51.100.9`);
    expect(await login('nobody99@example.test', 'x', '203.0.113.200, 198.51.100.9')).toBe(429);   // same real address, new forged one
    expect(await login('nobody99@example.test', 'x', '198.51.100.10')).toBe(401);               // a different real address
    const fails = await h.db.select().from(auditLog).where(eq(auditLog.action, 'auth.login_failed'));
    expect(fails.every((r) => r.ip === '198.51.100.9' || r.ip === '198.51.100.10')).toBe(true);
  });

  it('documents lockout abuse: anyone who knows a staff email can lock it for 15 minutes (accepted risk, alerting is fix B)', async () => {
    for (let i = 0; i < 5; i++) await login('admin@example.test', 'guess', `203.0.113.${i}`);
    expect(await login('admin@example.test', PW, '192.0.2.1')).toBe(429);
  });

  it('answers the same way for unknown, wrong-password and deactivated accounts', async () => {
    await h.db.update(users).set({ active: false }).where(eq(users.email, 'webadmin@example.test'));
    const bodies: string[] = [];
    for (const [e, p] of [['nobody@example.test', PW], ['editor@example.test', 'wrong'], ['webadmin@example.test', PW]]) {
      const r = await h.app.request('/studio/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email: e, password: p }) });
      expect(r.status).toBe(401); bodies.push(await r.text());
    }
    expect(new Set(bodies).size).toBe(1);
  });
});

describe('Password policy', () => {
  it('refuses short or oversized passwords on creation and change', async () => {
    const admin = await client(h.app, 'admin@example.test');
    expect((await admin.post('/users', { email: 'p@example.test', name: 'Policy Person', role: 'read_only', password: 'elevenchars' })).status).toBe(422);
    expect((await admin.post('/users', { email: 'p@example.test', name: 'Policy Person', role: 'read_only', password: 'x'.repeat(257) })).status).toBe(422);
    expect((await admin.post('/me/password', { current: PW, password: 'short' })).status).toBe(422);
  });
});

describe('Reset tokens', () => {
  it('a random or malformed token never works', async () => {
    for (const token of ['', 'x', randomBytes(32).toString('base64url'), '../../etc/passwd', '<script>', 'a'.repeat(5000)]) {
      expect((await pub('/auth/reset/check', { token })).body).toEqual({ ok: false });
      expect((await pub('/auth/reset', { token, password: 'a brand new long password' })).status).not.toBe(200);
    }
  });

  it('a stored token works once, ends every session and cancels the other open links', async () => {
    const [u] = await h.db.select().from(users).where(eq(users.email, 'editor@example.test'));
    const t1 = randomBytes(32).toString('base64url'), t2 = randomBytes(32).toString('base64url');
    for (const t of [t1, t2]) await h.db.insert(passwordResets).values({ userId: u.id, email: u.email, tokenHash: sha(t), kind: 'forgot', expiresAt: new Date(Date.now() + 600_000) });
    const ed = await client(h.app, 'editor@example.test');
    expect((await pub('/auth/reset', { token: t1, password: 'a brand new long password' })).status).toBe(200);
    expect((await ed.get('/me')).status).toBe(401);
    expect((await pub('/auth/reset/check', { token: t2 })).body).toEqual({ ok: false });
    expect((await pub('/auth/reset', { token: t1, password: 'another brand new password' })).status).toBe(409);
  });

  it('documents: /auth/reset/check has no rate limit (safe because tokens are 256-bit; noted as low)', async () => {
    let limited = false;
    for (let i = 0; i < 40; i++) if ((await pub('/auth/reset/check', { token: randomBytes(32).toString('base64url') })).status === 429) limited = true;
    expect(limited).toBe(false);
  });
});

describe('Sessions', () => {
  it('stores only a hash of the session token, and logout ends the session on the server', async () => {
    const ed = await client(h.app, 'editor@example.test');
    const raw = ed.cookie.split('=')[1];
    const rows = await h.db.select().from(sessions);
    expect(rows.some((s) => s.id === raw)).toBe(false);
    expect(rows.some((s) => s.id === sha(raw))).toBe(true);
    await ed.post('/auth/logout');
    expect((await h.app.request('/studio/api/me', { headers: { Cookie: ed.cookie } })).status).toBe(401);   // a copied cookie is dead
  });

  it('an idle session expires; a deactivated account loses its sessions; a demotion applies on the next request', async () => {
    const ed = await client(h.app, 'editor@example.test');
    const [u] = await h.db.select().from(users).where(eq(users.email, 'editor@example.test'));
    await h.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.userId, u.id));
    expect((await ed.get('/me')).status).toBe(401);

    const wa = await client(h.app, 'webadmin@example.test');
    expect((await wa.get('/settings/backups')).status).toBe(200);
    const admin = await client(h.app, 'admin@example.test');
    const [w] = await h.db.select().from(users).where(eq(users.email, 'webadmin@example.test'));
    expect((await admin.raw('PATCH', `/users/${w.id}`, { role: 'read_only' })).status).toBe(200);
    expect((await wa.get('/settings/backups')).status).toBe(403);                 // same cookie, new role
    expect((await admin.raw('PATCH', `/users/${w.id}`, { active: false })).status).toBe(200);
    expect(await h.db.select().from(sessions).where(eq(sessions.userId, w.id))).toHaveLength(0);
    expect((await wa.get('/me')).status).toBe(401);
  });

  it('a new sign-in gets a new token (no fixation) and a forged cookie is refused', async () => {
    const a = await client(h.app, 'editor@example.test'), b = await client(h.app, 'editor@example.test');
    expect(a.cookie).not.toBe(b.cookie);
    expect((await h.app.request('/studio/api/me', { headers: { Cookie: `studio_session=${randomBytes(32).toString('base64url')}` } })).status).toBe(401);
    expect((await h.app.request('/studio/api/me', { headers: { Cookie: `studio_session=${'a'.repeat(5000)}` } })).status).toBe(401);
  });

  it('you cannot change your own role or switch yourself off', async () => {
    const admin = await client(h.app, 'admin@example.test');
    const [me] = await h.db.select().from(users).where(eq(users.email, 'admin@example.test'));
    expect((await admin.raw('PATCH', `/users/${me.id}`, { role: 'read_only' })).status).toBe(409);
    expect((await admin.raw('PATCH', `/users/${me.id}`, { active: false })).status).toBe(409);
  });
});
