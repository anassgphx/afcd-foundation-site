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
import { CALL_TYPE_LABEL } from './calls.ts';

export const applyFile = (slug: string) => `apply-${slug}.html`;
export const APPLY_STATUSES = ['open', 'paused', 'closed', 'under_evaluation', 'completed'] as const;
const STATE_LABEL = { upcoming: 'Opening soon', open: 'Open', paused: 'Paused', closed: 'Closed' } as const;
const ARR = '<span class="cp-arr" aria-hidden="true">→</span>';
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
/** A date the page's script rewrites in French or Arabic on those pages (assets/apply.js); English as built. */
const time = (d: Date, tz: string, short = false) => `<time datetime="${d.toISOString()}" data-ap-date="${esc(tz)}"${short ? ' data-ap-short' : ''}>${short ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' }).format(d) : when(d, tz)}</time>`;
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
const TEMPLATE = 17;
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
  // the key facts under the title: what, where, how many, for whom, in which language (the editor's own values)
  const keys: [string, string, string][] = [];
  keys.push(['Format', `<span>${FORMAT[c.format] ?? esc(c.format)}</span>${c.location ? `<small>${esc(c.location)}</small>` : ''}`, ICO.pin]);
  if (c.places) keys.push(['Places', `<span>${c.places}</span>`, ICO.people]);
  if (c.audience) keys.push(['For', `<span>${esc(c.audience)}</span>`, ICO.user]);
  keys.push(['Language', `<span>${LANGUAGE[c.language] ?? esc(c.language)}</span>`, ICO.globe]);
  const links = [pillar ? `<a href="${esc(pillar.publicFile)}">${esc(pillar.name)}</a>` : '', project ? `<a href="project-${esc(project.slug)}.html">${esc(project.name)}</a>` : ''].filter(Boolean);
  const para = (t: string) => t.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean).map((x) => `<p>${esc(x).replace(/\n/g, '<br>')}</p>`).join('');
  const notice = st === 'open' ? '' : `<p class="ap-state ap-state-${st}" role="status">${st === 'paused' ? 'Applications are paused for a moment. Drafts are kept; please come back later.' : st === 'upcoming' ? 'Applications are not open yet.' : 'Applications for this call are closed. Thank you to everyone who applied.'}</p>`;
  const canApply = st === 'open' && !!p.version;
  const left = st === 'open' && c.closesAt ? `<span class="cp-left" data-ap-left="${c.closesAt.toISOString()}"></span>` : '';
  const status = `<span class="cp-status cp-st-${st}"><span class="cp-dot" aria-hidden="true"></span><span>${STATE_LABEL[st]}</span></span>`;
  const deadline = c.closesAt ? `<div class="cp-dl"><span class="cp-dl-i" aria-hidden="true">${ICO.cal}</span><div><span class="cp-k">Deadline</span><b>${time(c.closesAt, c.timeZone)}</b><span class="cp-zone">${esc(zoneName(c.timeZone))}</span></div></div>` : '';
  const type = CALL_TYPE_LABEL[c.callType as keyof typeof CALL_TYPE_LABEL];
  // key dates: only the dates the call has (opening and deadline)
  const past = (d: Date | null) => !!d && d.getTime() <= now.getTime();
  const steps = [
    c.opensAt ? `<li class="cp-step${past(c.opensAt) ? ' is-done' : ''}"><span class="cp-node" aria-hidden="true"></span><span class="cp-k">Applications open</span><b>${time(c.opensAt, c.timeZone)}</b></li>` : '',
    c.closesAt ? `<li class="cp-step${past(c.closesAt) ? ' is-done' : ''}"><span class="cp-node" aria-hidden="true"></span><span class="cp-k">Application deadline</span><b>${time(c.closesAt, c.timeZone)}</b></li>` : '',
  ].filter(Boolean);
  const facts = `<dl class="cp-keys">${keys.map(([k, v, i]) => `<div><dt><span class="cp-ki" aria-hidden="true">${i}</span><span>${k}</span></dt><dd>${v}</dd></div>`).join('')}</dl>`;
  const title = esc(c.title);
  const form = p.version && (st === 'open' || st === 'paused')
    ? `<section id="apply" class="ap-sec border-t border-ink-light py-12 lg:py-16" aria-labelledby="apply-h">
  <div class="wrap"><div class="ap-wrap">
    <!-- application mode (Apply now): the page shows only this banner and the form; assets/apply.js switches it on -->
    <header class="ap-banner">
      <span class="ap-banner-logo${logo ? '' : ' is-afcd'}">${logoImg}</span>
      <div class="ap-banner-t">${project ? `<p class="ap-banner-kicker">${esc(project.name)}</p>` : ''}<p class="ap-banner-title">${title}</p>${c.closesAt ? `<p class="ap-banner-meta"><span>Deadline</span> ${time(c.closesAt, c.timeZone)} · <span>${esc(zoneName(c.timeZone))}</span></p>` : ''}</div>
      <a class="ap-exit" href="#top" data-ap-exit>${ARR_BACK}<span>Call details</span></a>
    </header>
    <h2 id="apply-h" class="ap-h2 sh-title text-[30px] font-semibold tracking-[-0.04em] md:text-[40px]">Apply</h2>
    ${notice}
    <div id="apply-app" class="ap-app" data-slug="${esc(c.slug)}" data-version="${p.version.number}">
      <noscript><p class="ap-state"><span>The application form needs JavaScript. Write to us:</span> <a href="mailto:${esc(c.contactEmail)}">${esc(c.contactEmail)}</a></p></noscript>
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
  const body = `<section class="page-head phd cp-hero">
  <div class="phd-glow" aria-hidden="true"></div>
  <div class="wrap relative pb-8 pt-4 lg:pb-12 lg:pt-5">
    <div class="phd-top">
      <nav aria-label="Breadcrumb" class="phd-crumbs"><ol><li><a href="index.html" class="phd-home" aria-label="Home">${HOME_ICO}</a></li><li class="phd-sep" aria-hidden="true">/</li><li><a href="get-involved.html">Get Involved</a></li><li class="phd-sep" aria-hidden="true">/</li><li><a href="apply.html">Open calls</a></li><li class="phd-sep" aria-hidden="true">/</li><li aria-current="page" class="phd-cur" dir="auto">${esc(c.title.length > 40 ? c.title.slice(0, 40) + '…' : c.title)}</li></ol></nav>
      <span class="phd-rule" aria-hidden="true"></span>
      <span class="phd-label"><span class="tb-dot" aria-hidden="true"></span><span>Call for applications</span></span>
    </div>
    <div class="cp-hgrid${hero ? '' : ' no-poster'}">
      <div class="cp-chips">${status}${left}${type && type !== 'Other' ? `<span class="cp-chip">${type}</span>` : ''}</div>
      <h1 class="sh-title cp-title" dir="auto">${title}</h1>
      ${c.summary ? `<p class="cp-lead" dir="auto">${esc(c.summary)}</p>` : ''}
      ${hero ? `<figure class="cp-poster"><img src="${esc(hero.src)}" srcset="${esc(hero.srcset)}" sizes="(min-width:1024px) 440px, 92vw" width="${hero.w}" height="${hero.h}" alt="${esc(hero.alt)}" loading="eager" fetchpriority="high" decoding="async" style="object-position:${hero.fx}% ${hero.fy}%"></figure>` : ''}
      <div class="cp-act" data-cp-hero-cta>
        ${canApply ? `<a href="#apply" class="cp-apply"><span>Apply now</span>${ARR}</a>` : notice}
        ${deadline}
      </div>
      ${facts}
    </div>
  </div>
  <div class="phd-hr" aria-hidden="true"></div>
