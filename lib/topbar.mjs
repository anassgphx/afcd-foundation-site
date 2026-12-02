// The header's top-bar placeholders, filled the same way by build.mjs and by AFCD Studio's live canvases:
//   {{opps_href}}  the "Open calls" button: the Open calls page (apply.html) that Studio's Apply module writes, else the
//                  Opportunities page once Studio has published one, else the programmes on Get Involved.
//   {{pubs_link}}  a "Publications" button next to it: only once Studio has published a publication (publications.html
//                  exists), and only while the main menu (Studio → Menus, src/data/menu.json) has no item of its own for it.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const PUBS_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2H4.5a1.2 1.2 0 0 0-1.2 1.2v9.6A1.2 1.2 0 0 0 4.5 14h7a1.2 1.2 0 0 0 1.2-1.2V5.2Z"/><path d="M9.5 2v3.2h3.2M6 8.5h4M6 11h2.5"/></svg>';

/** The two values for a site whose page sources are in `src` (e.g. "src" or "<site root>/src"); `menu` is the Studio menu model or null. */
export function topbarValues(src, menu) {
  const page = (f) => existsSync(join(src, 'pages', f));
  const oppsHref = page('apply.html') ? 'apply.html' : page('opportunities.html') ? 'opportunities.html' : 'get-involved.html#programs';
  const menuHasPubs = !!menu?.header?.items?.some((it) => /^publications\.html(#|$)/.test(it.href || ''));
  const pubsLink = !menuHasPubs && page('publications.html') ? `<a class="tb-pub" href="publications.html">${PUBS_ICON}Publications</a>` : '';
  return { oppsHref, pubsLink };
}

/** Fills both placeholders in a piece of HTML (header partial or page body). */
export function fillTopbar(html, values) {
  return html.replace(/\{\{opps_href\}\}/g, values.oppsHref).replace(/\{\{pubs_link\}\}/g, values.pubsLink);
}
