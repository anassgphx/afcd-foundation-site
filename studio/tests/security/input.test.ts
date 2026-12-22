// Security audit, phase 3: hostile input. XSS through the page renderer, formula injection in CSV exports, and uploads.
// Already covered elsewhere (not repeated): applicant uploads checked on their bytes, PDF with JavaScript refused,
// file names cleaned (tests/apply-public.test.ts), and applicant files served with a sandbox CSP (tests/apply-submissions.test.ts).
import { describe, it, expect, afterEach } from 'vitest';
import sharp from 'sharp';
import { makeApp, addUser, client, pngBytes } from '../helpers.ts';
import { esc, richText, safeUrl } from '../../src/server/modules/pages/blocks.ts';
import { toCsv } from '../../src/server/modules/forms/service.ts';
import type { H } from './fixtures.ts';

let h: H | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const XSS = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><svg onload=alert(1)>', "'-alert(1)-'", '<a href="javascript:alert(1)">x</a>', '{{constructor.constructor("alert(1)")()}}'];

describe('XSS: what editors type is never markup on the website', () => {
  it('escapes every payload in plain and rich text', () => {
    for (const p of XSS) {
      for (const out of [esc(p), richText(p), richText(`**${p}**`), richText(`- ${p}`)]) {
        expect(out, p).not.toMatch(/<(script|img|svg)\b|<a href="javascript|<[^>]*\son\w+=/i);   // no raw tag, no event attribute inside a tag
      }
    }
  });

  it('allows only https, mailto, tel and local page links', () => {
    for (const u of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', 'http://example.org', '//evil.example', 'https://x" onmouseover="alert(1)'])
      expect(safeUrl(u), u).toBe('#');
    for (const u of ['https://afcdfoundation.org/about.html', 'mailto:contact@example.org', 'tel:+212 600 000 000', 'about.html', '#team'])
      expect(safeUrl(u), u).toBe(u);
    const link = richText('[click](javascript:alert(1))');
    expect(link).toContain('href="#"');
    expect(richText('[x](https://example.org/"onmouseover=alert(1))')).not.toMatch(/"onmouseover/);
  });
});

describe('CSV / spreadsheet formula injection', () => {
  it('prefixes cells a spreadsheet would run as a formula', () => {
    const csv = toCsv(['a'], [['=HYPERLINK("https://evil.example","click")'], ['+1+1'], ['-1+1'], ['@SUM(A1)'], ['\t=1'], ['\r=1'], ['normal']]);
    const body = csv.replace(/^﻿/, '');
    expect(body).toContain('"\'=HYPERLINK(""https://evil.example"",""click"")"');
    for (const cell of ["'+1+1", "'-1+1", "'@SUM(A1)", "'\t=1", "normal"]) expect(body).toContain(cell);
    expect(body).not.toMatch(/(^|\r\n)[=+\-@]/);
  });

  it('a website visitor’s formula comes out harmless in the Inbox export', async () => {
    h = await makeApp();
    await addUser(h.db, 'webadmin@example.test', 'website_admin');
    const r = await h.app.request('/forms/v1/contact', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4321', 'X-Forwarded-For': '203.0.113.50' },
      body: JSON.stringify({ topic: 'Volunteering', name: '=HYPERLINK("https://evil.example","Open")', email: 'visitor@example.org', phone: '', org: '@SUM(1)', message: '+cmd|calc', consent: true, website: '', t: 9000 }) });
    expect(r.status).toBe(200);
    const wa = await client(h.app, 'webadmin@example.test');
    const res = await h.app.request('/studio/api/inbox/export.csv', { headers: { Cookie: wa.cookie } });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("'=HYPERLINK");
    expect(text).not.toMatch(/(^|,)=HYPERLINK/m);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('Media uploads', () => {
  const upload = async (c: Awaited<ReturnType<typeof client>>, name: string, bytes: Uint8Array) => {
    const fd = new FormData(); fd.append('file', new File([bytes as unknown as BlobPart], name));
    const res = await h!.app.request('/studio/api/media', { method: 'POST', headers: { Cookie: c.cookie, Origin: 'http://localhost:4400', 'X-CSRF-Token': c.csrf }, body: fd });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };

  it('refuses SVG, HTML, GIF and fake images, whatever the file name says', async () => {
    h = await makeApp();
    await addUser(h.db, 'media@example.test', 'media_manager');
    const c = await client(h.app, 'media@example.test');
    const enc = (s: string) => new TextEncoder().encode(s);
    expect((await upload(c, 'logo.svg', enc('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>'))).status).toBe(422);
    expect((await upload(c, 'photo.png', enc('<!doctype html><script>alert(1)</script>'))).status).toBe(422);
    expect((await upload(c, 'photo.jpg', enc('GIF89a<script>alert(1)</script>'))).status).toBe(422);
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).gif().toBuffer();
    expect((await upload(c, 'anim.gif', new Uint8Array(gif))).status).toBe(422);
  });

  it('a PNG with HTML appended (polyglot) is kept, but only served as a download with nosniff', async () => {
    h = await makeApp();
    await addUser(h.db, 'media@example.test', 'media_manager');
    const c = await client(h.app, 'media@example.test');
    const poly = new Uint8Array([...new Uint8Array(await pngBytes()), ...new TextEncoder().encode('<html><script>alert(document.cookie)</script></html>')]);
    const up = await upload(c, 'poly<script>.png', poly);
    expect(up.status).toBe(201);
    expect(up.body.originalName).not.toContain('<');
    const res = await h.app.request(`/studio/api/media/${up.body.id}/original`, { headers: { Cookie: c.cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('an image that claims a huge pixel size is refused', async () => {
    h = await makeApp();
    await addUser(h.db, 'media@example.test', 'media_manager');
    const c = await client(h.app, 'media@example.test');
    const big = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } }).png().toBuffer();
    const b = new Uint8Array(big); const dv = new DataView(b.buffer, b.byteOffset);
    dv.setUint32(16, 20000); dv.setUint32(20, 20000);   // IHDR says 20000 × 20000 (400 MP, over the 80 MP limit)
    expect((await upload(c, 'bomb.png', b)).status).toBe(422);
  });
});

describe('Stored secrets (S-08, fixed)', () => {
  it('encrypted secrets round-trip, and a truncated or altered tag is refused', async () => {
    const { encrypt, decrypt } = await import('../../src/server/modules/google/crypto.ts');
    const { randomBytes } = await import('node:crypto');
    const key = randomBytes(32);
    const box = encrypt(key, 'fake-refresh-token');
    expect(decrypt(key, box)).toBe('fake-refresh-token');
    const [v, iv, tag, body] = box.split('.');
    const short = Buffer.from(tag, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => decrypt(key, [v, iv, short, body].join('.'))).toThrow();
    const flipped = Buffer.from(tag, 'base64url'); flipped[0] ^= 1;
    expect(() => decrypt(key, [v, iv, flipped.toString('base64url'), body].join('.'))).toThrow();
    expect(() => decrypt(randomBytes(32), box)).toThrow();
  });
});
