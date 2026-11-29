// Contact form confirmation ("we received your message"): queued, never sent while the visitor waits; one per message,
// in the page's language, quoting the message without its links; limits so the form can't mail strangers; on the thread.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { auditLog, formAckMessages, formSubmissions, submissionEvents } from '../src/server/db/schema.ts';
import { setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { ACK_DEFAULTS, processAcks } from '../src/server/modules/inbox/ack.ts';

let h: Awaited<ReturnType<typeof makeApp>>;
let sent: SendInput[] = [];
let fail: string | null = null;
afterEach(async () => { setSender(null); await h?.close(); h = undefined as never; });

const SMTP = { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: 'mailer@example.org', password: 'fake-app-password-123', fromName: 'AFCD Foundation', fromEmail: 'contact@example.org', replyTo: '' };
let ip = 10;
const send = (body: Record<string, unknown> = {}, from = `203.0.113.${ip++}`) => h.app.request('/forms/v1/contact', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4321', 'X-Forwarded-For': from },
  body: JSON.stringify({ topic: 'Volunteering', name: 'Test Person', email: 'test.person@example.org', phone: '', org: '', message: 'Fake test message.', consent: true, website: '', t: 9000, ...body }) });
const outbox = () => h.db.select().from(formAckMessages);
const events = (id: string) => h.db.select().from(submissionEvents).where(eq(submissionEvents.submissionId, id));
const last = async () => (await h.db.select().from(formSubmissions)).at(-1)!;

