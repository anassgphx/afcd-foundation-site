// Types for lib/legal-links.mjs (used by AFCD Studio's TypeScript code).
export const LEGAL_PAGES: { file: string; fallback: string | null }[];
/** The footer with its legal links pointed at pages that exist in `pagesDir`. */
export function legalLinks(html: string, pagesDir: string): string;
