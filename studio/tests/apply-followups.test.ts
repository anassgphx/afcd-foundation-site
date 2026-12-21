// AFCD Apply → Unfinished applications: the list staff see and the one follow-up email. All data is fake; no email is sent.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyCalls, applyDrafts, applyFollowups, applyReminders, applyResumeTokens, applySubmissions, auditLog, users } from '../src/server/db/schema.ts';
import { setSender, saveMailSettings, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { runFollowups } from '../src/server/modules/apply/followups.ts';
import { runReminders } from '../src/server/modules/apply/reminders.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const HOUR = 3600_000;
type Row = { id: string; name: string; email: string; state: string; step: number; steps: number };

describe('apply: unfinished applications', () => {
  let sent: SendInput[], id: string, mgr: Awaited<ReturnType<typeof client>>;
  beforeEach(async () => {
    h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    sent = []; setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    mgr = await client(h.app, 'mgr@afcd.test'); const rev = await client(h.app, 'rev@afcd.test');
    await mail(true);
    id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    const form = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: form.rev });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' }); await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' });
  });
  const mail = async (enabled: boolean) => { const [u] = await h!.db.select().from(users).where(eq(users.email, 'mgr@afcd.test'));
    await saveMailSettings(h!.db, h!.cfg, { id: u.id, email: u.email }, { enabled, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' }); };
  const pub = async (method: string, path: string, body: unknown, token = '') => { const r = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: 'http://localhost:4321', 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; };
  /** Someone starts an application and was last active `idle` hours ago. */
  const start = async (answers: Record<string, unknown>, { lang = 'en', idle = 48 } = {}) => {
    const s = await pub('POST', '/calls/youth-2099/drafts', { lang });
    await h!.db.update(applyDrafts).set({ answers, updatedAt: new Date(Date.now() - idle * HOUR), expiresAt: new Date('2099-12-31') }).where(eq(applyDrafts.id, s.body.draft.id));
    return { id: s.body.draft.id as string, token: s.body.token as string };
  };
  const list = async () => (await mgr.get(`/apply/calls/${id}/unfinished`)).body as { items: Row[]; returned: number; blocked: string | null };
  const state = async (d: string) => (await list()).items.find((r) => r.id === d)?.state;
  const remind = (ids: string[], as = mgr) => as.post(`/apply/calls/${id}/unfinished/remind`, { draftIds: ids });
  const A = { full_name: 'Amina Example', email: 'Amina@example.org', motivation: 'Distinctive answer 7731' };

  it('lists who started, how far they got and why, without their answers', async () => {
    const ready = await start(A), noMail = await start({ full_name: 'Only Name' }), bad = await start({ full_name: 'Half', email: 'half@' }), today = await start({ full_name: 'Busy', email: 'busy@example.org' }, { idle: 2 });
    await start({});   // only looked: not an application
    const older = await start({ full_name: 'Twice', email: 'twice@example.org' }, { idle: 90 }), newer = await start({ full_name: 'Twice', email: 'TWICE@example.org' }, { idle: 50 });
    const r = await list();
    expect(r.items).toHaveLength(6); expect(r.blocked).toBeNull();
    expect(Object.fromEntries(r.items.map((x) => [x.id, x.state]))).toEqual({ [ready.id]: 'ready', [noMail.id]: 'no_email', [bad.id]: 'no_email', [today.id]: 'active', [older.id]: 'duplicate', [newer.id]: 'ready' });
    const a = r.items.find((x) => x.id === ready.id)!;
    expect(a).toMatchObject({ name: 'Amina Example', email: 'amina@example.org', step: 1 }); expect(a.steps).toBeGreaterThan(1);
    expect(JSON.stringify(r)).not.toContain('Distinctive answer');
  });

  it('sends one email per person, in their language, with a working link and no answers; never a second one', async () => {
    const a = await start(A, { lang: 'fr' });
    expect((await remind([a.id])).body).toEqual({ queued: 1, skipped: 0 });
    expect(await state(a.id)).toBe('queued');
    expect((await remind([a.id])).body).toEqual({ queued: 0, skipped: 1 });   // pressed twice
    expect(await runFollowups(h!.db, h!.cfg)).toEqual({ sent: 1, failed: 0 });
    expect(await runFollowups(h!.db, h!.cfg)).toEqual({ sent: 0, failed: 0 });
    expect(sent).toHaveLength(1); expect(sent[0].to).toBe('amina@example.org'); expect(sent[0].subject).toMatch(/^Terminez/);
    const text = `${sent[0].text}${sent[0].html ?? ''}`;
    expect(text).not.toContain('Distinctive answer'); expect(sent[0].text).not.toContain('{');
    expect(await state(a.id)).toBe('reminded');
    expect((await remind([a.id])).body.queued).toBe(0);
    // starting again with the same address does not earn a second email
    const again = await start({ ...A, email: 'amina@example.org' }, { idle: 30 });
    expect(await state(again.id)).toBe('reminded'); expect((await remind([again.id])).body.queued).toBe(0);
    // the link opens the saved application, once
    const token = /#resume=([A-Za-z0-9_-]{43})/.exec(sent[0].text)![1];
    const open = await pub('POST', '/resume', { token }); expect(open.status).toBe(200);
    expect(JSON.stringify(open.body)).toContain('Distinctive answer');
    expect((await pub('POST', '/resume', { token })).status).toBe(404);
    const log = (await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.followup'))).map((x) => `${x.summary}${JSON.stringify(x.meta)}`);
    expect(log).toHaveLength(1); expect(log[0]).not.toContain('example.org');
  });

  it('leaves alone people who applied, are still working on it, or asked for the reminder themselves', async () => {
    const applied = await start({ full_name: 'Done', email: 'done@example.org' }), asked = await start({ full_name: 'Asked', email: 'asked@example.org' }), busy = await start({ full_name: 'Busy', email: 'busy@example.org' }, { idle: 3 });
    const [d] = await h!.db.select().from(applyDrafts).where(eq(applyDrafts.id, applied.id));
    await h!.db.insert(applySubmissions).values({ callId: id, versionId: d.versionId, reference: 'TEST-1', idempotencyKey: 'x'.repeat(20), answers: {}, applicantName: 'Done', applicantEmail: 'done@example.org', status: 'withdrawn', eligibilityAuto: { result: 'not_assessed', reasons: [], rules: [], formVersion: 1 } } as any);
    await h!.db.insert(applyReminders).values({ draftId: asked.id, email: 'asked@example.org', consentAt: new Date() });
    expect([await state(applied.id), await state(asked.id), await state(busy.id)]).toEqual(['applied', 'asked', 'active']);
    expect((await remind([applied.id, asked.id, busy.id])).body).toEqual({ queued: 0, skipped: 3 });
    await runFollowups(h!.db, h!.cfg); expect(sent).toHaveLength(0);
  });

  it('checks again just before sending: someone who applied, came back, or a paused call gets nothing', async () => {
    const a = await start(A), b = await start({ full_name: 'Back', email: 'back@example.org' }), c = await start({ full_name: 'Paused', email: 'paused@example.org' });
    expect((await remind([a.id, b.id])).body.queued).toBe(2);
    await h!.db.update(applyDrafts).set({ status: 'submitted' }).where(eq(applyDrafts.id, a.id));
    await h!.db.update(applyDrafts).set({ updatedAt: new Date() }).where(eq(applyDrafts.id, b.id));
    expect(await runFollowups(h!.db, h!.cfg)).toEqual({ sent: 0, failed: 0 });
    expect(await state(b.id)).toBe('active');
    expect((await remind([c.id])).body.queued).toBe(1);
    await h!.db.update(applyCalls).set({ status: 'paused' }).where(eq(applyCalls.id, id));
    await runFollowups(h!.db, h!.cfg);
    expect(sent).toHaveLength(0); expect(await h!.db.select().from(applyFollowups)).toHaveLength(0);
    expect((await list()).blocked).toMatch(/open/); expect((await remind([c.id])).status).toBe(409);
  });

  it('counts people who applied after the reminder', async () => {
    const a = await start(A); await remind([a.id]); await runFollowups(h!.db, h!.cfg);
    await h!.db.update(applyDrafts).set({ status: 'submitted' }).where(eq(applyDrafts.id, a.id));
    expect(await list()).toMatchObject({ items: [], returned: 1 });
  });

  it('tries three times, half an hour apart, then says it was not sent and can be sent again', async () => {
    const a = await start(A, { idle: 200 }); await remind([a.id]);
    let n = 0; setSender(async () => { n++; throw new Error('mail server down'); });
    for (const m of [0, 1, 31, 62, 93, 124]) await runFollowups(h!.db, h!.cfg, new Date(Date.now() + m * 60_000));
    expect(n).toBe(3); expect(await state(a.id)).toBe('failed');
    expect(await h!.db.select().from(applyResumeTokens)).toHaveLength(0);   // a link nobody received opens nothing
    setSender(async (_s, m) => { sent.push(m); return { messageId: '<x@example.org>' }; });
    expect((await remind([a.id])).body.queued).toBe(1); await runFollowups(h!.db, h!.cfg);
    expect(sent).toHaveLength(1); expect(await state(a.id)).toBe('reminded');
  });

  it('waits while email sending is off, and says so', async () => {
    const a = await start(A); await remind([a.id]); await mail(false);
    expect(await runFollowups(h!.db, h!.cfg)).toEqual({ sent: 0, failed: 0 });
    expect(await state(a.id)).toBe('queued'); expect((await list()).blocked).toMatch(/Email sending/);
    await mail(true); expect((await runFollowups(h!.db, h!.cfg)).sent).toBe(1);
  });

  it('previews the email in each language without a real link', async () => {
    for (const [l, word] of [['en', 'Finish'], ['fr', 'Terminez'], ['ar', 'أكمل']]) {
      const p = (await mgr.get(`/apply/calls/${id}/unfinished/preview?lang=${l}`)).body;
      expect(p.subject).toContain(word); expect(p.subject).toContain('Youth Programme 2099'); expect(p.text).not.toContain('{');
    }
    expect(await h!.db.select().from(applyResumeTokens)).toHaveLength(0);
  });

  it('uses the text staff saved: this call’s own, else Studio’s default, else the built-in one', async () => {
    const T = async (q = id) => (await mgr.get(`/apply/email-templates?call=${q}`)).body.templates.find((t: { key: string }) => t.key === 'unfinished');
    const t = await T(); expect(t).toMatchObject({ group: 'unfinished', source: 'built-in' }); expect(Object.keys(t.variables)).toContain('continue_link');
    const save = (patch: object, q = id, rev = 0) => mgr.put(`/apply/email-templates/unfinished?call=${q}`, { rev, variants: { ...t.variants, en: { ...t.variants.en, ...patch } } });
    expect((await save({ subject: 'Default: {{call_title}}' }, 'default')).status).toBe(200);
    expect((await mgr.get(`/apply/calls/${id}/unfinished/preview?lang=en`)).body.subject).toBe('Default: Youth Programme 2099');
    expect((await save({ subject: 'Still time, {{applicant_name}}', heading: 'Come back', button: 'Open it', body: 'Hello {{applicant_name}}, finish “{{call_title}}” before {{deadline}}. Questions: {{contact_email}}.' })).status).toBe(200);
    const a = await start(A), b = await start({ full_name: 'Win at evil.com', email: 'b@example.org' }); await remind([a.id, b.id]); await runFollowups(h!.db, { ...h!.cfg, publicSiteUrl: 'https://example.org/' });
    const [m, n] = ['amina@example.org', 'b@example.org'].map((to) => sent.find((s) => s.to === to)!);
    expect(m.subject).toBe('Still time, Amina Example'); expect(m.text).toContain('Come back'); expect(m.text).toContain('2099'); expect(m.text).toContain('apply@afcd.test'); expect(m.text).not.toContain('{{');
    expect(m.text).toMatch(/Open it: https:\S+#resume=[A-Za-z0-9_-]{43}/);   // the link is there even when the message leaves it out
    expect(`${n.subject}${n.text}`).not.toContain('evil.com');
    // the languages nobody changed keep their text, and the call can go back to the default
    expect((await mgr.get(`/apply/calls/${id}/unfinished/preview?lang=fr`)).body.subject).toMatch(/^Terminez/);
    expect((await mgr.raw('DELETE', `/apply/email-templates/unfinished?call=${id}`)).status).toBe(200); expect((await T()).source).toBe('default');
  });

  it('refuses texts that would show the personal link in a subject or use an unknown variable', async () => {
    const t = (await mgr.get(`/apply/email-templates?call=${id}`)).body.templates.find((x: { key: string }) => x.key === 'unfinished');
    const save = (patch: object) => mgr.put(`/apply/email-templates/unfinished?call=${id}`, { rev: 0, variants: { en: { ...t.variants.en, ...patch } } });
    for (const p of [{ subject: 'Go {{continue_link}}' }, { heading: 'Go {{ continue_link }}' }, { button: 'Open {{call_title}}' }, { button: '' }, { body: 'Your reference is {{reference}}.' }]) expect((await save(p)).status).toBe(422);
    expect((await mgr.put(`/apply/email-templates/receipt?call=${id}`, { rev: 0, variants: { en: { subject: 'Thanks', body: 'Open {{continue_link}} now.' } } })).status).toBe(422);
    // it is not an email for applications: the message writer neither offers nor accepts it
    expect((await mgr.post('/apply/messages/preview', { submissionId: '00000000-0000-4000-8000-000000000000', key: 'unfinished' })).status).toBe(422);
  });

  it('only people who may read applications see the list, and only people who may email applicants send', async () => {
    const a = await start(A);
    await addUser(h!.db, 'view@afcd.test', 'application_viewer'); await addUser(h!.db, 'judge@afcd.test', 'application_reviewer');
    const view = await client(h!.app, 'view@afcd.test'), judge = await client(h!.app, 'judge@afcd.test');
    expect((await view.get(`/apply/calls/${id}/unfinished`)).status).toBe(200); expect((await remind([a.id], view)).status).toBe(403);
    expect((await judge.get(`/apply/calls/${id}/unfinished`)).status).toBe(200); expect((await remind([a.id], judge)).status).toBe(403);
    expect((await mgr.get('/apply/calls/00000000-0000-4000-8000-000000000000/unfinished')).status).toBe(404);
    expect((await remind([])).status).toBe(422); expect(await h!.db.select().from(applyFollowups)).toHaveLength(0);
  });

  it('keeps the applicants’ own reminder separate', async () => {
    const a = await start(A); await h!.db.insert(applyReminders).values({ draftId: a.id, email: 'amina@example.org', consentAt: new Date('2099-01-01') });
    await runFollowups(h!.db, h!.cfg); expect(sent).toHaveLength(0);
    expect((await runReminders(h!.db, h!.cfg, new Date('2099-02-14T10:00:00Z'))).sent).toBe(1);
  });
});
