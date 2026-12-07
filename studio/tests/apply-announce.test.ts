// AFCD Apply → the website popup announcing an open call: which call it shows (open, listed, with a form, popup on, the
// one closing first), its markup and wording in three languages (Studio's translations win), the file Studio writes for
// the build (and removes when there is nothing to announce), the per-call setting, and when the script shows it.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyCalls } from '../src/server/db/schema.ts';
import { listSource } from '../src/server/modules/apply/listing.ts';
import { ANNOUNCE_PARTIAL, announceSource, announceStale, same, writeAnnounce } from '../src/server/modules/apply/announce.ts';
import { applyPagesStale, writeApplyPages } from '../src/server/modules/apply/publish.ts';
import { dateText, langOf, shouldShow } from '../src/public/announce.ts';
import { translatePage } from '../../lib/i18n.mjs';
import { ANNOUNCE_STRINGS } from '../../lib/i18n-apply.mjs';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const DAY = 86_400_000;

describe('open-call popup', () => {
  let mgr: Awaited<ReturnType<typeof client>>;
  const NOW = new Date();
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer');
    mgr = await client(h.app, 'mgr@afcd.test');
  });
  const base = (slug: string, title: string) => ({ title, slug, summary: `About ${title}.`, description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.',
    i18n: { fr: { title: `${title} (FR)` } } });
  async function openCall(slug: string, title: string, closesIn: number) {
    const id = (await mgr.post('/apply/calls', base(slug, title))).body.id as string;
    const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' });
    await (await client(h!.app, 'rev@afcd.test')).post(`/apply/calls/${id}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' });
    await h!.db.update(applyCalls).set({ closesAt: new Date(NOW.getTime() + closesIn * DAY) }).where(eq(applyCalls.id, id));
    return id;
  }
  const bare = (slug: string, status: string, over: Partial<typeof applyCalls.$inferInsert> = {}) =>
    h!.db.insert(applyCalls).values({ reference: `AFCD-T-${slug}`, slug, title: `Call ${slug}`, summary: 'Short summary.', description: DESC, contactEmail: 'apply@afcd.test', privacyNotice: 'p', status: status as never, ...over });

  it('announces the open call closing first, never one without a form, paused, unlisted, upcoming or switched off', async () => {
    await openCall('later', 'Later call', 30);
    const soon = await openCall('sooner', 'Sooner call', 5);
    await bare('noform', 'open', { closesAt: new Date(NOW.getTime() + 2 * DAY) });
    await bare('paused', 'paused', { closesAt: new Date(NOW.getTime() + 3 * DAY) });
    await bare('hidden', 'open', { unlisted: true, closesAt: new Date(NOW.getTime() + DAY) });
    await bare('soon', 'scheduled', { opensAt: new Date(NOW.getTime() + DAY), closesAt: new Date(NOW.getTime() + 4 * DAY) });
    const html = announceSource((await listSource(h!.db, h!.cfg, NOW)).items);
    expect(html).toContain('<h2 class="acp-title" id="acp-title">Sooner call</h2>');
    expect(html).toContain('<a class="acp-btn" href="apply-sooner.html#apply" data-acp-go>Apply now');
    expect(html).toContain('See all open calls<span class="acp-n">2</span>');
    expect(html).toContain('role="dialog" aria-modal="true" aria-labelledby="acp-title"');
    expect(html).toContain(`data-acp-closes="${new Date(NOW.getTime() + 5 * DAY).toISOString()}"`);
    expect(html).toMatch(/data-acp="[0-9a-f-]{36}:/);
    expect(html).toContain('<p class="acp-sum" id="acp-sum">About Sooner call.</p>');
    expect(html).toContain('"fr":{"title":"Sooner call (FR)"}');                 // the call's own French title, for the script
    expect(html).not.toMatch(/Call (noform|paused|hidden|soon)|apply-(noform|paused|hidden|soon)\.html/);
    // switched off in Studio: the next call is announced; none left: nothing
    const c = (await mgr.get(`/apply/calls/${soon}`)).body;
    const put = await mgr.put(`/apply/calls/${soon}`, { ...base('sooner', 'Sooner call'), announce: false, rev: c.rev });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(announceSource((await listSource(h!.db, h!.cfg, NOW)).items)).toContain('>Later call</h2>');
    await h!.db.update(applyCalls).set({ announce: false });
    expect(announceSource((await listSource(h!.db, h!.cfg, NOW)).items)).toBe('');
  });

  it('is written for the live build with the call pages, and removed when nothing is announced', async () => {
    await openCall('only', 'Only call', 9);
    const pages = join(h!.cfg.siteRoot, 'src/pages'), file = join(h!.cfg.siteRoot, ANNOUNCE_PARTIAL);
    await writeApplyPages(h!.db, h!.cfg, pages, [h!.cfg.siteRoot], NOW);
    expect(readFileSync(file, 'utf8')).toContain('>Only call</h2>');
    // an older popup on disk (say, written before its markup changed) makes the site out of date, so it is rebuilt
    expect(announceStale(h!.cfg.siteRoot, (await listSource(h!.db, h!.cfg, NOW)).items)).toBe(false);
    writeFileSync(file, '<div class="acp" id="acp">old markup</div>\n');
    expect(announceStale(h!.cfg.siteRoot, (await listSource(h!.db, h!.cfg, NOW)).items)).toBe(true);
    expect(await applyPagesStale(h!.db, h!.cfg, NOW)).toBe(true);
    await writeApplyPages(h!.db, h!.cfg, pages, [h!.cfg.siteRoot], NOW);
    await writeApplyPages(h!.db, h!.cfg, join(h!.cfg.siteRoot, 'preview-pages'), [], NOW);   // a preview never touches it
    expect(existsSync(file)).toBe(true);
    await h!.db.update(applyCalls).set({ announce: false });
    await writeApplyPages(h!.db, h!.cfg, pages, [h!.cfg.siteRoot], NOW);
    expect(existsSync(file)).toBe(false);
    writeAnnounce(h!.cfg.siteRoot, []);                                                     // nothing to remove: fine
  });
});

describe('open-call popup wording', () => {
  const page = `<!doctype html><html lang="en" dir="ltr"><head><title>Home</title></head><body><main><p>Welcome</p></main>
<div class="acp" id="acp" hidden><section class="acp-panel" role="dialog"><button type="button" class="acp-x" aria-label="Close"></button>
<p class="acp-kicker">Call for applications</p><p class="acp-kind">Youth programme</p><h2 class="acp-title">Youth Green Inno Hub</h2>
<p class="acp-when"><span class="acp-when-l">Deadline</span> <time>15 January 2027</time></p>
<div class="acp-acts"><a class="acp-btn" href="apply-x.html#apply">Apply now<span aria-hidden="true">→</span></a><a class="acp-more" href="apply.html">See all open calls</a></div></section></div>
<script src="assets/announce.js?v=1" defer></script></body></html>`;
  const opts = (lang: string) => ({ site: 'https://afcdfoundation.com/', langs: ['fr', 'ar'], draft: false, production: false, jsName: `main.${lang}.js`, revision: 'r' });
  it('comes in French and Arabic; the site’s own translations win; assets point one level up', () => {
    for (const lang of ['fr', 'ar'] as const) {
      const out = translatePage(page, 'index.html', lang, { ...ANNOUNCE_STRINGS[lang] }, opts(lang)).html as string;
      for (const k of ['Call for applications', 'Youth programme', 'Deadline', 'Apply now', 'See all open calls', 'Close']) expect(out).toContain(ANNOUNCE_STRINGS[lang][k as keyof typeof ANNOUNCE_STRINGS.fr]);
      expect(out).not.toMatch(/>Youth programme<|>Apply now<|>See all open calls<|>Call for applications<|aria-label="Close"/);
      expect(out).toContain('src="../assets/announce.js?v=1"');
    }
    const own = translatePage(page, 'index.html', 'fr', { ...ANNOUNCE_STRINGS.fr, 'Apply now': 'Je postule', 'Youth Green Inno Hub': 'Youth Green Inno Hub (FR)' }, opts('fr')).html as string;
    expect(own).toContain('>Je postule<'); expect(own).toContain('Youth Green Inno Hub (FR)');
  });
  it('does not repeat the title in the line above it', () => {
    expect(same('Youth-Green Inno-Hub', 'Youth Green  Inno Hub')).toBe(true);
    expect(same('Youth programme', 'Youth-Green Inno-Hub')).toBe(false);
    expect(same('', '')).toBe(false);
  });
  it('the script shows it only between opening and deadline, once per call; dates in the page’s language', () => {
    const now = new Date('2027-01-10T10:00:00Z');
    const el = { id: 'c1:2027-01-15T22:59:00.000Z', opens: '2027-01-01T08:00:00.000Z', closes: '2027-01-15T22:59:00.000Z' };
    expect(shouldShow(el, now, () => false)).toBe(true);
    expect(shouldShow(el, now, (k) => k === `afcd-announce:${el.id}`)).toBe(false);
    expect(shouldShow(el, new Date('2027-01-16T00:00:00Z'), () => false)).toBe(false);
    expect(shouldShow(el, new Date('2026-12-31T00:00:00Z'), () => false)).toBe(false);
    expect(shouldShow({ ...el, opens: '' }, now, () => false)).toBe(true);
    expect(dateText(el.closes, 'Africa/Casablanca', 'en')).toBe('15 January 2027');
    expect(dateText(el.closes, 'Africa/Casablanca', 'fr')).toBe('15 janvier 2027');
    expect(dateText(el.closes, 'Africa/Casablanca', 'ar')).toMatch(/15 .+ 2027/);
    expect([langOf('fr'), langOf('ar'), langOf('en'), langOf(''), langOf('de')]).toEqual(['fr', 'ar', 'en', 'en', 'en']);
  });
});
