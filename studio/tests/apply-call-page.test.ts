// AFCD Apply → a call's public page: the hero carries the action (status, time left, Apply now, deadline, key facts), the
// body has the call's own sections (about, who can apply, key dates from the call's dates only), every fixed phrase has
// its French and Arabic (lib/i18n-apply.mjs → CALL_PAGE_STRINGS) and the language build uses them on call pages only.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyCalls } from '../src/server/db/schema.ts';
import { livePages, pageSource } from '../src/server/modules/apply/render.ts';
import { buildLanguages, mapText } from '../../lib/i18n.mjs';
import { CALL_PAGE_STRINGS } from '../../lib/i18n-apply.mjs';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const DAY = 86_400_000;
const body = (src: string) => src.replace(/^---[\s\S]*?---\n/, '');

describe('call page', () => {
  let mgr: Awaited<ReturnType<typeof client>>, id: string;
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    mgr = await client(h.app, 'mgr@afcd.test');
    id = (await mgr.post('/apply/calls', { title: 'Green Futures Lab', slug: 'green-lab', summary: 'A short summary of the lab.', description: DESC, eligibility: ['Aged 18 to 30', 'Living in Marrakech-Safi'],
      opensLocal: '2026-01-01T09:00', closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', location: 'Ait Ourir', audience: 'Young people aged 18 to 30', places: 40, format: 'hybrid',
      privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.', terms: 'Attend every session.' })).body.id;
    const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' });
    await (await client(h.app, 'rev@afcd.test')).post(`/apply/calls/${id}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' });
  });
  const page = async (now = new Date()) => body((await pageSource(h!.db, h!.cfg, (await livePages(h!.db)).find((p) => p.call.id === id)!, now)));

  it('puts the action above the fold and builds the sections from the call’s own data', async () => {
    const html = await page();
    const hero = html.slice(0, html.indexOf('<section class="cp-main">'));
    expect(hero).toContain('<h1 class="sh-title cp-title" dir="auto">Green Futures Lab</h1>');
    expect(hero).toMatch(/<a href="#apply" class="cp-apply"><span>Apply now<\/span>/);
    expect(hero).toContain('data-ap-left=');
    expect(hero).toContain('<span class="cp-k">Deadline</span>');
    expect(hero).toMatch(/<dl class="cp-keys">.*Format.*In person and online.*Ait Ourir.*Places.*40.*Language/s);
    expect(hero).not.toContain('Young people aged 18 to 30'); // no "For" card
    expect(html).toContain('<h2 id="cp-about" class="cp-h2">About this call</h2>');
    expect(html.match(/<span class="cp-tick"/g)).toHaveLength(2);
    expect(html).toContain('<span class="cp-k">Applications open</span>');
    expect(html).toContain('<span class="cp-k">Application deadline</span>');
    expect(html).toContain('data-cp-bar hidden');
    // closed: no action, a notice instead, no bar
    await h!.db.update(applyCalls).set({ closesAt: new Date(Date.now() - DAY) }).where(eq(applyCalls.id, id));
    const closed = await page();
    expect(closed).not.toContain('class="cp-apply"'); expect(closed).not.toContain('data-cp-bar');
    expect(closed).toContain('Applications for this call are closed.');
  });

  it('has French and Arabic for every fixed phrase, on call pages only', async () => {
    const own = new Set(['Green Futures Lab', 'A short summary of the lab.', DESC, 'Aged 18 to 30', 'Living in Marrakech-Safi', 'Ait Ourir', 'Young people aged 18 to 30', 'Attend every session.',
      'We collect your name, contact details and answers to assess your application, then delete them after a year.', 'apply@afcd.test', '40']);
    const doc = async (now?: Date) => `<!DOCTYPE html>\n<html lang="en" dir="ltr">\n<head>\n<title>Green Futures Lab</title>\n</head>\n<body><main id="main">${await page(now)}</main></body></html>`;
    const keysOf = (html: string) => { const k: string[] = []; mapText(html, (x: string) => { k.push(x); return null; }); return k; };
    const keys = keysOf(await doc());
    await h!.db.update(applyCalls).set({ status: 'paused' }).where(eq(applyCalls.id, id)); keys.push(...keysOf(await doc()));
    await h!.db.update(applyCalls).set({ status: 'closed' }).where(eq(applyCalls.id, id)); keys.push(...keysOf(await doc()));
    for (const lang of ['fr', 'ar'] as const) {
      const missing = [...new Set(keys)].filter((k) => !own.has(k) && !/^AFCD-|^Green Futures Lab$|\d{4}/.test(k) && !(k in CALL_PAGE_STRINGS[lang]));
      expect(missing, lang).toEqual([]);
    }
    const root = mkdtempSync(join(tmpdir(), 'cp-i18n-'));
    mkdirSync(join(root, 'src/i18n'), { recursive: true }); mkdirSync(join(root, 'out/assets'), { recursive: true });
    writeFileSync(join(root, 'src/i18n/ar.json'), JSON.stringify({ status: 'approved', revision: 'r1', strings: {} }));
    writeFileSync(join(root, 'out/assets/main.js'), '');
    await h!.db.update(applyCalls).set({ status: 'open' }).where(eq(applyCalls.id, id));
    writeFileSync(join(root, 'out/apply-green-lab.html'), await doc()); writeFileSync(join(root, 'out/other.html'), await doc());
    buildLanguages({ src: join(root, 'src'), outDir: join(root, 'out'), files: ['apply-green-lab.html', 'other.html'], site: 'https://example.org/', production: true, lastmod: () => '2026-12-01', noindexFiles: new Set() });
    const ar = readFileSync(join(root, 'out/ar/apply-green-lab.html'), 'utf8');
    expect(ar).toContain('<html lang="ar" dir="rtl">');
    expect(ar).toContain('>من يمكنه التقدم<');
    expect(ar).toContain('<span>قدّم الآن</span>');
    expect(readFileSync(join(root, 'out/ar/other.html'), 'utf8')).toContain('>Who can apply<');
  });
});
