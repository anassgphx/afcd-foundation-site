// Security audit, phase 3: Moroccan Law 09-08 (personal data) — erasure, retention and consent records. Fake data only.
// Art. 3 (only what is needed, kept no longer than needed), art. 4 (consent you can prove), art. 8 (right to have data erased).
import { describe, it, expect, afterEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { existsSync } from 'node:fs';
import { makeApp, addUser, client } from '../helpers.ts';
import { applyFiles, applySubmissions, auditLog, formAckMessages, formSubmissions, newsletterMessages, newsletterSubscribers } from '../../src/server/db/schema.ts';
import { purgeExpired } from '../../src/server/modules/forms/service.ts';
import { purgeUnconfirmed } from '../../src/server/modules/mailing/service.ts';
import { store, filePath } from '../../src/server/modules/apply/files.ts';
import { BIN_DAYS, emptyBin } from '../../src/server/modules/apply/erase.ts';
import { statusOf, twoPrograms, type H } from './fixtures.ts';

let h: H | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const SITE = 'http://localhost:4321';
const contact = (over: Record<string, unknown> = {}) => h!.app.request('/forms/v1/contact', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE, 'X-Forwarded-For': `203.0.113.${Math.floor(Math.random() * 200)}` },
  body: JSON.stringify({ topic: 'Volunteering', name: 'Erase Me', email: 'erase.me@example.org', phone: '+212600000000', org: '', message: 'Fake message to erase.', consent: true, website: '', t: 9000, ...over }) });
const subscribe = (email: string) => h!.app.request('/forms/v1/newsletter', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE }, body: JSON.stringify({ email, website: '', t: 5000, page: '/index.html' }) });

describe('Right to erasure (art. 8)', () => {
  it('deleting a contact message erases it and its acknowledgement email row', async () => {
    h = await makeApp();
    await addUser(h.db, 'webadmin@example.test', 'website_admin');
    expect((await contact()).status).toBe(200);
    const [m] = await h.db.select().from(formSubmissions);
    await h.db.insert(formAckMessages).values({ submissionId: m.id, toEmail: m.email });
    const wa = await client(h.app, 'webadmin@example.test');
    expect((await wa.post('/inbox/delete', { ids: [m.id] })).body).toEqual({ deleted: 1 });
    expect(await h.db.select().from(formSubmissions)).toHaveLength(0);
    expect(await h.db.select().from(formAckMessages)).toHaveLength(0);
  });

  it('deleting a subscriber from Mailing blanks their address in the outbox', async () => {
    h = await makeApp();
    await addUser(h.db, 'webadmin@example.test', 'website_admin');
    await subscribe('gone@example.org');
    const [s] = await h.db.select().from(newsletterSubscribers);
    await h.db.insert(newsletterMessages).values({ kind: 'confirm', subscriberId: s.id, toEmail: s.email, status: 'sent' });
    const wa = await client(h.app, 'webadmin@example.test');
    expect((await wa.post('/mailing/subscribers/delete', { ids: [s.id] })).status).toBe(200);
    expect(JSON.stringify(await h.db.select().from(newsletterMessages))).not.toContain('gone@example.org');
  });

  it('L-01 (fixed): deleting the subscriber from the Inbox screen also erases their address from the outbox and stops queued mail', async () => {
    h = await makeApp();
    await addUser(h.db, 'webadmin@example.test', 'website_admin');
    await subscribe('still-here@example.org');
    const [s] = await h.db.select().from(newsletterSubscribers);
    await h.db.insert(newsletterMessages).values([{ kind: 'confirm', subscriberId: s.id, toEmail: s.email, status: 'sent' }, { kind: 'welcome', subscriberId: s.id, toEmail: s.email, status: 'queued' }]);
    const wa = await client(h.app, 'webadmin@example.test');
    expect((await wa.post(`/inbox/subscribers/${s.id}/delete`, {})).status).toBe(200);
    expect(await h.db.select().from(newsletterSubscribers)).toHaveLength(0);
    const left = await h.db.select().from(newsletterMessages);
    expect(JSON.stringify(left)).not.toContain('still-here@example.org');
    expect(left.filter((m) => m.status === 'queued')).toHaveLength(0);   // nothing left to send to them
    expect(left.find((m) => m.kind === 'welcome')!.status).toBe('cancelled');
  });

  // a fake uploaded file for an application, on disk and in apply_files
  async function fakeFile(subId: string) {
    const [s] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.id, subId));
    const { key, sha256 } = store(h!.cfg, new TextEncoder().encode('%PDF-1.4 fake cv'));
    await h!.db.insert(applyFiles).values({ submissionId: s.id, draftId: s.draftId, callId: s.callId, fieldId: 'cv', originalName: 'cv.pdf', storageKey: key, kind: 'pdf', mime: 'application/pdf', bytes: 16, sha256 });
    return filePath(h!.cfg, key);
  }
  /** Every row of every table, as text: the applicant's details must appear nowhere after an erase. */
  async function everything() {
    const tables = (await h!.db.execute(sql`select tablename from pg_tables where schemaname = 'public'`)) as unknown as { rows: { tablename: string }[] };
    let all = '';
    for (const { tablename } of tables.rows) all += JSON.stringify(((await h!.db.execute(sql.raw(`select * from "${tablename}"`))) as unknown as { rows: unknown[] }).rows);
    return all;
  }

  it('L-02 (fixed): a super admin can erase one application in Deleted; no trace of the applicant is left', async () => {
    const t = await twoPrograms(); h = t.h;
    const disk = await fakeFile(t.sEco);
    expect(existsSync(disk)).toBe(true);
    const [s] = await h.db.select().from(applySubmissions).where(eq(applySubmissions.id, t.sEco));
    const admin = await t.as('admin@example.test');
    // not in Deleted yet: refused
    expect((await admin.raw('POST', `/apply/submissions/${t.sEco}/erase`, { confirm: s.reference })).status).toBe(409);
    expect((await t.mgr.raw('DELETE', `/apply/submissions/${t.sEco}`, { reason: 'Applicant asked to be erased' })).status).toBe(200);
    // the reference must be typed
    expect((await admin.raw('POST', `/apply/submissions/${t.sEco}/erase`, { confirm: 'wrong' })).status).toBe(422);
    const r = await admin.raw('POST', `/apply/submissions/${t.sEco}/erase`, { confirm: s.reference.toLowerCase() });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, files: 1 });
    expect(existsSync(disk)).toBe(false);
    const all = await everything();
    for (const trace of ['eco.applicant@example.org', 'Eco Applicant']) expect(all, trace).not.toContain(trace);
    // the other applicant is untouched, and the log keeps the reference only
    expect(all).toContain('lab.applicant@example.org');
    const [line] = await h.db.select().from(auditLog).where(eq(auditLog.action, 'apply.submission.erase'));
    expect(line.summary).toBe(`${s.reference} erased for good`);
    expect(line.actorEmail).toBe('admin@example.test');
  });

  it('L-02 (fixed): only a super admin can erase', async () => {
    const t = await twoPrograms(); h = t.h;
    const [s] = await h.db.select().from(applySubmissions).where(eq(applySubmissions.id, t.sEco));
    expect((await t.mgr.raw('DELETE', `/apply/submissions/${t.sEco}`, {})).status).toBe(200);
    for (const who of ['mgr@example.test', 'webadmin@example.test', 'viewer@example.test', 'editor@example.test'])
      expect([403], who).toContain((await (await t.as(who)).raw('POST', `/apply/submissions/${t.sEco}/erase`, { confirm: s.reference })).status);
    expect(await statusOf(h, t.sEco)).toBeDefined();
  });

  it('L-02 (fixed): applications in Deleted for more than 30 days are erased by the nightly job, newer ones stay', async () => {
    const t = await twoPrograms(); h = t.h;
    const disk = await fakeFile(t.sEco);
    for (const id of [t.sEco, t.sLab]) expect((await t.mgr.raw('DELETE', `/apply/submissions/${id}`, {})).status).toBe(200);
    await h.db.update(applySubmissions).set({ deletedAt: new Date(Date.now() - (BIN_DAYS + 1) * 864e5) }).where(eq(applySubmissions.id, t.sEco));
    expect(await emptyBin(h.db, h.cfg)).toBe(1);
    expect(await statusOf(h, t.sEco)).toBeUndefined();
    expect(await statusOf(h, t.sLab)).toBeDefined();
    expect(existsSync(disk)).toBe(false);
    const [line] = await h.db.select().from(auditLog).where(eq(auditLog.action, 'apply.submission.erase'));
    expect(line.actorEmail).toBeNull();
    expect(line.summary).toContain('after 30 days in Deleted');
    expect(await emptyBin(h.db, h.cfg)).toBe(0);
  });
});

