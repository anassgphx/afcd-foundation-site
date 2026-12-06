// Links to the Privacy Policy and the Terms & Conditions.
//
// Both are Studio pages (Pages module, made with the page builder), so they exist on the website only once they are
// published: src/pages/privacy-policy.html and src/pages/terms.html. The footer partial links to both; until a page is
// published its link is not shown (Terms), or goes to the short note on the Contact page (Privacy Policy), so the footer
// never links to a missing page. A page's text can also depend on it (the Contact page's consent line and privacy box):
//   <!--legal:privacy-policy.html-->shown once that page is published<!--legal:else-->shown until then<!--/legal-->
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const LEGAL_PAGES = [
  { file: 'privacy-policy.html', fallback: 'contact.html#privacy' },
  { file: 'terms.html', fallback: null },
];

/** The footer with its legal links pointed at pages that exist in `pagesDir`. */
export function legalLinks(html, pagesDir) {
  let out = html;
  for (const { file, fallback } of LEGAL_PAGES) {
    if (existsSync(join(pagesDir, file))) continue;
    const href = `href="${file}"`;
    out = fallback
      ? out.split(href).join(`href="${fallback}"`)
      : out.replace(new RegExp(`\\n?[ \\t]*<a\\b[^>]*\\s${href}[^>]*>[\\s\\S]*?</a>`, 'g'), '');
  }
  return out;
}

const BLOCK = /<!--legal:([a-z0-9-]+\.html)-->([\s\S]*?)(?:<!--legal:else-->([\s\S]*?))?<!--\/legal-->/g;

/** Keeps the right side of each <!--legal:file-->…<!--legal:else-->…<!--/legal--> block (`file` exists in `pagesDir`). */
export function legalBlocks(html, pagesDir) {
  return html.replace(BLOCK, (_m, file, yes, no = '') => (existsSync(join(pagesDir, file)) ? yes : no));
}

/** A page body: its legal blocks resolved, then its legal links pointed at pages that exist. */
export const legalPage = (html, pagesDir) => legalLinks(legalBlocks(html, pagesDir), pagesDir);
