// AFCD Apply → links to the Privacy Policy and the Terms & Conditions in a consent question. The application page carries
// both links, hidden ([data-ap-legal]); the site build points them at the published pages, or (lib/legal-links.mjs) sends
// the privacy link to the Contact page's privacy note and drops the Terms link while that page is not published yet.
// The words naming them in the consent text become those links, in English, French and Arabic; a page the text does not
// name is offered on a line under it. Both open in a new tab, so the applicant's answers stay where they are.
export type LegalKind = 'privacy' | 'terms';
export type LegalPart = { text: string; kind?: LegalKind };

const NAMES: Record<LegalKind, RegExp> = {
  privacy: /privacy\s+(?:notice|policy|statement)|avis\s+de\s+confidentialit[ée]|politique\s+de\s+confidentialit[ée]|(?:إشعار|سياسة)\s+(?:ال)?خصوصية/i,
  terms: /terms\s+(?:and|&)\s+conditions|terms\s+of\s+(?:use|service)|conditions\s+g[ée]n[ée]rales(?:\s+d['’]utilisation)?|الشروط\s+والأحكام|شروط\s+الاستخدام/i,
};

/** The consent text in pieces: plain text, and the first words naming each page that has a link (`kinds`). */
export function legalParts(text: string, kinds: LegalKind[]): LegalPart[] {
  let parts: LegalPart[] = [{ text }];
  for (const kind of kinds) {
    const out: LegalPart[] = []; let done = false;
    for (const p of parts) {
      const m = !done && !p.kind ? NAMES[kind].exec(p.text) : null;
      if (!m) { out.push(p); continue; }
      done = true;
      if (m.index) out.push({ text: p.text.slice(0, m.index) });
      out.push({ text: m[0], kind });
      if (m.index + m[0].length < p.text.length) out.push({ text: p.text.slice(m.index + m[0].length) });
    }
    parts = out;
  }
  return parts;
}

/** The pages with a link that the text does not name (offered under it). */
export const unnamed = (parts: LegalPart[], kinds: LegalKind[]) => kinds.filter((k) => !parts.some((p) => p.kind === k));

/** The links on the page: kind → address (absolute), for the pages the build kept. */
export function legalLinks(doc: Document): Partial<Record<LegalKind, string>> {
  const out: Partial<Record<LegalKind, string>> = {};
  doc.querySelectorAll<HTMLAnchorElement>('[data-ap-legal] a[data-legal]').forEach((a) => {
    const k = a.dataset.legal as LegalKind;
    if ((k === 'privacy' || k === 'terms') && a.href) out[k] = a.href;
  });
  return out;
}
