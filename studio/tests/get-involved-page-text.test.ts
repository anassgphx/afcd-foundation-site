// The Get Involved page is a short page that sends people to Open calls. It is edited in Studio like the homepage:
// data-sf markers that src/content.py writes into src/pages/get-involved.html, a draft, review and publishing through
// src/data/page-fields.json. Its own sections can be shown, hidden and reordered (no sections from the block library).
// Uses the real page source.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeApp, addUser, client } from './helpers.ts';
import { readFields, siteSections } from '../src/server/modules/home/fields.ts';
import { applyFields, renderPage } from '../../lib/page-fields.mjs';

const SITE = resolve(__dirname, '../..');
const FILE = 'get-involved.html';
const SOURCE = readFileSync(join(SITE, 'src/pages', FILE), 'utf8');
const BODY = SOURCE.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
const API = `/page-text/${FILE}`;
const unmarked = (h: string) => h.replace(/ data-sf(?:-type|-section)?="[^"]*"/g, '');
const ids = (html: string) => [...html.matchAll(/<section\b[^>]*?(?:\sid="([^"]+)")?[^>]*>/g)].map((m) => m[1] ?? 'none');

describe('Get Involved page: fields', () => {
  const f = readFields(SITE, FILE);
  const get = (k: string) => f.find((x) => x.key === k);

  it('reads every text and link, with today’s wording as the default', () => {
    expect(get('head.title')).toMatchObject({ type: 'split', sectionId: 'header', default: { main: 'Let’s create change', soft: 'together.' } });
    expect(get('head.kicker')).toMatchObject({ type: 'tail', default: 'Get Involved' });
    expect(get('calls.kicker')).toMatchObject({ type: 'tail', sectionId: 'calls', default: 'Open calls' });
    expect(get('calls.title')!.default).toEqual({ main: 'Looking for the next call', soft: 'for applications?' });
    expect(get('calls.text')!.default).toBe('Programmes, trainings and opportunities you can apply to now. Read the call, check who can apply, then apply online.');
    expect(get('calls.button')).toMatchObject({ type: 'label', default: 'See all open calls' });
    expect(get('contact.title')).toMatchObject({ sectionId: 'contact', default: 'Not sure where you fit?' });
    expect(get('contact.link')).toMatchObject({ type: 'link', default: { label: 'Send a message', href: 'contact.html#message' } });
    expect(f.map((x) => x.key).sort()).toEqual(['calls.button', 'calls.kicker', 'calls.text', 'calls.title', 'contact.link', 'contact.text', 'contact.title',
      'head.kicker', 'head.lead', 'head.title']);
  });

  it('is one short page: no paths, steps or closing band, and the card goes to Open calls', () => {
    expect(BODY).not.toMatch(/gi-tab|gi-panel|id="paths"|id="how"|cta-wrap/);
    expect(BODY).toContain('<a href="{{opps_href}}" class="gi-calls group">');   // build.mjs fills in the Open calls page
    expect(get('calls.link')).toBeUndefined();                                    // where the card goes is not an editable field
  });

  it('lists the page’s three sections, including the two written without an id', () => {
    expect(siteSections(SITE, FILE)).toEqual([
      { id: 'header', label: 'Page header' }, { id: 'calls', label: 'Open calls' }, { id: 'contact', label: '“Not sure where you fit?” line' }]);
  });

  it('content.py writes the same marked page (every live publish re-runs it)', () => {
    const out = mkdtempSync(join(tmpdir(), 'gi-gen-'));
    try {
      execFileSync('python3', ['-I', 'src/content.py'], { cwd: SITE, env: { ...process.env, STUDIO_OUT: out }, stdio: 'pipe' });
      expect(readFileSync(join(out, FILE), 'utf8')).toBe(SOURCE);
    } finally { rmSync(out, { recursive: true, force: true }); }
  });

  it('builds exactly today’s markup until something is edited', () => {
    const built = renderPage(BODY, undefined);
    expect(built).toBe(unmarked(BODY));
    expect(built).not.toContain('data-sf');
    expect(built).toContain('<section class="page-head phd">');
    expect(built).toContain('<section class="pt-4 pb-14 lg:pb-20">');
  });

  it('applies edits: labels and arrows stay; text is escaped', () => {
    const out = applyFields(BODY, {
      'calls.button': 'See the calls', 'calls.kicker': 'Now open', 'calls.text': 'Apply <today> & tomorrow.', 'head.kicker': 'Join us',
      'contact.link': { label: 'Write to us', href: 'contact.html?topic=Volunteering#message' },
    });
    expect(out).toContain('>See the calls <span class="arr" aria-hidden="true">↗</span></span>');
    expect(out).toContain('<span class="tb-dot" aria-hidden="true"></span>Now open</span>');
    expect(out).toContain('>Apply &lt;today&gt; &amp; tomorrow.</span>');
    expect(out).toContain('<span class="phd-label"><span class="tb-dot" aria-hidden="true"></span>Join us</span>');
    expect(out).toContain('<a href="contact.html?topic=Volunteering#message" class="link-arrow text-[14.5px]">Write to us <span class="arr" aria-hidden="true">↗</span></a>');
    expect(out).toContain('<a href="{{opps_href}}" class="gi-calls group">');
    expect(out).not.toContain('data-sf=');
  });

  it('shows, hides and reorders sections; the page header’s #top anchor moves with it', () => {
    const out = renderPage(BODY, { fields: {}, layout: [{ section: 'contact' }, { section: 'header' }, { section: 'calls', hidden: true }] });
    expect(ids(out)).toEqual(['none', 'none']);
    expect(out.indexOf('gi-help')).toBeLessThan(out.indexOf('page-head'));
    expect(out.indexOf('<span id="top">')).toBeLessThan(out.indexOf('page-head'));
    expect(out).not.toContain('gi-calls');
    expect(out).not.toContain('data-sf');
  });
});
describe('Get Involved page: review and publishing', () => {
  let h: Awaited<ReturnType<typeof makeApp>>;
  afterEach(async () => { await h?.close(); });
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'ed@afcd.test', 'content_editor'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'admin@afcd.test', 'website_admin');
    writeFileSync(join(h.siteRoot, 'src/pages', FILE), SOURCE);
  });

  it('opens in the visual editor with its sections, fields and the section library', async () => {
    const ed = await client(h.app, 'ed@afcd.test');
    const { status, body } = await ed.get(API);
    expect(status).toBe(200);
    expect(body.page).toMatchObject({ file: FILE, label: 'Get Involved page', layout: true, blocks: true, href: '/studio/get-involved' });
    expect(body.catalog.length).toBeGreaterThan(10);
    expect(body.layout).toEqual(['header', 'calls', 'contact'].map((id) => ({ kind: 'section', id, hidden: false })));
    expect(body.fields.some((f: any) => f.key === 'calls.button')).toBe(true);
    const canvas = await ed.post(`${API}/canvas`, { values: { 'head.lead': 'Hello there' }, layout: body.layout.map((e: any) => (e.id === 'contact' ? { ...e, hidden: true } : e)) });
    expect(canvas.status).toBe(200);
    expect(canvas.body.html).toContain('data-block-id="calls"');
    expect(canvas.body.html).toContain('<div data-block-id="contact" data-hidden="1">');
    expect(canvas.body.html).toContain('Hello there');
  });

  it('refuses markup, bad links, other pages’ fields and unknown section types; takes a library section', async () => {
    const ed = await client(h.app, 'ed@afcd.test');
    expect((await ed.put(API, { 'contact.title': '<b>Hi</b>' })).status).toBe(422);
    expect((await ed.put(API, { 'contact.link': { label: 'Write', href: 'javascript:alert(1)' } })).status).toBe(422);
    expect((await ed.put(API, { 'contact.link': { label: 'Join', href: 'contact.html?topic=<x>' } })).status).toBe(422);
    expect((await ed.put(API, { 'calls.button': '' })).status).toBe(422);
    expect((await ed.put(API, { 'paths.volunteer.title': 'Volunteer' })).status).toBe(422);   // the old paths are gone
    expect((await ed.put(API, { 'reach.phone': '+212 600 000 001' })).status).toBe(422);   // a contact page field
    const block = { kind: 'block', id: 'abc123def', type: 'cta_band', v: 1, hidden: false, props: {} };
    const r = await ed.put(API, { values: {}, layout: [{ kind: 'section', id: 'header', hidden: false }, block] });
    expect(r.status).toBe(422);
    expect(r.body.error ?? r.body.message).toMatch(/Unknown section type/);
    const added = { kind: 'block', id: 'btn123abc', type: 'buttons', v: 1, hidden: false, props: { items: [{ text: 'Volunteer', url: 'get-involved.html#volunteer', style: 'dark' }] } };
    expect((await ed.put(API, { values: {}, layout: [{ kind: 'section', id: 'header', hidden: false }, added] })).status).toBe(200);
  });

  it('an edit and a reordered layout go through review into page-fields.json and the built page', async () => {
    const ed = await client(h.app, 'ed@afcd.test'), rev = await client(h.app, 'rev@afcd.test'), admin = await client(h.app, 'admin@afcd.test');
    const edits = { 'calls.text': 'Calls for young people across Al Haouz.', 'contact.title': 'Questions?' };
    const layout = ['calls', 'header', 'contact'].map((id) => ({ kind: 'section', id, hidden: id === 'contact' }));
    const saved = await ed.put(API, { values: edits, layout });
    expect(saved.status).toBe(200);
    expect(saved.body.layout).toEqual(layout);
    expect((await ed.get('/home')).body.content).toBeNull();   // the homepage is separate
    expect((await ed.post(`${API}/transition`, { action: 'submit' })).status).toBe(200);

    const q = await rev.get('/review-queue');
    const item = (q.body.items ?? q.body).find((x: any) => x.type === 'homepage');
    expect(item).toMatchObject({ label: 'Get Involved page', title: 'Get Involved page changes', href: '/studio/get-involved', api: API, status: 'in_review' });

    expect((await rev.post(`${API}/transition`, { action: 'approve' })).status).toBe(200);
    expect((await ed.post(`${API}/publish`)).status).toBe(403);
    const pub = await admin.post(`${API}/publish`);
    expect(pub.status).toBe(200);
    const data = JSON.parse(readFileSync(join(h.siteRoot, 'src/data/page-fields.json'), 'utf8'));
    expect(Object.keys(data.pages)).toEqual([FILE]);
    expect(data.pages[FILE]).toMatchObject({ revision: pub.body.revisionId, fields: edits,
      layout: [{ section: 'calls' }, { section: 'header' }, { section: 'contact', hidden: true }] });
    const built = renderPage(BODY, data.pages[FILE]);
    expect(built).toContain('>Calls for young people across Al Haouz.</span>');
    expect(built).not.toContain('gi-help');
    expect(ids(built)).toEqual(['calls', 'none']);
    expect(readFileSync(join(h.siteRoot, FILE), 'utf8')).toContain(`<meta name="studio-fields-rev" content="${pub.body.revisionId}">`);

    // back to the page as written; the edits stay as a draft
    expect((await admin.post(`${API}/unpublish`)).status).toBe(200);
    expect((await ed.get(API)).body.content).toMatchObject({ status: 'draft', publishedRevisionId: null });
  });
});
