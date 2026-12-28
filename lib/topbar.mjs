// The header's top-bar placeholders, filled the same way by build.mjs and by AFCD Studio's live canvases:
//   {{opps_href}}  the "Open calls" button: the Open calls page (apply.html) that Studio's Apply module writes, else the
//                  Opportunities page once Studio has published one, else the programmes on Get Involved.
//   {{pubs_link}}  a "Publications" button next to it: only once Studio has published a publication (publications.html
//                  exists), and only while the main menu (Studio → Menus, src/data/menu.json) has no item of its own for it.
//                  In the same place: an "AFCD Community" button, on the same terms: only while the community is on the
//                  website (Studio writes community.html then), so it never leads to a missing page.
// The button says "Open calls · Apply now" only while a call is open. Studio rebuilds the site when a call opens or closes,
// so the wording follows by itself; a button worded or linked in Studio → Menus is left exactly as written.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PUBS_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2H4.5a1.2 1.2 0 0 0-1.2 1.2v9.6A1.2 1.2 0 0 0 4.5 14h7a1.2 1.2 0 0 0 1.2-1.2V5.2Z"/><path d="M9.5 2v3.2h3.2M6 8.5h4M6 11h2.5"/></svg>';

const COMMUNITY_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3.4h8.2v5.4H5.6L3.4 10.6V8.8H2Z"/><path d="M12.4 6H14v5.4h-1.4v1.8l-2.2-1.8H7.6"/></svg>';

/** What the Open calls page lists (each card carries data-state): 'open', else 'upcoming', else 'none'. No page: 'open' (wording kept). */
function callsState(file) {
  if (!existsSync(file)) return 'open';
  const html = readFileSync(file, 'utf8');
  return /data-state="open"/.test(html) ? 'open' : /data-state="upcoming"/.test(html) ? 'upcoming' : 'none';
}

/** The values for a site whose page sources are in `src` (e.g. "src" or "<site root>/src"); `menu` is the Studio menu model or null. */
export function topbarValues(src, menu) {
  const page = (f) => existsSync(join(src, 'pages', f));
  const oppsHref = page('apply.html') ? 'apply.html' : page('opportunities.html') ? 'opportunities.html' : 'get-involved.html#programs';
  const shown = (f) => page(f) && !menu?.header?.items?.some((it) => (it.href || '').split('#')[0] === f);
  const pubsLink = (shown('publications.html') ? `<a class="tb-pub" href="publications.html">${PUBS_ICON}Publications</a>` : '')
    + (shown('community.html') ? `<a class="tb-pub" href="community.html">${COMMUNITY_ICON}AFCD Community</a>` : '');
  const own = menu?.header?.calls ?? {};
  const calls = own.label || own.sub || own.href ? 'open' : callsState(join(src, 'pages', 'apply.html'));
  return { oppsHref, pubsLink, calls };
}

/** Fills both placeholders in a piece of HTML (header partial or page body). */
export function fillTopbar(html, values) {
  return callsWording(html, values.calls).replace(/\{\{opps_href\}\}/g, values.oppsHref).replace(/\{\{pubs_link\}\}/g, values.pubsLink);
}

/** No call open: no green dot and no "Apply now" ("Opening soon" when one is scheduled). */
function callsWording(html, state) {
  if (state !== 'upcoming' && state !== 'none') return html;
  return html.replace(/<span class="tb-super-pulse" aria-hidden="true"><\/span>([^<]*)(<span class="tb-super-sep" aria-hidden="true"><\/span>)<span class="tb-super-sub">[^<]*<\/span>/g,
    (_, label, sep) => (state === 'upcoming' ? `${label}${sep}<span class="tb-super-sub">Opening soon</span>` : 'Calls for applications'));
}
