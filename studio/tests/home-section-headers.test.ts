// Homepage section headers: a big bold title on the left and, where the section has one, its "All … ↗" link on the right.
// The old "01 · LABEL ——— caption" lines and the descriptions are no longer shown (their text is kept as comments in the
// page source, not as Studio fields). Titles and links stay Studio fields with the usual review and publishing. Uses the
// real page source.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { makeApp, addUser, client } from './helpers.ts';
import { readFields } from '../src/server/modules/home/fields.ts';
import { renderPage } from '../../lib/page-fields.mjs';
import { pageContents } from '../src/server/db/schema.ts';

const SITE = resolve(__dirname, '../..');
const SOURCE = readFileSync(join(SITE, 'src/pages/index.html'), 'utf8');
const BODY = SOURCE.replace(/^---\n[\s\S]*?\n---\n/, '').trim();

// section id, field prefix, the "All …" link (or none)
const HEADERS = [
  ['purpose', 'purpose', null],
  ['pillars', 'pillars', { label: 'All pillars', href: 'pillars.html' }],
  ['projects', 'projects', { label: 'All projects', href: 'projects.html' }],
  ['impact', 'impact', null],
  ['news', 'news', { label: 'All stories', href: 'news.html' }],
  ['events', 'events', { label: 'All events', href: 'events.html' }],
  ['partners', 'partners', { label: 'All partners', href: 'partners.html' }],
] as const;

describe('homepage section headers: title and "All …" link only', () => {
  it('shows no number/label line and no description on any section', () => {
    const out = renderPage(BODY, undefined);
    expect(out).not.toMatch(/class="sh-(top|num|label|meta|desc|aside)"/);
    expect(out.match(/<div class="hd-row">/g)).toHaveLength(HEADERS.length);
    // the removed text is kept in the source, word for word, as a comment
    expect(SOURCE).toContain('<!-- header redesign, not shown: "01 · About AFCD Foundation · Who we are" -->');
    expect(SOURCE).toContain('description: "Four areas of action shape every AFCD programme. Hover or tap a pillar to explore it."');
  });

  it('keeps each title and link as Studio fields, and drops the hidden ones', () => {
    const fields = readFields(SITE, 'index.html');
    expect(fields.some((f) => /\.head\.(num|label|meta)$|\.desc$/.test(f.key))).toBe(false);
    for (const [sectionId, p, link] of HEADERS) {
      expect(fields.find((f) => f.key === `${p}.title`)).toMatchObject({ type: 'split', sectionId });
      if (link) expect(fields.find((f) => f.key === `${p}.head.link`)).toMatchObject({ type: 'link', sectionId, default: link });
      else expect(fields.some((f) => f.key === `${p}.head.link`)).toBe(false);
    }
  });

  it('builds the title left and the link right; edits are escaped', () => {
    const out = renderPage(BODY, { fields: { 'pillars.title': { main: 'What we do <today>', soft: '' }, 'pillars.head.link': { label: 'Every pillar', href: 'pillars.html#youth' } } });
    expect(out).toContain('<div class="hd-row"><h2 class="sh-title">What we do &lt;today&gt;</h2><a href="pillars.html#youth" class="hd-more">Every pillar <span class="arr" aria-hidden="true">↗</span></a></div>');
    expect(out).toContain('<a href="news.html" class="hd-more">All stories <span class="arr" aria-hidden="true">↗</span></a>');
    expect(out).not.toContain('data-sf');
  });
});

describe('homepage section headers: review and publishing', () => {
  let h: Awaited<ReturnType<typeof makeApp>>;
  afterEach(async () => { await h?.close(); });
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'ed@afcd.test', 'content_editor'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'admin@afcd.test', 'website_admin');
    writeFileSync(join(h.siteRoot, 'src/pages/index.html'), SOURCE);
  });

  it('refuses the removed fields, markup and unsafe links', async () => {
    const ed = await client(h.app, 'ed@afcd.test');
    expect((await ed.put('/home', { 'about.head.label': 'About' })).status).toBe(422);   // no longer a field
    expect((await ed.put('/home', { 'impact.desc': 'Text' })).status).toBe(422);
    expect((await ed.put('/home', { 'news.title': { main: '<b>News</b>', soft: '' } })).status).toBe(422);
    expect((await ed.put('/home', { 'pillars.head.link': { label: 'All', href: 'javascript:alert(1)' } })).status).toBe(422);
  });

  it('a draft that still holds a removed description is cleaned on the next save, not stuck', async () => {
    const ed = await client(h.app, 'ed@afcd.test');
    // as on the live Studio: the "Our impact" description was edited before descriptions were removed from the page
    await h.db.insert(pageContents).values({ file: 'index.html', values: { 'impact.desc': 'Our work connects people, ideas, and communities across Morocco.', 'impact.title': { main: 'Behind every impact', soft: 'is a human story.' } } });
    const before = (await ed.get('/home')).body;
    expect(before.staleKeys).toEqual(['impact.desc']);
    expect(before.content.values).toEqual({ 'impact.title': { main: 'Behind every impact', soft: 'is a human story.' } });   // the editor never sees it
    expect(before.problems.join(' ')).toContain('impact.desc');
    expect((await ed.put('/home', { values: before.content.values, baseUpdatedAt: before.content.updatedAt })).status).toBe(200);   // what the editor's autosave sends
    const after = (await ed.get('/home')).body;
    expect(after.staleKeys).toEqual([]);
    expect(after.problems.join(' ')).not.toContain('impact.desc');
    expect(after.content.values).toEqual({ 'impact.title': { main: 'Behind every impact', soft: 'is a human story.' } });   // the real edit is kept
    expect((await ed.post('/home/transition', { action: 'submit' })).status).toBe(200);
  });

  it('a title and a link go through review before they are published', async () => {
    const ed = await client(h.app, 'ed@afcd.test'), rev = await client(h.app, 'rev@afcd.test'), admin = await client(h.app, 'admin@afcd.test');
    const edits = { 'news.title': { main: 'Latest from the field', soft: '' }, 'news.head.link': { label: 'Every story', href: 'news.html' } };
    expect((await ed.put('/home', edits)).status).toBe(200);
    expect((await admin.post('/home/publish')).status).not.toBe(200);   // not approved yet
    expect((await ed.post('/home/transition', { action: 'submit' })).status).toBe(200);
    expect((await ed.post('/home/transition', { action: 'approve' })).status).toBe(403);
    expect((await rev.post('/home/transition', { action: 'approve' })).status).toBe(200);
    const pub = await admin.post('/home/publish');
    expect(pub.status).toBe(200);
    const entry = JSON.parse(readFileSync(join(h.siteRoot, 'src/data/page-fields.json'), 'utf8')).pages['index.html'];
    expect(entry).toMatchObject({ revision: pub.body.revisionId, fields: edits });
    expect(renderPage(BODY, entry)).toContain('<div class="hd-row"><h2 class="sh-title">Latest from the field</h2><a href="news.html" class="hd-more">Every story <span class="arr"');
  });
});
