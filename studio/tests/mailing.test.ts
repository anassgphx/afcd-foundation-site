// Mailing list: double opt-in from the website, confirm/unsubscribe pages, one-click unsubscribe, staff list/import/
// export with permissions and audit, campaigns (EN/FR/AR, one email per person, List-Unsubscribe), throttling, bounces.
// No real email is sent: the SMTP connection is replaced by a recorder.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { auditLog, newsletterMessages, newsletterSubscribers } from '../src/server/db/schema.ts';
import { setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { processQueue } from '../src/server/modules/mailing/queue.ts';
import { parseCsv, purgeUnconfirmed } from '../src/server/modules/mailing/service.ts';

let h: Awaited<ReturnType<typeof makeApp>>;
let sent: SendInput[] = [];
let fail: ((m: SendInput) => string | null) | null = null;
afterEach(async () => { setSender(null); delete process.env.MAILING_PER_MINUTE; delete process.env.MAILING_PER_DAY; await h?.close(); h = undefined as never; });

const SITE = 'http://localhost:4321';
const SMTP = { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: 'mailer@example.org', password: 'fake-app-password-123', fromName: 'AFCD Foundation', fromEmail: 'contact@example.org', replyTo: '' };
const signup = (email: string, over: Record<string, unknown> = {}, ip = '203.0.113.7') => h.app.request('/forms/v1/newsletter', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE, 'X-Forwarded-For': ip }, body: JSON.stringify({ email, website: '', t: 5000, page: '/index.html', ...over }),
});
const run = (now?: Date) => processQueue(h.db, h.cfg, now);
const linkIn = (m: SendInput, kind: 'confirm' | 'unsubscribe') => m.text.match(new RegExp(`http://localhost:4400/mail/v1/${kind}/[\\w-]+`))![0].replace('http://localhost:4400', '');
const subscribe = async (email: string, lang = 'en') => {
  await signup(email, { lang });
  const before = sent.length; await run();
  const m = sent.slice(before).find((x) => x.to === email)!;
  expect((await h.app.request(linkIn(m, 'confirm'), { method: 'POST' })).status).toBe(200);
};

