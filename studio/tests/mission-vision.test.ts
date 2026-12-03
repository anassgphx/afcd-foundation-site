// Mission & Vision: every text, button, link and photo of the page is editable, with today's text as the built-in
// default; and the live canvases fill the header's top-bar placeholders like the website build does.
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeApp, fakeRunner } from './helpers.ts';
import { parseContent, readSiteAbout, textDefaults } from '../src/server/modules/about/service.ts';
import { aboutCanvas } from '../src/server/modules/about/canvas.ts';
import { loadConfig } from '../src/server/config.ts';
import { fillTopbar, topbarValues } from '../../lib/topbar.mjs';

const REPO = resolve(import.meta.dirname, '../..');
const CFG = { siteRoot: REPO } as ReturnType<typeof loadConfig>;
const SITE = readSiteAbout(CFG);
const base = () => ({ ...SITE['mission-vision'], mediaId: null, missionMediaId: null, visionMediaId: null });

let h: Awaited<ReturnType<typeof makeApp>>;
afterEach(async () => { await h?.close(); h = undefined as never; });

describe('mission & vision: everything editable', () => {
  it('offers today’s texts as the built-in defaults (nothing invented)', () => {
    const t = textDefaults(CFG) as any;
    expect(t['mission-vision'].label).toBe('About · Mission & Vision');
    expect(t['mission-vision'].overview).toMatchObject({ big: 'M·V', primary: { label: 'Read the path' }, secondary: { label: 'Our strategy', href: 'strategy.html' }, share: { label: 'Share this page' } });
    expect(t['mission-vision'].next).toMatchObject({ title: 'Strategy & Objectives', href: 'strategy.html' });
    expect(t.closing).toMatchObject({ kicker: 'Get involved', primary: { label: 'Get Involved', href: 'get-involved.html' }, secondary: { label: 'Partner With Us', href: 'get-involved.html#partner' } });
    expect(t.closing.ways.map((w: any) => w.title)).toEqual(['Volunteer', 'Join a Programme', 'Partner With Us']);
  });

  it('validates links and plain text', () => {
    const ok = parseContent('mission-vision', { ...base(), overview: { primary: { href: '#vision' }, secondary: { href: 'https://example.org/x' } }, next: { href: 'strategy.html#objectives' },
      closing: { ...SITE['mission-vision'].closing as object, primary: { href: 'contact.html?topic=Partnership#message' } } }) as any;
    expect(ok.overview.primary).toEqual({ href: '#vision', show: true });
    expect(ok.overview.pills).toBe(true);
    for (const href of ['javascript:alert(1)', 'http://plain.example', 'a b.html', '"><x']) {
      expect(() => parseContent('mission-vision', { ...base(), overview: { secondary: { href } } }), href).toThrow();
    }
    expect(() => parseContent('mission-vision', { ...base(), label: 'About <b>' })).toThrow();
    // a record saved before these fields existed still loads
    expect(() => parseContent('mission-vision', base())).not.toThrow();
  });

  it('draws the built-in page when nothing is edited, with the top bar filled', async () => {
    h = await makeApp({ runner: fakeRunner() });
    const html = await aboutCanvas(h.db, { ...h.cfg, siteRoot: REPO }, 'mission-vision', parseContent('mission-vision', base()));
    for (const s of ['About · Mission &amp; Vision', '>M·V<', 'Read the path <span aria-hidden="true">↓</span>', 'Our strategy <span aria-hidden="true">↗</span>',
      '<span class="shr-k">Share this page</span>', 'class="plx-pns"', '<span class="plx-other-t">Strategy &amp; Objectives</span>', 'objectives, the people we serve and where we work.',
      '</span>Get involved</span>', '>Get Involved ', '>Partner With Us ', 'Contribute your time, skills and experience to support our community initiatives.']) expect(html, s).toContain(s);
    expect(html).not.toMatch(/\{\{(opps_href|pubs_link)\}\}/);
  });

  it('draws every edited text, button, link and switch, escaped', async () => {
    h = await makeApp({ runner: fakeRunner() });
    const content = parseContent('mission-vision', { ...base(),
      label: 'About & “us”',
      overview: { big: 'MV&', lead: 'Lead & more', pills: false, primary: { label: 'Start here', href: '#vision' }, secondary: { show: false }, share: { label: 'Tell friends' } },
      next: { title: 'Next & last', text: 'Short text', href: 'projects.html' },
      closing: { title: 'Close', text: 'Bye', kicker: 'Act now', primary: { label: 'Join', href: 'contact.html' }, secondary: { show: false },
        ways: [{ title: 'Donate & help', text: 'Give', href: 'https://example.org/give' }] },
    });
    const html = await aboutCanvas(h.db, { ...h.cfg, siteRoot: REPO }, 'mission-vision', content);
    for (const s of ['About &amp; “us”', '>MV&amp;<', 'Lead &amp; more', 'href="#vision" class="plx-btn">Start here <span aria-hidden="true">↓</span>', '<span class="shr-k">Tell friends</span>',
      'href="projects.html" class="plx-other abx-next"', '<span class="plx-other-t">Next &amp; last</span><span class="plx-other-d">Short text</span>',
      '</span>Act now</span>', 'href="contact.html" class="btn-dark btn-cta min-h-[50px] px-7">Join ', 'href="https://example.org/give"', 'Donate &amp; help']) expect(html, s).toContain(s);
    for (const s of ['About · Mission &amp; Vision', 'Our strategy', 'class="plx-pns"', 'Read the path', 'plx-other-t">Strategy &amp; Objectives', 'class="link-arrow">Partner With Us', 'Give time to activities']) expect(html, s).not.toContain(s);
    const noShare = await aboutCanvas(h.db, { ...h.cfg, siteRoot: REPO }, 'mission-vision', parseContent('mission-vision', { ...base(), overview: { share: { show: false } } }));
    expect(noShare).not.toContain('plx-share');
  });
});

describe('header top bar in Studio canvases', () => {
  it('fills {{opps_href}} and {{pubs_link}} like the website build', () => {
    const site = mkdtempSync(join(tmpdir(), 'topbar-')); mkdirSync(join(site, 'pages'));
    const tpl = '<a href="{{opps_href}}">Open calls</a>{{pubs_link}}';
    expect(fillTopbar(tpl, topbarValues(site, null))).toBe('<a href="get-involved.html#programs">Open calls</a>');
    writeFileSync(join(site, 'pages', 'apply.html'), ''); writeFileSync(join(site, 'pages', 'publications.html'), '');
    const filled = fillTopbar(tpl, topbarValues(site, null));
    expect(filled).toContain('href="apply.html"'); expect(filled).toContain('<a class="tb-pub" href="publications.html">');
    // the menu has its own Publications item: no second button
    expect(fillTopbar(tpl, topbarValues(site, { header: { items: [{ href: 'publications.html' }] } }))).not.toContain('tb-pub');
  });
});