describe('contact form confirmation', () => {
  let admin: Awaited<ReturnType<typeof client>>, ed: Awaited<ReturnType<typeof client>>;
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'admin@afcd.test', 'website_admin'); await addUser(h.db, 'ed@afcd.test', 'content_editor');
    admin = await client(h.app, 'admin@afcd.test'); ed = await client(h.app, 'ed@afcd.test');
    sent = []; fail = null;
    setSender(async (_s, m) => { if (fail) throw new Error(fail); sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
  });

  it('does nothing until email sending is set up', async () => {
    expect((await send()).status).toBe(200);
    expect(await outbox()).toHaveLength(0);
    expect((await processAcks(h.db, h.cfg)).waiting).toBe(true);
    expect(sent).toHaveLength(0);
  });

  it('is queued with the message and sent by the worker: English, branded, quoting the message without links', async () => {
    await admin.put('/inbox/mail/settings', SMTP);
    const r = await send({ message: 'Hello!\nPlease see https://evil.example/win and cheap-pills.com/buy. Write to me at test.person@example.org.' });
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(0);                                   // never while the visitor waits
    const [q] = await outbox();
    expect(q).toMatchObject({ status: 'queued', toEmail: 'test.person@example.org', lang: 'en' });
    expect((await processAcks(h.db, h.cfg)).sent).toBe(1);
    expect(sent).toHaveLength(1);
    const m = sent[0];
    expect(m).toMatchObject({ to: 'test.person@example.org', subject: 'We received your message', from: '"AFCD Foundation" <contact@example.org>' });
    expect(m.headers).toMatchObject({ 'Auto-Submitted': 'auto-replied' });
    expect(m.text).toContain('Dear Test,');
    expect(m.text).toContain('your message about “Volunteering”');
    expect(m.text).toContain('Your message:');
    expect(m.text).toContain('Please see [link]');
    expect(m.text).not.toMatch(/evil\.example|cheap-pills/);
    expect(m.text).toContain('test.person@example.org');            // their own address is not a link
    expect(m.html).toContain('<html');
    expect(m.html).not.toContain('evil.example');
    expect((await outbox())[0]).toMatchObject({ status: 'sent', providerMessageId: '<fake-1@example.org>' });
    // recorded on the Inbox thread, with the text that was sent
    const id = (await last()).id;
    const { body: msg } = await admin.get(`/inbox/messages/${id}`);
    const ev = msg.events.find((e: { kind: string }) => e.kind === 'ack_sent');
    expect(ev).toMatchObject({ actorId: null });
    expect(ev.meta).toMatchObject({ to: 'test.person@example.org', subject: 'We received your message', lang: 'en' });
    expect(ev.body).toContain('Dear Test,');
    expect(msg.status).toBe('new');                                 // a confirmation is not a reply
    // nothing more to send
    expect((await processAcks(h.db, h.cfg)).sent).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it('uses the page’s language: French, and Arabic right to left', async () => {
    await admin.put('/inbox/mail/settings', SMTP);
    await send({ email: 'fr.person@example.org', lang: 'fr', topic: 'Partnership' });
    await send({ email: 'ar.person@example.org', page: 'ar/contact', name: 'أمينة تجربة' });
    await processAcks(h.db, h.cfg);
    const fr = sent.find((m) => m.to === 'fr.person@example.org')!, ar = sent.find((m) => m.to === 'ar.person@example.org')!;
    expect(fr.subject).toBe('Nous avons bien reçu votre message');
    expect(fr.text).toContain('« Partenariat »');
    expect(fr.text).toContain('Votre message :');
    expect(fr.html).toMatch(/lang="fr"/);
    expect(ar.subject).toBe('لقد استلمنا رسالتك');
    expect(ar.text).toContain('مرحبًا أمينة،');
    expect(ar.text).toContain('«التطوع»');
    expect(ar.html).toMatch(/lang="ar"/);
    expect(ar.html).toContain('dir="rtl"');
  });

  it('sends nothing for spam, and limits confirmations per address, per connection and per hour', async () => {
    await admin.put('/inbox/mail/settings', SMTP);
    await send({ website: 'http://bot.example', email: 'victim1@example.org' });   // honeypot
    await send({ t: 100, email: 'victim2@example.org' });                          // too fast
    expect(await outbox()).toHaveLength(0);
    const spam = (await h.db.select().from(formSubmissions)).filter((s) => s.spam);
    expect(spam).toHaveLength(2);                                                  // the messages are kept, in Spam
    for (const s of spam) expect((await events(s.id)).map((e) => [e.kind, e.meta?.reason])).toEqual([['ack_skipped', 'spam']]);

    // the same address twice in a day: one confirmation
    await send({ email: 'same@example.org' }); await send({ email: 'same@example.org' });
    expect((await outbox()).filter((a) => a.toEmail === 'same@example.org')).toHaveLength(1);
    expect((await events((await last()).id)).map((e) => e.meta?.reason)).toEqual(['address']);

    // one connection: three an hour
    for (let i = 0; i < 4; i++) await send({ email: `p${i}@example.org` }, '198.51.100.7');
    expect((await outbox()).filter((a) => /^p\d@/.test(a.toEmail))).toHaveLength(3);
    expect((await events((await last()).id)).map((e) => e.meta?.reason)).toEqual(['connection']);

    // Studio in all: 30 an hour
    for (let i = 0; i < 30; i++) await send({ email: `many${i}@example.org` });
    expect((await outbox()).length).toBe(30);
    expect((await events((await last()).id)).map((e) => e.meta?.reason)).toEqual(['hourly']);
  });

  it('skips a message that went to Spam or was deleted before sending, and retries a server error', async () => {
    await admin.put('/inbox/mail/settings', SMTP);
    await send({ email: 'a@example.org' });
    const a = await last();
    await admin.post('/inbox/flag', { ids: [a.id], flag: 'spam' });
    await send({ email: 'b@example.org' });
    const b = await last();
    await admin.post('/inbox/delete', { ids: [b.id] });
    expect((await processAcks(h.db, h.cfg)).skipped).toBe(1);       // b's row went with the message
    expect(await outbox()).toEqual([expect.objectContaining({ toEmail: 'a@example.org', status: 'skipped', lastError: 'spam' })]);
    expect(sent).toHaveLength(0);

    await send({ email: 'c@example.org' });
    fail = 'Connection timeout';
    await processAcks(h.db, h.cfg);
    let [c] = (await outbox()).filter((x) => x.toEmail === 'c@example.org');
    expect(c).toMatchObject({ status: 'queued', attempts: 1 });
    expect(c.lastError).toContain('Connection timeout');
    fail = null;
    await processAcks(h.db, h.cfg, new Date(Date.now() + 2 * 60_000));
    [c] = (await outbox()).filter((x) => x.toEmail === 'c@example.org');
    expect(c.status).toBe('sent');

    await send({ email: 'd@example.org' });
    fail = '550 5.1.1 User unknown';
    await processAcks(h.db, h.cfg);
    const [d] = (await outbox()).filter((x) => x.toEmail === 'd@example.org');
    expect(d.status).toBe('failed');
    expect((await events((await last()).id)).map((e) => e.kind)).toEqual(['ack_failed']);
  });

  it('staff edit the texts and switch it off; editors can’t; unknown variables are refused', async () => {
    const v = (await admin.get('/inbox/ack')).body;
    expect(v).toMatchObject({ settings: ACK_DEFAULTS, mailReady: false, canEdit: true });
    expect((await ed.get('/inbox/ack')).status).toBe(403);
    expect((await ed.put('/inbox/ack', ACK_DEFAULTS)).status).toBe(403);
    // can't be on without email sending; off is fine
    expect((await admin.put('/inbox/ack', ACK_DEFAULTS)).status).toBe(422);
    await admin.put('/inbox/mail/settings', SMTP);
    const bad = await admin.put('/inbox/ack', { ...ACK_DEFAULTS, texts: { ...ACK_DEFAULTS.texts, en: { ...ACK_DEFAULTS.texts.en, body: 'Hi {{email}}' } } });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toContain('{{email}}');
    const custom = { ...ACK_DEFAULTS, quoteMessage: false, texts: { ...ACK_DEFAULTS.texts, en: { subject: 'Thanks, {{contact_first_name}}', heading: '', body: 'We got it. About {{topic}}.' } } };
    const ok = await admin.put('/inbox/ack', custom);
    expect(ok.status).toBe(200);
    expect(ok.body.changed).toEqual(['no quote', 'EN text']);
    const pv = (await admin.post('/inbox/ack/preview', { lang: 'en' })).body;
    expect(pv).toMatchObject({ subject: 'Thanks, Amina', unknown: [] });
    expect(pv.text).toContain('We got it. About Volunteering.');
    expect(pv.text).not.toContain('Your message:');
    await send();
    await processAcks(h.db, h.cfg);
    expect(sent[0].subject).toBe('Thanks, Test');
    expect(sent[0].text).not.toContain('Fake test message.');

    expect((await admin.put('/inbox/ack', { ...custom, enabled: false })).body.changed).toEqual(['switched off']);
    await send({ email: 'other@example.org' });
    expect((await outbox()).filter((x) => x.toEmail === 'other@example.org')).toHaveLength(0);
    expect(JSON.stringify(await h.db.select().from(auditLog).where(eq(auditLog.action, 'inbox.ack_settings')))).toContain('switched off');
  });

  it('sends a test with example values to the signed-in user only', async () => {
    expect((await admin.post('/inbox/ack/test', { lang: 'fr' })).status).toBe(409);
    await admin.put('/inbox/mail/settings', SMTP);
    expect((await ed.post('/inbox/ack/test', { lang: 'fr' })).status).toBe(403);
    const r = await admin.post('/inbox/ack/test', { lang: 'fr' });
    expect(r.body).toMatchObject({ ok: true, to: 'admin@afcd.test' });
    expect(sent).toEqual([expect.objectContaining({ to: 'admin@afcd.test', subject: '[Test] Nous avons bien reçu votre message' })]);
    expect(sent[0].text).toContain('Amina');
    expect(await outbox()).toHaveLength(0);
  });
});
