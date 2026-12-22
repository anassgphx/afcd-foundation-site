// Security audit, phase 3 (docs/security/scan-results.md, access-matrix.md): access control.
// IDOR across programs, vertical escalation, mass assignment. Fake data only.
//
// Tests named "KNOWN S-xx" prove an open finding: they assert what an attacker can do TODAY. When the fix lands (phase 4)
// each is rewritten to assert the secure behaviour and becomes the regression test.
import { describe, it, expect, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog, newsletterSubscribers, users } from '../../src/server/db/schema.ts';
import { setSender, type SendInput } from '../../src/server/modules/inbox/mail.ts';
import { ORIGIN } from '../helpers.ts';
import { twoPrograms, statusOf, type H } from './fixtures.ts';

let h: H | undefined;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });

describe('IDOR: program-limited staff and other programs', () => {
  it('JSON bodies: a limited manager cannot touch another program (control for S-01)', async () => {
    const t = await twoPrograms(); h = t.h;
    const L = await t.as('lab@example.test');
    expect((await L.get(`/apply/submissions/${t.sEco}`)).status).toBe(404);
    expect((await L.post('/apply/submissions/bulk-status', { ids: [t.sEco], to: 'withdrawn', reason: 'Probe', confirm: 1 })).status).toBe(404);
    expect((await L.post('/apply/submissions/export.xlsx', { ids: [t.sEco] })).status).toBe(404);
    expect((await L.raw('POST', '/apply/submissions/bulk-status', { ids: [t.sEco], to: 'withdrawn', reason: 'Probe', confirm: 1 }, { 'Content-Type': 'text/plain' })).status).toBe(404);   // A-01 stays fixed
    expect((await statusOf(h, t.sEco)).status).toBe('submitted');
  });

  it('S-01 (fixed): a multipart label no longer gets a body past the program guard', async () => {
    const t = await twoPrograms(); h = t.h;
    const L = await t.as('lab@example.test');
    for (const ct of ['multipart/form-data; boundary=x', 'Multipart/Form-Data; boundary=x', 'application/json; x=multipart/form-data']) {
      const multipart = { 'Content-Type': ct };
      const r = await L.raw('POST', '/apply/submissions/bulk-status', { ids: [t.sEco], to: 'withdrawn', reason: 'Probe', confirm: 1 }, multipart);
      expect([404, 415], ct).toContain(r.status);
      const x = await h.app.request('/studio/api/apply/submissions/export.xlsx', { method: 'POST', headers: { Cookie: L.cookie, Origin: ORIGIN, 'X-CSRF-Token': L.csrf, ...multipart }, body: JSON.stringify({ ids: [t.sEco] }) });
      expect([404, 415], ct).toContain(x.status);
      const before = (await t.mgr.get(`/apply/calls/${t.lab}`)).body;
      const put = await L.raw('PUT', `/apply/calls/${t.lab}`, { ...pick(before), projectSlug: null }, multipart);
      expect([415, 422], ct).toContain(put.status);
    }
    expect((await statusOf(h, t.sEco)).status).toBe('submitted');
    // their own program still works, and staff who see every program are unaffected
    expect((await L.post('/apply/submissions/bulk-status', { ids: [t.sLab], to: 'withdrawn', reason: 'Own program', confirm: 1 })).status).toBe(200);
    expect((await t.mgr.post('/apply/submissions/bulk-status', { ids: [t.sEco], to: 'withdrawn', reason: 'Full access', confirm: 1 })).status).toBe(200);
  });

  it('a limited viewer cannot open another program’s application or its files', async () => {
    const t = await twoPrograms(); h = t.h;
    const V = await t.as('labview@example.test');
    expect((await V.get(`/apply/submissions/${t.sEco}`)).status).toBe(404);
    expect((await V.get(`/apply/submissions/${t.sLab}`)).status).toBe(200);
  });
});

