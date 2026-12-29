// Branded email layout for everything Studio sends (Inbox replies, Apply emails, password links, notices, newsletters).
// One table-based, inline-styled design that renders the same in Gmail, Outlook, Apple Mail and on phones: a thin bar in
// the website's brand gradient, the logo, an optional heading, the text (with its greeting, sign-off and any quoted
// original message recognised and set apart), an optional black button and details card, a sign-off, and a footer panel
// in the card with the name, website, email and phone, the social profiles and the two office addresses; under the card the reason line, an
// unsubscribe link when there is one, and the copyright. Arabic is laid out right to left, with references, dates, emails
// and links kept left to right. Apple Mail / iOS Mail / Outlook.com get a dark version; other clients keep it light.
// Every message also gets a plain-text version and a preview line. All values are escaped; links must be https:// or mailto:.
import type { DB } from '../../db/client.ts';
import { loadRows } from './service.ts';
import { chunks, formOf, okHref, pieces, plain } from './email-markup.ts';
import { design as loadDesign, fillVars, DESIGN_DEFAULTS, type Design } from './templates.ts';

type Lang = 'en' | 'fr' | 'ar';
export type Office = { label: Record<Lang, string>; text: string };
export type Brand = {
  siteName: string; siteUrl: string; logoUrl: string;
  logoDarkUrl?: string;                                    // white logo for dark mode (where the client supports it)
  email: string; phone: string; social: { label: string; url: string }[];
  offices?: Office[];                                      // footer addresses (shown, with email and phone, when the design's showContact is on)
};
export type EmailContent = {
  subject: string;
  body: string;                                            // plain text; blank lines separate paragraphs, "> " lines are quoted
  heading?: string; preheader?: string;
  button?: { label: string; url: string } | null;
  details?: { title?: string; rows: { label: string; value: string }[] } | null;
  /** a picture after the button, such as a personal QR code (an https address; email apps block data: images) */
  image?: { url: string; alt: string; width: number; caption?: string } | null;
  /** the programme's logo beside AFCD's (an address of ours; `ratio` = height / width) */
  programmeLogo?: { url: string; alt: string; ratio: number } | null;
  /** the body is written in email-markup.ts: its pictures (null = no longer there) and each person's own form links */
  rich?: { image: (id: string) => { url: string; width: number } | null; form: (id: string) => string } | null;
  signature?: string;                                      // already filled in; plain text
  lang?: Lang;                                             // html lang; 'ar' is laid out right to left
  unsubscribe?: { url: string; text: string; label: string } | null;   // mailing list: footer line with the person's own link
};

/** The footer details of every email: the foundation's offices and social profiles. */
export const OFFICES: Office[] = [
  { label: { en: 'Executive office', fr: 'Bureau exécutif', ar: 'المكتب التنفيذي' },
    text: 'Rue Arsat Bata N°3, Avenue Prince Moulay Abdellah, bureau N°14, 3e étage, Marrakech, Maroc' },
  { label: { en: 'Registered office', fr: 'Siège social', ar: 'المقر الاجتماعي' },
    text: 'Lotissement Anass, immeuble B, 3e étage, appartement 13, Aït Ourir, Al Haouz, Marrakech, Morocco' },
];
export const SOCIAL = [
  { label: 'X', url: 'https://x.com/afcd_foundation' },
  { label: 'Facebook', url: 'https://www.facebook.com/afcdfoundation/' },
  { label: 'Instagram', url: 'https://www.instagram.com/afcdfoundation/' },
  { label: 'LinkedIn', url: 'https://ma.linkedin.com/company/afcd-foundation' },
];
const FOLLOW: Record<Lang, string> = { en: 'Follow us', fr: 'Suivez-nous', ar: 'تابعونا' };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const safeUrl = (u: string) => (okHref(u.trim()) ? u.trim() : '');

