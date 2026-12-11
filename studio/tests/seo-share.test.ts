// Share images (SEO → Share images): suggestions, approval by an administrator, the files on the website, and the audit.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { makeApp, addUser, client, fakeRunner } from './helpers.ts';
import { articles, articleRevisions, auditLog, media, seoOverrides, seoRevisions } from '../src/server/db/schema.ts';
import { ingestUpload, usageCounts } from '../src/server/modules/media/service.ts';
import { renderShare } from '../src/server/modules/seo/share.ts';
import { runBuildAudit } from '../src/server/modules/seo/engine.ts';

let h: Awaited<ReturnType<typeof makeApp>>; let fail = false;
afterEach(async () => { await h?.close(); });

const picture = (w = 1600, hgt = 1000) => sharp({ create: { width: w, height: hgt, channels: 3, background: { r: 40, g: 120, b: 90 } } }).png().toBuffer();
async function photo(over: Partial<typeof media.$inferInsert> = {}, w = 1600, hgt = 1000) {
  const m = await ingestUpload(h.db, h.cfg, { name: 'test-photo.png', bytes: await picture(w, hgt) }, null as never);
  const [row] = await h.db.update(media).set({ rightsConfirmed: true, alt: 'A test photo', ...over }).where(eq(media.id, m.id)).returning();
  return row;
}
/** A live story on the website with this photo. */
async function story(slug: string, heroMediaId: string | null) {
  const snap = { title: `Story ${slug}`, slug, type: 'story', category: 'Story', excerpt: 'A short test story.', body: 'Text.', publishDate: '2026-11-01', authorName: '', authorRole: '', tags: [], externalUrl: '', heroMediaId, galleryMediaIds: [], pillarKeys: [], projectSlugs: [], seo: { title: '', description: '' }, featured: false };
  const [a] = await h.db.insert(articles).values({ title: snap.title, slug, status: 'published', publishDate: snap.publishDate, heroMediaId } as never).returning();
  const [rev] = await h.db.insert(articleRevisions).values({ articleId: a.id, number: 1, snapshot: snap, reason: 'published' } as never).returning();
  await h.db.update(articles).set({ publishedRevisionId: rev.id }).where(eq(articles.id, a.id));
  writeFileSync(join(h.siteRoot, `news-${slug}.html`), `<html><head><title>Story ${slug}</title><meta name="description" content="About ${slug}."></head><main>x</main></html>`);
  return { file: `news-${slug}.html`, id: a.id, rev: rev.id, snap };
}
const find = (body: any, file: string) => body.pages.find((p: any) => p.file === file);
const site = (f: string) => readFileSync(join(h.siteRoot, f), 'utf8');
const shareDir = () => (existsSync(join(h.siteRoot, 'assets/share')) ? readdirSync(join(h.siteRoot, 'assets/share')) : []);

describe('the picture', () => {
  it('is always a 1200 × 630 JPEG: wide photos are cropped, tall posters are shown whole', async () => {
    for (const [w, hh] of [[1600, 1000], [700, 400], [900, 1400], [4000, 800]]) {
      const m = await sharp(await renderShare(await picture(w, hh), 90, 10)).metadata();
      expect([m.format, m.width, m.height]).toEqual(['jpeg', 1200, 630]);
    }
  });
});

