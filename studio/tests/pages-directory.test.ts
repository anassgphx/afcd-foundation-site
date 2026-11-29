// Pages › directory: one list of every website page Studio edits (homepage, the fixed website pages, custom builder
// pages), searched, filtered and sorted on the server, with the actions each role may take.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { makeApp, addUser, client } from './helpers.ts';
import { TEXT_PAGES } from '../src/server/modules/home/service.ts';
import { ABOUT_KEYS, importAbout, readSiteAbout } from '../src/server/modules/about/service.ts';
import type { loadConfig } from '../src/server/config.ts';

// the real website's built-in About texts, imported like Studio does once
const SITE = readSiteAbout({ siteRoot: resolve(import.meta.dirname, '../..') } as ReturnType<typeof loadConfig>);
const importSite = () => importAbout(h.db, h.cfg, null, SITE);
import { filterIndex, type PageItem } from '../src/server/modules/pages/directory.ts';

let h: Awaited<ReturnType<typeof makeApp>>;
afterEach(async () => { await h?.close(); });
beforeEach(async () => {
  h = await makeApp();
  for (const [e, r] of [['ed', 'content_editor'], ['rev', 'content_reviewer'], ['admin', 'website_admin'], ['ro', 'read_only'], ['media', 'media_manager'], ['appr', 'application_reviewer']] as const) await addUser(h.db, `${e}@afcd.test`, r);
  writeFileSync(join(h.siteRoot, 'src/pages/about.html'), '---\ntitle: About\n---\n');   // a page of the website source
});

const index = async (c: Awaited<ReturnType<typeof client>>, q = '') => (await c.get(`/pages/index${q}`)).body as { rows: PageItem[]; total: number; counts: Record<string, number> };
async function makePage(ed: Awaited<ReturnType<typeof client>>, title: string, slug: string) {
  const { body: p } = await ed.post('/pages', { title, slug, template: 'campaign' });
  const full = (await ed.get(`/pages/${p.id}`)).body;
  expect((await ed.put(`/pages/${p.id}`, { title, slug, description: `About ${title}.`, navSection: 'none', noindex: false, doc: full.doc })).status).toBe(200);
  return p.id as string;
}

