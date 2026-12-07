// AFCD Apply → the website popup announcing an open call. While at least one call is open (listed, with its page and a
// published form, "Announce with a popup" on), Studio writes src/partials/announce.html with every site write; build.mjs
// adds it to every page except the application pages, with assets/announce.js and announce.css, and the language
// builds translate its fixed wording (lib/i18n-apply.mjs → ANNOUNCE_STRINGS; Studio's translations win). With no call to
// announce the file is removed, so the popup is gone with the next build. The call closing first is shown; the dates are
// written for the script, which shows the popup only between opening and deadline (in the visitor's clock) and fills in
// the date and "x days left" in the page's language. A visitor who closes it does not see it again for that call.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { publicRef } from '../media/service.ts';
import { esc } from '../pages/blocks.ts';
import { CALL_TYPE_LABEL } from './calls.ts';
import { applyFile } from './render.ts';
import { byDeadline, LIST_FILE, type ListItem } from './listing.ts';
import { scriptJson } from './render.ts';

export const ANNOUNCE_PARTIAL = 'src/partials/announce.html';
const X = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M5 5l10 10M15 5 5 15"/></svg>';
/** Same words, whatever the case, spacing and punctuation ("Youth-Green Inno-Hub" = "Youth Green Inno Hub"). */
export const same = (a: string, b: string) => { const k = (v: string) => v.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); return !!a && k(a) === k(b); };
const date = (d: Date, tz: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric' }).format(d);

/** The calls the popup can announce, closing first first. */
export const announceable = (items: ListItem[]) =>
  items.filter((x) => x.state === 'open' && x.hasPage && x.hasForm && x.call.announce && !x.call.unlisted && x.call.closesAt).sort(byDeadline);

/** The popup's markup for the call closing first, or '' when there is none to announce. */
export function announceSource(items: ListItem[]): string {
  const all = announceable(items); const x = all[0];
  if (!x) return '';
  const c = x.call, closes = c.closesAt!, href = applyFile(c.slug);
  // programme, else pillar, else the type; one that only repeats the call's title is skipped
  const kind = [x.programme, x.pillar, c.callType === 'other' ? '' : CALL_TYPE_LABEL[c.callType as keyof typeof CALL_TYPE_LABEL]]
    .find((v): v is string => !!v && !same(v, c.title)) ?? '';
  const cover = x.cover ? publicRef(x.cover, 'assets/media/') : null;
  const pic = cover ? `<div class="acp-media"><img class="acp-media-pic" src="${esc(cover.src)}" srcset="${esc(cover.srcset)}" sizes="(min-width: 641px) 300px, 240px" width="${cover.w}" height="${cover.h}" alt="" decoding="async" loading="lazy" style="object-position:${cover.fx}% ${cover.fy}%"></div>` : '';   // shown square (1:1), cropped around the focus point
  // the call's own French and Arabic title and summary (Call → French/Arabic version), used by the script when set
  const tr: Record<string, { title?: string; summary?: string }> = {};
  for (const l of ['fr', 'ar'] as const) { const v = (c.i18n as Record<string, { title?: string; summary?: string } | undefined>)?.[l]; if (v?.title?.trim() || v?.summary?.trim()) tr[l] = { title: v.title?.trim() || undefined, summary: v.summary?.trim() || undefined }; }
  const more = all.length > 1 ? `<a class="acp-more" href="${LIST_FILE}">See all open calls<span class="acp-n">${all.length}</span></a>` : `<a class="acp-more" href="${LIST_FILE}">See all open calls</a>`;
  return `<!-- AFCD Apply: popup announcing an open call. Written by Studio (studio/src/server/modules/apply/announce.ts); do not edit. -->
<div class="acp${cover ? ' has-media' : ''}" id="acp" data-acp="${esc(c.id)}:${closes.toISOString()}" data-acp-opens="${c.opensAt?.toISOString() ?? ''}" data-acp-closes="${closes.toISOString()}" data-acp-tz="${esc(c.timeZone)}" hidden>
  <div class="acp-backdrop" data-acp-close></div>
  <section class="acp-panel" role="dialog" aria-modal="true" aria-labelledby="acp-title" aria-describedby="acp-sum" tabindex="-1">
    <button type="button" class="acp-x" data-acp-close aria-label="Close">${X}</button>
    ${pic}
    <div class="acp-body">
      <p class="acp-kicker"><span class="acp-dot" aria-hidden="true"></span>Call for applications</p>
      ${kind ? `<p class="acp-kind">${esc(kind)}</p>` : ''}
      <h2 class="acp-title" id="acp-title">${esc(c.title)}</h2>
      ${c.summary.trim() ? `<p class="acp-sum" id="acp-sum">${esc(c.summary)}</p>` : '<p class="acp-sum" id="acp-sum" hidden></p>'}
      <p class="acp-when"><span class="acp-when-l">Deadline</span> <time datetime="${closes.toISOString()}" data-acp-date>${date(closes, c.timeZone)}</time><span class="acp-left" data-acp-left></span></p>
      <div class="acp-acts"><a class="acp-btn" href="${esc(href)}#apply" data-acp-go>Apply now<span aria-hidden="true">→</span></a>${more}</div>
    </div>
  </section>
</div>
${Object.keys(tr).length ? `<script type="application/json" id="acp-i18n">${scriptJson(tr)}</script>` : ''}`.replace(/\n\s*\n/g, '\n');
}

/** Does the popup file on disk differ from what Studio would write now? (a call changed, or the popup's own markup did) */
export function announceStale(siteRoot: string, items: ListItem[]) {
  const file = resolve(siteRoot, ANNOUNCE_PARTIAL), src = announceSource(items);
  if (!src) return existsSync(file);
  return !existsSync(file) || readFileSync(file, 'utf8') !== `${src}\n`;
}

/** Writes (or removes) the popup's partial in the site folder. */
export function writeAnnounce(siteRoot: string, items: ListItem[]) {
  const file = resolve(siteRoot, ANNOUNCE_PARTIAL), src = announceSource(items);
  if (!src) { if (existsSync(file)) rmSync(file); return; }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${src}\n`); renameSync(tmp, file);
}