describe('share images', () => {
  beforeEach(async () => {
    fail = false;
    const build = fakeRunner({ fail: () => fail });
    h = await makeApp({ runner: build });
    await addUser(h.db, 'seo@afcd.test', 'seo_manager'); await addUser(h.db, 'admin@afcd.test', 'website_admin');
    writeFileSync(join(h.siteRoot, 'src/pages/about.html'), '---\ntitle: About\n---\n<main><h1>About</h1></main>');
    writeFileSync(join(h.siteRoot, 'about.html'), '<title>About</title><main><h1>About</h1></main>');
  });

  it('suggests a page’s own photo, changes nothing until it is approved, then puts it on the website', async () => {
    const m = await photo(); const s = await story('one', m.id);
    const seo = await client(h.app, 'seo@afcd.test'), admin = await client(h.app, 'admin@afcd.test');
    const { status, body } = await seo.get('/seo/share');
    expect(status).toBe(200);
    expect(find(body, s.file)).toMatchObject({ status: 'waiting', mediaId: null, suggestion: { mediaId: m.id, source: 'Story photo' }, title: 'Story one', description: 'About one.' });
    expect(find(body, 'about.html')).toMatchObject({ status: 'nophoto', suggestion: null });
    expect(body.images[m.id]).toMatch(/^[0-9a-f]{8}$/);
    // editors see it, administrators publish it
    expect((await seo.post('/seo/share/publish', { pages: { [s.file]: { mediaId: m.id } } })).status).toBe(403);
    expect(shareDir()).toEqual([]);
    const r = await admin.post('/seo/share/publish', { pages: { [s.file]: { mediaId: m.id } } });
    expect(r.body).toMatchObject({ pages: 1, changed: 1 });
    const [file] = shareDir();
    expect(site(s.file)).toContain(`<meta property="og:image" content="https://afcdfoundation.org/assets/share/${file}">`);
    expect(JSON.parse(site('src/data/share.json')).pages[s.file]).toEqual({ src: `assets/share/${file}`, w: 1200, h: 630, alt: 'A test photo' });
    expect(find((await seo.get('/seo/share')).body, s.file)).toMatchObject({ status: 'photo', mediaId: m.id });
    expect((await usageCounts(h.db, [m.id]))[m.id]).toBeGreaterThan(1);   // the Media Library knows it is in use
    expect((await h.db.select().from(auditLog).where(eq(auditLog.action, 'seo.share_publish'))).length).toBe(1);
  });

  it('approves several pages at once, keeps the general picture on request, and goes back to it', async () => {
    const a = await photo(), b = await photo(); const one = await story('one', a.id), two = await story('two', b.id);
    const admin = await client(h.app, 'admin@afcd.test');
    expect((await admin.post('/seo/share/publish', { pages: { [one.file]: { mediaId: a.id }, [two.file]: { mediaId: b.id }, 'about.html': { mediaId: a.id } } })).body).toMatchObject({ pages: 3, changed: 3 });
    expect(shareDir().length).toBe(2);   // the same photo on two pages is one file
    // keeping the general picture on a page that already shows it needs no new build
    writeFileSync(join(h.siteRoot, 'pillars.html'), '<title>Pillars</title>');
    expect((await admin.post('/seo/share/publish', { pages: { 'pillars.html': { mediaId: null } } })).body).toMatchObject({ jobId: null, changed: 0 });
    expect(find((await admin.get('/seo/share')).body, 'pillars.html').status).toBe('general');
    // back to general: the picture leaves the website, the others stay
    await admin.post('/seo/share/publish', { pages: { [two.file]: { mediaId: null } } });
    expect(site(two.file)).not.toContain('assets/share/');
    expect(shareDir().length).toBe(1);
    expect(find((await admin.get('/seo/share')).body, one.file).status).toBe('photo');
  });

  it('refuses photos without usage rights, expired, too small or gone, and pages that do not exist', async () => {
    const noRights = await photo({ rightsConfirmed: false }), old = await photo({ rightsExpiresOn: '2020-01-01' }), small = await photo({}, 500, 300);
    const s = await story('one', noRights.id); const admin = await client(h.app, 'admin@afcd.test');
    expect(find((await admin.get('/seo/share')).body, s.file)).toMatchObject({ status: 'nophoto', suggestion: null, note: expect.stringMatching(/usage rights/) });
    for (const id of [noRights.id, old.id, small.id, '00000000-0000-4000-8000-000000000000']) expect((await admin.post('/seo/share/publish', { pages: { [s.file]: { mediaId: id } } })).status).toBe(422);
    for (const f of ['nothing-here.html', '404.html', '../x.html']) expect((await admin.post('/seo/share/publish', { pages: { [f]: { mediaId: null } } })).status).toBe(422);
    expect((await admin.post('/seo/share/publish', { pages: {} })).status).toBe(422);
    expect(existsSync(join(h.siteRoot, 'src/data/share.json'))).toBe(false);
  });

  it('asks again when the page gets a new photo, and when an approved photo may no longer be used', async () => {
    const a = await photo(), b = await photo(); const s = await story('one', a.id); const admin = await client(h.app, 'admin@afcd.test');
    await admin.post('/seo/share/publish', { pages: { [s.file]: { mediaId: a.id } } });
    await h.db.update(articleRevisions).set({ snapshot: { ...s.snap, heroMediaId: b.id } } as never).where(eq(articleRevisions.id, s.rev));
    expect(find((await admin.get('/seo/share')).body, s.file)).toMatchObject({ status: 'waiting', mediaId: a.id, suggestion: { mediaId: b.id }, note: expect.stringMatching(/new photo/) });
    // keeping the first one on purpose settles it
    await admin.post('/seo/share/publish', { pages: { [s.file]: { mediaId: a.id } } });
    expect(find((await admin.get('/seo/share')).body, s.file).status).toBe('photo');
    await h.db.update(media).set({ rightsConfirmed: false }).where(eq(media.id, a.id));
    expect(find((await admin.get('/seo/share')).body, s.file)).toMatchObject({ status: 'waiting', note: expect.stringMatching(/usage rights/) });
  });

  it('delivers a new crop of an approved photo when it is approved again', async () => {
    const a = await photo(); const s = await story('one', a.id); const admin = await client(h.app, 'admin@afcd.test');
    const go = () => admin.post('/seo/share/publish', { pages: { [s.file]: { mediaId: a.id } } });
    await go(); const [first] = shareDir();
    expect((await go()).body.changed).toBe(0);
    await h.db.update(media).set({ focalX: 10 }).where(eq(media.id, a.id));
    expect((await go()).body.changed).toBe(1);
    expect(shareDir()).toHaveLength(1); expect(shareDir()[0]).not.toBe(first);
  });

  it('leaves the website and the choices as they were when the build fails', async () => {
    const m = await photo(); const s = await story('one', m.id); const admin = await client(h.app, 'admin@afcd.test');
    fail = true;
    expect((await admin.post('/seo/share/publish', { pages: { [s.file]: { mediaId: m.id } } })).status).toBe(409);
    fail = false;
    expect(find((await admin.get('/seo/share')).body, s.file).status).toBe('waiting');
    expect(existsSync(join(h.siteRoot, 'src/data/share.json'))).toBe(false); expect(shareDir()).toEqual([]);
  });

  it('a picture set in Page settings wins', async () => {
    const m = await photo(); const [o] = await h.db.insert(seoOverrides).values({ file: 'about.html', imageMediaId: m.id, status: 'published' }).returning();
    const [rev] = await h.db.insert(seoRevisions).values({ overrideId: o.id, number: 1, snapshot: { file: 'about.html', title: '', description: '', noindex: false, imageMediaId: m.id }, reason: 'approved' }).returning();
    await h.db.update(seoOverrides).set({ publishedRevisionId: rev.id }).where(eq(seoOverrides.id, o.id));
    const admin = await client(h.app, 'admin@afcd.test');
    expect(find((await admin.get('/seo/share')).body, 'about.html').status).toBe('settings');
    expect((await admin.post('/seo/share/publish', { pages: { 'about.html': { mediaId: m.id } } })).status).toBe(422);
  });

  it('serves previews to signed-in people who may see SEO, and nobody else', async () => {
    const m = await photo(); const seo = await client(h.app, 'seo@afcd.test');
    const ok = await h.app.request(`/studio/api/seo/share/image/${m.id}`, { headers: { Cookie: seo.cookie } });
    expect([ok.status, ok.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    expect((await h.app.request('/studio/api/seo/share/image/nope', { headers: { Cookie: seo.cookie } })).status).toBe(404);
    expect((await h.app.request(`/studio/api/seo/share/image/${m.id}`)).status).toBe(401);
    expect((await h.app.request('/studio/api/seo/share')).status).toBe(401);
  });

  it('the audit flags pages that share the general picture, except those that keep it on purpose', async () => {
    const pg = (img: string) => `<html lang="en"><head><title>A page</title><meta property="og:image" content="https://x.org/${img}"></head><main><h1>A</h1></main></html>`;
    writeFileSync(join(h.siteRoot, '404.html'), pg('assets/img/og-default.jpg'));
    for (const f of ['a.html', 'b.html']) writeFileSync(join(h.siteRoot, f), pg('assets/img/og-default.jpg'));
    writeFileSync(join(h.siteRoot, 'c.html'), pg('assets/share/x.jpg'));
    const flagged = (ok?: Set<string>) => runBuildAudit(h.siteRoot, new Date(), undefined, ok).findings.filter((f) => f.code === 'meta.og-general').map((f) => f.file);
    expect(flagged()).toEqual(['a.html', 'b.html']);
    expect(flagged(new Set(['b.html']))).toEqual(['a.html']);
  });
});