</section>
<section class="cp-main">
  <div class="wrap cp-grid">
    <div class="cp-content">
      ${c.description.trim() ? `<section class="cp-sec" aria-labelledby="cp-about"><h2 id="cp-about" class="cp-h2">About this call</h2><div class="cp-body" dir="auto">${articleBody(c.description)}</div></section>` : ''}
      ${c.eligibility.length ? `<section class="cp-sec" aria-labelledby="cp-who"><h2 id="cp-who" class="cp-h2">Who can apply</h2><ul class="cp-checks">${c.eligibility.map((x) => `<li><span class="cp-tick" aria-hidden="true">${CHECK}</span><span dir="auto">${esc(x)}</span></li>`).join('')}</ul></section>` : ''}
      ${steps.length ? `<section class="cp-sec" aria-labelledby="cp-dates"><h2 id="cp-dates" class="cp-h2">Key dates</h2><ol class="cp-steps">${steps.join('')}</ol></section>` : ''}
      <section class="cp-sec cp-more" aria-label="Data and terms">
        <details class="ap-legal"><summary>How we use your data</summary><div class="ap-legal-b">${para(c.privacyNotice)}</div></details>
        ${c.terms.trim() ? `<details class="ap-legal"><summary>Terms of participation</summary><div class="ap-legal-b">${para(c.terms)}</div></details>` : ''}
      </section>
      <div class="cp-meta">
        ${c.contactEmail ? `<p><span>Questions?</span> <a href="mailto:${esc(c.contactEmail)}">${esc(c.contactEmail)}</a></p>` : ''}
        ${links.length ? `<p class="cp-links">${links.join('<span aria-hidden="true"> · </span>')}</p>` : ''}
        <p class="cp-ref"><span>Reference</span> <code>${esc(c.reference)}</code></p>
      </div>
    </div>
    <aside class="cp-side" aria-label="Apply"><div class="cp-card">
      <div class="cp-row">${status}</div>
      <p class="cp-card-t" dir="auto">${title}</p>
      ${canApply ? `<a href="#apply" class="cp-apply"><span>Apply now</span>${ARR}</a>` : notice}
      ${c.contactEmail ? `<p class="cp-q"><span>Questions?</span> <a href="mailto:${esc(c.contactEmail)}">${esc(c.contactEmail)}</a></p>` : ''}
    </div></aside>
  </div>
</section>
${canApply && c.closesAt ? `<div class="cp-bar" data-cp-bar hidden><div class="cp-bar-t"><b dir="auto">${title}</b></div><a href="#apply" class="cp-apply"><span>Apply now</span>${ARR}</a></div>` : ''}
${form}`;
  const noindex = c.unlisted || st !== 'open';
  return `---\ntitle: ${pageTitle(c)}\ndescription: ${line(c.seoDescription || c.summary || c.title)}\nactive: involved\nparent: Get Involved|get-involved.html\n${noindex ? 'noindex: true\n' : ''}---\n<span id="top"></span>\n<article data-studio-apply="${c.id}" data-studio-apply-rev="${pageMarker(p, now)}" data-state="${st}">\n${body}\n</article>\n`;
}