let admin: Awaited<ReturnType<typeof client>>, ed: Awaited<ReturnType<typeof client>>;
beforeEach(async () => {
  h = await makeApp();
  await addUser(h.db, 'admin@afcd.test', 'website_admin'); await addUser(h.db, 'ed@afcd.test', 'content_editor');
  admin = await client(h.app, 'admin@afcd.test'); ed = await client(h.app, 'ed@afcd.test');
  sent = []; fail = null;
  setSender(async (_s, m) => { const f = fail?.(m); if (f) throw new Error(f); sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
  expect((await admin.put('/inbox/mail/settings', SMTP)).status).toBe(200);
});

describe('website sign-up (double opt-in)', () => {
  it('stores an unconfirmed address, emails a confirmation in the visitor’s language, and subscribes only after the click', async () => {
    const r = await signup('Amina@Example.org', { lang: 'ar', page: '/ar/index.html' });
    expect(r.status).toBe(200);
    expect((await r.json()).message).toMatch(/check your inbox/i);
    const [s] = await h.db.select().from(newsletterSubscribers);
    expect(s).toMatchObject({ email: 'amina@example.org', status: 'unconfirmed', lang: 'ar', source: '/ar/index.html' });
    expect(s.consent).toMatchObject({ method: 'double_opt_in', form: 'newsletter', page: '/ar/index.html', lang: 'ar' });
    expect(s.consent!.ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(s)).not.toContain('203.0.113.7');

    await run();
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('amina@example.org');
    expect(sent[0].subject).toBe('أكّد اشتراكك في النشرة الإخبارية لـ AFCD');
    expect(sent[0].html).toContain('lang="ar" dir="rtl"');
    const link = linkIn(sent[0], 'confirm');

    // opening the link (or a mail scanner fetching it) only shows a button
    const page = await h.app.request(link);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<form method="post"');
    expect((await h.db.select().from(newsletterSubscribers))[0].status).toBe('unconfirmed');
    const done = await h.app.request(link, { method: 'POST' });
    expect(done.status).toBe(200);
    expect(await done.text()).toContain('تم اشتراكك');
    const [after] = await h.db.select().from(newsletterSubscribers);
    expect(after.status).toBe('subscribed');
    expect(after.confirmedAt).toBeTruthy();
    expect((await h.app.request(link, { method: 'POST' })).status).toBe(404);   // used once
  });

  it('does not flood an inbox and says the same thing whether or not the address is on the list', async () => {
    await signup('x@example.org'); await signup('x@example.org', {}, '198.51.100.1');
    await run(); expect(sent).toHaveLength(1);
    expect((await h.db.select().from(newsletterMessages)).filter((m) => m.kind === 'confirm')).toHaveLength(1);
    await h.app.request(linkIn(sent[0], 'confirm'), { method: 'POST' });
    const again = await signup('x@example.org', {}, '198.51.100.2');
    expect((await again.json()).message).toMatch(/check your inbox/i);
    await run(); expect(sent).toHaveLength(1);
  });

  it('keeps honeypot sign-ups out of the list and deletes addresses that never confirmed after 30 days', async () => {
    await signup('bot@example.org', { website: 'http://spam' });
    expect(await h.db.select().from(newsletterSubscribers)).toHaveLength(0);
    await signup('late@example.org');
    expect(await purgeUnconfirmed(h.db, new Date(Date.now() + 31 * 864e5))).toBe(1);
    expect(await h.db.select().from(newsletterSubscribers)).toHaveLength(0);
  });

  it('confirmation links expire after 7 days', async () => {
    await signup('slow@example.org'); await run();
    const link = linkIn(sent[0], 'confirm');
    await h.db.update(newsletterSubscribers).set({ confirmSentAt: new Date(Date.now() - 8 * 864e5) });
    expect((await h.app.request(link, { method: 'POST' })).status).toBe(404);
  });
});

describe('campaigns', () => {
  it('sends one email per person in their language, with a working one-click unsubscribe, and skips people who left', async () => {
    await subscribe('en@example.org', 'en'); await subscribe('ar@example.org', 'ar'); await subscribe('fr@example.org', 'fr'); await subscribe('gone@example.org', 'en');
    sent = [];
    const c = (await admin.post('/mailing/campaigns', { title: 'November news' })).body;
    expect((await admin.post(`/mailing/campaigns/${c.id}/send`, {})).status).toBe(422);   // nothing written yet
    expect((await admin.put(`/mailing/campaigns/${c.id}`, { title: 'November news', content: {
      en: { subject: 'Our November news', body: 'Hello from Ait Ourir. Applications are open.', buttonLabel: 'Read more', buttonUrl: 'https://afcdfoundation.com/news.html' },
      ar: { subject: 'أخبار نونبر', body: 'مرحبًا من آيت أورير. الترشيحات مفتوحة الآن.' },
    } })).status).toBe(200);
    expect((await ed.post(`/mailing/campaigns/${c.id}/send`, {})).status).toBe(403);
    const pv = (await admin.get(`/mailing/campaigns/${c.id}/preview?lang=ar`)).body;
    expect(pv.html).toContain('dir="rtl"');

    const go = await admin.post(`/mailing/campaigns/${c.id}/send`, {});
    expect(go.status).toBe(200);
    expect(go.body.audienceCount.total).toBe(4);
    // someone leaves after the campaign was queued: they must not get it
    await run();
    const gone = await h.db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, 'gone@example.org'));
    await h.db.update(newsletterSubscribers).set({ status: 'unsubscribed' }).where(eq(newsletterSubscribers.id, gone[0].id));
    sent = sent.filter((m) => m.to !== 'gone@example.org');
    await h.db.update(newsletterMessages).set({ status: 'queued' }).where(eq(newsletterMessages.toEmail, 'gone@example.org'));
    for (let i = 0; i < 3; i++) await run(new Date(Date.now() + (i + 1) * 61_000));

    expect(sent.map((m) => m.to).sort()).toEqual(['ar@example.org', 'en@example.org', 'fr@example.org']);
    for (const m of sent) {
      expect(m.to).not.toContain(',');
      expect(m).not.toHaveProperty('cc'); expect(m).not.toHaveProperty('bcc');
      expect(m.headers!['List-Unsubscribe']).toMatch(/^<http:\/\/localhost:4400\/mail\/v1\/unsubscribe\/[a-f0-9]{64}\?c=[0-9a-f-]{36}>$/);
      expect(m.headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    }
    expect(sent.find((m) => m.to === 'ar@example.org')!.subject).toBe('أخبار نونبر');
    expect(sent.find((m) => m.to === 'fr@example.org')!.subject).toBe('Our November news');   // no French version: English
    const rec = (await admin.get(`/mailing/campaigns/${c.id}/recipients`)).body;
    expect(rec.total).toBe(4);
    expect(rec.rows.find((r: any) => r.email === 'gone@example.org').status).toBe('skipped');
    expect((await admin.get(`/mailing/campaigns/${c.id}`)).body.status).toBe('sent');
    expect((await admin.put(`/mailing/campaigns/${c.id}`, { title: 'x' })).status).toBe(409);

    // one-click unsubscribe from the email app
    const url = sent.find((m) => m.to === 'en@example.org')!.headers!['List-Unsubscribe'].slice(1, -1).replace('http://localhost:4400', '');
    const r = await h.app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
    expect(r.status).toBe(200);
    const [en] = await h.db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, 'en@example.org'));
    expect(en).toMatchObject({ status: 'unsubscribed', unsubscribeReason: 'one_click' });
    // staff can't put them back
    expect((await admin.post('/mailing/subscribers', { email: 'en@example.org', mode: 'consented', note: 'met at event' })).status).toBe(409);
  });

  it('keeps to the sending pace and the daily budget', async () => {
    process.env.MAILING_PER_MINUTE = '6'; process.env.MAILING_PER_DAY = '5';
    for (let i = 0; i < 8; i++) await h.db.insert(newsletterSubscribers).values({ email: `p${i}@example.org`, status: 'subscribed', consentAt: new Date(), confirmedAt: new Date() });
    const c = (await admin.post('/mailing/campaigns', { title: 'Pace', content: { en: { subject: 'Pace test', body: 'A fake message for the pace test.' } } })).body;
    await admin.post(`/mailing/campaigns/${c.id}/send`, {});
    expect((await run()).sent).toBe(1);   // ceil(6/6) per 10-second tick
    let t = Date.now();
    for (let i = 0; i < 10; i++) { t += 61_000; await run(new Date(t)); }
    expect(sent).toHaveLength(5);         // daily budget reached; the rest wait
    expect((await admin.get('/mailing/overview')).body.queue.queued).toBe(3);
  });

  it('marks an address the server refuses as bounced and never mails it again', async () => {
    await h.db.insert(newsletterSubscribers).values({ email: 'nobody@example.org', status: 'subscribed', consentAt: new Date(), confirmedAt: new Date() });
    fail = (m) => (m.to === 'nobody@example.org' ? '550 5.1.1 The email account that you tried to reach does not exist' : null);
    const c = (await admin.post('/mailing/campaigns', { title: 'B', content: { en: { subject: 'Bounce test', body: 'A fake message for the bounce test.' } } })).body;
    await admin.post(`/mailing/campaigns/${c.id}/send`, {});
    const r = await run();
    expect(r.failed).toBe(1);
    const [s] = await h.db.select().from(newsletterSubscribers);
    expect(s.status).toBe('bounced');
    expect((await admin.get(`/mailing/campaigns/${c.id}/recipients`)).body.rows[0]).toMatchObject({ status: 'failed', bounced: true });
  });

  it('sends a test only to the signed-in person', async () => {
    await h.db.insert(newsletterSubscribers).values({ email: 'someone@example.org', status: 'subscribed', consentAt: new Date(), confirmedAt: new Date() });
    const c = (await admin.post('/mailing/campaigns', { title: 'T', content: { en: { subject: 'Test me', body: 'A fake message for the test email.' } } })).body;
    const r = await admin.post(`/mailing/campaigns/${c.id}/test`, { lang: 'en' });
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'admin@afcd.test', subject: '[Test] Test me' });
    expect((await ed.post(`/mailing/campaigns/${c.id}/test`, {})).status).toBe(403);
  });

  it('can be scheduled, unscheduled and stopped', async () => {
    await h.db.insert(newsletterSubscribers).values({ email: 's@example.org', status: 'subscribed', consentAt: new Date(), confirmedAt: new Date() });
    const c = (await admin.post('/mailing/campaigns', { title: 'Later', content: { en: { subject: 'Later news', body: 'A fake message for later.' } } })).body;
    const at = new Date(Date.now() + 3600_000).toISOString();
    expect((await admin.post(`/mailing/campaigns/${c.id}/send`, { at })).body.status).toBe('scheduled');
    await run(); expect(sent).toHaveLength(0);
    expect((await admin.post(`/mailing/campaigns/${c.id}/cancel`)).body.status).toBe('draft');
    await admin.post(`/mailing/campaigns/${c.id}/send`, { at });
    await run(new Date(Date.now() + 2 * 3600_000));
    expect(sent).toHaveLength(1);
  });
});

