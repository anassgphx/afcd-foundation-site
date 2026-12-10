// AFCD Apply → "Finish later": the one deadline reminder an applicant can ask for. All data is fake; no email is sent.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyDrafts, applyReminders, auditLog, users } from '../src/server/db/schema.ts';
import { setSender, saveMailSettings, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { deadlineText, runReminders } from '../src/server/modules/apply/reminders.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
// the call closes on 15 February 2099 at 23:59 in Morocco
const DUE = new Date('2099-02-14T10:00:00Z');

describe('apply: deadline reminders', () => {
  let sent: SendInput[], id: string, mgr: Awaited<ReturnType<typeof client>>;
  beforeEach(async () => {
    h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    sent = []; setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    mgr = await client(h.app, 'mgr@afcd.test'); const rev = await client(h.app, 'rev@afcd.test');
    const [u] = await h.db.select().from(users).where(eq(users.email, 'mgr@afcd.test'));
    await saveMailSettings(h.db, h.cfg, { id: u.id, email: 'mgr@afcd.test' }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
    id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    const form = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: form.rev });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' }); await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' });
  });
  const start = async (lang = 'en') => {
    let token = '';
    const req = async (method: string, path: string, body?: unknown) => { const r = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: 'http://localhost:4321', ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, body: await r.json().catch(() => null) as any }; };
    const s = await req('POST', '/calls/youth-2099/drafts', { lang }); token = s.body.token;
    await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: 'Distinctive Name 7731' } });
    await h!.db.update(applyDrafts).set({ expiresAt: new Date('2099-12-31') }).where(eq(applyDrafts.id, s.body.draft.id));
    return { req, id: s.body.draft.id as string };
  };
  const rows = () => h!.db.select().from(applyReminders);

  it('keeps an address only when the box is ticked, and forgets it when it is unticked', async () => {
    const a = await start();
    expect((await a.req('POST', '/drafts/me/resume-link', { email: 'a@example.org' })).status).toBe(200);
    expect(await rows()).toHaveLength(0);
    await a.req('POST', '/drafts/me/resume-link', { email: 'A@example.org', remind: true });
    expect((await rows())[0]).toMatchObject({ draftId: a.id, email: 'a@example.org' });
    expect((await a.req('GET', '/drafts/me')).body.reminder).toBe(true);
    await a.req('POST', '/drafts/me/resume-link', { email: 'a@example.org', remind: false });
    expect(await rows()).toHaveLength(0);
  });

  it('sends one reminder in the last three days, in the daytime, without answers, then deletes the address', async () => {
    const a = await start('fr');
    await a.req('POST', '/drafts/me/resume-link', { email: 'a@example.org', remind: true }); sent.length = 0;
    expect((await runReminders(h!.db, h!.cfg, new Date('2099-02-10T10:00:00Z'))).sent).toBe(0);   // too early
    expect((await runReminders(h!.db, h!.cfg, new Date('2099-02-14T02:00:00Z'))).sent).toBe(0);   // at night
    expect((await runReminders(h!.db, h!.cfg, DUE)).sent).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('a@example.org');
    expect(sent[0].subject).toMatch(/^Rappel/);
    const mail = `${sent[0].text}${sent[0].html ?? ''}`;
    expect(mail).not.toContain('Distinctive Name');
    expect(await rows()).toHaveLength(0);
    expect((await runReminders(h!.db, h!.cfg, DUE)).sent).toBe(0);
    const log = (await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.reminder'))).map((x) => `${x.summary}${JSON.stringify(x.meta)}`).join();
    expect(log).toContain('Deadline reminder sent'); expect(log).not.toContain('example.org');
    const link = /#resume=([A-Za-z0-9_-]{43})/.exec(mail)!;
    expect(link).not.toBeNull();
  });

  it('never reminds someone who applied, or after the call closed, and not within a day of asking', async () => {
    const a = await start(), b = await start();
    await a.req('POST', '/drafts/me/resume-link', { email: 'a@example.org', remind: true });
    await b.req('POST', '/drafts/me/resume-link', { email: 'b@example.org', remind: true }); sent.length = 0;
    await h!.db.update(applyDrafts).set({ status: 'submitted' }).where(eq(applyDrafts.id, a.id));
    await h!.db.update(applyReminders).set({ consentAt: new Date(DUE.getTime() - 3600_000) }).where(eq(applyReminders.draftId, b.id));
    expect((await runReminders(h!.db, h!.cfg, DUE)).sent).toBe(0);
    expect((await rows()).map((r) => r.email)).toEqual(['b@example.org']);   // the applicant's is already gone
    expect((await runReminders(h!.db, h!.cfg, new Date('2099-02-17T10:00:00Z'))).sent).toBe(0);
    expect(await rows()).toHaveLength(0); expect(sent).toHaveLength(0);
  });

  it('retries a failed email a few times, half an hour apart, then gives up', async () => {
    const a = await start(); await a.req('POST', '/drafts/me/resume-link', { email: 'a@example.org', remind: true });
    let n = 0; setSender(async () => { n++; throw new Error('mail server down'); });
    const at = (m: number) => new Date(DUE.getTime() + m * 60_000);
    for (const m of [0, 1, 31, 62, 93, 124]) await runReminders(h!.db, h!.cfg, at(m));
    expect(n).toBe(3);
  });

  it('writes a midnight deadline as the evening before', () => {
    expect(deadlineText(new Date('2026-12-22T23:00:00Z'), 'Europe/Paris', 'en')).toMatch(/22 December 2026.*23:59/);
  });
});
