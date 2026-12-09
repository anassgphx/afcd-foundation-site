// Privacy Policy and Terms & Conditions: builder pages created once as unpublished drafts with a starter text for legal
// review, edited and published like any page; the "Legal text" block; footer links only to pages that exist; and the
// interface text translated by segment.
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeApp, addUser, client } from './helpers.ts';
import { ensureLegalPages, LEGAL_STARTERS, PRIVACY, TERMS, legalDoc } from '../src/server/modules/pages/legal.ts';
import { renderBlocks, validateDoc } from '../src/server/modules/pages/blocks.ts';
import { pageProblems } from '../src/server/modules/pages/service.ts';
import { pageIndex } from '../src/server/modules/pages/directory.ts';
import { pages } from '../src/server/db/schema.ts';
import { legalLinks } from '../../lib/legal-links.mjs';
import { mapText } from '../../lib/i18n.mjs';

const REPO = resolve(import.meta.dirname, '../..');
const ctx = { media: () => null, projects: [], pageTitle: 'Privacy Policy' };
const legalBlock = (props: Record<string, unknown>) => ({ version: 1 as const, blocks: [{ id: 'lglglg', type: 'legal', v: 1, hidden: false, props }] });

let h: Awaited<ReturnType<typeof makeApp>>;
afterEach(async () => { await h?.close(); h = undefined as never; });

