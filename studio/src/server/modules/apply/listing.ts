// The public "Open calls" page (src/pages/apply.html → /apply): every call people can apply to now, soonest deadline
// first, then the calls opening soon. Written by the Apply publish step with the call pages and kept current the same
// way (the marker below is compared with the built file). The top-bar "Open calls" button links here by default.
// Fixed wording is English like every page; lib/i18n-apply.mjs carries its French and Arabic. The "x days left" line
// and the dates are filled in by assets/apply.js in the page's language, so they never go stale between builds.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyForms, media, pillars, projects } from '../../db/schema.ts';
import { publicRef, type MediaRow } from '../media/service.ts';
import { esc } from '../pages/blocks.ts';
import { publicState } from './applicant.ts';
import { CALL_TYPE_LABEL } from './calls.ts';
import { applyFile, ICO } from './render.ts';

export const LIST_FILE = 'apply.html';
// goes up when the page's markup changes, so the built page is rebuilt once after a deploy
const LIST_TEMPLATE = 5;   // 5: the website popup (announce.ts) is written with this page
const FORMAT: Record<string, string> = { in_person: 'In person', online: 'Online', hybrid: 'In person and online' };
const HOME_ICO = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 7.2 8 2.8l5.5 4.4V13a.8.8 0 0 1-.8.8H9.6V10H6.4v3.8H3.3a.8.8 0 0 1-.8-.8V7.2Z"/></svg>';
const line = (v: string) => v.replace(/[\r\n<>]+/g, ' ').trim();
const when = (d: Date, tz: string, time = true) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric', ...(time ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}) }).format(d);

type Call = typeof applyCalls.$inferSelect;
export type ListItem = { call: Call; state: 'open' | 'paused' | 'upcoming'; hasPage: boolean; hasForm: boolean; pillar: string | null;
  /** the card's picture: the call's cover image, else its programme's logo */
  cover: MediaRow | null; logo: MediaRow | null; programme: string | null };

/** The calls the page lists: open (and paused) ones with a page, and scheduled ones; never unlisted calls. */
export async function listItems(db: DB, now = new Date()): Promise<ListItem[]> {
  const calls = (await db.select().from(applyCalls).where(and(inArray(applyCalls.status, ['open', 'paused', 'scheduled']), eq(applyCalls.unlisted, false))));
  const items = calls.map((call) => ({ call, state: publicState(call, now) })).filter((x): x is { call: Call; state: ListItem['state'] } => x.state === 'open' || x.state === 'paused' || x.state === 'upcoming');
  if (!items.length) return [];
  const forms = await db.select({ callId: applyForms.callId, v: applyForms.publishedVersionId }).from(applyForms).where(inArray(applyForms.callId, items.map((x) => x.call.id)));
  const pids = [...new Set(items.map((x) => x.call.pillarId).filter(Boolean))] as string[];
  const names = pids.length ? await db.select({ id: pillars.id, name: pillars.name }).from(pillars).where(inArray(pillars.id, pids)) : [];
  const prIds = [...new Set(items.map((x) => x.call.projectId).filter(Boolean))] as string[];
  const progs = prIds.length ? await db.select({ id: projects.id, name: projects.name, logo: projects.logoMediaId }).from(projects).where(inArray(projects.id, prIds)) : [];
  const mIds = [...new Set([...items.map((x) => x.call.heroMediaId), ...progs.map((p) => p.logo)].filter(Boolean))] as string[];
  const pics = mIds.length ? await db.select().from(media).where(inArray(media.id, mIds)) : [];
  return items.map(({ call, state }) => {
    const prog = progs.find((p) => p.id === call.projectId);
    return { call, state, hasPage: call.status !== 'scheduled', hasForm: forms.some((f) => f.callId === call.id && f.v),
      pillar: names.find((p) => p.id === call.pillarId)?.name ?? null, programme: prog?.name ?? null,
      cover: pics.find((m) => m.id === call.heroMediaId) ?? null, logo: pics.find((m) => m.id === prog?.logo) ?? null };
  });
}

export const byDeadline = (a: ListItem, b: ListItem) => (a.call.closesAt?.getTime() ?? Infinity) - (b.call.closesAt?.getTime() ?? Infinity) || a.call.title.localeCompare(b.call.title);
const byOpening = (a: ListItem, b: ListItem) => (a.call.opensAt?.getTime() ?? Infinity) - (b.call.opensAt?.getTime() ?? Infinity) || a.call.title.localeCompare(b.call.title);

