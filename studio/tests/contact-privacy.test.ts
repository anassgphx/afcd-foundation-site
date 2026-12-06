// Contact page: the consent line and the privacy box point to the Privacy Policy once that page is published, and keep
// today's text (no link to a missing page) until then; the same in the website build, Studio's canvas and FR/AR.
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeApp } from './helpers.ts';
import { homeCanvas } from '../src/server/modules/home/render.ts';
import { legalBlocks, legalPage } from '../../lib/legal-links.mjs';
import { mapText } from '../../lib/i18n.mjs';

const REPO = resolve(import.meta.dirname, '../..');
const PUBLISHED = ['href="privacy-policy.html" class="underline underline-offset-2">Privacy Policy</a>', 'How we collect, use and protect the personal information you share with us.', '<a href="privacy-policy.html" class="link-arrow mt-6">Read our Privacy Policy'];
const TODAY = ['See our <a href="#privacy" class="underline underline-offset-2">Privacy Policy</a>.', 'AFCD Foundation’s privacy policy will be published here.', 'Text to be supplied by AFCD.'];

/** The contact page as content.py writes it (src/pages/contact.html). */
function contactSource() {
  const dir = mkdtempSync(join(tmpdir(), 'contact-privacy-'));
  execFileSync('python3', ['-I', 'src/content.py'], { cwd: REPO, env: { ...process.env, STUDIO_OUT: dir }, stdio: 'pipe' });
  return readFileSync(join(dir, 'contact.html'), 'utf8');
}
const SRC = contactSource();
const expectState = (html: string, published: boolean) => {
  for (const s of PUBLISHED) (published ? expect(html, s).toContain(s) : expect(html, s).not.toContain(s));
  for (const s of TODAY) (published ? expect(html, s).not.toContain(s) : expect(html, s).toContain(s));
  expect(html).not.toContain('<!--legal');
};

let h: Awaited<ReturnType<typeof makeApp>>;
afterEach(async () => { await h?.close(); h = undefined as never; });

describe('contact page and the Privacy Policy', () => {
  it('legal blocks keep the side that matches the page', () => {
    const dir = mkdtempSync(join(tmpdir(), 'legal-blocks-'));
    const html = 'a<!--legal:terms.html-->YES<!--legal:else-->NO<!--/legal-->b<!--legal:terms.html-->only<!--/legal-->c';
    expect(legalBlocks(html, dir)).toBe('aNObc');
    writeFileSync(join(dir, 'terms.html'), '');
    expect(legalBlocks(html, dir)).toBe('aYESbonlyc');
  });

  it('the built page: today’s text until the policy is published, then links to it', () => {
    expect(SRC).toContain('<!--legal:privacy-policy.html-->');
    const dir = mkdtempSync(join(tmpdir(), 'contact-pages-'));
    expectState(legalPage(SRC, dir), false);
    writeFileSync(join(dir, 'privacy-policy.html'), '');
    expectState(legalPage(SRC, dir), true);
  });

  it('Studio’s Contact canvas shows the same state as the website', async () => {
    h = await makeApp();
    writeFileSync(join(h.siteRoot, 'src/pages/contact.html'), SRC);
    expectState(await homeCanvas(h.db, h.cfg, 'contact.html', {}, null), false);
    writeFileSync(join(h.siteRoot, 'src/pages/privacy-policy.html'), '---\ntitle: Privacy Policy\n---\n');
    expectState(await homeCanvas(h.db, h.cfg, 'contact.html', {}, null), true);
    rmSync(join(h.siteRoot, 'src/pages/privacy-policy.html'));
  });

  it('both states are translated (FR/AR), the consent line with its link', () => {
    const dir = mkdtempSync(join(tmpdir(), 'contact-i18n-'));
    const today = legalPage(SRC, dir);
    writeFileSync(join(dir, 'privacy-policy.html'), '');
    const published = legalPage(SRC, dir);
    for (const l of ['fr', 'ar']) {
      const s = JSON.parse(readFileSync(join(REPO, 'src/i18n', `${l}.json`), 'utf8')).strings as Record<string, string>;
      const missing: string[] = [];
      const tr = (html: string) => mapText(html, (k: string) => s[k] ?? (/privacy|Privacy Policy|personal information/.test(k) ? (missing.push(k), null) : null));
      const out = tr(published);
      tr(today);
      expect(missing, l).toEqual([]);
      expect(out).toContain(s['Read our Privacy Policy']);
      expect(out).toMatch(/<a href="privacy-policy.html" class="underline underline-offset-2">[^<]+<\/a>/);
      expect(out).not.toContain('>Privacy Policy</a>');
    }
  });
});