describe('subscribers (staff)', () => {
  it('needs mailing permissions, and views, imports and exports are audited without email addresses', async () => {
    for (const p of ['/mailing/overview', '/mailing/subscribers', '/mailing/campaigns', '/mailing/subscribers/export.csv']) expect((await ed.get(p)).status, p).toBe(403);
    await h.db.insert(newsletterSubscribers).values({ email: 'old@example.org', status: 'unsubscribed', consentAt: new Date() });
    const csv = 'email,name,language,tags\nnew.one@example.org,New One,fr,volunteers\nbad-address,,,\nold@example.org,,,\nNEW.one@example.org,,,\n';
    const dry = (await admin.post('/mailing/import', { csv, mode: 'consented', note: 'Signed the paper list at the community day', tags: ['event'] })).body;
    expect(dry).toMatchObject({ dryRun: true, added: 1, unsubscribed: 1, duplicates: 1, invalidCount: 1 });
    expect(await h.db.select().from(newsletterSubscribers)).toHaveLength(1);
    expect((await admin.post('/mailing/import', { csv, mode: 'consented' })).status).toBe(422);   // must say how they agreed
    expect((await admin.post('/mailing/import', { csv, mode: 'consented', note: 'Signed the paper list at the community day', tags: ['event'], dryRun: false })).body.added).toBe(1);
    const [n] = await h.db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, 'new.one@example.org'));
    expect(n).toMatchObject({ status: 'subscribed', lang: 'fr', name: 'New One', source: 'import' });
    expect(n.tags.sort()).toEqual(['event', 'volunteers']);

    const list = (await admin.get('/mailing/subscribers?status=subscribed&tag=event')).body;
    expect(list.total).toBe(1);
    expect(JSON.stringify(list)).not.toContain(n.token);
    const out = await (await h.app.request('/studio/api/mailing/subscribers/export.csv?status=subscribed', { headers: { Cookie: admin.cookie } })).text();
    expect(out).toContain('new.one@example.org'); expect(out).not.toContain('old@example.org');
    const logs = await h.db.select().from(auditLog);
    const mine = logs.filter((l) => l.action.startsWith('mailing.'));
    expect(mine.map((l) => l.action)).toEqual(expect.arrayContaining(['mailing.import', 'mailing.subscribers_view', 'mailing.export']));
    expect(JSON.stringify(mine)).not.toContain('@example.org');

    expect((await admin.post('/mailing/subscribers/tags', { ids: [n.id], add: ['board'], remove: ['event'] })).body.changed).toBe(1);
    expect((await admin.post('/mailing/subscribers/delete', { ids: [n.id] })).body.deleted).toBe(1);
  });

  it('adds a person by confirmation email, or as already agreed with a note', async () => {
    expect((await admin.post('/mailing/subscribers', { email: 'p@example.org', mode: 'consented' })).status).toBe(422);
    const a = await admin.post('/mailing/subscribers', { email: 'p@example.org', mode: 'consented', note: 'Asked at the bootcamp', lang: 'ar' });
    expect(a.body.subscriber).toMatchObject({ status: 'subscribed', lang: 'ar' });
    expect(a.body.subscriber.consent).toMatchObject({ method: 'staff_added', by: 'admin@afcd.test', note: 'Asked at the bootcamp' });
    const b = await admin.post('/mailing/subscribers', { email: 'q@example.org', mode: 'confirm' });
    expect(b.body).toMatchObject({ queued: true, subscriber: { status: 'unconfirmed' } });
    await run();
    expect(sent.map((m) => m.to)).toEqual(['q@example.org']);
  });

  it('reads CSV with quotes, semicolons and a BOM', () => {
    expect(parseCsv('﻿email;name\n"a@x.org";"Doe; ""Jo"""\r\nb@x.org;\n')).toEqual([['email', 'name'], ['a@x.org', 'Doe; "Jo"'], ['b@x.org', '']]);
  });
});

// ---------------------------------------------------------------- Newsletter builder: blocks, website items, checklist
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { media } from '../src/server/db/schema.ts';
import { inlineHtml, renderBlocks } from '../src/server/modules/mailing/blocks.ts';
import { zonedToUtc } from '../src/server/modules/apply/time.ts';

