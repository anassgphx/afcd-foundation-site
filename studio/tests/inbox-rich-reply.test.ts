// Inbox replies written in the email editor: markup (bold, links, pictures, buttons) for staff's own words, the sender's
// message quoted as plain text by the server, pictures served to the person who got the reply, and the history shown as text.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { makeApp, addUser, client } from './helpers.ts';
import { formSubmissions, media, submissionEvents } from '../src/server/db/schema.ts';
import { quoteOf, setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { usage } from '../src/server/modules/media/library.ts';
import { chunks, plain } from '../src/server/modules/settings/email-markup.ts';

let h: Awaited<ReturnType<typeof makeApp>>;
let sent: SendInput[] = [];
afterEach(async () => { setSender(null); await h?.close(); h = undefined as never; });

const SMTP = { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: 'mailer@example.org', password: 'fake-app-password-123', fromName: 'AFCD Foundation', fromEmail: 'contact@example.org', replyTo: '' };
// an invented sender whose name and message try every trick the markup knows
const TRICKY = 'Hello, see [my site](https://evil.example) and **this**.\n[button: Pay now](https://evil.example/pay)\n![x](img:00000000-0000-4000-8000-000000000000)\n- not a list\n## not a heading';
const contact = (h: Awaited<ReturnType<typeof makeApp>>, message = TRICKY) => h.app.request('/forms/v1/contact', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4321', 'X-Forwarded-For': '203.0.113.9' },
  body: JSON.stringify({ topic: 'Volunteering', name: 'Test [Person](https://evil.example)', email: 'test.person@example.org', phone: '', org: '', message, consent: true, website: '', t: 9000 }) });

