// Security audit phase 5, step 1: Settings → Security (Super Administrators only). Fake data only.
import { describe, it, expect, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client, PW } from '../helpers.ts';
import { auditLog, loginAttempts, sessions } from '../../src/server/db/schema.ts';
import { purgeSecurityRecords } from '../../src/server/modules/security/service.ts';
import type { H } from './fixtures.ts';

let h: H | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const ORIGIN = 'http://localhost:4400';
const PAGES = ['/security/overview', '/security/sessions', '/security/sign-ins', '/security/activity', '/security/data-protection'];

async function setup() {
  h = await makeApp();
  for (const [e, r] of [['admin@example.test', 'super_admin'], ['admin2@example.test', 'super_admin'], ['webadmin@example.test', 'website_admin'], ['mgr@example.test', 'application_manager'], ['viewer@example.test', 'read_only']] as const) await addUser(h.db, e, r);
  return { admin: await client(h.app, 'admin@example.test') };
}
const login = (email: string, password: string, ip = '198.51.100.7') => h!.app.request('/studio/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'X-Forwarded-For': ip }, body: JSON.stringify({ email, password }) });

describe('Settings → Security', () => {
  it('only Super Administrators can open it or act in it', async () => {
    const { admin } = await setup();
    for (const p of PAGES) expect((await admin.get(p)).status, p).toBe(200);
    for (const who of ['webadmin@example.test', 'mgr@example.test', 'viewer@example.test']) {
      const c = await client(h!.app, who);
      for (const p of PAGES) expect((await c.get(p)).status, `${who} ${p}`).toBe(403);
      expect((await c.post('/security/unlock', { email: 'x@example.test' })).status).toBe(403);
      expect((await c.post('/security/sessions/revoke', { userId: '00000000-0000-4000-8000-000000000000' })).status).toBe(403);
      expect((await c.put('/security/data-protection', { cndpNumber: 'x', contactName: '', contactEmail: '' })).status).toBe(403);
    }
    for (const p of PAGES) expect((await h!.app.request(`/studio/api${p}`)).status).toBe(401);
  });

  it('overview gives real checks; sessions never show a token, CSRF token or stored id', async () => {
    const { admin } = await setup();
    const o = await admin.get('/security/overview');
    expect(o.body.checks.map((c: { id: string }) => c.id)).toEqual(['https', 'key', 'backup', 'supers', 'failed', 'refused', 'idle', 'localpw', 'retention']);
    expect(o.body.checks.find((c: { id: string }) => c.id === 'supers').ok).toBe(true);   // two super admins
    await client(h!.app, 'mgr@example.test');
    const s = await admin.get('/security/sessions');
    expect(s.body.map((x: { email: string }) => x.email).sort()).toEqual(['admin@example.test', 'mgr@example.test']);
    const stored = await h!.db.select().from(sessions);
    const text = JSON.stringify(s.body);
    for (const r of stored) { expect(text).not.toContain(r.id); expect(text).not.toContain(r.csrfToken); }
    expect(text).not.toContain('passwordHash');
    expect(Object.keys(s.body[0]).sort()).toEqual(['createdAt', 'email', 'expiresAt', 'ip', 'lastActiveAt', 'name', 'ref', 'role', 'userAgent', 'userId']);
  });

  it('a Super Administrator can sign out one session or all of a person, but not their own current one; each is logged', async () => {
    const { admin } = await setup();
    const m1 = await client(h!.app, 'mgr@example.test'); await client(h!.app, 'mgr@example.test');
    const list = (await admin.get('/security/sessions')).body as { ref: string; email: string; userId: string }[];
    const mine = list.find((x) => x.email === 'admin@example.test')!;
    expect((await admin.post('/security/sessions/revoke', { ref: mine.ref })).status).toBe(404);
    const mgrs = list.filter((x) => x.email === 'mgr@example.test');
    expect((await admin.post('/security/sessions/revoke', { ref: mgrs[0].ref })).body).toEqual({ signedOut: 1 });
    expect((await admin.post('/security/sessions/revoke', { userId: mgrs[0].userId })).body).toEqual({ signedOut: 1 });
    expect((await m1.get('/me')).status).toBe(401);
    expect((await admin.get('/me')).status).toBe(200);
    const logged = await h!.db.select().from(auditLog).where(eq(auditLog.action, 'security.sessions_revoked'));
    expect(logged).toHaveLength(2);
    expect(logged.every((r) => r.actorEmail === 'admin@example.test' && r.summary.includes('mgr@example.test'))).toBe(true);
    expect((await admin.post('/security/sessions/revoke', { ref: 'not-a-ref' })).status).toBe(422);
  });

  it('a blocked account shows on Sign-ins and can be unblocked (logged)', async () => {
    const { admin } = await setup();
    for (let i = 0; i < 5; i++) expect((await login('mgr@example.test', 'wrong-password')).status).toBe(401);
    expect((await login('mgr@example.test', PW)).status).toBe(429);
    const s = await admin.get('/security/sign-ins?failed=1');
    expect(s.body.locked).toEqual([expect.objectContaining({ email: 'mgr@example.test', failures: 5 })]);
    expect(s.body.attempts.every((a: { success: boolean }) => !a.success)).toBe(true);
    expect((await admin.post('/security/unlock', { email: 'mgr@example.test' })).status).toBe(200);
    expect((await admin.get('/security/sign-ins')).body.locked).toEqual([]);
    expect((await admin.post('/security/unlock', { email: 'mgr@example.test' })).status).toBe(404);
    const [line] = await h!.db.select().from(auditLog).where(eq(auditLog.action, 'security.unlock'));
    expect(line.summary).toBe('Unblocked sign-in for mgr@example.test');
  });

  it('activity log filters work, and the CSV export is logged and safe for spreadsheets', async () => {
    const { admin } = await setup();
    await h!.db.insert(auditLog).values({ actorEmail: 'mgr@example.test', action: 'project.update', summary: '=HYPERLINK("http://evil.example")' });
    const all = await admin.get('/security/activity');
    expect(all.body.items.length).toBeGreaterThan(1);
    const byWho = await admin.get('/security/activity?who=mgr%40example');
    expect(byWho.body.items.map((r: { action: string }) => r.action)).toEqual(['project.update']);
    expect((await admin.get('/security/activity?action=auth.login')).body.items.every((r: { action: string }) => r.action === 'auth.login')).toBe(true);
    expect((await admin.get('/security/activity?action=DROP%20TABLE')).status).toBe(422);
    const me = await (await h!.app.request('/studio/api/me', { headers: { Cookie: admin.cookie } })).json();
    const res = await h!.app.request('/studio/api/security/activity/export', { method: 'POST', headers: { Cookie: admin.cookie, Origin: ORIGIN, 'X-CSRF-Token': me.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ who: 'mgr@example' }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    const csv = await res.text();
    expect(csv).toContain("'=HYPERLINK");   // a formula is neutralised
    const [line] = await h!.db.select().from(auditLog).where(eq(auditLog.action, 'security.audit_export'));
    expect(line.summary).toBe('Exported 1 activity log entry');
  });

  it('data protection: the register counts real data; the CNDP details save and are logged', async () => {
    const { admin } = await setup();
    const d = await admin.get('/security/data-protection');
    expect(d.body.register.find((r: { what: string }) => r.what === 'Staff accounts').count).toBe(5);
    expect(d.body.details).toEqual({ cndpNumber: '', contactName: '', contactEmail: '' });
    expect((await admin.put('/security/data-protection', { cndpNumber: 'D-W-000/2026', contactName: 'Fake Contact', contactEmail: 'not-an-email' })).status).toBe(422);
    const ok = await admin.put('/security/data-protection', { cndpNumber: 'D-W-000/2026', contactName: 'Fake Contact', contactEmail: 'DPO@example.test' });
    expect(ok.body).toEqual({ cndpNumber: 'D-W-000/2026', contactName: 'Fake Contact', contactEmail: 'dpo@example.test' });
    expect((await admin.get('/security/data-protection')).body.details.cndpNumber).toBe('D-W-000/2026');
    expect(await h!.db.select().from(auditLog).where(eq(auditLog.action, 'security.dataprotection'))).toHaveLength(1);
  });

  it('nightly clean-up: expired sessions, sign-in records after 7 days, activity after 2 years; newer ones stay', async () => {
    const { admin } = await setup();
    const now = new Date();
    await h!.db.insert(sessions).values({ id: 'f'.repeat(64), userId: (await admin.get('/me')).body.user.id, csrfToken: 'x', expiresAt: new Date(now.getTime() - 1000) });
    await h!.db.insert(loginAttempts).values([{ email: 'old@example.test', success: false, createdAt: new Date(now.getTime() - 8 * 864e5) }, { email: 'new@example.test', success: false }]);
    const old = new Date(now); old.setUTCFullYear(old.getUTCFullYear() - 2); old.setUTCDate(old.getUTCDate() - 1);
    await h!.db.insert(auditLog).values([{ action: 'test.old', at: old }, { action: 'test.recent', at: new Date(now.getTime() - 400 * 864e5) }]);
    expect(await purgeSecurityRecords(h!.db, now)).toEqual({ sessions: 1, signIns: 1, audit: 1 });
    expect((await h!.db.select().from(loginAttempts)).map((r) => r.email)).not.toContain('old@example.test');
    const actions = (await h!.db.select().from(auditLog)).map((r) => r.action);
    expect(actions).not.toContain('test.old');
    expect(actions).toContain('test.recent');
    expect(actions).toContain('security.audit_purge');
    expect((await admin.get('/me')).status).toBe(200);   // live sessions untouched
  });
});