describe('newsletter builder', () => {
  const blocks = [
    { id: 'h1', type: 'heading', text: 'Applications are open' },
    { id: 't1', type: 'text', text: 'Hello **everyone**, read *more* on [our website](https://afcdfoundation.com/news).\n\n<script>alert(1)</script> [bad](javascript:alert(1))' },
    { id: 'b1', type: 'button', label: 'Apply now', url: 'https://afcdfoundation.com/apply' },
    { id: 'd1', type: 'divider' },
    { id: 'q1', type: 'quote', text: 'It changed my year.', cite: 'Salma, participant' },
    { id: 'c1', type: 'card', source: 'news', refId: 'x', title: 'Bootcamp in Ait Ourir', text: 'Forty young people learned digital skills.', meta: 'News · 12 November 2026', url: 'https://afcdfoundation.com/news/bootcamp', mediaId: null, alt: '', cta: '', layout: 'compact' },
  ];
  const draft = async (content: Record<string, unknown>, audience = { langs: [], tags: [] }) => {
    const c = (await admin.post('/mailing/campaigns', { title: 'Builder' })).body;
    const r = await admin.put(`/mailing/campaigns/${c.id}`, { title: 'Builder', content, audience });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return c.id as string;
  };

  it('renders blocks into the branded email, escaped, with a text version', async () => {
    await h.db.insert(newsletterSubscribers).values({ email: 'r@example.org', status: 'subscribed', consentAt: new Date(), confirmedAt: new Date() });
    const id = await draft({ en: { subject: 'Blocks', preheader: '', blocks } });
    const pv = (await admin.get(`/mailing/campaigns/${id}/preview?lang=en`)).body;
    expect(pv.html).not.toContain('NLBLOCKS');
    expect(pv.html).toContain('<strong>everyone</strong>');
    expect(pv.html).toContain('<em>more</em>');
    expect(pv.html).toContain('href="https://afcdfoundation.com/news"');
    expect(pv.html).not.toContain('<script>');
    expect(pv.html).not.toContain('href="javascript');
    expect(pv.html).toContain('Bootcamp in Ait Ourir');
    expect(pv.html).toContain('href="https://afcdfoundation.com/apply"');
    expect(pv.text).toContain('our website (https://afcdfoundation.com/news)');
    expect(pv.text).toContain('Apply now: https://afcdfoundation.com/apply');
    // live preview of unsaved edits, in Arabic: right to left
    const ar = (await admin.post(`/mailing/campaigns/${id}/preview`, { lang: 'ar', version: { subject: 'أخبار', blocks: [{ id: 'a', type: 'text', text: 'مرحبًا' }] } })).body;
    expect(ar.html).toContain('dir="rtl"'); expect(ar.html).toContain('مرحبًا');
    // the unsafe link blocks sending until it is fixed
    expect((await admin.post(`/mailing/campaigns/${id}/send`, {})).status).toBe(422);
    const safe = blocks.map((b) => (b.type === 'text' ? { ...b, text: String(b.text).replace(' [bad](javascript:alert(1))', '') } : b));
    expect((await admin.put(`/mailing/campaigns/${id}`, { title: 'Builder', content: { en: { subject: 'Blocks', preheader: '', blocks: safe } }, audience: { langs: [], tags: [] } })).status).toBe(200);
    // sent emails carry the blocks and the campaign in the unsubscribe link
    expect((await admin.post(`/mailing/campaigns/${id}/send`, {})).status).toBe(200);
    await run();
    expect(sent).toHaveLength(1);
    expect(sent[0].html).toContain('Bootcamp in Ait Ourir');
    expect(sent[0].headers!['List-Unsubscribe']).toContain(`?c=${id}`);
    const url = sent[0].headers!['List-Unsubscribe'].slice(1, -1).replace('http://localhost:4400', '');
    expect((await h.app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' })).status).toBe(200);
    expect((await admin.get(`/mailing/campaigns/${id}`)).body.report).toMatchObject({ unsubscribes: 1 });
  });

  it('only links https and mailto, and keeps placeholders out of the text', () => {
    expect(inlineHtml('[a](http://x.org) [b](mailto:a@b.org)', '#000')).toBe('[a](http://x.org) <a href="mailto:a@b.org" target="_blank" style="color:#000;text-decoration:underline">b</a>');
    const r = renderBlocks([{ id: 'x', type: 'columns', text: 'Side text', mediaId: '00000000-0000-4000-8000-000000000001', alt: 'A photo', side: 'right' }], { lang: 'en', img: (i, w) => `https://s/${i}-${w}.jpg`, readMore: 'Read more' });
    expect(r.html).toContain('max-width:288px'); expect(r.html).toContain('https://s/00000000-0000-4000-8000-000000000001-416.jpg'); expect(r.text).toContain('[A photo]');
  });

  it('serves campaign images as JPEG, and nothing else', async () => {
    const [m] = await h.db.insert(media).values({ originalName: 'p.png', storageKey: 'mailtestimg', mime: 'image/png', width: 1200, height: 800, bytes: 1, alt: 'Young people at a workshop' }).returning();
    mkdirSync(h.cfg.mediaDir, { recursive: true });
    writeFileSync(join(h.cfg.mediaDir, 'mailtestimg.orig.png'), await sharp({ create: { width: 1200, height: 800, channels: 4, background: { r: 10, g: 120, b: 90, alpha: 0.5 } } }).png().toBuffer());
    expect((await h.app.request(`/mail/v1/img/${m.id}-1024.jpg`)).status).toBe(404);   // not in any campaign yet
    const id = await draft({ en: { subject: 'Photo', blocks: [{ id: 'i', type: 'image', mediaId: m.id, alt: '', caption: '', href: '' }, { id: 't', type: 'text', text: 'Hello there.' }] } });
    const r = await h.app.request(`/mail/v1/img/${m.id}-1024.jpg`);
    expect(r.status).toBe(200); expect(r.headers.get('content-type')).toBe('image/jpeg');
    const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 1024 });
    expect((await h.app.request(`/mail/v1/img/${m.id}-999.jpg`)).status).toBe(404);
    // a picture without a description can't be sent
    const c = (await admin.get(`/mailing/campaigns/${id}`)).body;
    expect(c.checks.find((x: any) => x.key === 'alt')).toMatchObject({ ok: false, required: true });
    expect((await admin.post(`/mailing/campaigns/${id}/send`, {})).status).toBe(422);
  });

  it('shows a pre-send checklist, including the test sent after the last edit', async () => {
    await h.db.insert(newsletterSubscribers).values([{ email: 'a@example.org', status: 'subscribed', consentAt: new Date(), confirmedAt: new Date(), lang: 'ar' }]);
    const id = await draft({ en: { subject: 'Hi', preheader: 'Short', blocks: [{ id: 't', type: 'text', text: 'See [this](http://insecure.example.org).' }] } });
    let ck = Object.fromEntries((await admin.get(`/mailing/campaigns/${id}`)).body.checks.map((x: any) => [x.key, x]));
    expect(ck.links.ok).toBe(false); expect(ck.subject.ok).toBe(false);   // "Hi" is too short
    expect(ck.unsubscribe.ok).toBe(true); expect(ck.audience.ok).toBe(true); expect(ck.test.ok).toBe(false);
    expect(ck.languages).toMatchObject({ ok: false, required: false });   // an Arabic reader would get English
    await admin.put(`/mailing/campaigns/${id}`, { title: 'Builder', content: { en: { subject: 'Our news', preheader: 'Short', blocks: [{ id: 't', type: 'text', text: 'See [this](https://afcdfoundation.com).' }] } }, audience: { langs: [], tags: [] } });
    expect((await admin.post(`/mailing/campaigns/${id}/test`, { lang: 'en' })).status).toBe(200);
    ck = Object.fromEntries((await admin.get(`/mailing/campaigns/${id}`)).body.checks.map((x: any) => [x.key, x]));
    expect(ck.links.ok).toBe(true); expect(ck.subject.ok).toBe(true); expect(ck.test.ok).toBe(true);
  });

  it('schedules in Morocco time', async () => {
    await h.db.insert(newsletterSubscribers).values({ email: 'm@example.org', status: 'subscribed', consentAt: new Date(), confirmedAt: new Date() });
    const id = await draft({ en: { subject: 'Later', blocks: [{ id: 't', type: 'text', text: 'A fake message for later.' }] } });
    const r = await admin.post(`/mailing/campaigns/${id}/send`, { atLocal: '2027-10-15T10:00' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.scheduledAt).toBe(zonedToUtc('2027-10-15T10:00', 'Africa/Casablanca')!.toISOString());   // whatever Morocco's offset is then (tz database)
    expect(r.body.scheduledLocal).toBe('2027-10-15T10:00');
    expect((await admin.post(`/mailing/campaigns/${(await draft({ en: { subject: 'Bad', blocks: [{ id: 't', type: 'text', text: 'Bad date here.' }] } }))}/send`, { atLocal: '2027-13-40T10:00' })).status).toBe(422);
  });

  it('fills a campaign from a template in three languages', async () => {
    expect((await admin.get('/mailing/templates')).body.map((t: any) => t.key)).toEqual(['monthly', 'call', 'event', 'thanks']);
    const t = (await admin.post('/mailing/templates/monthly')).body;
    expect(t.en.subject).toBe('This month at AFCD'); expect(t.fr.subject).toBe('Ce mois-ci à l’AFCD'); expect(t.ar.subject).toBe('هذا الشهر في AFCD');
    expect(t.en.blocks.map((b: any) => b.type)).toEqual(['text', 'divider', 'text', 'button']);   // nothing live on the test site
    expect(t.ar.blocks.at(-1).url).not.toMatch(/\/ar\/$/);   // Arabic is not public on the test site: the English home
    expect((await ed.post('/mailing/templates/monthly')).status).toBe(403);
    expect(Array.isArray((await admin.get('/mailing/sources?lang=fr')).body)).toBe(true);
  });
});

// ---------------------------------------------------------------- Pasted addresses, filters, dashboard
import { parsePasted, dashboard } from '../src/server/modules/mailing/service.ts';

describe('easy import, filters and dashboard', () => {
  it('reads pasted addresses in any common form', () => {
    const r = parsePasted('a@example.org, b@example.org; c@example.org\nAmina Benali <amina@example.org>\n"Youssef" <y@example.org>\nsara@example.org Sara\nnot an address\n');
    expect(r.rows).toEqual([['a@example.org', ''], ['b@example.org', ''], ['c@example.org', ''], ['amina@example.org', 'Amina Benali'], ['y@example.org', 'Youssef'], ['sara@example.org', 'Sara']]);
    expect(r.junk).toEqual(['not an address']);
  });

  it('imports pasted addresses with a dry run first, telling who is already on the list', async () => {
    await h.db.insert(newsletterSubscribers).values([
      { email: 'on@example.org', status: 'subscribed', consentAt: new Date(), confirmedAt: new Date() },
      { email: 'wait@example.org', status: 'unconfirmed', consentAt: new Date() },
      { email: 'left@example.org', status: 'unsubscribed', consentAt: new Date() },
    ]);
    const body = { text: 'New Person <new@example.org>\non@example.org, wait@example.org, left@example.org\nnew@example.org\nbroken@', mode: 'confirm', lang: 'fr', tags: ['bootcamp'] };
    const dry = (await admin.post('/mailing/import', body)).body;
    expect(dry).toMatchObject({ dryRun: true, source: 'pasted', added: 1, existing: 2, unsubscribed: 1, duplicates: 1, invalidCount: 1, existingByStatus: { subscribed: 1, unconfirmed: 1, bounced: 0 } });
    expect(dry.people).toEqual([{ email: 'new@example.org', name: 'New Person', lang: 'fr' }]);
    expect((await admin.post('/mailing/import', { ...body, text: '' })).status).toBe(422);
    expect((await admin.post('/mailing/import', { ...body, dryRun: false })).body.added).toBe(1);
    const [n] = await h.db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, 'new@example.org'));
    expect(n).toMatchObject({ status: 'unconfirmed', name: 'New Person', lang: 'fr', source: 'import', tags: ['bootcamp'] });   // a confirmation email, not straight in
    await run(); expect(sent.map((m) => m.to)).toEqual(['new@example.org']);
  });

  it('filters by source type and date added, and export follows the filter', async () => {
    const old = new Date('2026-01-10T10:00:00Z');
    await h.db.insert(newsletterSubscribers).values([
      { email: 'web@example.org', status: 'subscribed', source: '/index.html', consentAt: old, confirmedAt: old, createdAt: old },
      { email: 'imp@example.org', status: 'subscribed', source: 'import', consentAt: new Date(), confirmedAt: new Date() },
      { email: 'staff@example.org', status: 'subscribed', source: 'studio', consentAt: new Date(), confirmedAt: new Date() },
      { email: 'alum@example.org', status: 'subscribed', source: 'application', consentAt: new Date(), confirmedAt: new Date() },
    ]);
    const emails = async (q: string) => (await admin.get(`/mailing/subscribers?${q}`)).body.rows.map((r: any) => r.email).sort();
    expect(await emails('source=website')).toEqual(['web@example.org']);
    expect(await emails('source=import')).toEqual(['imp@example.org']);
    expect(await emails('from=2026-01-01&to=2026-01-31')).toEqual(['web@example.org']);
    expect(await emails('from=2026-02-01')).toEqual(['alum@example.org', 'imp@example.org', 'staff@example.org']);
    expect((await admin.get('/mailing/subscribers')).body.facets.sourceKinds).toMatchObject({ website: 1, import: 1, studio: 1, application: 1, other: 0 });
    expect(await emails('source=application')).toEqual(['alum@example.org']);
    const csv = await (await h.app.request('/studio/api/mailing/subscribers/export.csv?source=studio', { headers: { Cookie: admin.cookie } })).text();
    expect(csv).toContain('staff@example.org'); expect(csv).not.toContain('web@example.org');
  });

  it('builds the dashboard from real dates only', async () => {
    const now = new Date('2026-12-07T12:00:00Z'), d = (s: string) => new Date(`${s}T10:00:00Z`);
    await h.db.insert(newsletterSubscribers).values([
      { email: 'a@example.org', status: 'subscribed', consentAt: d('2026-11-01'), confirmedAt: d('2026-11-01'), createdAt: d('2026-11-01') },
      { email: 'b@example.org', status: 'unsubscribed', consentAt: d('2026-11-20'), confirmedAt: d('2026-11-20'), unsubscribedAt: d('2026-12-02'), createdAt: d('2026-11-20') },
      { email: 'c@example.org', status: 'unconfirmed', consentAt: d('2026-12-01'), createdAt: d('2026-12-01'), consent: { method: 'double_opt_in', at: '2026-12-01' } },
      { email: 'e@example.org', status: 'subscribed', consentAt: d('2026-12-03'), confirmedAt: d('2026-12-03'), createdAt: d('2026-12-03'), consent: { method: 'double_opt_in', at: '2026-12-03' } },
    ]);
    const x = await dashboard(h.db, 4, now);
    expect(x.series.map((s) => s.week)).toEqual(['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07']);
    expect(x.series.map((s) => s.total)).toEqual([2, 2, 2, 2]);   // b joined on the 20th, left on the 2nd; e joined on the 3rd
    expect(x.series[2]).toMatchObject({ joined: 1, left: 1 });
    expect(x).toMatchObject({ joined30: 2, left30: 1, net30: 1, signups30: 2, confirmed30: 1, confirmRate: 50, subscribedNow: 2 });
  });
});