describe('pages directory', () => {
  it('lists every page exactly once, with its public address and its own editor', async () => {
    const ed = await client(h.app, 'ed@afcd.test'), admin = await client(h.app, 'admin@afcd.test');
    await importSite();
    const a = await makePage(ed, 'Climate Week', 'climate-week'), b = await makePage(ed, 'Volunteer Day', 'volunteer-day');
    const { rows, total } = await index(admin);
    const expected = Object.keys(TEXT_PAGES).length + ABOUT_KEYS.length + 2;
    expect(rows).toHaveLength(expected); expect(total).toBe(expected);
    expect(new Set(rows.map((r) => r.id)).size).toBe(expected);
    expect(new Set(rows.map((r) => r.file)).size).toBe(expected);
    expect(new Set(rows.map((r) => r.route)).size).toBe(expected);
    const by = (file: string) => rows.find((r) => r.file === file)!;
    expect(by('index.html')).toMatchObject({ title: 'Homepage', route: '/', type: 'homepage', editor: 'homepage', editorHref: '/studio/home', api: '/home', published: 'published', live: 'original', working: 'none' });
    expect(by('contact.html')).toMatchObject({ title: 'Contact', route: '/contact', type: 'site', editor: 'page-text', editorHref: '/studio/contact', api: '/page-text/contact.html' });
    expect(by('get-involved.html')).toMatchObject({ title: 'Get Involved', route: '/get-involved', editor: 'page-text', editorHref: '/studio/get-involved' });
    expect(by('our-story.html')).toMatchObject({ title: 'Our Story', route: '/about/our-story', type: 'site', editor: 'structured', editorHref: '/studio/pages/site/our-story', api: '/about/our-story', live: 'studio', working: 'none' });   // imported as published revision 1
    expect(by('partners.html')).toMatchObject({ title: 'Partners', route: '/partners', editor: 'structured' });
    expect(by('team.html').route).toBe('/about/team');
    expect(by('climate-week.html')).toMatchObject({ id: `builder:${a}`, route: '/climate-week', type: 'custom', editor: 'builder', editorHref: `/studio/pages/${a}`, published: 'unpublished', live: null, working: 'draft' });
    expect(by('volunteer-day.html').editorHref).toBe(`/studio/pages/${b}`);
    // structured pages never open in the visual builder; each record behind a row answers on its API
    for (const r of rows) {
      if (r.editor !== 'builder') expect(r.editorHref, r.title).not.toMatch(/^\/studio\/pages\/[0-9a-f-]{36}$/);
      if (r.editor === 'builder' || r.editor === 'structured') expect((await admin.get(r.api)).status, r.api).toBe(200);
    }
  });

  it('pages not imported yet say so and offer only the import', async () => {
    const admin = await client(h.app, 'admin@afcd.test'), ed = await client(h.app, 'ed@afcd.test');
    const story = (await index(admin)).rows.find((r) => r.id === 'site:our-story')!;
    expect(story.note).toMatch(/not in Studio yet/);
    expect(story.actions).toEqual(['open', 'import']);
    expect((await index(ed)).rows.find((r) => r.id === 'site:our-story')!.actions).toEqual(['open']);   // editors cannot import
  });

  it('searches by title or address, filters by status and type, and sorts on the server', async () => {
    const ed = await client(h.app, 'ed@afcd.test'), rev = await client(h.app, 'rev@afcd.test'), admin = await client(h.app, 'admin@afcd.test');
    await importSite();
    const live = await makePage(ed, 'Climate Week', 'climate-week');
    const waiting = await makePage(ed, 'Volunteer Day', 'volunteer-day');
    const old = await makePage(ed, 'Old Campaign', 'old-campaign');
    for (const id of [live, waiting]) expect((await ed.post(`/pages/${id}/transition`, { action: 'submit' })).status).toBe(200);
    expect((await rev.post(`/pages/${live}/transition`, { action: 'approve' })).status).toBe(200);
    expect((await admin.post(`/pages/${live}/publish`)).status).toBe(200);
    expect((await ed.post(`/pages/${old}/transition`, { action: 'archive' })).status).toBe(200);

    const titles = async (q: string) => (await index(admin, q)).rows.map((r) => r.title);
    expect(await titles('?q=climate')).toEqual(['Climate Week']);
    expect(await titles('?q=VOLUNTEER-DAY')).toEqual(['Volunteer Day']);          // address, any case
    expect(await titles('?q=about/our')).toEqual(['Our Story']);                 // category address
    expect(await titles('?q=nothing-like-this')).toEqual([]);
    expect(await titles('?status=published&type=custom')).toEqual(['Climate Week']);
    expect(await titles('?status=in_review')).toEqual(['Volunteer Day']);
    expect(await titles('?status=archived')).toEqual(['Old Campaign']);
    expect(await titles('?type=custom')).toEqual(expect.arrayContaining(['Climate Week', 'Volunteer Day']));
    expect(await titles('?type=custom')).not.toContain('Old Campaign');           // "all" leaves archived pages out
    expect(await titles('?type=homepage')).toEqual(['Homepage']);
    expect((await index(admin, '?status=unpublished')).rows.every((r) => r.published === 'unpublished')).toBe(true);
    const site = await titles('?type=site&sort=title');
    expect(site).toEqual([...site].sort((x, y) => x.localeCompare(y, 'en')));
    expect(site).toHaveLength(Object.keys(TEXT_PAGES).length - 1 + ABOUT_KEYS.length);
    const byDate = (await index(admin, '?type=custom&sort=updated')).rows.map((r) => r.updatedAt!);
    expect(byDate).toEqual([...byDate].sort().reverse());
    const all = await index(admin, '?q=week');
    expect(all.counts).toMatchObject({ all: 1, published: 1, in_review: 0, archived: 0 });
    // the live page that gets edited again: still published, with draft changes
    const full = (await ed.get(`/pages/${live}`)).body;
    await ed.put(`/pages/${live}`, { title: 'Climate Week', slug: 'climate-week', description: 'Edited.', navSection: 'none', noindex: false, doc: full.doc });
    expect((await index(admin, '?status=changes')).rows.map((r) => r.title)).toEqual(['Climate Week']);
    expect((await index(admin, '?q=climate')).rows[0]).toMatchObject({ published: 'published', live: 'studio', working: 'draft' });
    // unknown filter values fall back to the defaults
    expect((await admin.get('/pages/index?status=<x>&type=zzz&sort=1')).status).toBe(200);
  });

  it('offers only the actions the role may take, and the routes still refuse the rest', async () => {
    const ed = await client(h.app, 'ed@afcd.test'), rev = await client(h.app, 'rev@afcd.test'), admin = await client(h.app, 'admin@afcd.test');
    const ro = await client(h.app, 'ro@afcd.test'), appr = await client(h.app, 'appr@afcd.test');
    await importSite();
    const id = await makePage(ed, 'Climate Week', 'climate-week');
    const row = async (c: typeof ed) => (await index(c, '?q=climate')).rows[0];
    expect((await row(ed)).actions).toEqual(['open', 'edit', 'preview', 'submit', 'archive']);
    expect((await row(ro)).actions).toEqual(['open', 'preview']);
    expect((await row(rev)).actions).toEqual(['open', 'preview']);
    await ed.post(`/pages/${id}/transition`, { action: 'submit' });
    expect((await row(ed)).actions).toEqual(['open', 'preview', 'withdraw']);
    expect((await row(rev)).actions).toEqual(['open', 'preview', 'approve']);
    expect((await row(admin)).actions).toEqual(['open', 'preview', 'withdraw', 'approve']);
    expect((await ed.post(`/pages/${id}/transition`, { action: 'approve' })).status).toBe(403);
    await rev.post(`/pages/${id}/transition`, { action: 'approve' });
    expect((await row(admin)).actions).toContain('publish');
    expect((await row(ed)).actions).not.toContain('publish');
    expect((await ed.post(`/pages/${id}/publish`)).status).toBe(403);
    expect((await admin.post(`/pages/${id}/publish`)).status).toBe(200);
    expect((await row(admin)).actions).toEqual(['open', 'edit', 'preview', 'unpublish']);
    // fixed pages follow their own permissions (about.*): an editor edits Our Story but cannot publish it
    const story = (await index(ed)).rows.find((r) => r.id === 'site:our-story')!;
    expect(story.actions).toEqual(['open', 'edit', 'preview']);
    // read-only users see the list but cannot create or check addresses; roles without page access get nothing
    expect((await ro.get('/pages/route-check?slug=x')).status).toBe(403);
    expect((await appr.get('/pages/index')).status).toBe(403);
    expect((await ro.get('/pages/index')).status).toBe(200);
  });

  it('refuses taken and reserved addresses for a new page, before and on creation', async () => {
    const ed = await client(h.app, 'ed@afcd.test');
    await makePage(ed, 'Climate Week', 'climate-week');
    const check = async (slug: string) => (await ed.get(`/pages/route-check?slug=${slug}`)).body;
    expect(await check('green-week')).toEqual({ ok: true, route: '/green-week' });
    for (const [slug, msg] of [['climate-week', /Another Studio page/], ['about', /reserved|already exists/], ['fr', /reserved/], ['news-hello', /reserved/], ['events', /reserved/],
      ['project-x', /reserved/], ['youth-empowerment', /pillar/], ['index', /reserved/], ['Bad Slug', /lower-case/]] as const) {
      const r = await check(encodeURIComponent(slug));
      expect(r.ok, slug).toBe(false); expect(r.message, slug).toMatch(msg);
    }
    for (const slug of ['climate-week', 'fr', 'news-hello', 'youth-empowerment']) expect((await ed.post('/pages', { title: 'Taken', slug })).status, slug).toBe(409);
  });
});

describe('filterIndex', () => {
  const item = (over: Partial<PageItem>): PageItem => ({ id: over.title!, title: '', file: `${over.title}.html`, route: `/${over.title}`, type: 'custom', typeLabel: 'Custom page', editor: 'builder', editorHref: '', api: '',
    published: 'published', live: 'studio', working: 'none', updatedAt: null, publishedAt: null, note: null, actions: ['open'], ...over });
  it('keeps the homepage first by title, puts never-edited pages last by date, and matches accents loosely', () => {
    const rows = [item({ title: 'Zeta', updatedAt: '2026-01-02T00:00:00.000Z' }), item({ title: 'Homepage', type: 'homepage' }), item({ title: 'Éducation', updatedAt: '2026-03-01T00:00:00.000Z' })];
    expect(filterIndex(rows, { sort: 'title' }).rows.map((r) => r.title)).toEqual(['Homepage', 'Éducation', 'Zeta']);
    expect(filterIndex(rows, { sort: 'updated' }).rows.map((r) => r.title)).toEqual(['Éducation', 'Zeta', 'Homepage']);
    expect(filterIndex(rows, { q: 'educ' }).rows.map((r) => r.title)).toEqual(['Éducation']);
  });
});