/** What the page shows; any change (a call opens, closes, is edited or gets a form) makes Studio rebuild it. */
export function listMarker(items: ListItem[]) {
  const key = items.map((x) => `${x.call.id}:${x.call.rev}:${x.state}:${x.hasForm ? 1 : 0}:${x.pillar ?? ''}:${x.cover?.id ?? ''}:${x.logo?.id ?? ''}:${x.programme ?? ''}:${x.call.announce ? 1 : 0}`).sort().join('|');
  return `${createHash('sha1').update(key).digest('hex').slice(0, 16)}:t${LIST_TEMPLATE}`;
}

function assetVersion(siteRoot: string, f: string) {
  const p = resolve(siteRoot, 'assets', f);
  return existsSync(p) ? createHash('sha1').update(readFileSync(p)).digest('hex').slice(0, 8) : '0';
}


/** One call: a picture (its cover, else its programme's logo, else the AFCD mark), then what it is, the dates, where it
 *  happens and the way in. The card is a container: wide enough, it lays out side by side (CSS container query). */
/** List (one call per row, the default) or Grid, like the Events page; the choice is kept in this browser (apply.ts → openCalls). Hidden without JavaScript. */
const VIEW = `<div class="oc-view" data-oc-view hidden><button type="button" data-v="grid" aria-pressed="false"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="3" width="5.5" height="5.5" rx="1.4"/><rect x="11.5" y="3" width="5.5" height="5.5" rx="1.4"/><rect x="3" y="11.5" width="5.5" height="5.5" rx="1.4"/><rect x="11.5" y="11.5" width="5.5" height="5.5" rx="1.4"/></svg><span>Grid</span></button><button type="button" data-v="list" aria-pressed="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="3" y="3.5" width="4.5" height="4.5" rx="1.2"/><rect x="3" y="12" width="4.5" height="4.5" rx="1.2"/><path d="M10.5 5.8H17M10.5 14.2H17"/></svg><span>List</span></button></div>`;

function card(x: ListItem) {
  const c = x.call, href = x.hasPage ? applyFile(c.slug) : '';
  const kind = [x.pillar, CALL_TYPE_LABEL[c.callType as keyof typeof CALL_TYPE_LABEL]].filter(Boolean)[0] ?? '';
  const title = href ? `<a href="${esc(href)}">${esc(c.title)}</a>` : esc(c.title);
  const cover = x.cover ? publicRef(x.cover, 'assets/media/') : null, logo = !cover && x.logo ? publicRef(x.logo, 'assets/media/') : null;
  const pic = cover ? `<img src="${esc(cover.src)}" srcset="${esc(cover.srcset)}" sizes="(min-width: 900px) 420px, 100vw" width="${cover.w}" height="${cover.h}" alt="" loading="lazy" decoding="async" style="object-position:${cover.fx}% ${cover.fy}%">`
    : logo ? `<img src="${esc(logo.src)}" srcset="${esc(logo.srcset)}" sizes="240px" width="${logo.w}" height="${logo.h}" alt="${esc(x.programme ? `${x.programme} logo` : logo.alt)}" loading="lazy" decoding="async">`
    : '<img src="assets/brand/afcd-logo.png" alt="" loading="lazy" decoding="async">';
  const facts: string[] = [];
  if (x.state === 'upcoming') {
    if (c.opensAt) facts.push(`<li class="oc-fact"><span class="oc-ico">${ICO.cal}</span><span class="oc-fv"><small>Opens</small><b><time datetime="${c.opensAt.toISOString()}" data-ap-date="${esc(c.timeZone)}">${when(c.opensAt, c.timeZone)}</time></b></span></li>`);
  } else if (c.closesAt) {
    facts.push(`<li class="oc-fact"><span class="oc-ico">${ICO.cal}</span><span class="oc-fv"><small>Deadline</small><b><time datetime="${c.closesAt.toISOString()}" data-ap-date="${esc(c.timeZone)}">${when(c.closesAt, c.timeZone)}</time></b><span class="oc-left" data-ap-left="${c.closesAt.toISOString()}"></span></span></li>`);
  }
  facts.push(`<li class="oc-fact"><span class="oc-ico">${ICO.pin}</span><span class="oc-fv"><small>Format</small><b>${FORMAT[c.format] ?? esc(c.format)}</b>${c.location.trim() ? `<span class="oc-loc">${esc(c.location)}</span>` : ''}</span></li>`);
  if (c.places) facts.push(`<li class="oc-fact"><span class="oc-ico">${ICO.people}</span><span class="oc-fv"><small>Places</small><b>${c.places}</b></span></li>`);
  const badge = x.state === 'open' ? '<p class="oc-badge oc-b-open">Open</p>' : x.state === 'paused' ? '<p class="oc-badge oc-b-paused">Paused</p>' : '<p class="oc-badge oc-b-soon">Opening soon</p>';
  const action = !href ? ''
    : x.state === 'open' && x.hasForm ? `<a class="oc-btn" href="${esc(href)}#apply">Apply now<span aria-hidden="true">→</span></a><a class="oc-more" href="${esc(href)}">Read the call</a>`
    : `<a class="oc-btn oc-btn-ghost" href="${esc(href)}">View the call<span aria-hidden="true">→</span></a>`;
  return `<li class="oc-card" data-state="${x.state}">
      <div class="oc-media${cover ? ' is-cover' : logo ? ' is-logo' : ' is-afcd'}">${pic}</div>
      <div class="oc-body">
        <div class="oc-top">${badge}${kind ? `<p class="oc-kind">${esc(kind)}</p>` : ''}</div>
        <h3 class="oc-title">${title}</h3>
        ${c.summary.trim() ? `<p class="oc-sum">${esc(c.summary)}</p>` : ''}
        <ul class="oc-facts">${facts.join('')}</ul>
        ${action ? `<div class="oc-acts">${action}</div>` : ''}
      </div>
    </li>`;
}