describe('legal pages', () => {
  it('are created once, as unpublished drafts listed in Pages at /privacy-policy and /terms', async () => {
    h = await makeApp();
    expect(await ensureLegalPages(h.db, null, '2026-12-04')).toEqual({ created: ['privacy-policy', 'terms'], skipped: [] });
    expect(await ensureLegalPages(h.db)).toEqual({ created: [], skipped: ['privacy-policy', 'terms'] });
    const rows = await h.db.select().from(pages);
    expect(rows).toHaveLength(2);
    for (const r of rows) { expect(r.status).toBe('draft'); expect(r.publishedRevisionId).toBeNull(); expect(r.description.length).toBeGreaterThan(40); }
    const items = (await pageIndex(h.db, h.cfg, 'super_admin')).filter((x) => x.type === 'custom');
    expect(items.map((x) => [x.title, x.route, x.published])).toEqual(expect.arrayContaining([['Privacy Policy', '/privacy-policy', 'unpublished'], ['Terms & Conditions', '/terms', 'unpublished']]));
    // ready for review: valid blocks, a header first and an SEO description
    for (const r of rows) expect(await pageProblems(h.db, r)).toEqual([]);
  });

  it('starter text: nothing invented, gaps marked for AFCD, draft notice on', () => {
    const footer = readFileSync(join(REPO, 'src/partials/footer.html'), 'utf8');
    for (const p of LEGAL_STARTERS) {
      const text = JSON.stringify(p);
      for (const email of text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []) expect(footer, email).toContain(email);   // only addresses the site already shows
      expect(text).not.toMatch(/\b(?:Law|Loi|Article|CNDP|RC|ICE|IF)\s*(?:No\.?|n°)?\s*\d/i);                    // no law or registration numbers
      expect(text.match(/\[\[[^\]]+\]\]/g)?.length).toBeGreaterThan(3);
      const { doc, problems } = validateDoc(legalDoc(p, '2026-12-04'));
      expect(problems).toEqual([]);
      expect(doc.blocks[1].props).toMatchObject({ draft: true, contents: true });
    }
    expect(JSON.stringify(PRIVACY)).toMatch(/does not use advertising or analytics cookies/);
    expect(JSON.stringify(TERMS)).toContain('[Privacy Policy](privacy-policy.html)');
  });

  it('the Legal text block: date, draft notice, numbered contents, highlighted gaps, all escaped', () => {
    const { doc, problems } = validateDoc(legalBlock({ updated: '2026-12-04', draft: true, contents: true, sections: [
      { heading: 'Who <we> are', body: 'We are AFCD. [[Registration number]]\n\n- one\n- **two**' }, { heading: 'Contact', body: 'Write to [us](mailto:contact@afcdteam.com).' }] }));
    expect(problems).toEqual([]);
    const html = renderBlocks(doc, ctx);
    expect(html).toContain('<span>Last updated</span> <time datetime="2026-12-04">4 <span>December</span> 2026</time>');
    expect(html).toContain('<strong>Draft for review</strong>');
    expect(html).toContain('<li><a href="#section-1">Who &lt;we&gt; are</a></li><li><a href="#section-2">Contact</a></li>');
    expect(html).toContain('<section id="section-2" class="legal-sec"><h2 class="legal-h">Contact</h2>');
    expect(html).toContain('<mark class="legal-gap">Registration number</mark>');
    expect(html).toContain('<li><strong>two</strong></li>');
    expect(html).not.toContain('<we>');
    const off = renderBlocks(validateDoc(legalBlock({ updated: '2026-01-31', draft: false, contents: false, sections: [{ heading: 'A', body: 'B' }] })).doc, ctx);
    expect(off).not.toContain('legal-draft'); expect(off).not.toContain('legal-toc'); expect(off).toContain('legal-grid no-toc');
    for (const updated of ['', '2026-02-30', '04/12/2026']) expect(validateDoc(legalBlock({ updated, sections: [{ heading: 'A', body: 'B' }] })).problems.length, updated).toBeGreaterThan(0);
    expect(validateDoc(legalBlock({ updated: '2026-12-04', sections: [] })).problems.length).toBeGreaterThan(0);
  });

  it('are reviewed and published like any page', async () => {
    h = await makeApp();
    await addUser(h.db, 'ed@afcd.test', 'content_editor'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'admin@afcd.test', 'website_admin');
    await ensureLegalPages(h.db, null, '2026-12-04');
    const [row] = (await h.db.select().from(pages)).filter((r) => r.slug === 'terms');
    const ed = await client(h.app, 'ed@afcd.test'), rev = await client(h.app, 'rev@afcd.test'), admin = await client(h.app, 'admin@afcd.test');
    const full = (await ed.get(`/pages/${row.id}`)).body;
    const doc = structuredClone(full.doc); doc.blocks[1].props.sections[0].body = 'Edited in Studio.';
    expect((await ed.put(`/pages/${row.id}`, { title: full.title, slug: 'terms', description: full.description, navSection: 'none', noindex: false, doc })).status).toBe(200);
    expect((await ed.post(`/pages/${row.id}/transition`, { action: 'submit' })).status).toBe(200);
    expect((await rev.post(`/pages/${row.id}/transition`, { action: 'approve' })).status).toBe(200);
    expect((await admin.post(`/pages/${row.id}/publish`)).status).toBe(200);
    const src = readFileSync(join(h.siteRoot, 'src/pages/terms.html'), 'utf8');
    expect(src).toMatch(/^---\ntitle: Terms & Conditions · AFCD Foundation\ndescription: The terms for using/);
    expect(src).toContain('Edited in Studio.'); expect(src).toContain('Draft for review');
  });

  it('footer links only to legal pages that exist', () => {
    const footer = readFileSync(join(REPO, 'src/partials/footer.html'), 'utf8');
    const dir = mkdtempSync(join(tmpdir(), 'legal-links-'));
    const none = legalLinks(footer, dir);
    expect(none).toContain('href="contact.html#privacy">Privacy Policy</a>');
    expect(none).not.toContain('terms.html'); expect(none).not.toContain('Terms &amp; Conditions');
    expect(none).not.toContain('Accessibility');   // the contact page's accessibility box is hidden, so the footer has no link to it
    writeFileSync(join(dir, 'privacy-policy.html'), ''); writeFileSync(join(dir, 'terms.html'), '');
    const both = legalLinks(footer, dir);
    expect(both).toContain('href="privacy-policy.html">Privacy Policy</a>');
    expect(both).toContain('href="terms.html">Terms &amp; Conditions</a>');
  });

  it('translates the interface text by segment (FR/AR)', () => {
    const html = renderBlocks(validateDoc(legalBlock({ updated: '2026-12-04', draft: true, contents: true, sections: [{ heading: 'A', body: 'B' }] })).doc, ctx)
      + '<a class="hover:text-white" href="terms.html">Terms &amp; Conditions</a>';
    for (const l of ['fr', 'ar']) {
      const s = JSON.parse(readFileSync(join(REPO, 'src/i18n', `${l}.json`), 'utf8')).strings as Record<string, string>;
      const out = mapText(html, (k: string) => s[k] ?? null);
      for (const k of ['Last updated', 'December', 'Draft for review', 'This text has not yet been reviewed by a legal adviser and may change.', 'Contents', 'Terms &amp; Conditions']) {
        expect(s[k], `${l}: ${k}`).toBeTruthy(); expect(out, `${l}: ${k}`).toContain(s[k]);
      }
    }
  });
});