// ---------------------------------------------------------------- Campaigns list: filters, rename, archive, bulk, export
describe('campaigns list and actions', () => {
  const make = async (title: string, subject: string, extra: Record<string, unknown> = {}) => {
    const c = (await admin.post('/mailing/campaigns', { title })).body;
    await admin.put(`/mailing/campaigns/${c.id}`, { title, content: { en: { subject, blocks: [{ id: 't', type: 'text', text: 'A fake message for the list test.' }] }, ...extra }, audience: { langs: [], tags: [] } });
    return c.id as string;
  };
  it('searches, filters by status and language, and counts each status', async () => {
    await h.db.insert(newsletterSubscribers).values({ email: 'r@example.org', status: 'subscribed', consentAt: new Date(), confirmedAt: new Date() });
    const a = await make('Newsletter · December', 'Our December news');
    await make('Open call', 'Applications are open', { ar: { subject: 'الترشيحات مفتوحة', blocks: [{ id: 'x', type: 'text', text: 'نص تجريبي' }] } });
    const sentId = await make('Launch', 'We launched'); await admin.post(`/mailing/campaigns/${sentId}/send`, {}); await run();
    let l = (await admin.get('/mailing/campaigns')).body;
    expect(l.counts).toMatchObject({ draft: 2, sent: 1, active: 3, archived: 0 });
    expect(l.rows.find((r: any) => r.id === a)).toMatchObject({ subject: 'Our December news', audienceSize: 1, versions: ['en'] });
    expect(l.rows.find((r: any) => r.id === sentId)).toMatchObject({ status: 'sent', audienceSize: 1, report: { unsubscribes: 0 } });
    expect((await admin.get('/mailing/campaigns?q=applications')).body.rows.map((r: any) => r.title)).toEqual(['Open call']);
    expect((await admin.get('/mailing/campaigns?lang=ar')).body.rows.map((r: any) => r.title)).toEqual(['Open call']);
    expect((await admin.get('/mailing/campaigns?status=sent')).body.rows.map((r: any) => r.title)).toEqual(['Launch']);
    expect((await admin.get('/mailing/campaigns?sort=title')).body.rows.map((r: any) => r.title)).toEqual(['Launch', 'Newsletter · December', 'Open call']);
  });

  it('renames, archives and restores to the earlier status, and keeps sent campaigns from deletion', async () => {
    await h.db.insert(newsletterSubscribers).values({ email: 'r@example.org', status: 'subscribed', consentAt: new Date(), confirmedAt: new Date() });
    const d = await make('Draft one', 'Draft subject');
    const s = await make('Sent one', 'Sent subject'); await admin.post(`/mailing/campaigns/${s}/send`, {}); await run();
    expect((await ed.raw('PATCH', `/mailing/campaigns/${d}`, { title: 'x' })).status).toBe(403);
    expect((await admin.raw('PATCH', `/mailing/campaigns/${s}`, { title: 'Sent one (final)' })).body.title).toBe('Sent one (final)');
    expect((await admin.post(`/mailing/campaigns/${s}/archive`)).body.status).toBe('archived');
    expect((await admin.post(`/mailing/campaigns/${d}/archive`)).body.status).toBe('archived');
    let l = (await admin.get('/mailing/campaigns')).body;
    expect(l.rows).toHaveLength(0); expect(l.counts.archived).toBe(2);
    expect((await admin.get('/mailing/campaigns?status=archived')).body.rows).toHaveLength(2);
    expect((await admin.raw('DELETE', `/mailing/campaigns/${s}`)).status).toBe(409);   // it was sent: a record
    expect((await admin.post(`/mailing/campaigns/${s}/unarchive`)).body.status).toBe('sent');
    expect((await admin.post(`/mailing/campaigns/${d}/unarchive`)).body.status).toBe('draft');
    // bulk: deletes only drafts, says why others were skipped; duplicates make new drafts
    const r = (await admin.post('/mailing/campaigns/bulk', { ids: [d, s], action: 'delete' })).body;
    expect(r.done).toBe(1); expect(r.skipped).toEqual([expect.objectContaining({ id: s })]);
    expect((await admin.post('/mailing/campaigns/bulk', { ids: [s], action: 'duplicate' })).body.done).toBe(1);
    l = (await admin.get('/mailing/campaigns')).body;
    expect(l.rows.map((x: any) => [x.title, x.status]).sort((p: string[], q: string[]) => p[0].localeCompare(q[0]))).toEqual([['Sent one (final)', 'sent'], ['Sent one (final) (copy)', 'draft']]);
    expect((await ed.post('/mailing/campaigns/bulk', { ids: [s], action: 'archive' })).status).toBe(403);
  });

  it('exports per-recipient results for managers only, and logs it without addresses', async () => {
    await h.db.insert(newsletterSubscribers).values({ email: 'one@example.org', status: 'subscribed', consentAt: new Date(), confirmedAt: new Date() });
    const s = await make('Export me', 'Results'); await admin.post(`/mailing/campaigns/${s}/send`, {}); await run();
    const res = await h.app.request(`/studio/api/mailing/campaigns/${s}/results.csv`, { headers: { Cookie: admin.cookie } });
    expect(res.status).toBe(200); expect(res.headers.get('content-disposition')).toContain('afcd-campaign-export-me');
    const csv = await res.text(); expect(csv).toContain('email,language,result'); expect(csv).toContain('one@example.org,en,sent');
    expect((await h.app.request(`/studio/api/mailing/campaigns/${s}/results.csv`, { headers: { Cookie: ed.cookie } })).status).toBe(403);
    const [log] = (await h.db.select().from(auditLog)).filter((x) => x.action === 'mailing.campaign_export');
    expect(log.summary).toContain('1 recipient'); expect(JSON.stringify(log)).not.toContain('one@example.org');
  });
});

