// A short invitation to the AFCD Community on every project and programme (pillar) page, just above the closing "Get
// involved" block, and on an event page that has its own space. Only while the community is on the website: Studio writes src/pages/community.html when the team opens
// it and takes it away when the team takes it off, so the link can never lead to a missing page.
// French and Arabic: lib/i18n-apply.mjs → COMMUNITY_LINK_STRINGS.
const BLOCK = `<section class="border-t border-ink-light py-10 lg:py-12" data-community-link>
  <div class="wrap flex flex-wrap items-center justify-between gap-6">
    <div><h2 class="text-[24px] font-semibold tracking-[-0.03em]">Questions or ideas about our work?</h2><p class="mt-2 text-[16px] text-ink-dark">Read what others ask and share in the AFCD Community.</p></div>
    <a href="community.html" class="btn-dark btn-cta min-h-[50px] px-7">Go to the community</a>
  </div>
</section>
`;
const BEFORE = '<section class="cta-wrap';

/** `open`: the community is on the website; `pillars`: the programme pages' names without .html (lib/urls.mjs);
 *  `spaces`: page → the community space about it, which the button then opens. */
export function communityLink(html, { file, open, pillars, spaces = {} }) {
  if (!open || !(spaces[file] || file.startsWith('project-') || pillars.includes(file.replace(/\.html$/, '')))) return html;
  const at = html.lastIndexOf(BEFORE), end = at < 0 ? html.lastIndexOf('</main>') : at;
  return end < 0 ? html : html.slice(0, end) + (spaces[file] ? BLOCK.replace('href="community.html"', `href="${spaces[file]}"`) : BLOCK) + html.slice(end);
}

/** The footer's link columns with "AFCD Community" just before Contact (else last), while the community is on the website.
 *  A footer link set by hand in Studio → Menus keeps its own place and name. */
export function communityFooter(html, open) {
  if (!open || /href="community\.html(?:#[^"]*)?" class="ft-link"/.test(html)) return html;
  const item = (href) => `<li><a href="${href}" class="ft-link">`, contact = html.indexOf(item('contact.html'));
  const last = html.lastIndexOf('class="ft-link"'), at = contact >= 0 ? contact : last < 0 ? -1 : html.indexOf('</ul>', last);
  return at < 0 ? html : `${html.slice(0, at)}${item('community.html')}<span>AFCD Community</span><span class="ft-link-arr" aria-hidden="true">↗</span></a></li>${html.slice(at)}`;
}