export async function listSource(db: DB, cfg: Config, now = new Date()) {
  const items = await listItems(db, now);
  const open = items.filter((x) => x.state !== 'upcoming').sort(byDeadline);
  const soon = items.filter((x) => x.state === 'upcoming').sort(byOpening);
  const opps = existsSync(resolve(cfg.siteRoot, 'src/pages/opportunities.html')) ? 'opportunities.html' : 'get-involved.html#programs';
  const empty = `<div class="oc-empty">
      <h2>No call is open right now</h2>
      <p>New calls for applications are announced in our newsletter first. Sign up and we will tell you when the next one opens.</p>
      <div class="oc-empty-a"><a class="oc-btn" href="#newsletter-form">Get the newsletter<span aria-hidden="true">→</span></a><a class="oc-btn oc-btn-ghost" href="${opps}">See other opportunities</a></div>
    </div>`;
  const body = `<section class="page-head phd">
  <div class="phd-glow" aria-hidden="true"></div>
  <div class="wrap relative pb-7 pt-4 lg:pb-9 lg:pt-5">
    <div class="phd-top">
      <nav aria-label="Breadcrumb" class="phd-crumbs"><ol><li><a href="index.html" class="phd-home" aria-label="Home">${HOME_ICO}</a></li><li class="phd-sep" aria-hidden="true">/</li><li><a href="get-involved.html">Get Involved</a></li><li class="phd-sep" aria-hidden="true">/</li><li aria-current="page" class="phd-cur">Open calls</li></ol></nav>
      <span class="phd-rule" aria-hidden="true"></span>
      <span class="phd-label"><span class="tb-dot" aria-hidden="true"></span>Calls for applications</span>
    </div>
    <div class="phd-body">
      <h1 class="sh-title sh-xl phd-title">Open calls</h1>
      <div class="phd-aside"><p class="phd-lead">Programmes, trainings and opportunities you can apply to now. Read the call, check who can apply, then apply online.</p></div>
    </div>
  </div>
  <div class="phd-hr" aria-hidden="true"></div>
</section>
<section class="oc-main">
  <div class="wrap">
    ${open.length ? `<div class="oc-head"><h2>Open now</h2><div class="oc-count">${open.length}</div>${VIEW}</div>
    <ul class="oc-grid is-list">
    ${open.map(card).join('\n    ')}
    </ul>` : empty}
    ${soon.length ? `<div class="oc-head oc-head-soon"><h2>Coming soon</h2><div class="oc-count">${soon.length}</div>${open.length ? '' : VIEW}</div>
    <ul class="oc-grid is-list">
    ${soon.map(card).join('\n    ')}
    </ul>` : ''}
  </div>
</section>
<link rel="stylesheet" href="assets/apply.css?v=${assetVersion(cfg.siteRoot, 'apply.css')}">
<script src="assets/apply.js?v=${assetVersion(cfg.siteRoot, 'apply.js')}" defer></script>`;
  // a fixed description, so the French and Arabic pages carry a translated one too
  const desc = 'Calls for applications from the AFCD Foundation in Morocco: programmes, trainings and opportunities you can apply to now.';
  return { items, source: `---\ntitle: Open calls · Apply · AFCD Foundation\ndescription: ${line(desc).slice(0, 300)}\nactive: involved\nparent: Get Involved|get-involved.html\n---\n<span id="top"></span>\n<div data-studio-apply-list="${listMarker(items)}">\n${body}\n</div>\n` };
}

export const listMarkerOf = (html: string) => /data-studio-apply-list="([^"]+)"/.exec(html)?.[1] ?? null;