describe('Retention (art. 3)', () => {
  it('contact messages past the retention period are deleted by the nightly job', async () => {
    h = await makeApp();
    await contact(); await contact({ email: 'second@example.org' });
    await h.db.update(formSubmissions).set({ createdAt: new Date(Date.now() - 400 * 864e5) }).where(eq(formSubmissions.email, 'erase.me@example.org'));
    expect(await purgeExpired(h.db)).toBeGreaterThan(0);
    expect((await h.db.select().from(formSubmissions)).map((r) => r.email)).toEqual(['second@example.org']);
  });

  it('newsletter addresses never confirmed are deleted', async () => {
    h = await makeApp();
    await subscribe('never-confirmed@example.org');
    await h.db.update(newsletterSubscribers).set({ status: 'unconfirmed', updatedAt: new Date(Date.now() - 365 * 864e5) });
    expect(await purgeUnconfirmed(h.db)).toBe(1);
    expect(await h.db.select().from(newsletterSubscribers)).toHaveLength(0);
  });
});

describe('Consent you can prove (art. 4)', () => {
  it('KNOWN L-03: a contact message stores when consent was given, but not what the person agreed to', async () => {
    h = await makeApp();
    await contact();
    const [m] = await h.db.select().from(formSubmissions);
    expect(m.consentAt).toBeInstanceOf(Date);
    expect(Object.keys(m).some((k) => /consent(Text|Version|Wording|Notice)/i.test(k))).toBe(false);   // no wording or version kept
  });

  it('a contact message without consent is refused', async () => {
    h = await makeApp();
    expect((await contact({ consent: false })).status).toBe(422);
    expect(await h.db.select().from(formSubmissions)).toHaveLength(0);
  });

  it('the contact form keeps nothing it does not ask for', async () => {
    h = await makeApp();
    const r = await contact({ nationalId: 'AB123456', birthDate: '2000-01-01' });
    if (r.status === 200) expect(JSON.stringify(await h.db.select().from(formSubmissions))).not.toContain('AB123456');
    else expect(r.status).toBe(422);
  });
});
