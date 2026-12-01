// The public "Open calls" page (/apply): which calls it lists and in what order, the empty state, that the publish step
// always writes it and notices when it is out of date, the "x days left" wording, and that every fixed phrase has its
// French and Arabic (lib/i18n-apply.mjs) so the language pages show no English wording besides the editors' own text.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyCalls, media } from '../src/server/db/schema.ts';
import { listSource, LIST_FILE } from '../src/server/modules/apply/listing.ts';
import { applyPagesStale, writeApplyPages } from '../src/server/modules/apply/publish.ts';
import { livePages, pageMarker, pageSource } from '../src/server/modules/apply/render.ts';
import { daysLeftText } from '../src/public/days-left.ts';
import { buildLanguages, mapText } from '../../lib/i18n.mjs';
import { APPLY_STRINGS } from '../../lib/i18n-apply.mjs';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const DAY = 86_400_000;

describe('Open calls page', () => {
  let mgr: Awaited<ReturnType<typeof client>>;
  const NOW = new Date();
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    mgr = await client(h.app, 'mgr@afcd.test');
  });
  /** A call that went through the real workflow (published form, open now), then given its deadline. */
  async function openCall(slug: string, title: string, closesIn: number) {
    const id = (await mgr.post('/apply/calls', { title, slug, summary: `About ${title}.`, description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', location: 'Ait Ourir', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' });
    await (await client(h!.app, 'rev@afcd.test')).post(`/apply/calls/${id}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' });
    await h!.db.update(applyCalls).set({ closesAt: new Date(NOW.getTime() + closesIn * DAY) }).where(eq(applyCalls.id, id));
    return id;
  }
  /** A call in a given state, without a form (inserted directly). */
  async function bare(slug: string, status: string, over: Partial<typeof applyCalls.$inferInsert> = {}) {
    await h!.db.insert(applyCalls).values({ reference: `AFCD-T-${slug}`, slug, title: `Call ${slug}`, summary: 'Short summary.', description: DESC, contactEmail: 'apply@afcd.test', privacyNotice: 'p', status: status as never, ...over });
  }
  const body = (src: string) => src.replace(/^---[\s\S]*?---\n/, '');

  it('lists open calls by soonest deadline, then the calls opening soon; never closed, draft or unlisted ones', async () => {
    await openCall('later', 'Later call', 30);
    await openCall('sooner', 'Sooner call', 5);
    await bare('noform', 'open', { closesAt: new Date(NOW.getTime() + 12 * DAY), format: 'online' });
    await bare('paused', 'paused', { closesAt: new Date(NOW.getTime() + 20 * DAY) });
    await bare('soon-b', 'scheduled', { opensAt: new Date(NOW.getTime() + 9 * DAY), closesAt: new Date(NOW.getTime() + 40 * DAY) });
    await bare('soon-a', 'scheduled', { opensAt: new Date(NOW.getTime() + 3 * DAY), closesAt: new Date(NOW.getTime() + 40 * DAY) });
    await bare('past', 'open', { closesAt: new Date(NOW.getTime() - DAY) });
    await bare('closed', 'closed'); await bare('draft', 'draft'); await bare('hidden', 'open', { unlisted: true, closesAt: new Date(NOW.getTime() + 4 * DAY) });
    const { source, items } = await listSource(h!.db, h!.cfg, NOW);
    expect(items.map((x) => x.call.slug).sort()).toEqual(['later', 'noform', 'paused', 'soon-a', 'soon-b', 'sooner']);
    const html = body(source);
    const order = [...html.matchAll(/<li class="oc-card" data-state="(\w+)">[\s\S]*?<h3 class="oc-title">(?:<a href="([^"]*)">)?([^<]+)/g)].map((m) => `${m[1]}:${m[3]}`);
    expect(order).toEqual(['open:Sooner call', 'open:Call noform', 'paused:Call paused', 'open:Later call', 'upcoming:Call soon-a', 'upcoming:Call soon-b']);
    // Apply now only where the form is open; the others link to their page; scheduled calls have no page yet
    expect([...html.matchAll(/<a class="oc-btn" href="([^"]+)#apply">Apply now/g)].map((m) => m[1])).toEqual(['apply-sooner.html', 'apply-later.html']);
    expect(html).toContain('<a class="oc-btn oc-btn-ghost" href="apply-noform.html">View the call');
    expect(html).not.toContain('apply-soon-a.html');
    expect(html).toContain('<small>Opens</small>');
    expect(html).toContain(`data-ap-left="${new Date(NOW.getTime() + 5 * DAY).toISOString()}"`);
    expect(html).toContain('<span class="oc-loc">Ait Ourir</span>');
    expect(html).toMatch(/<h2>Open now<\/h2><div class="oc-count">4<\/div>/);
    expect(html).toMatch(/<h2>Coming soon<\/h2><div class="oc-count">2<\/div>/);
    expect(source).toMatch(/^---\ntitle: Open calls · Apply · AFCD Foundation\ndescription: .+\nactive: involved\n/);
    expect(source).not.toContain('noindex');
  });

  it('shows a friendly empty state with the newsletter and other opportunities', async () => {
    await bare('closed', 'closed');
    const html = body((await listSource(h!.db, h!.cfg, NOW)).source);
    expect(html).toContain('No call is open right now');
    expect(html).toContain('href="#newsletter-form"');
    expect(html).toContain('href="get-involved.html#programs"');
    expect(html).not.toContain('oc-card');
  });

  it('escapes editors’ text', async () => {
    await bare('x', 'open', { title: '<img src=x onerror=alert(1)>', summary: '"quoted" & <b>bold</b>', location: '<script>', closesAt: new Date(NOW.getTime() + DAY * 3) });
    const html = body((await listSource(h!.db, h!.cfg, NOW)).source);
    expect(html).not.toMatch(/<img src=x|<b>bold|<script>/);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('is always written by the publish step, and the site counts as stale until it is current', async () => {
    const pages = join(h!.siteRoot, 'src/pages');
    const build = () => { for (const f of [LIST_FILE, 'apply-x.html']) if (existsSync(join(pages, f))) writeFileSync(join(h!.siteRoot, f), readFileSync(join(pages, f), 'utf8')); };
    await writeApplyPages(h!.db, h!.cfg, pages, [h!.siteRoot], NOW);
    expect(existsSync(join(pages, LIST_FILE))).toBe(true);                                   // even with no call at all
    expect(readFileSync(join(pages, LIST_FILE), 'utf8')).toContain('No call is open right now');
    await bare('x', 'open', { closesAt: new Date(NOW.getTime() + 10 * DAY) });
    expect(await applyPagesStale(h!.db, h!.cfg, NOW)).toBe(true);                         // a call opened: the list must show it
    await writeApplyPages(h!.db, h!.cfg, pages, [h!.siteRoot], NOW); build();
    expect(await applyPagesStale(h!.db, h!.cfg, NOW)).toBe(false);
    expect(readFileSync(join(h!.siteRoot, LIST_FILE), 'utf8')).toContain('Call x');
    expect(await applyPagesStale(h!.db, h!.cfg, new Date(NOW.getTime() + 11 * DAY))).toBe(true);   // its deadline passed
  });

  it('shows the project logo at the top of the application form, else the AFCD mark, and rebuilds when it changes', async () => {
    await openCall('logo-call', 'Logo call', 10);
    const [p] = await livePages(h!.db);
    expect(p.logo).toBeNull();
    const plain = await pageSource(h!.db, h!.cfg, p, NOW);
    expect(plain).toContain('<span class="ap-banner-logo is-afcd"><img src="assets/brand/afcd-mark.png" alt="AFCD Foundation"');
    const [m] = await h!.db.insert(media).values({ originalName: 'logo.png', storageKey: 'abc123logo', mime: 'image/png', width: 400, height: 200, bytes: 1000, alt: 'Moonshot logo' }).returning();
    const withLogo = { ...p, logo: m.id };
    const html = await pageSource(h!.db, h!.cfg, withLogo, NOW);
    expect(html).toMatch(/<span class="ap-banner-logo"><img src="assets\/media\/abc123logo-\d+\.webp" srcset="assets\/media\/abc123logo-\d+\.webp \d+w[^"]*" sizes="240px" alt="Moonshot logo" width="\d+" height="\d+"/);
    expect(html.indexOf('ap-banner-logo')).toBeLessThan(html.indexOf('ap-banner-title'));          // logo, then the title and deadline
    expect(pageMarker(withLogo, NOW)).not.toBe(pageMarker(p, NOW));                                 // a new logo rebuilds the page
  });

  it('says how long is left, in English, French and Arabic', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const at = (ms: number) => new Date(now.getTime() + ms);
    expect(daysLeftText(at(12 * DAY), now, 'en')).toBe('12 days left');
    expect(daysLeftText(at(12 * DAY + 1000), now, 'en')).toBe('13 days left');                // part of a day counts as a day
    expect(daysLeftText(at(5 * 3_600_000), now, 'en')).toBe('Closes in 5 hours');
    expect(daysLeftText(at(10 * 60_000), now, 'en')).toBe('Closes within the hour');
    expect(daysLeftText(at(-1), now, 'en')).toBe('Closed');
    expect(daysLeftText(at(3 * DAY), now, 'fr')).toBe('Plus que 3 jours');
    expect(daysLeftText(at(2 * DAY), now, 'ar')).toBe('بقي يومان');
    expect(daysLeftText(at(5 * DAY), now, 'ar')).toBe('بقيت 5 أيام');
    expect(daysLeftText(at(30 * DAY), now, 'ar')).toBe('بقي 30 يومًا');
  });

  it('has French and Arabic for every fixed phrase, and a Studio translation still wins', async () => {
    await openCall('a', 'Youth Climate Roadshow', 8);
    await bare('s', 'scheduled', { title: 'Next season', summary: 'Next season summary.', opensAt: new Date(NOW.getTime() + 3 * DAY), closesAt: new Date(NOW.getTime() + 40 * DAY), format: 'hybrid', callType: 'training' });
    const own = new Set(['Youth Climate Roadshow', 'About Youth Climate Roadshow.', 'Next season', 'Next season summary.', 'Ait Ourir']);   // editors' text
    const pageOf = async () => `<!DOCTYPE html>\n<html lang="en" dir="ltr">\n<head>\n<title>Open calls · Apply · AFCD Foundation</title>\n</head>\n<body><main id="main">${body((await listSource(h!.db, h!.cfg, NOW)).source)}</main></body></html>`;
    const keys: string[] = []; mapText(await pageOf(), (k: string) => { keys.push(k); return null; });
    for (const lang of ['fr', 'ar'] as const) {
      const missing = keys.filter((k) => !own.has(k) && !/^\d|February|January|March|April|May|June|July|August|September|October|November|December/.test(k) && !(k in APPLY_STRINGS[lang]));
      expect(missing, lang).toEqual([]);
    }
    // through the real language build: the built-in wording, except where Studio's dictionary has its own
    const root = mkdtempSync(join(tmpdir(), 'oc-i18n-'));
    mkdirSync(join(root, 'src/i18n'), { recursive: true }); mkdirSync(join(root, 'out/assets'), { recursive: true });
    writeFileSync(join(root, 'src/i18n/fr.json'), JSON.stringify({ status: 'approved', revision: 'r1', strings: { 'Coming soon': 'À venir', 'Open now': '' } }));
    writeFileSync(join(root, 'out/assets/main.js'), '');
    writeFileSync(join(root, 'out/apply.html'), await pageOf()); writeFileSync(join(root, 'out/other.html'), await pageOf());
    buildLanguages({ src: join(root, 'src'), outDir: join(root, 'out'), files: ['apply.html', 'other.html'], site: 'https://example.org/', production: true, lastmod: () => '2026-12-01', noindexFiles: new Set() });
    const fr = readFileSync(join(root, 'out/fr/apply.html'), 'utf8');
    expect(fr).toContain('<html lang="fr" dir="ltr">');
    expect(fr).toContain('<h2>À venir</h2>');                       // Studio's translation wins
    expect(fr).toContain('<h2>Ouverts maintenant</h2>');             // an empty Studio entry does not hide the built-in one
    expect(fr).toContain('Appels ouverts · Postuler');
    expect(fr).toContain('>Postuler<');
    expect(readFileSync(join(root, 'out/fr/other.html'), 'utf8')).toContain('<h2>Open now</h2>');   // only the Open calls page uses them
    // the empty state too
    await h!.db.update(applyCalls).set({ status: 'closed' });
    const emptyKeys: string[] = []; mapText(await pageOf(), (k: string) => { emptyKeys.push(k); return null; });
    expect(emptyKeys.filter((k) => !own.has(k) && !(k in APPLY_STRINGS.fr) && !(k in APPLY_STRINGS.ar))).toEqual([]);
  });
});
