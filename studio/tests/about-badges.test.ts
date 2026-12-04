// The black badge at the top of the Our Team, Strategy and Partners overviews: built-in text, editable in Studio,
// translated as its own segment (Partners keeps its live partner count in front); and Our Team's optional photo.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { contentMediaIds, parseContent, readSiteAbout, textDefaults } from '../src/server/modules/about/service.ts';
import { loadConfig } from '../src/server/config.ts';
import { mapText } from '../../lib/i18n.mjs';

const REPO = resolve(import.meta.dirname, '../..');
const CFG = { siteRoot: REPO } as ReturnType<typeof loadConfig>;
const SITE = readSiteAbout(CFG);
const badge = (html: string) => html.match(/<span class="plx-big abx-big" aria-hidden="true">(.*?)<\/span>\n/)?.[1];

function build(pages: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'about-badges-'));
  writeFileSync(join(dir, 'about.json'), JSON.stringify({ version: 1, pages }));
  execFileSync('python3', ['-I', 'src/content.py'], { cwd: REPO, env: { ...process.env, STUDIO_ABOUT_JSON: join(dir, 'about.json'), STUDIO_OUT: dir }, stdio: 'pipe' });
  return (f: string) => readFileSync(join(dir, f), 'utf8');
}

describe('overview badges', () => {
  it('offers the built-in badge texts to the editor', () => {
    const t = textDefaults(CFG) as any;
    expect(t.team.overview.big).toBe('OUR PEOPLE');
    expect(t.strategy.overview.big).toBe('ORGANISATIONAL APPROACH');
    expect(t.partners.overview.big).toBe('PARTNERSHIP');
  });

  it('shows the built-in badges, with the live partner count, when nothing is edited', () => {
    const page = build({});
    expect(badge(page('team.html'))).toBe('OUR PEOPLE');
    expect(badge(page('strategy.html'))).toBe('ORGANISATIONAL APPROACH');
    expect(badge(page('partners.html'))).toMatch(/^\d{2} : <span>PARTNERSHIP<\/span>$/);
    expect(page('team.html')).not.toContain('plx-hero has-side');   // no photo unless one is chosen in Studio
  });

  it('draws the edited badges (escaped) and the Team photo chosen in Studio', () => {
    const image = { src: 'assets/media/team.jpg', srcset: '', w: 1200, h: 800, alt: 'The AFCD team', fx: 50, fy: 50 };
    const page = build({
      team: { ...SITE.team, overview: { big: 'Team & co' }, image, revision: 'r1' },
      strategy: { ...SITE.strategy, overview: { big: 'HOW WE WORK' }, revision: 'r2' },
      partners: { ...SITE.partners, overview: { big: 'PARTNERS' }, revision: 'r3' },
    });
    expect(badge(page('team.html'))).toBe('Team &amp; co');
    expect(page('team.html')).toContain('plx-hero has-side');
    expect(page('team.html')).toContain('alt="The AFCD team"');
    expect(badge(page('strategy.html'))).toBe('HOW WE WORK');
    expect(badge(page('partners.html'))).toMatch(/^\d{2} : <span>PARTNERS<\/span>$/);
  });

  it('draws the Strategy photo chosen in Studio and counts it as used media', () => {
    const image = { src: 'assets/media/strategy.jpg', srcset: '', w: 1200, h: 800, alt: 'Workshop participants', fx: 50, fy: 50 };
    const page = build({ strategy: { ...SITE.strategy, image, revision: 'r4' } });
    expect(page('strategy.html')).toContain('plx-hero has-side');
    expect(page('strategy.html')).toContain('alt="Workshop participants"');
    expect(build({ strategy: { ...SITE.strategy, revision: 'r5' } })('strategy.html')).not.toContain('plx-hero has-side');
    const id = '00000000-0000-4000-8000-000000000002';
    expect(contentMediaIds('strategy', { mediaId: id })).toContain(id);
  });

  it('validates the badge and counts the Team photo as used media', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const team = parseContent('team', { ...SITE.team, overview: { big: 'OUR PEOPLE' }, mediaId: id });
    expect(contentMediaIds('team', team)).toContain(id);
    expect(() => parseContent('strategy', { ...SITE.strategy, overview: { big: 'x'.repeat(41) } })).toThrow();
    expect(() => parseContent('partners', { ...SITE.partners, overview: { big: '<b>' } })).toThrow();
    expect(() => parseContent('team', SITE.team)).not.toThrow();   // records saved before the badge existed still load
  });

  it('translates the badge word while the partner count stays as it is', () => {
    const seen: string[] = [];
    const html = '<div class="plx-hero-top"><span class="plx-big abx-big" aria-hidden="true">18 : <span>PARTNERSHIP</span></span><div class="plx-hero-meta"></div></div>';
    const out = mapText(html, (k: string) => { seen.push(k); return ({ PARTNERSHIP: 'شراكة' } as Record<string, string>)[k] ?? null; });
    expect(seen).toContain('PARTNERSHIP'); expect(seen.some((k) => /18/.test(k))).toBe(false);
    expect(out).toContain('18 : <span>شراكة</span>');
    for (const l of ['fr', 'ar']) {
      const s = JSON.parse(readFileSync(join(REPO, 'src/i18n', `${l}.json`), 'utf8')).strings;
      for (const k of ['OUR PEOPLE', 'ORGANISATIONAL APPROACH', 'PARTNERSHIP']) expect(s[k], `${l}: ${k}`).toBeTruthy();
    }
  });
});
