// Footer links to the Privacy Policy and the Terms & Conditions.
//
// Both are Studio pages (Pages module, made with the page builder), so they exist on the website only once they are
// published: src/pages/privacy-policy.html and src/pages/terms.html. The footer partial links to both; until a page is
// published its link is not shown (Terms), or goes to the short note on the Contact page (Privacy Policy), so the footer
// never links to a missing page.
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
