// Public page of an AFCD Apply call: src/pages/apply-<slug>.html, built by build.mjs with the site's partials (header,
// footer, SEO tags, sitemap, fr/ar copies). Written for released calls only (open, paused, closed, under evaluation,
// completed); drafts, calls in review and scheduled calls never get a page. Every editor string is escaped; the form
// definition is embedded as JSON with "<" escaped, and assets/apply.js renders it (the server checks everything again).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyForms, applyFormVersions, media, pillars, projects } from '../../db/schema.ts';
import { publicRef } from '../media/service.ts';
import { esc } from '../pages/blocks.ts';
import { articleBody } from '../news/render.ts';
import { publicState } from './applicant.ts';

export const applyFile = (slug: string) => `apply-${slug}.html`;
export const APPLY_STATUSES = ['open', 'paused', 'closed', 'under_evaluation', 'completed'] as const;
const STATE_LABEL = { upcoming: 'Opening soon', open: 'Open', paused: 'Paused', closed: 'Closed' } as const;
const ARR_BACK = '<span aria-hidden="true">←</span>';
const HOME_ICO = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 7.2 8 2.8l5.5 4.4V13a.8.8 0 0 1-.8.8H9.6V10H6.4v3.8H3.3a.8.8 0 0 1-.8-.8V7.2Z"/></svg>';
const CHECK = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 10.5 3.2 3L15 6.5"/></svg>';
const line = (v: string) => v.replace(/[\r\n<>]+/g, ' ').trim();
/** The page title: a custom SEO title that already names AFCD is used as written; otherwise " · Apply · AFCD Foundation" is
 *  added (audit W-02: "Apply to X | AFCD Foundation · Apply · AFCD Foundation" repeated the brand). */