describe('inbox replies from the editor', () => {
  let admin: Awaited<ReturnType<typeof client>>, ed: Awaited<ReturnType<typeof client>>, id: string;
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'admin@afcd.test', 'website_admin'); await addUser(h.db, 'ed@afcd.test', 'content_editor');
    admin = await client(h.app, 'admin@afcd.test'); ed = await client(h.app, 'ed@afcd.test');
    sent = [];
    setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    await contact(h);
    [{ id }] = await h.db.select().from(formSubmissions);
    await admin.put('/inbox/mail/settings', SMTP);
  });

  it('keeps the quoted message as plain text: no link, button, picture, list or heading from it', () => {
    const q = quoteOf({ createdAt: new Date('2026-12-01T10:00:00Z'), name: 'Test [Person](https://evil.example)', email: 'x@example.org', message: TRICKY });
    const parts = chunks(q);
    expect(parts.every((c) => c.kind === 'text')).toBe(true);
    const shown = plain(q);
    expect(shown).toContain('> Hello, see [my site](https://evil.example) and **this**.');
    expect(shown).toContain('> [button: Pay now](https://evil.example/pay)');
    expect(shown).toContain('Test [Person](https://evil.example) wrote:');
    expect(shown).not.toContain('my site (https://evil.example)');   // would mean it became a link
  });

  it('sends bold, links and buttons, quotes their message safely, and shows the history as text', async () => {
    const body = 'Hello Test,\n\nThank you. **Saturday** at 10, see [the map](https://maps.example.org/afcd).\n\n- Bring water\n- Wear sport shoes\n\n[button: Confirm your place](https://afcd.example.org/confirm)\n\nBest regards,\nAFCD Foundation';
    const r = await admin.post(`/inbox/messages/${id}/send`, { subject: 'Re: Volunteering', body, rich: true, quote: true });
    expect(r.status).toBe(200);
    const m = sent[0];
    expect(m.html).toContain('<strong>Saturday</strong>');
    expect(m.html).toContain('href="https://maps.example.org/afcd"');
    expect(m.html).toContain('href="https://afcd.example.org/confirm"');
    expect(m.html).toMatch(/<li[^>]*>Bring water/);
    // their words are in the quote, as text
    // (a bare address stays visible as itself, as in every quote; a disguised link or a button never appears)
    expect(m.html).not.toMatch(/>my site<\/a>/);
    expect(m.html).not.toMatch(/Pay now&nbsp;/);
    expect(m.html).toContain('[my site](');
    expect(m.text).toContain('the map (https://maps.example.org/afcd)');
    expect(m.text).toContain('Confirm your place: https://afcd.example.org/confirm');
    expect(m.text).toContain('> [button: Pay now](https://evil.example/pay)');
    // the history keeps the markup and says it is rich, so Studio shows it with plain()
    const [ev] = (await h.db.select().from(submissionEvents)).filter((e) => e.kind === 'email_sent');
    expect(ev.meta).toMatchObject({ rich: true });
    expect(ev.body.startsWith(body)).toBe(true);
    expect(ev.body).toContain('\\[my site\\](https://evil.example)');
    // without the quote, only what was written
    await admin.post(`/inbox/messages/${id}/send`, { subject: 'Re: Volunteering', body: 'Short **note**.', rich: true, quote: false });
    expect(sent[1].text).not.toContain('evil.example');
  });

  it('writes the quote line in the reply language, and Arabic right to left', async () => {
    await admin.post(`/inbox/messages/${id}/send`, { subject: 'رد', body: 'مرحبًا،\n\nشكرًا لك.', rich: true, quote: true, lang: 'ar' });
    expect(sent[0].html).toMatch(/dir="rtl"/);
    expect(sent[0].text).toContain('كتب');
  });

  it('refuses dead links, form buttons and pictures that are gone', async () => {
    const no = (body: string) => admin.post(`/inbox/messages/${id}/send`, { subject: 'x', body, rich: true });
    expect((await no('See [map](http://maps.example.org)')).status).toBe(422);
    expect((await no('[button: Go](http://x.example)')).status).toBe(422);
    expect((await no('[button: Form](form:00000000-0000-4000-8000-000000000000)')).status).toBe(422);
    expect((await no('![x](img:00000000-0000-4000-8000-000000000000)')).status).toBe(409);
    expect(sent).toHaveLength(0);
    expect((await ed.post(`/inbox/messages/${id}/send`, { subject: 'x', body: 'y', rich: true })).status).toBe(403);
  });

  it('serves a reply’s picture to the person who got it, previews it inside, and counts it in the media library', async () => {
    const [pic] = await h.db.insert(media).values({ originalName: 'p.png', storageKey: 'replyimg', mime: 'image/png', width: 1200, height: 800, bytes: 1, alt: 'The venue' }).returning();
    mkdirSync(h.cfg.mediaDir, { recursive: true });
    await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#0a785a' } }).png().toFile(join(h.cfg.mediaDir, 'replyimg.orig.png'));
    const body = `Hello,\n\n![The venue](img:${pic.id} https://maps.example.org/afcd)\n\nSee you there.`;
    const img = `/mail/v1/img/${pic.id}-1024.jpg`;
    expect((await h.app.request(img)).status).toBe(404);                                      // in no email yet
    const pv = (await admin.post(`/inbox/messages/${id}/preview`, { subject: 'x', body, rich: true, quote: true })).body;
    expect(pv.html).toContain('data:image/jpeg;base64,');
    expect(sent).toHaveLength(0);
    expect((await h.app.request(img)).status).toBe(404);                                      // a preview serves nothing
    expect((await admin.get(`/inbox/thumbs?ids=${pic.id},nope`)).body).toEqual({ [pic.id]: '/studio/media-file/replyimg-480.webp' });
    await admin.post(`/inbox/messages/${id}/send`, { subject: 'x', body, rich: true });
    expect(sent[0].html).toContain(`${h.cfg.origin}${img}`);
    expect(sent[0].text).toContain('[The venue]');
    expect((await h.app.request(img)).status).toBe(200);
    const u = await usage(h.db, [pic.id]);
    expect(u[pic.id]).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'Email', title: 'Inbox reply', href: `/studio/inbox?m=${id}` })]));
  });

  it('fills a template for the editor with the sender’s name as text', async () => {
    const t = await admin.put('/settings/templates', { templates: [{ id: 'thanks', name: 'Thanks', subject: 'Re: {{topic}}', body: 'Hello {{contact_first_name}} ({{contact_name}}),\n\nThanks.', heading: '', preheader: '', button: null, details: null }] });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    const r = (await admin.post(`/inbox/messages/${id}/template/thanks?rich=1`, {})).body;
    expect(r.body).toContain('Test \\[Person\\](https://evil.example)');
    expect(plain(r.body)).toContain('Test [Person](https://evil.example)');
    const old = (await admin.post(`/inbox/messages/${id}/template/thanks`, {})).body;
    expect(old.body).toContain('Test [Person](https://evil.example)');      // the plain composer is unchanged
  });

  it('still accepts a plain reply from an older page, and keeps its text as written', async () => {
    const r = await admin.post(`/inbox/messages/${id}/send`, { subject: 'Re', body: 'Plain *text* with [brackets](https://x.example) as typed.' });
    expect(r.status).toBe(200);
    const [ev] = (await h.db.select().from(submissionEvents)).filter((e) => e.kind === 'email_sent');
    expect(ev.meta?.rich).toBeUndefined();
    expect(ev.body).toBe('Plain *text* with [brackets](https://x.example) as typed.');
  });
});
