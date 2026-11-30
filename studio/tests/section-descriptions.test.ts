// Section descriptions are not shown on any page (lib/section-heads.mjs, applied by build.mjs and Studio's canvas): the
// paragraph next to a section title and Mission & Vision's line under each title go; the "01 · LABEL" line, its "All …"
// link and the title stay; page heroes are left alone. A description is not a Studio field any more.
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sectionHeads } from '../../lib/section-heads.mjs';
import { readFields } from '../src/server/modules/home/fields.ts';

const header = `<header class="sh">
      <div class="sh-top"><span class="sh-num">01</span><span class="sh-label">Featured Projects</span><span class="sh-rule" aria-hidden="true"></span><a href="projects.html" class="sh-link">All projects <span class="arr" aria-hidden="true">↗</span></a></div>
      <div class="sh-body">
      <h2 class="sh-title reveal">Selected <span class="sh-soft">case studies.</span></h2>
      <div class="sh-aside"><span class="brand-line brand-line-thin sh-accent" aria-hidden="true"></span><p class="sh-desc">Three projects told in depth: the context, our approach, the activities and the results.</p><ul class="sh-points"><li>Youth</li></ul></div>
      </div>
    </header>`;

describe('section descriptions', () => {
  it('removes the description and keeps the label line, the link and the title', () => {
    const out = sectionHeads(`<section id="featured">${header}</section>`);
    expect(out).not.toContain('Three projects told in depth');
    expect(out).not.toContain('sh-aside');
    expect(out).toContain('<span class="sh-num">01</span><span class="sh-label">Featured Projects</span>');
    expect(out).toContain('class="sh-link">All projects');
    expect(out).toContain('<h2 class="sh-title reveal">Selected <span class="sh-soft">case studies.</span></h2>');
  });

  it('removes Mission & Vision’s line under each title, and leaves page heroes and pages without descriptions as they are', () => {
    expect(sectionHeads('<h2 class="abx-mv-t">Our Mission</h2><p class="abx-mv-s">What we do, every day.</p><div class="abx-mv-c">x</div>'))
      .toBe('<h2 class="abx-mv-t">Our Mission</h2><div class="abx-mv-c">x</div>');
    const hero = '<header class="sh"><div class="sh-top"><span class="sh-label">Page not found</span></div><h1 class="sh-title">Gone</h1><div class="sh-aside"><p class="sh-desc">Sorry.</p></div></header>';
    expect(sectionHeads(hero)).toBe(hero);
    const plain = '<section><h2>Title</h2><p>Body text stays.</p></section>';
    expect(sectionHeads(plain)).toBe(plain);
  });

  it('a description marked for Studio is not offered as a field; the title and label still are', () => {
    const root = mkdtempSync(join(tmpdir(), 'desc-')); mkdirSync(join(root, 'src/pages'), { recursive: true });
    writeFileSync(join(root, 'src/pages/get-involved.html'), `<section id="how"><header class="sh"><div class="sh-top"><span class="sh-num" data-sf="how.head.num">01</span><span class="sh-label" data-sf="how.head.label">How It Works</span></div>
      <div class="sh-body"><h2 class="sh-title reveal" data-sf="how.title" data-sf-type="split">Three steps <span class="sh-soft">to take part.</span></h2>
      <div class="sh-aside"><p class="sh-desc" data-sf="how.desc">Whichever path you choose…</p></div></div></header></section>`);
    const keys = readFields(root, 'get-involved.html').map((f) => f.key);
    expect(keys).toEqual(['how.head.num', 'how.head.label', 'how.title']);
  });
});