export const pageTitle = (c: { seoTitle?: string | null; title: string }) => {
  const own = line(c.seoTitle ?? '');
  return own && /\bAFCD\b/i.test(own) ? own : `${own || line(c.title)} · Apply · AFCD Foundation`;
};
/** JSON safe inside <script type="application/json">: nothing can close the tag or start a comment. */
export const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const when = (d: Date, tz: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
/** small line icons for the call card and the Open calls page */
export const ICO = {
  cal: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="14" height="12.5" rx="2.5"/><path d="M3 8.5h14M7 2.8v3.2M13 2.8v3.2"/></svg>',
  pin: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 17.5s5.5-5 5.5-9.3a5.5 5.5 0 1 0-11 0c0 4.3 5.5 9.3 5.5 9.3Z"/><circle cx="10" cy="8.2" r="2"/></svg>',
  people: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="7" r="2.8"/><path d="M2.5 16.5c.4-3 2.4-4.6 5-4.6s4.6 1.6 5 4.6"/><path d="M13 4.6a2.6 2.6 0 0 1 0 5M14.6 11.9c1.6.6 2.6 2 2.9 4.6"/></svg>',
  globe: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7.2"/><path d="M2.8 10h14.4M10 2.8c2 2 3 4.4 3 7.2s-1 5.2-3 7.2c-2-2-3-4.4-3-7.2s1-5.2 3-7.2Z"/></svg>',
  user: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="6.8" r="3.2"/><path d="M3.8 17c.6-3.4 3-5.3 6.2-5.3s5.6 1.9 6.2 5.3"/></svg>',
  clock: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7.2"/><path d="M10 6v4.2l2.8 1.8"/></svg>',
};

const zoneName = (tz: string) => (tz === 'Africa/Casablanca' ? 'Morocco time' : tz.replace(/_/g, ' '));
const FORMAT = { in_person: 'In person', online: 'Online', hybrid: 'In person and online' } as Record<string, string>;
const LANGUAGE = { en: 'English', fr: 'French', ar: 'Arabic', multi: 'Several languages' } as Record<string, string>;

/** `logo`: the linked project's logo (a Media Library id), shown at the top of the application form. */
export type ApplyPage = { call: typeof applyCalls.$inferSelect; version: typeof applyFormVersions.$inferSelect | null; logo: string | null };

/** What the page must show; any change makes Studio rebuild it (the marker is compared with the file on disk). */
// TEMPLATE goes up when this page's markup changes, so every live application page is rebuilt once after a deploy
const TEMPLATE = 14;
export const pageMarker = (p: ApplyPage, now = new Date()) => `${p.call.id}:${p.call.rev}:${p.version?.number ?? 0}:${publicState(p.call, now) ?? 'none'}:${p.logo ?? '-'}:t${TEMPLATE}`;

export async function livePages(db: DB): Promise<ApplyPage[]> {
  const calls = await db.select().from(applyCalls).where(inArray(applyCalls.status, [...APPLY_STATUSES]));
  if (!calls.length) return [];
  const rows = await db.select({ callId: applyForms.callId, v: applyFormVersions }).from(applyForms).innerJoin(applyFormVersions, eq(applyFormVersions.id, applyForms.publishedVersionId)).where(inArray(applyForms.callId, calls.map((c) => c.id)));
  const byCall = new Map(rows.map((r) => [r.callId, r.v]));
  const pids = [...new Set(calls.map((c) => c.projectId).filter(Boolean))] as string[];
  const logos = pids.length ? await db.select({ id: projects.id, logo: projects.logoMediaId }).from(projects).where(inArray(projects.id, pids)) : [];
  return calls.map((call) => ({ call, version: byCall.get(call.id) ?? null, logo: logos.find((x) => x.id === call.projectId)?.logo ?? null }));
}

function assetVersion(siteRoot: string, f: string) {
  const p = resolve(siteRoot, 'assets', f);
  return existsSync(p) ? createHash('sha1').update(readFileSync(p)).digest('hex').slice(0, 8) : '0';
}

export async function pageSource(db: DB, cfg: Config, p: ApplyPage, now = new Date()) {
  const c = p.call, st = publicState(c, now) ?? 'closed';
  const [pillar] = c.pillarId ? await db.select().from(pillars).where(eq(pillars.id, c.pillarId)) : [];
  const [project] = c.projectId ? await db.select({ name: projects.name, slug: projects.slug }).from(projects).where(and(eq(projects.id, c.projectId))) : [];
  const [m] = c.heroMediaId ? await db.select().from(media).where(eq(media.id, c.heroMediaId)) : [];
  const hero = m ? publicRef(m, 'assets/media/') : null;
  // the form's header: the project's logo, else the AFCD mark
  const [lm] = p.logo ? await db.select().from(media).where(eq(media.id, p.logo)) : [];
  const logo = lm ? publicRef(lm, 'assets/media/') : null;
  // a small version is enough at 64px high, whatever the logo's shape (wide logos need up to ~240px across)
  const logoImg = logo ? `<img src="${esc(logo.src)}" srcset="${esc(logo.srcset)}" sizes="240px" alt="${esc(project?.name ? `${project.name} logo` : logo.alt)}" width="${logo.w}" height="${logo.h}" loading="lazy" decoding="async">`
    : '<img src="assets/brand/afcd-mark.png" alt="AFCD Foundation" width="256" height="256" loading="lazy" decoding="async">';
  // the side card: a few facts only; status, deadline and reference have their own lines
  const facts: [string, string, string][] = [];
  if (c.opensAt) facts.push(['Opens', when(c.opensAt, c.timeZone), ICO.clock]);
  facts.push(['Format', `${FORMAT[c.format] ?? esc(c.format)}${c.location ? `<span class="ac-loc">${esc(c.location)}</span>` : ''}`, ICO.pin]);
  if (c.places) facts.push(['Places', String(c.places), ICO.people]);
  if (c.audience) facts.push(['For', esc(c.audience), ICO.user]);
  facts.push(['Language', LANGUAGE[c.language] ?? esc(c.language), ICO.globe]);
  const links = [pillar ? `<a href="${esc(pillar.publicFile)}">${esc(pillar.name)}</a>` : '', project ? `<a href="project-${esc(project.slug)}.html">${esc(project.name)}</a>` : ''].filter(Boolean);
  const list = (items: string[]) => `<ul class="mt-4 grid gap-2.5">${items.map((x) => `<li class="gi-check">${CHECK}<span>${esc(x)}</span></li>`).join('')}</ul>`;
  const para = (t: string) => t.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean).map((x) => `<p>${esc(x).replace(/\n/g, '<br>')}</p>`).join('');
  const notice = st === 'open' ? '' : `<p class="ap-state ap-state-${st}" role="status">${st === 'paused' ? 'Applications are paused for a moment. Drafts are kept; please come back later.' : st === 'upcoming' ? 'Applications are not open yet.' : 'Applications for this call are closed. Thank you to everyone who applied.'}</p>`;
  const title = esc(c.title);
  const form = p.version && (st === 'open' || st === 'paused')
    ? `<section id="apply" class="ap-sec border-t border-ink-light py-12 lg:py-16" aria-labelledby="apply-h">
  <div class="wrap"><div class="ap-wrap">
    <!-- application mode (Apply now): the page shows only this banner and the form; assets/apply.js switches it on -->
    <header class="ap-banner">
      <span class="ap-banner-logo${logo ? '' : ' is-afcd'}">${logoImg}</span>
      <div class="ap-banner-t">${project ? `<p class="ap-banner-kicker">${esc(project.name)}</p>` : ''}<p class="ap-banner-title">${title}</p>${c.closesAt ? `<p class="ap-banner-meta">Deadline ${when(c.closesAt, c.timeZone)} · ${esc(zoneName(c.timeZone))}</p>` : ''}</div>
      <a class="ap-exit" href="#top" data-ap-exit>${ARR_BACK}<span>Call details</span></a>
    </header>
    <h2 id="apply-h" class="ap-h2 sh-title text-[30px] font-semibold tracking-[-0.04em] md:text-[40px]">Apply</h2>
    ${notice}
    <div id="apply-app" class="ap-app" data-slug="${esc(c.slug)}" data-version="${p.version.number}">
      <noscript><p class="ap-state">The application form needs JavaScript. You can also write to <a href="mailto:${esc(c.contactEmail)}">${esc(c.contactEmail)}</a>.</p></noscript>
      <p class="ap-loading" data-ap-loading>Loading the application form…</p>
    </div>
    <script type="application/json" id="apply-data">${scriptJson({ slug: c.slug, title: c.title, reference: c.reference, timeZone: c.timeZone, closesAt: c.closesAt, contactEmail: c.contactEmail,
      version: { id: p.version.id, number: p.version.number, definition: p.version.definition } })}</script>
    <!-- for consent questions (assets/apply.js): the build points these at the published Privacy Policy and Terms, or drops them (lib/legal-links.mjs) -->
    <p hidden data-ap-legal><a href="privacy-policy.html" data-legal="privacy">Privacy Policy</a> <a href="terms.html" data-legal="terms">Terms &amp; Conditions</a></p>
  </div></div>
</section>
<link rel="stylesheet" href="assets/apply.css?v=${assetVersion(cfg.siteRoot, 'apply.css')}">
<script src="assets/apply.js?v=${assetVersion(cfg.siteRoot, 'apply.js')}" defer></script>`
    : `<span id="apply"></span>
<link rel="stylesheet" href="assets/apply.css?v=${assetVersion(cfg.siteRoot, 'apply.css')}">`;
  const body = `<section class="page-head phd">
  <div class="phd-glow" aria-hidden="true"></div>
  <div class="wrap relative pb-7 pt-4 lg:pb-9 lg:pt-5">
    <div class="phd-top">
      <nav aria-label="Breadcrumb" class="phd-crumbs"><ol><li><a href="index.html" class="phd-home" aria-label="Home">${HOME_ICO}</a></li><li class="phd-sep" aria-hidden="true">/</li><li><a href="get-involved.html">Get Involved</a></li><li class="phd-sep" aria-hidden="true">/</li><li aria-current="page" class="phd-cur">${esc(c.title.length > 40 ? c.title.slice(0, 40) + '…' : c.title)}</li></ol></nav>
      <span class="phd-rule" aria-hidden="true"></span>
      <span class="phd-label"><span class="tb-dot" aria-hidden="true"></span>Call for applications · ${STATE_LABEL[st]}</span>
    </div>
    <div class="phd-body">
      <h1 class="sh-title sh-xl phd-title" style="max-width:22ch">${title}</h1>
      <div class="phd-aside"><p class="phd-lead">${esc(c.summary)}</p></div>
    </div>
  </div>
  <div class="phd-hr" aria-hidden="true"></div>
</section>
<section class="ac-main">
  <div class="wrap ac-grid">
    <div class="ac-content">
      <div class="ac-body">${articleBody(c.description)}</div>
      ${c.eligibility.length ? `<div class="ac-box"><h2>Who can apply</h2>${list(c.eligibility)}</div>` : ''}
      <details class="ap-legal"><summary>How we use your data</summary><div class="ap-legal-b">${para(c.privacyNotice)}</div></details>
      ${c.terms.trim() ? `<details class="ap-legal"><summary>Terms of participation</summary><div class="ap-legal-b">${para(c.terms)}</div></details>` : ''}
    </div>
    <aside class="ac-side" aria-label="Key facts"><div class="ac-card">
      ${hero ? `<div class="ac-cover-f"><img class="ac-cover" src="${esc(hero.src)}" srcset="${esc(hero.srcset)}" sizes="(min-width:1024px) 380px, 100vw" width="${hero.w}" height="${hero.h}" alt="${esc(hero.alt)}" loading="eager" decoding="async" style="object-position:${hero.fx}% ${hero.fy}%"></div>` : ''}
      <div class="ac-card-b">
        <div class="ac-row"><p class="ac-status ac-st-${st}"><span aria-hidden="true"></span>${STATE_LABEL[st]}</p>${st === 'open' && c.closesAt ? `<span class="ac-left" data-ap-left="${c.closesAt.toISOString()}"></span>` : ''}</div>
        ${c.closesAt ? `<div class="ac-deadline"><span class="ac-di" aria-hidden="true">${ICO.cal}</span><div><small>Deadline</small><b>${when(c.closesAt, c.timeZone)}</b><small>${esc(zoneName(c.timeZone))}</small></div></div>` : ''}
        ${st === 'open' && p.version ? `<a href="#apply" class="ac-apply">Apply now<span aria-hidden="true">→</span></a>` : notice}
        <dl class="ac-facts">${facts.map(([a, b, i]) => `<div><dt><span class="ac-fi" aria-hidden="true">${i}</span>${a}</dt><dd>${b}</dd></div>`).join('')}</dl>
        ${links.length ? `<p class="ac-links">${links.join('<span aria-hidden="true"> · </span>')}</p>` : ''}
        ${c.contactEmail ? `<p class="ac-q">Questions? <a href="mailto:${esc(c.contactEmail)}">${esc(c.contactEmail)}</a></p>` : ''}
        <p class="ac-ref">Reference <span>${esc(c.reference)}</span></p>
      </div>
    </div></aside>
  </div>
</section>
${form}`;
  const noindex = c.unlisted || st !== 'open';
  return `---\ntitle: ${pageTitle(c)}\ndescription: ${line(c.seoDescription || c.summary || c.title)}\nactive: involved\nparent: Get Involved|get-involved.html\n${noindex ? 'noindex: true\n' : ''}---\n<span id="top"></span>\n<article data-studio-apply="${c.id}" data-studio-apply-rev="${pageMarker(p, now)}" data-state="${st}">\n${body}\n</article>\n`;
}
