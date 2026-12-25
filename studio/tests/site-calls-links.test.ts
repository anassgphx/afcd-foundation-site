// Website build: the top bar's "Open calls" button says what is true, and links to parts the Get Involved page no longer
// has lead to the contact form with the topic chosen, or to the open calls.
import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fillTopbar, topbarValues } from '../../lib/topbar.mjs';
import { involvedLinks } from '../../lib/involved-links.mjs';
import { renderMenus, readMenus } from '../../lib/menu.mjs';
import { TOPBAR_STRINGS } from '../../lib/i18n-apply.mjs';

const REPO = resolve(import.meta.dirname, '../..');
const read = (f: string) => readFileSync(join(REPO, f), 'utf8');
const header = read('src/partials/header.html'), footer = read('src/partials/footer.html');
const siteWith = (apply: string | null) => {
  const d = mkdtempSync(join(tmpdir(), 'calls-')); mkdirSync(join(d, 'pages'));
  if (apply !== null) writeFileSync(join(d, 'pages', 'apply.html'), apply);
  return d;
};
const button = (html: string) => /<a class="tb-super"[\s\S]*?<\/a>/.exec(html)![0];
const textOf = (html: string) => button(html).replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const fill = (apply: string | null, menu: Parameters<typeof topbarValues>[1] = null) => fillTopbar(header, topbarValues(siteWith(apply), menu));

describe('top bar "Open calls" button', () => {
  it('says "Apply now" only while a call is open', () => {
    const open = fill('<li data-state="upcoming"></li><li data-state="open"></li>');
    expect(textOf(open)).toBe('Open calls Apply now'); expect(open).toContain('tb-super-pulse');
    const soon = fill('<li class="oc-card" data-state="upcoming"></li>');
    expect(textOf(soon)).toBe('Open calls Opening soon'); expect(soon).not.toContain('tb-super-pulse');
    const none = fill('<h2>No call is open right now</h2>');
    expect(textOf(none)).toBe('Calls for applications'); expect(none).not.toContain('tb-super-pulse');
    expect(button(none)).toContain('href="apply.html"');
    expect(textOf(fill('<li data-state="paused"></li>'))).toBe('Calls for applications');
  });
  it('keeps the wording without an open calls page, and wording chosen in Studio → Menus', () => {
    expect(textOf(fill(null))).toBe('Open calls Apply now');
    const m = readMenus(header, footer) as { header: { items: { href?: string }[]; calls: { label: string; sub: string; href: string } } }; m.header.calls = { label: 'Winter school', sub: 'Join us', href: '' };
    expect(textOf(fillTopbar(renderMenus(header, footer, m).header, topbarValues(siteWith(''), m)))).toBe('Winter school Join us');
  });
  it('has French and Arabic for the new wording', () => {
    for (const l of ['fr', 'ar'] as const) for (const k of ['Calls for applications', 'Opening soon']) expect(TOPBAR_STRINGS[l][k], `${l} ${k}`).toBeTruthy();
  });
});

describe('links to parts of Get Involved', () => {
  const page = read('src/pages/get-involved.html'), o = { involved: page, file: 'index.html', oppsHref: 'apply.html' };
  const to = (href: string, x: Partial<typeof o> = {}) => /href="([^"]*)"/.exec(involvedLinks(`<a href="${href}">x</a>`, { ...o, ...x }))![1];
  it('lead to a topic the contact form has, or to the open calls', () => {
    const topics = [...read('src/pages/contact.html').matchAll(/name="topic" value="([^"]*)"/g)].map((m) => m[1]);
    for (const [id, topic] of [['volunteer', 'Volunteering'], ['partner', 'Partnership'], ['alumni', 'Alumni club']]) {
      expect(topics).toContain(topic);
      const u = new URL(to(`get-involved.html#${id}`), 'https://x/');
      expect([u.pathname, u.searchParams.get('topic'), u.hash]).toEqual(['/contact.html', topic, '#message']);
    }
    expect(read('src/pages/contact.html')).toContain('id="message"');
    expect(to('get-involved.html#programs')).toBe('apply.html');
    expect(to('/get-involved#partner')).toBe('contact.html?topic=Partnership#message');
  });
  it('never lead the open calls page, or a site without one, back to itself or a dead part', () => {
    expect(to('get-involved.html#programs', { file: 'apply.html' })).toBe('get-involved.html');
    expect(to('get-involved.html#programs', { oppsHref: 'get-involved.html#programs' })).toBe('get-involved.html');
  });
  it('are left alone when the page has that section, and other links always are', () => {
    expect(to('get-involved.html#partner', { involved: '<section id="partner">' })).toBe('get-involved.html#partner');
    for (const h of ['get-involved.html', 'get-involved.html#calls', 'https://example.org/get-involved#partner', 'contact.html']) expect(to(h)).toBe(h);
  });
});
