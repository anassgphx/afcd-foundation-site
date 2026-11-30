// Section descriptions are not shown on any page: the short paragraph next to a section title (".sh-aside" with its
// ".sh-desc", e.g. "Three projects told in depth: …") and Mission & Vision's line under each step's title. The section's
// label line ("01 · FEATURED PROJECTS ———— All projects ↗") and its title stay. Applied by build.mjs (and Studio's canvas)
// to the finished page body, so pages written by content.py, by hand and by Studio modules all follow it. The texts stay
// in their sources; only the output changes. Page heroes (a header whose title is the page's <h1>) are left as they are.
export function sectionHeads(body) {
  if (!body.includes('sh-aside') && !body.includes('abx-mv-s')) return body;
  return body
    // the description block next to a section title (never inside a page hero)
    .replace(/<header class="sh(?:\s[^"]*)?"[^>]*>[\s\S]*?<\/header>/g, (h) => (/<h1\b/.test(h) ? h : h.replace(/\s*<div class="sh-aside"[^>]*>[\s\S]*?<\/div>/g, '')))
    // Mission & Vision: the one-line description under each step's title ("What we do, every day.")
    .replace(/(<h2 class="abx-mv-t[^"]*"[^>]*>[\s\S]*?<\/h2>)<p class="abx-mv-s"[^>]*>[\s\S]*?<\/p>/g, '$1');
}