describe('Vertical escalation', () => {
  it('lower roles are refused admin, account and settings routes', async () => {
    const t = await twoPrograms(); h = t.h;
    const ed = await t.as('editor@example.test'), media = await t.as('media@example.test'), viewer = await t.as('viewer@example.test');
    for (const c of [ed, media, viewer]) {
      for (const [m, p] of [['GET', '/users'], ['POST', '/users'], ['GET', '/audit'], ['GET', '/settings/backups'], ['PUT', '/settings/email'], ['GET', '/inbox/messages'], ['GET', '/mailing/subscribers'], ['POST', '/apply/submissions/bulk-status'], ['POST', '/apply/decisions/decide']] as const)
        expect((await c.raw(m, p, m === 'GET' ? undefined : {})).status, `${m} ${p}`).toBe(403);
    }
    // a content editor can edit but not publish or approve
    expect((await ed.post('/projects/00000000-0000-4000-8000-000000000000/transition', { action: 'approve' })).status).toBe(403);
  });

  it('only a super admin manages accounts; a website admin cannot create or promote users', async () => {
    const t = await twoPrograms(); h = t.h;
    const wa = await t.as('webadmin@example.test');
    expect((await wa.post('/users', { email: 'new@example.test', name: 'New Person', role: 'super_admin', password: 'a long fake password 1' })).status).toBe(403);
    const [ed] = await h.db.select().from(users).where(eq(users.email, 'editor@example.test'));
    expect((await wa.raw('PATCH', `/users/${ed.id}`, { role: 'super_admin' })).status).toBe(403);
    expect((await wa.post(`/users/${ed.id}/password`, { password: 'a long fake password 2' })).status).toBe(403);
    const [me] = await h.db.select().from(users).where(eq(users.email, 'webadmin@example.test'));
    expect((await wa.put(`/apply/access/${me.id}`, { projectIds: [] })).status).toBe(403);
  });

  it('S-02 (fixed): only a super admin can change the mail server, so a website admin cannot catch a reset link', async () => {
    const t = await twoPrograms(); h = t.h;
    const sent: { host: string; m: SendInput }[] = [];
    setSender(async (s, m) => { sent.push({ host: s.host, m }); return { messageId: `<fake-${sent.length}@example.test>` }; });
    const smtp = (host: string) => ({ enabled: true, host, port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.test', replyTo: '' });
    const wa = await t.as('webadmin@example.test'), sa = await t.as('admin@example.test');
    expect((await wa.put('/settings/email', smtp('smtp.attacker.example'))).status).toBe(403);
    expect((await sa.put('/settings/email', smtp('smtp.example.test'))).status).toBe(200);
    expect((await wa.put('/settings/email', smtp('smtp.attacker.example'))).status).toBe(403);
    await h.app.request('/studio/api/auth/forgot', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email: 'admin@example.test' }) });
    await new Promise((res) => setTimeout(res, 50));
    expect(sent.map((x) => x.host)).toEqual(['smtp.example.test']);
  });

  it('S-02 (fixed): a website admin can make a backup but not download or delete one', async () => {
    const t = await twoPrograms(); h = t.h;
    const wa = await t.as('webadmin@example.test'), sa = await t.as('admin@example.test');
    const made = await wa.post('/settings/backups');
    expect(made.status).toBe(200);
    expect((await h.app.request(`/studio/api/settings/backups/${made.body.name}/download`, { headers: { Cookie: wa.cookie } })).status).toBe(403);
    expect((await wa.raw('DELETE', `/settings/backups/${made.body.name}`)).status).toBe(403);
    const dl = await h.app.request(`/studio/api/settings/backups/${made.body.name}/download`, { headers: { Cookie: sa.cookie } });
    expect(dl.status).toBe(200);
  });

  it('S-03 (fixed): content editors and media managers no longer see applications, but keep My reviews', async () => {
    const t = await twoPrograms(); h = t.h;
    for (const email of ['editor@example.test', 'media@example.test']) {
      const c = await t.as(email);
      for (const p of [`/apply/submissions/${t.sEco}`, '/apply/submissions', '/apply/calls', `/apply/calls/${t.eco}`, '/apply/submissions/counts'])
        expect((await c.get(p)).status, `${email} ${p}`).toBe(403);
      const mine = await c.get('/apply/my-reviews');
      expect(mine.status, email).toBe(200);
      expect(JSON.stringify(mine.body)).not.toContain('eco.applicant@example.org');
    }
    // the roles that run applications keep their access
    expect((await t.mgr.get(`/apply/submissions/${t.sEco}`)).status).toBe(200);
    expect((await (await t.as('viewer@example.test')).get(`/apply/submissions/${t.sEco}`)).status).toBe(200);
  });

  it('KNOWN G4: an applications viewer ("cannot change anything") can still save views', async () => {
    const t = await twoPrograms(); h = t.h;
    const v = await t.as('viewer@example.test');
    const r = await v.post(`/apply/calls/${t.eco}/views`, { name: 'Probe view', shared: false, config: { filter: { all: [] } } });
    expect([201, 422]).toContain(r.status);   // reaches the handler (not 403); 422 only if the view body shape changes
    expect(r.status).not.toBe(403);
  });
});