// Website tokens: stone greys, black primary, the website's gradient as the top bar. Inter when the reader has it,
// else the system font (never a web font).
const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const FONT_AR = "-apple-system,BlinkMacSystemFont,'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif";
const INK = '#0C0A09', TEXT = '#44403C', MUTED = '#78716C', SOFT = '#A8A29E', LINE = '#E7E5E4', RULE = '#D6D3D1', CANVAS = '#F3F1EE', PANEL = '#FAFAF9';
// The website's brand gradient (assets/styles.css): blue, purple, pink, orange, yellow, green. Email clients don't all
// draw CSS gradients (Outlook, some Gmail apps), so the bar is a row of thin cells sampled from it: the same everywhere.
const GRADIENT: [number, string][] = [[0, '#4F7DF3'], [22, '#B35AE6'], [42, '#F0507A'], [62, '#F7913D'], [80, '#F2C744'], [100, '#5CC26E']];
const STEPS = 32;
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const STRIPE = Array.from({ length: STEPS }, (_, i) => {
  const at = ((i + 0.5) / STEPS) * 100;
  const k = GRADIENT.findIndex(([p]) => p >= at);
  const [p0, c0] = GRADIENT[k - 1], [p1, c1] = GRADIENT[k];
  const f = (at - p0) / (p1 - p0), a = hex(c0), b = hex(c1);
  return `#${a.map((v, j) => Math.round(v + (b[j] - v) * f).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
});

/** The default footer note, in the email's language (a note the team wrote themselves is used as it is). */
const DEFAULT_NOTE: Record<'fr' | 'ar', string> = {
  fr: 'Vous recevez cet e-mail parce que vous nous avez contactés ou que vous travaillez avec nous. Répondez à cet e-mail pour joindre notre équipe.',
  ar: 'تصلك هذه الرسالة لأنك تواصلت معنا أو تعمل معنا. يمكنك الرد على هذه الرسالة للتواصل مع فريقنا.',
};
const noteFor = (note: string, lang: EmailContent['lang']) => (lang && lang !== 'en' && note.trim() === DESIGN_DEFAULTS.footerNote ? DEFAULT_NOTE[lang] : note.trim());

const LTR = (s: string) => `<span dir="ltr" style="unicode-bidi:isolate">${s}</span>`;
// https links, email addresses, and (in right-to-left text) Latin tokens such as AFCD-2026-008-0142 or 29/11/2026
const TOKENS = /(https:\/\/[^\s<>"']+)|([\w.+-]+@[\w-]+(?:\.[\w-]+)+)|([A-Za-z0-9]+(?:[-/.:][A-Za-z0-9]+)+)/g;

/** Escaped text with https links and email addresses made clickable; in Arabic, Latin tokens stay left to right. */
function inline(s: string, color = INK, rtl = false) {
  let out = '', last = 0;
  for (const m of s.matchAll(TOKENS)) {
    const i = m.index ?? 0;
    let tok = m[0], trail = '';
    if (m[1]) { trail = tok.match(/[.,;:!?)»]+$/)?.[0] ?? ''; tok = tok.slice(0, tok.length - trail.length); }
    out += esc(s.slice(last, i));
    const a = (href: string, wrap: string) => `<a href="${esc(href)}" style="color:${color};text-decoration:underline;${wrap}">${esc(tok)}</a>`;
    // long links may wrap anywhere; an email address or a reference stays on one line
    const piece = m[1] ? a(tok, 'word-break:break-all') : m[2] ? a(`mailto:${tok}`, 'white-space:nowrap') : rtl ? `<span style="white-space:nowrap">${esc(tok)}</span>` : esc(tok);
    out += (rtl ? LTR(piece) : piece) + esc(trail);
    last = i + m[0].length;
  }
  return out + esc(s.slice(last));
}

/** The same with **bold**, *italic* and [links](https://…). */
function inlineRich(s: string, color: string, rtl: boolean) {
  return pieces(s).map((p) => {
    const t = p.href && okHref(p.href) ? `<a href="${esc(p.href)}" target="_blank" style="color:${color};text-decoration:underline">${esc(p.text)}</a>` : inline(p.text, color, rtl);
    return `${p.bold ? '<strong>' : ''}${p.italic ? '<em>' : ''}${t}${p.italic ? '</em>' : ''}${p.bold ? '</strong>' : ''}`;
  }).join('');
}

// ---------------------------------------------------------------- Reading the plain text
type Part =
  | { kind: 'heading'; text: string } | { kind: 'list'; ordered: boolean; start: number; items: string[] }
  | { kind: 'image'; url: string; width: number; alt: string; href: string } | { kind: 'button'; label: string; url: string }
  | { kind: 'p' | 'greeting' | 'signoff'; lines: string[] }
  | { kind: 'rule' }
  | { kind: 'quote'; attribution: string; lines: string[] };

const SIGNOFF = /^(best( regards| wishes)?|kind regards|warm regards|warmly|regards|sincerely|yours sincerely|many thanks|thanks|thank you|with thanks|cordialement|bien cordialement|bien à vous|sincères salutations|merci|avec mes remerciements|مع (أطيب|خالص) التحيات|مع التحية|تحياتي|تحياتنا|مع الشكر|شكرًا|شكرا)\s*[,،.!]?$/i;
const isQuote = (l: string) => /^>/.test(l);
const isRule = (l: string) => /^\s*-{3,}\s*$/.test(l);
/** "On 29 Nov 2026, Amina wrote:" and the like: one line ending with a colon. */
const isAttribution = (l: string) => l.trim().length <= 200 && /[:：]\s*$/.test(l) && !isQuote(l);

/** Plain text → paragraphs, a greeting, a sign-off, "---" rules and quoted messages ("---" just before a quote is dropped). */
export function parseBody(text: string): Part[] {
  const blocks = text.replace(/\r\n?/g, '\n').trim().split(/\n{2,}/).map((b) => b.split('\n'));
  const parts: Part[] = [];
  blocks.forEach((raw, i) => {
    let lines = raw;
    const quoteAhead = (ls: string[]) => ls.length > 0 && (isQuote(ls[0]) || (isAttribution(ls[0]) && ls.slice(1).length > 0 && ls.slice(1).every(isQuote)));
    // a rule line at the top of a block that goes on with a quote, or a rule block followed by a quote block: no visible rule
    if (lines.length > 1 && isRule(lines[0]) && quoteAhead(lines.slice(1))) lines = lines.slice(1);
    else if (lines.length === 1 && isRule(lines[0])) {
      if (!quoteAhead(blocks[i + 1] ?? [])) parts.push({ kind: 'rule' });
      return;
    }
    const q = lines.findIndex(isQuote);
    if (q >= 0 && lines.slice(q).every(isQuote)) {
      const head = lines.slice(0, q);
      const attribution = head.length && isAttribution(head[head.length - 1]) ? head.pop()! : '';
      if (head.length) parts.push({ kind: 'p', lines: head });
      const body = lines.slice(q).map((l) => l.replace(/^>\s?/, ''));
      const prev = parts[parts.length - 1];
      if (prev?.kind === 'quote' && !attribution) prev.lines.push('', ...body);     // a quote split by a blank line stays one block
      else parts.push({ kind: 'quote', attribution, lines: body });
      return;
    }
    if (i === 0 && lines.length === 1 && lines[0].trim().length <= 80 && /[,،]\s*$/.test(lines[0])) parts.push({ kind: 'greeting', lines });
    else if (lines.length >= 1 && lines.length <= 4 && SIGNOFF.test(lines[0].trim())) parts.push({ kind: 'signoff', lines });
    else parts.push({ kind: 'p', lines });
  });
  return parts;
}

/** A body with markup → the same parts, with its headings, lists, pictures and buttons where they were written. */
function parseRich(body: string, rich: NonNullable<EmailContent['rich']>): Part[] {
  const out: Part[] = [];
  chunks(body).forEach((c, i) => {
    if (c.kind === 'text') out.push(...parseBody(c.text).map((p) => (p.kind === 'greeting' && i > 0 ? { ...p, kind: 'p' as const } : p)));
    else if (c.kind === 'image') { const m = rich.image(c.id); if (m) out.push({ kind: 'image', ...m, alt: c.alt, href: okHref(c.href) ? c.href : '' }); }
    else if (c.kind === 'button') { const f = formOf(c.target), url = f ? rich.form(f) : safeUrl(c.target); if (url) out.push({ kind: 'button', label: c.label, url }); }
    else out.push(c);
  });
  return out;
}

/** The inbox preview line when none is given: the first sentence(s) of the text, after the greeting. */
function autoPreheader(parts: Part[], rich: boolean) {
  const first = parts.find((p) => p.kind === 'p') as { lines: string[] } | undefined;
  const s = (rich ? plain(first?.lines.join(' ') ?? '') : first?.lines.join(' ') ?? '').replace(/https:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  if (s.length <= 140) return s;
  const cut = s.slice(0, 140);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 100))}…`;
}

// ---------------------------------------------------------------- HTML
const P = (style: string) => `margin:0 0 18px;font-size:16px;line-height:26px;color:${TEXT};${style}`;

const buttonHtml = (label: string, url: string, font: string, rtl: boolean) => `<table role="presentation" class="e-btnt" cellpadding="0" cellspacing="0" border="0" style="margin:10px 0 28px"><tr><td class="e-btn" align="center" bgcolor="${INK}" style="border-radius:10px;background:${INK};mso-padding-alt:14px 28px"><a href="${esc(url)}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${font};font-size:15px;font-weight:600;line-height:20px;color:#FFFFFF;text-decoration:none;border-radius:10px">${esc(label)}&nbsp;&nbsp;${rtl ? '&larr;' : '&rarr;'}</a></td></tr></table>`;

function bodyHtml(parts: Part[], start: string, rtl: boolean, rich = false) {
  const t = (l: string, color = INK) => (rich ? inlineRich(l, color, rtl) : inline(l, color, rtl)), font = rtl ? FONT_AR : FONT;
  return parts.map((p) => {
    switch (p.kind) {
      case 'greeting': return `<p class="e-ink" style="${P(`color:${INK};font-weight:600`)}">${t(p.lines[0])}</p>`;
      case 'signoff': return `<p class="e-tx" style="${P('margin-top:26px')}">${t(p.lines[0])}${p.lines.length > 1 ? `<br><span class="e-ink" style="color:${INK};font-weight:600">${p.lines.slice(1).map((l) => t(l)).join('<br>')}</span>` : ''}</p>`;
      case 'heading': return `<h2 class="e-ink" style="margin:10px 0 12px;font-family:${font};font-size:20px;line-height:27px;font-weight:700;letter-spacing:${rtl ? '0' : '-0.01em'};color:${INK};text-align:${start}">${t(p.text)}</h2>`;
      case 'list': { const tag = p.ordered ? 'ol' : 'ul'; return `<${tag}${p.ordered && p.start !== 1 ? ` start="${p.start}"` : ''} class="e-tx" style="${P(`padding:0;padding-${start}:26px`)}">${p.items.map((x) => `<li style="margin:0 0 8px">${x.split('\n').map((l) => t(l)).join('<br>')}</li>`).join('')}</${tag}>`; }
      case 'image': { const img = `<img src="${esc(p.url)}" width="${p.width}" alt="${esc(p.alt)}" style="display:block;width:100%;max-width:${p.width}px;height:auto;border:0;outline:none;border-radius:12px">`;
        return `<div style="margin:6px 0 24px">${p.href ? `<a href="${esc(p.href)}" target="_blank" style="text-decoration:none">${img}</a>` : img}</div>`; }
      case 'button': return buttonHtml(p.label, p.url, font, rtl);
      case 'rule': return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 26px"><tr><td class="e-line" height="1" style="height:1px;line-height:1px;font-size:1px;background:${LINE}">&nbsp;</td></tr></table>`;
      case 'quote': {
        const lines = p.lines.map((l) => (l.trim() ? t(l, MUTED) : '')).join('<br>').replace(/^(<br>)+|(<br>)+$/g, '');
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:30px 0 8px"><tr><td style="padding:0">
${p.attribution ? `<p class="e-mu" style="margin:0 0 10px;font-size:13px;line-height:20px;color:${MUTED}">${t(p.attribution, MUTED)}</p>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="e-quote e-mu" style="border-${start}:2px solid ${RULE};padding-${start}:16px;font-size:14px;line-height:22px;color:${MUTED}">${lines || '&nbsp;'}</td></tr></table>
</td></tr></table>`;
      }
      default: return `<p class="e-tx" style="${P('')}">${p.lines.map((l) => t(l)).join('<br>')}</p>`;
    }
  }).join('\n');
}

const DARK = `
:root{color-scheme:light dark;supported-color-schemes:light dark}`;
const DARK_MEDIA = `
@media (prefers-color-scheme:dark){
.e-bg{background:#0C0A09!important}
.e-card{background:#1C1917!important;border-color:#292524!important}
.e-foot{background:#161412!important;border-color:#292524!important}
.e-ink{color:#FAFAF9!important}.e-tx{color:#D6D3D1!important}.e-mu{color:#A8A29E!important}
.e-line{background:#292524!important;border-color:#292524!important}.e-quote{border-color:#44403C!important}
.e-panel{background:#292524!important;border-color:#44403C!important}
.e-chip{background:#292524!important;border-color:#44403C!important;color:#FAFAF9!important}
.e-btn{background:#FAFAF9!important}.e-btn a{color:#0C0A09!important}
.e-ink a,.e-tx a{color:#FAFAF9!important}.e-mu a{color:#A8A29E!important}
.e-logo{display:none!important}.e-logod{display:block!important;max-height:none!important;overflow:visible!important}
}`;
// Outlook.com dark mode; its own block, since Gmail drops a whole <style> block with attribute selectors in it
const DARK_OUTLOOK = `
[data-ogsb] .e-bg{background:#0C0A09!important}[data-ogsb] .e-card{background:#1C1917!important}[data-ogsb] .e-panel{background:#292524!important}
[data-ogsb] .e-foot{background:#161412!important}[data-ogsb] .e-chip{background:#292524!important}[data-ogsc] .e-chip{color:#FAFAF9!important}
[data-ogsc] .e-ink{color:#FAFAF9!important}[data-ogsc] .e-tx{color:#D6D3D1!important}[data-ogsc] .e-mu{color:#A8A29E!important}
[data-ogsb] .e-btn{background:#FAFAF9!important}[data-ogsc] .e-btn a{color:#0C0A09!important}`;

const MOBILE = `
@media only screen and (max-width:620px){
.e-outer{padding:0!important}
.e-card{border-radius:0!important;border-left:0!important;border-right:0!important}
.e-pad{padding-left:24px!important;padding-right:24px!important}
.e-h1{font-size:22px!important;line-height:29px!important}
.e-btnt{width:100%!important}.e-btn a{display:block!important;text-align:center!important}
.e-dl,.e-dv{display:block!important;width:100%!important;padding:0!important}.e-dv{padding-bottom:10px!important}
.e-col{display:block!important;width:100%!important;padding:20px 0 0!important}
}`;

export function renderEmail(c: EmailContent, b: Brand, d: Design): { html: string; text: string } {
  const url = (p = '') => b.siteUrl + p;
  const btnUrl = c.button ? safeUrl(c.button.url) : '';
  const rows = (c.details?.rows ?? []).filter((r) => r.label.trim() || r.value.trim());
  const year = new Date().getFullYear();
  const lang = c.lang ?? 'en';
  const rtl = lang === 'ar';
  const start = rtl ? 'right' : 'left';
  const dirAttr = rtl ? ' dir="rtl"' : '';
  const font = rtl ? FONT_AR : FONT;
  const t = (s: string, color = INK) => inline(s, color, rtl);
  const parts = c.rich ? parseRich(c.body, c.rich) : parseBody(c.body);
  const preheader = (c.preheader?.trim() || autoPreheader(parts, !!c.rich)).slice(0, 150);
  const note = noteFor(d.footerNote, lang);
  const social = d.showSocial ? b.social.filter((s) => safeUrl(s.url)) : [];
  const offices = d.showContact ? (b.offices ?? []).filter((o) => o.text.trim()) : [];
  const unsubUrl = c.unsubscribe ? safeUrl(c.unsubscribe.url) || (/^http:\/\/localhost[:/]/.test(c.unsubscribe.url) ? c.unsubscribe.url : '') : '';
  const host = b.siteUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const small = (inner: string, margin = '0 0 8px', extra = '') => `<p class="e-mu" style="margin:${margin};font-family:${font};font-size:12px;line-height:19px;color:${SOFT}${extra}">${inner}</p>`;
  const cap = (s: string, margin = '0 0 6px') => `<p class="e-mu" style="margin:${margin};font-family:${font};font-size:11px;line-height:16px;font-weight:700;letter-spacing:${rtl ? '0' : '0.08em'};text-transform:uppercase;color:${MUTED}">${esc(s)}</p>`;

  const afcd = `<a href="${esc(url())}" style="text-decoration:none;display:inline-block">`
    + `<img class="e-logo" src="${esc(b.logoUrl)}" width="168" height="35" alt="${esc(b.siteName)}" style="display:block;border:0;outline:none;width:168px;height:35px;max-width:168px">`
    + (b.logoDarkUrl ? `<!--[if !mso]><!--><div class="e-logod" style="display:none;max-height:0;overflow:hidden;mso-hide:all"><img src="${esc(b.logoDarkUrl)}" width="168" height="35" alt="${esc(b.siteName)}" style="display:block;border:0;outline:none;width:168px;height:35px"></div><!--<![endif]-->` : '')
    + '</a>';
  // the programme's logo at the other end of the row, on white so it also reads in dark mode
  const pl = c.programmeLogo, plw = pl ? Math.round(Math.min(168, 48 / pl.ratio)) : 0;
  const logo = pl ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle">${afcd}</td><td valign="middle" align="${rtl ? 'left' : 'right'}" style="padding-${rtl ? 'right' : 'left'}:16px"><img src="${esc(pl.url)}" width="${plw}" height="${Math.round(plw * pl.ratio)}" alt="${esc(pl.alt)}" style="display:inline-block;border:0;outline:none;width:${plw}px;max-width:100%;height:auto;background:#FFFFFF;border-radius:4px"></td></tr></table>` : afcd;

  const stripe = `<table role="presentation" dir="ltr" width="100%" cellpadding="0" cellspacing="0" border="0" style="direction:ltr;table-layout:fixed"><tr>${STRIPE.map((col) => `<td height="4" bgcolor="${col}" style="height:4px;line-height:4px;font-size:1px;background:${col}">&nbsp;</td>`).join('')}</tr></table>`;

  const button = btnUrl ? buttonHtml(c.button!.label, btnUrl, font, rtl) : '';

  const imgUrl = c.image ? safeUrl(c.image.url) : '';
  const picture = imgUrl ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px"><tr><td align="center" style="padding:16px;background:#FFFFFF;border:1px solid ${LINE};border-radius:12px"><img src="${esc(imgUrl)}" width="${c.image!.width}" height="${c.image!.width}" alt="${esc(c.image!.alt)}" style="display:block;border:0;outline:none;width:${c.image!.width}px;height:${c.image!.width}px">${c.image!.caption ? `<p class="e-mu" style="margin:10px 0 0;font-family:${font};font-size:12px;line-height:16px;color:${MUTED};text-align:center">${esc(c.image!.caption)}</p>` : ''}</td></tr></table>` : '';
  const details = rows.length || c.details?.title?.trim() ? `<table role="presentation" class="e-panel" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 28px;background:${PANEL};border:1px solid ${LINE};border-radius:12px"><tr><td style="padding:20px 22px 12px">
${c.details?.title?.trim() ? `<p class="e-mu" style="margin:0 0 14px;font-size:12px;line-height:16px;font-weight:600;letter-spacing:${rtl ? '0' : '0.06em'};text-transform:uppercase;color:${MUTED}">${esc(c.details.title.trim())}</p>` : ''}
${rows.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.map((r) => r.label.trim()
    ? `<tr><td class="e-dl e-mu" valign="top" width="38%" style="padding:0 12px 10px 0;${rtl ? 'padding:0 0 10px 12px;' : ''}font-size:14px;line-height:21px;color:${MUTED};text-align:${start}">${esc(r.label.trim())}</td><td class="e-dv e-ink" valign="top" style="padding:0 0 10px;font-size:14px;line-height:21px;font-weight:600;color:${INK};text-align:${start}">${t(r.value)}</td></tr>`
    : `<tr><td colspan="2" class="e-tx" style="padding:0 0 10px;font-size:14px;line-height:21px;color:${TEXT};text-align:${start}">${t(r.value)}</td></tr>`).join('')}</table>` : ''}
</td></tr></table>` : '';

  const signature = c.signature?.trim() ? (() => {
    const ls = c.signature!.trim().split('\n');
    return `<p class="e-tx" style="${P('margin:8px 0 0')}">${ls.length > 1 && SIGNOFF.test(ls[0].trim())
      ? `${t(ls[0])}<br><span class="e-ink" style="color:${INK};font-weight:600">${ls.slice(1).map((l) => t(l)).join('<br>')}</span>`
      : ls.map((l) => t(l)).join('<br>')}</p>`;
  })() : '';

  // footer panel in the card: website, social profiles, the two offices side by side (stacked on phones)
  const chip = (s: { label: string; url: string }) => `<a href="${esc(safeUrl(s.url))}" target="_blank" class="e-chip" style="display:inline-block;padding:6px 12px;margin:0 0 8px;border:1px solid ${LINE};border-radius:999px;background:#FFFFFF;font-family:${FONT};font-size:12px;line-height:16px;font-weight:600;color:${INK};text-decoration:none">${esc(s.label)}</a>`;
  const office = (o: Office, i: number) => {
    const gap = i === 0 ? (rtl ? '20px 0 0 16px' : '20px 16px 0 0') : (rtl ? '20px 16px 0 0' : '20px 0 0 16px');
    return `<td class="e-col" valign="top" width="${offices.length > 1 ? '50%' : '100%'}" style="padding:${offices.length > 1 ? gap : '20px 0 0'};text-align:${start}">${cap(o.label[lang] ?? o.label.en)}<p class="e-tx" dir="ltr" style="margin:0;font-family:${FONT};font-size:13px;line-height:20px;color:${TEXT};text-align:${start}">${esc(o.text.trim())}</p></td>`;
  };
  // name, then website · email · phone (email and phone follow the design's showContact, like the offices)
  const link = (href: string, label: string) => `<a href="${esc(href)}" target="_blank" class="e-tx" dir="ltr" style="color:${TEXT};text-decoration:none;white-space:nowrap;unicode-bidi:isolate">${esc(label)}</a>`;
  const reach = [link(url(), host),
    d.showContact && b.email.trim() ? link(`mailto:${b.email.trim()}`, b.email.trim()) : '',
    d.showContact && b.phone.trim() ? link(`tel:${b.phone.replace(/[^\d+]/g, '')}`, b.phone.trim()) : ''].filter(Boolean);
  const sep = `<span class="e-mu" style="color:${SOFT}">&nbsp;&nbsp;· </span> `;   // an ordinary space after the dot: the line can wrap on a phone
  const footPanel = `<tr><td class="e-foot e-pad" bgcolor="${PANEL}" style="padding:28px 44px ${offices.length ? '30px' : '20px'};background:${PANEL};border-top:1px solid ${LINE};font-family:${font};text-align:${start}">
<p class="e-ink" style="margin:0 0 6px;font-family:${font};font-size:16px;line-height:22px;font-weight:700;color:${INK};text-align:${start}">${esc(b.siteName)}</p>
<p class="e-tx" style="margin:0 0 ${social.length || offices.length ? '20px' : '0'};font-family:${FONT};font-size:13px;line-height:22px;color:${TEXT};text-align:${start}">${reach.join(sep)}</p>
${social.length ? `${cap(FOLLOW[lang])}<p style="margin:4px 0 ${offices.length ? '12px' : '0'};line-height:36px;text-align:${start}">${social.map(chip).join('&nbsp;&nbsp;')}</p>` : ''}
${offices.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="e-line" style="border-top:1px solid ${LINE}"><tr>${offices.map(office).join('')}</tr></table>` : ''}
</td></tr>`;

  const below = [
    note ? small(t(note, SOFT), '0 auto 8px', ';max-width:460px') : '',
    unsubUrl ? small(`${esc(c.unsubscribe!.text)} <a href="${esc(unsubUrl)}" class="e-mu" style="color:${MUTED};text-decoration:underline">${esc(c.unsubscribe!.label)}</a>`) : '',
    small(`<span dir="ltr">© ${year} ${esc(b.siteName)}</span>`, '0'),
  ].filter(Boolean).join('\n');

  const html = `<!doctype html>
<html lang="${lang}"${dirAttr} xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
<title>${esc(c.subject)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><style>table,td,p,a,span{font-family:Arial,sans-serif!important}</style><![endif]-->
<style>body{margin:0;padding:0;width:100%!important}img{-ms-interpolation-mode:bicubic}a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}${MOBILE}</style>
<style>${DARK}${DARK_MEDIA}</style>
<style>${DARK_OUTLOOK}</style></head>
<body class="e-bg" style="margin:0;padding:0;background:${CANVAS};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%"${dirAttr}>
${preheader ? `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;color:transparent">${esc(preheader)}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>` : ''}
<table role="presentation" class="e-bg" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${CANVAS}" style="background:${CANVAS}"${dirAttr}><tr><td class="e-outer" align="center" style="padding:40px 12px 28px">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td><![endif]-->
<table role="presentation" class="e-card" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#FFFFFF"${dirAttr} style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid ${LINE};border-radius:16px;overflow:hidden;font-family:${font};direction:${rtl ? 'rtl' : 'ltr'};text-align:${start}">
<tr><td style="padding:0">${stripe}</td></tr>
<tr><td class="e-pad" align="${start}" style="padding:30px 44px 0">${logo}</td></tr>
<tr><td class="e-pad" style="padding:34px 44px 8px;font-family:${font};text-align:${start}">
${c.heading?.trim() ? `<h1 class="e-ink e-h1" style="margin:0 0 20px;font-family:${font};font-size:24px;line-height:31px;font-weight:700;letter-spacing:${rtl ? '0' : '-0.02em'};color:${INK}">${esc(c.heading.trim())}</h1>` : ''}
${bodyHtml(parts.filter((p) => p.kind !== 'quote'), start, rtl, !!c.rich)}
${button}
${picture}
${details}
${signature}
${bodyHtml(parts.filter((p) => p.kind === 'quote'), start, rtl, !!c.rich)}
</td></tr>
<tr><td style="height:28px;line-height:28px;font-size:1px">&nbsp;</td></tr>
${footPanel}
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"${dirAttr} style="width:100%;max-width:600px;font-family:${font}"><tr><td class="e-pad" align="center" style="padding:22px 44px 0;text-align:center">
${below}
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;

  const text = [
    c.heading ?? '', c.rich ? plain(c.body, c.rich.form) : c.body.trim(),
    btnUrl ? `${c.button!.label}: ${btnUrl}` : '',
    rows.length || c.details?.title ? [c.details?.title ?? '', ...rows.map((r) => (r.label.trim() ? `${r.label.trim()}: ${r.value}` : r.value))].filter(Boolean).join('\n') : '',
    c.signature?.trim() ?? '',
    ['--', b.siteName, b.siteUrl, d.showContact ? [b.email, b.phone].map((x) => x.trim()).filter(Boolean).join(' · ') : '', social.map((s) => `${s.label}: ${s.url}`).join('\n'),
      offices.map((o) => `${o.label[lang] ?? o.label.en}: ${o.text.trim()}`).join('\n'), note,
      unsubUrl ? `${c.unsubscribe!.text} ${c.unsubscribe!.label}: ${unsubUrl}` : ''].filter(Boolean).join('\n'),
  ].filter((x) => x.trim()).join('\n\n');
  return { html, text };
}

/** The organisation's details from Settings (General, Contact & social), as saved in Studio, with the fixed email footer. */
export async function brand(db: DB): Promise<Brand> {
  const s = await loadRows(db);
  const g = s.general.draft, c = s.contact.draft;
  const siteUrl = /\/$/.test(g.canonicalUrl) ? g.canonicalUrl : `${g.canonicalUrl}/`;
  return {
    siteName: g.siteName, siteUrl, logoUrl: `${siteUrl}assets/brand/afcd-logo.png`, logoDarkUrl: `${siteUrl}assets/brand/afcd-logo-white.png`,
    email: c.generalEmail, phone: c.phone, social: SOCIAL, offices: OFFICES,
  };
}

/** A message ready for deliver(): the branded HTML and its text version, or text only when branding is off.
 *  `vars` fill the design's signature and footer note (sender_name, organization, today…); a given `signature` wins. */
export async function compose(db: DB, c: EmailContent, vars: Record<string, string> = {}): Promise<{ text: string; html?: string }> {
  const d0 = await loadDesign(db);
  const d: Design = { ...d0, footerNote: fillVars(d0.footerNote, vars) };
  const msg: EmailContent = { ...c, signature: c.signature ?? fillVars(d0.signature, vars) };
  if (!d.branded) {
    const text = [msg.heading ?? '', msg.rich ? plain(msg.body, msg.rich.form) : msg.body.trim(), msg.button && safeUrl(msg.button.url) ? `${msg.button.label}: ${safeUrl(msg.button.url)}` : '',
      msg.details ? [msg.details.title ?? '', ...msg.details.rows.map((r) => (r.label ? `${r.label}: ${r.value}` : r.value))].filter(Boolean).join('\n') : '', msg.signature ?? '',
      msg.unsubscribe ? `--\n${msg.unsubscribe.text} ${msg.unsubscribe.label}: ${msg.unsubscribe.url}` : ''].filter((x) => x.trim()).join('\n\n');
    return { text };
  }
  return renderEmail(msg, await brand(db), d);
}