// ---------------------------------------------------------------- Languages switched off on the website
import { seoSettings } from '../src/server/db/schema.ts';
import { toEnglishLinks, siteBase } from '../src/server/modules/mailing/sources.ts';

describe('website languages switched off', () => {
  const setLive = (lang: 'fr' | 'ar', live: boolean) => h.db.insert(seoSettings).values({ key: `i18n:${lang}`, draft: { strings: {}, live }, published: { strings: {}, live, _revision: 'r1' }, status: 'published' })
    .onConflictDoUpdate({ target: seoSettings.key, set: { draft: { strings: {}, live }, published: { strings: {}, live, _revision: 'r2' } } });

  it('turns /fr and /ar website links into English ones, and only those', () => {
    const b = 'https://afcdfoundation.org';
    expect(toEnglishLinks(`<a href="${b}/ar/news/x">x</a> ${b}/ar/ ${b}/ar ${b}/arabic-day ${b}/fr/news/y https://other.org/ar/z`, b, 'ar'))
      .toBe(`<a href="${b}/news/x">x</a> ${b}/ ${b} ${b}/arabic-day ${b}/fr/news/y https://other.org/ar/z`);
  });

  it('sends Arabic newsletters with English website links while Arabic is off, and Arabic links once it is public', async () => {
    const base = await siteBase(h.db);
    await h.db.insert(newsletterSubscribers).values({ email: 'ar@example.org', status: 'subscribed', lang: 'ar', consentAt: new Date(), confirmedAt: new Date() });
    const c = (await admin.post('/mailing/campaigns', { title: 'AR links' })).body;
    const blocks = [{ id: 't', type: 'text', text: `اقرأ [الخبر](${base}/ar/news/story).` }, { id: 'b', type: 'button', label: 'ترشّح', url: `${base}/ar/apply/call` }];
    await admin.put(`/mailing/campaigns/${c.id}`, { title: 'AR links', content: { en: { subject: 'Links', blocks: [{ id: 'e', type: 'text', text: 'English text here.' }] }, ar: { subject: 'روابط', blocks } }, audience: { langs: [], tags: [] } });
    let pv = (await admin.get(`/mailing/campaigns/${c.id}/preview?lang=ar`)).body;
    expect(pv.html).toContain(`href="${base}/news/story"`); expect(pv.html).toContain(`href="${base}/apply/call"`); expect(pv.html).not.toContain(`${base}/ar/`);
    expect(pv.text).toContain(`${base}/apply/call`);
    await setLive('ar', true);
    pv = (await admin.get(`/mailing/campaigns/${c.id}/preview?lang=ar`)).body;
    expect(pv.html).toContain(`href="${base}/ar/apply/call"`);
    // the template and the subscriber pages follow the same switch
    expect((await admin.post('/mailing/templates/monthly')).body.ar.blocks.at(-1).url).toMatch(/\/ar\/$/);
    const [s] = await h.db.select().from(newsletterSubscribers);
    expect(await (await h.app.request(`/mail/v1/unsubscribe/${s.token}`)).text()).toContain('/ar/"');
    await setLive('ar', false);
    expect(await (await h.app.request(`/mail/v1/unsubscribe/${s.token}`)).text()).not.toContain('/ar/"');
    expect((await admin.post('/mailing/templates/monthly')).body.ar.blocks.at(-1).url).not.toMatch(/\/ar\/$/);
  });
});

