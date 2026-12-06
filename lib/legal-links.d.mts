// Types for lib/legal-links.mjs (used by AFCD Studio's TypeScript code).
export const LEGAL_PAGES: { file: string; fallback: string | null }[];
/** The footer with its legal links pointed at pages that exist in `pagesDir`. */
export function legalLinks(html: string, pagesDir: string): string;
/** Keeps the right side of each <!--legal:file-->…<!--legal:else-->…<!--/legal--> block (`file` exists in `pagesDir`). */
export function legalBlocks(html: string, pagesDir: string): string;
/** A page body: its legal blocks resolved, then its legal links pointed at pages that exist. */
export function legalPage(html: string, pagesDir: string): string;
