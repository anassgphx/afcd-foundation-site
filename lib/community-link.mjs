// A short invitation to the AFCD Community on every project and programme (pillar) page, just above the closing "Get
// involved" block. Only while the community is on the website: Studio writes src/pages/community.html when the team opens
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

/** `open`: the community is on the website; `pillars`: the programme pages' names without .html (lib/urls.mjs). */
export function communityLink(html, { file, open, pillars }) {
  if (!open || !(file.startsWith('project-') || pillars.includes(file.replace(/\.html$/, '')))) return html;
  const at = html.lastIndexOf(BEFORE), end = at < 0 ? html.lastIndexOf('</main>') : at;
  return end < 0 ? html : html.slice(0, end) + BLOCK + html.slice(end);
}