describe('folders, lists, welcome email and click totals', () => {
  const person = async (email: string, over: Record<string, unknown> = {}) =>
    (await h.db.insert(newsletterSubscribers).values({ email, status: 'subscribed', consentAt: new Date(), confirmedAt: new Date(), ...over } as never).returning())[0].id;
  const content = { en: { subject: 'Hello', blocks: [{ id: 't', type: 'text', text: 'Read [our news](https://afcdfoundation.org/news?a=1&b=2) and [our news again](https://afcdfoundation.org/news?a=1&b=2).' }] } };
  const campaign = async (over: Record<string, unknown> = {}) => (await admin.post('/mailing/campaigns', { title: 'Folder test', content, ...over })).body.id as string;

  it('files newsletters in folders; deleting a folder keeps them', async () => {
    const f = (await admin.post('/mailing/folders', { name: 'Monthly news', color: 'blue' })).body;
    expect((await admin.post('/mailing/folders', { name: 'monthly NEWS' })).status).toBe(409);
    expect((await admin.post('/mailing/folders', { name: ' ' })).status).toBe(422);
    expect((await admin.post('/mailing/folders', { name: 'X', color: 'javascript' })).status).toBe(422);
    expect((await ed.post('/mailing/folders', { name: 'Mine' })).status).toBe(403);
    const a = await campaign({ folderId: f.id }), b = await campaign();
    const ids = async (q: string) => (await admin.get(`/mailing/campaigns?folder=${q}`)).body.rows.map((r: any) => r.id);
    expect(await ids(f.id)).toEqual([a]); expect(await ids('none')).toEqual([b]); expect((await ids('')).length).toBe(2);
    expect((await admin.get('/mailing/campaigns')).body).toMatchObject({ folders: [{ id: f.id, name: 'Monthly news', color: 'blue', n: 1 }], unfiled: 1, total: 2 });
    const before = (await admin.get(`/mailing/campaigns/${b}`)).body.updatedAt;
    expect((await ed.post('/mailing/campaigns/move', { ids: [b], folderId: f.id })).status).toBe(403);
    expect((await admin.post('/mailing/campaigns/move', { ids: [a, b], folderId: f.id })).body.moved).toBe(1);
    expect((await admin.get(`/mailing/campaigns/${b}`)).body.updatedAt).toBe(before);   // filing is not editing
    expect((await admin.raw('PATCH', `/mailing/folders/${f.id}`, { name: 'News', color: 'red' })).body).toMatchObject({ name: 'News', color: 'red' });
    expect((await admin.raw('DELETE', `/mailing/folders/${f.id}`)).status).toBe(200);
    expect((await ids('none')).length).toBe(2);
    expect((await admin.post('/mailing/campaigns/move', { ids: [a], folderId: f.id })).status).toBe(404);
  });

  it('sends only to the subscribed people on the chosen lists, and never wider when a list is gone', async () => {
    const [a, b, c, d] = [await person('a@example.org'), await person('b@example.org'), await person('c@example.org'), await person('d@example.org', { status: 'unsubscribed' })];
    const l1 = (await admin.post('/mailing/lists', { name: 'Partners' })).body.id, l2 = (await admin.post('/mailing/lists', { name: 'Alumni' })).body.id;
    expect((await admin.post(`/mailing/lists/${l1}/members`, { ids: [a, d] })).body.changed).toBe(2);
    expect((await admin.post(`/mailing/lists/${l1}/members`, { ids: [a] })).body.changed).toBe(0);
    await admin.post(`/mailing/lists/${l2}/members`, { ids: [a, b] });
    expect((await ed.post(`/mailing/lists/${l1}/members`, { ids: [c] })).status).toBe(403);
    expect((await admin.get('/mailing/lists')).body).toMatchObject([{ name: 'Alumni', subscribed: 2, total: 2 }, { name: 'Partners', subscribed: 1, total: 2 }]);
    expect((await admin.get(`/mailing/subscribers?list=${l1}`)).body.rows.map((r: any) => r.email).sort()).toEqual(['a@example.org', 'd@example.org']);
    const gone = '00000000-0000-4000-8000-000000000000';
    const count = async (lists: string[]) => (await admin.post('/mailing/audience', { langs: [], tags: [], lists })).body.total;
    expect([await count([]), await count([l1]), await count([l1, l2]), await count([gone])]).toEqual([3, 1, 2, 0]);
    const id = await campaign({ audience: { langs: [], tags: [], lists: [l1, l2] } });
    expect((await admin.raw('DELETE', `/mailing/lists/${l1}`)).status).toBe(409);   // a draft goes to it
    expect((await admin.post(`/mailing/campaigns/${id}/send`, {})).status).toBe(200);
    for (let i = 0; i < 3; i++) await run(new Date(Date.now() + i * 61_000));
    expect(sent.map((m) => m.to).sort()).toEqual(['a@example.org', 'b@example.org']);   // once each, though a@ is on both
    expect((await admin.raw('DELETE', `/mailing/lists/${l1}`)).status).toBe(200);
    expect((await h.db.select().from(newsletterSubscribers)).length).toBe(4);   // the people stay
    const lost = await campaign({ audience: { langs: [], tags: [], lists: [gone] } });
    expect((await admin.post(`/mailing/campaigns/${lost}/send`, {})).status).toBe(422);
    expect((await admin.raw('PATCH', `/mailing/subscribers/${c}`, { lists: [l2] })).status).toBe(200);
    expect((await admin.get(`/mailing/subscribers/${c}`)).body.subscriber.lists).toEqual([l2]);
  });

  it('imports into lists, including people already on the mailing list but not those who left', async () => {
    const on = await person('on@example.org'), left = await person('left@example.org', { status: 'unsubscribed' });
    const l = (await admin.post('/mailing/lists', { name: 'Event' })).body.id;
    const body = { text: 'on@example.org left@example.org new@example.org', mode: 'confirm', lang: 'en', tags: [], lists: [l] };
    await admin.post('/mailing/import', body);
    expect((await admin.get('/mailing/lists')).body[0].total).toBe(0);   // only checked so far
    expect((await admin.post('/mailing/import', { ...body, dryRun: false })).status).toBe(200);
    const rows = (await admin.get(`/mailing/subscribers?list=${l}`)).body.rows;
    expect(rows.map((r: any) => r.email).sort()).toEqual(['new@example.org', 'on@example.org']);
    expect(rows.find((r: any) => r.id === on).lists).toEqual([l]); expect(rows.some((r: any) => r.id === left)).toBe(false);
    expect((await admin.post('/mailing/import', { ...body, lists: ['00000000-0000-4000-8000-000000000000'], dryRun: false })).status).toBe(409);
  });

  it('welcomes new subscribers once, only while switched on', async () => {
    await subscribe('early@example.org');
    const { id } = (await admin.post('/mailing/welcome', {})).body;
    expect((await admin.post('/mailing/welcome', {})).body.id).toBe(id);   // there is one
    await subscribe('off@example.org'); await run();
    expect(sent.filter((m) => m.subject.includes('Welcome'))).toHaveLength(0);
    expect((await ed.post('/mailing/welcome/on', {})).status).toBe(403);
    expect((await admin.post('/mailing/welcome/on', {})).body.status).toBe('live');
    expect((await admin.put(`/mailing/campaigns/${id}`, { title: 'Welcome email', content })).status).toBe(409);   // locked while on
    for (const r of [await admin.post(`/mailing/campaigns/${id}/send`, {}), await admin.raw('DELETE', `/mailing/campaigns/${id}`), await admin.post(`/mailing/campaigns/${id}/archive`, {})]) expect(r.status).toBe(409);
    await subscribe('new@example.org', 'fr'); await run();
    const got = sent.filter((m) => /Bienvenue|Welcome/.test(m.subject));
    expect(got.map((m) => m.to)).toEqual(['new@example.org']);
    expect(got[0].headers!['List-Unsubscribe']).toContain('/mail/v1/unsubscribe/');
    // leaves, signs up again: not welcomed twice
    await h.db.update(newsletterSubscribers).set({ status: 'unsubscribed', confirmSentAt: null }).where(eq(newsletterSubscribers.email, 'new@example.org'));
    await subscribe('new@example.org', 'fr'); await run();
    expect(sent.filter((m) => /Bienvenue/.test(m.subject))).toHaveLength(1);
    expect((await admin.get('/mailing/campaigns')).body.rows).toEqual([]);   // not among the newsletters
    expect((await admin.get('/mailing/overview')).body).toMatchObject({ welcomeOn: true, draftCount: 0, drafts: [], last: null });
    // one waiting when it is switched off is not sent
    await subscribe('late@example.org');
    expect((await admin.post('/mailing/welcome/off', {})).body.status).toBe('draft');
    const n = sent.length; await run(new Date(Date.now() + 61_000)); expect(sent.length).toBe(n);
  });

  it('counts clicks per link without saying who, and leaves tests, previews and unsubscribe links alone', async () => {
    await person('a@example.org'); await person('b@example.org');
    const id = await campaign();
    await admin.post(`/mailing/campaigns/${id}/test`, { lang: 'en' });
    expect(sent[0].html).not.toContain('/mail/v1/l/');
    expect((await admin.get(`/mailing/campaigns/${id}/preview?lang=en`)).body.html).not.toContain('/mail/v1/l/');
    sent = [];
    await admin.post(`/mailing/campaigns/${id}/send`, {}); await run(); await run(new Date(Date.now() + 61_000));
    expect(sent).toHaveLength(2);
    const links = (m: SendInput) => [...m.html!.matchAll(/href="http:\/\/localhost:4400(\/mail\/v1\/l\/[0-9a-f-]+)"/g)].map((x) => x[1]);
    expect(links(sent[0])).toEqual(links(sent[1]));   // the same for everyone: a click can't be tied to a person
    expect(sent[0].html).toContain('/mail/v1/unsubscribe/'); expect(sent[0].text).toContain('https://afcdfoundation.org/news');
    const target = 'https://afcdfoundation.org/news?a=1&b=2';
    const opened = await Promise.all([...new Set(links(sent[0]))].map(async (p) => [p, (await h.app.request(p, { method: 'HEAD' })).headers.get('location')] as const));
    const news = opened.find(([, to]) => to === target)![0];
    expect((await admin.get(`/mailing/campaigns/${id}`)).body.report.clicks).toBe(0);   // a check is not a click
    const r = await h.app.request(news); expect(r.status).toBe(302); expect(r.headers.get('location')).toBe(target); expect(r.headers.get('set-cookie')).toBeNull();
    await h.app.request(news);
    const rep = (await admin.get(`/mailing/campaigns/${id}`)).body.report;
    expect(rep.clicks).toBe(2); expect(rep.links[0]).toEqual({ url: target, clicks: 2 });
    for (const bad of ['nope', '00000000-0000-4000-8000-000000000000']) { const x = await h.app.request(`/mail/v1/l/${bad}`); expect([x.status, x.headers.get('location')]).toEqual([302, h.cfg.publicSiteUrl]); }
  });
});