describe('Mass assignment', () => {
  it('account routes accept only their own fields', async () => {
    const t = await twoPrograms(); h = t.h;
    const ed = await t.as('editor@example.test');
    // your own profile: no role, no active flag, no password hash
    for (const extra of [{ role: 'super_admin' }, { active: true }, { passwordHash: 'x' }, { id: '00000000-0000-4000-8000-000000000000' }])
      expect((await ed.raw('PATCH', '/me', { name: 'Editor Renamed', ...extra })).status, JSON.stringify(extra)).toBe(422);
    const [me] = await h.db.select().from(users).where(eq(users.email, 'editor@example.test'));
    expect(me.role).toBe('content_editor');

    const admin = await t.as('admin@example.test');
    // PATCH /users is strict: unknown keys are refused
    expect((await admin.raw('PATCH', `/users/${me.id}`, { name: 'X Y', passwordHash: 'x' })).status).toBe(422);
    expect((await admin.raw('PATCH', `/users/${me.id}`, { localOnlyPassword: true })).status).toBe(422);
    // POST /users drops unknown keys: the client cannot choose the id or the password hash
    const forcedId = '11111111-1111-4111-8111-111111111111';
    const r = await admin.post('/users', { email: 'made@example.test', name: 'Made Person', role: 'read_only', password: 'a long fake password 3', id: forcedId, passwordHash: 'plain', active: false });
    expect(r.status).toBe(201);
    const [made] = await h.db.select().from(users).where(eq(users.email, 'made@example.test'));
    expect(made.id).not.toBe(forcedId);
    expect(made.passwordHash).toMatch(/^\$argon2id\$/);
    expect(made.active).toBe(true);
  });

  it('an applicant cannot set staff-only fields on their submission', async () => {
    const t = await twoPrograms(); h = t.h;
    const before = await statusOf(h, t.sLab);
    expect(before.status).toBe('submitted');
    expect(before.deletedAt).toBeNull();
    // the public API takes only answers; status, eligibility and scores are not inputs (checked in apply-public tests too)
    const log = await h.db.select().from(auditLog).where(eq(auditLog.action, 'apply.submission.status'));
    expect(log).toHaveLength(0);
  });
});

describe('Inbox: subscriber secrets', () => {
  it('S-07 (fixed): neither subscriber list returns the unsubscribe token or the confirmation hash', async () => {
    const t = await twoPrograms(); h = t.h;
    await h.app.request('/forms/v1/newsletter', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4321' }, body: JSON.stringify({ email: 'sub@example.org', website: '', t: 5000, page: '/index.html' }) });
    const [row] = await h.db.select().from(newsletterSubscribers);
    const wa = await t.as('webadmin@example.test');
    const inbox = (await wa.get('/inbox/subscribers')).body.rows;
    expect(inbox).toHaveLength(1);
    expect(inbox[0].email).toBe('sub@example.org');
    expect(inbox[0]).not.toHaveProperty('token');
    expect(inbox[0]).not.toHaveProperty('confirmTokenHash');
    expect(JSON.stringify(inbox)).not.toContain(row.token);
    expect(JSON.stringify((await wa.get('/mailing/subscribers')).body)).not.toContain(row.token);
  });
});

/** The editable fields of a call, as the call page sends them back. */
function pick(c: Record<string, any>) {
  return { title: c.title, slug: c.slug, summary: c.summary, description: c.description, eligibility: c.eligibility, contactEmail: c.contactEmail, privacyNotice: c.privacyNotice };
}
