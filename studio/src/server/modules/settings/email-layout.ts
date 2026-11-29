// Branded email layout for everything Studio sends (Inbox replies, Apply emails, password links, notices, newsletters).
// One table-based, inline-styled design in the website's monochrome style that renders the same in Gmail, Outlook,
// Apple Mail and on phones: a compact logo header, an optional heading, the text (with its greeting, sign-off and any
// quoted original message recognised and set apart), an optional black button and details card, a sign-off, and a light
// footer under the card with contact details, social links, the reason line and an unsubscribe link when there is one.
// Arabic is laid out right to left. Apple Mail / iOS Mail / Outlook.com get a dark version; other clients keep it light.
// Every message also gets a plain-text version and a preview line. All values are escaped; links must be https:// or mailto:.
import type { DB } from '../../db/client.ts';
import { loadRows } from './service.ts';
import { design as loadDesign, fillVars, DESIGN_DEFAULTS, type Design } from './templates.ts';

export type Brand = {
  siteName: string; siteUrl: string; logoUrl: string;
  logoDarkUrl?: string;                                    // white logo for dark mode (where the client supports it)
  email: string; phone: string; social: { label: string; url: string }[];
};
export type EmailContent = {
  subject: string;
  body: string;                                            // plain text; blank lines separate paragraphs, "> " lines are quoted
  heading?: string; preheader?: string;
  button?: { label: string; url: string } | null;
  details?: { title?: string; rows: { label: string; value: string }[] } | null;
  signature?: string;                                      // already filled in; plain text
  lang?: 'en' | 'fr' | 'ar';                               // html lang; 'ar' is laid out right to left
  unsubscribe?: { url: string; text: string; label: string } | null;   // mailing list: footer line with the person's own link
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const safeUrl = (u: string) => (/^(https:\/\/|mailto:)[^\s"'<>]+$/i.test(u.trim()) ? u.trim() : '');

// Website tokens: stone greys, black primary. Inter when the reader has it, else the system font (never a web font).
const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const FONT_AR = "-apple-system,BlinkMacSystemFont,'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif";
const INK = '#0C0A09', TEXT = '#44403C', MUTED = '#78716C', SOFT = '#A8A29E', LINE = '#E7E5E4', RULE = '#D6D3D1', CANVAS = '#F5F5F4', PANEL = '#FAFAF9';

/** The default footer note, in the email's language (a note the team wrote themselves is used as it is). */
const DEFAULT_NOTE: Record<'fr' | 'ar', string> = {
  fr: 'Vous recevez cet e-mail parce que vous nous avez contactés ou que vous travaillez avec nous. Répondez à cet e-mail pour joindre notre équipe.',
  ar: 'تصلك هذه الرسالة لأنك تواصلت معنا أو تعمل معنا. يمكنك الرد على هذه الرسالة للتواصل مع فريقنا.',
};
const noteFor = (note: string, lang: EmailContent['lang']) => (lang && lang !== 'en' && note.trim() === DESIGN_DEFAULTS.footerNote ? DEFAULT_NOTE[lang] : note.trim());

/** Escaped text with https links made clickable. */
function inline(s: string, color = INK) {
  return esc(s).replace(/https:\/\/[^\s<>&"']+(?:&amp;[^\s<>&"']+)*/g, (u) => {
    const trail = u.match(/[.,;:!?)]+$/)?.[0] ?? '';
    const href = u.slice(0, u.length - trail.length);
    return `<a href="${href}" style="color:${color};text-decoration:underline;word-break:break-all">${href}</a>${trail}`;
  });
}

// ---------------------------------------------------------------- Reading the plain text
type Part =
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

/** The inbox preview line when none is given: the first sentence(s) of the text, after the greeting. */
function autoPreheader(parts: Part[]) {
  const first = parts.find((p) => p.kind === 'p') as { lines: string[] } | undefined;
  const s = (first?.lines.join(' ') ?? '').replace(/https:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  if (s.length <= 140) return s;
  const cut = s.slice(0, 140);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 100))}…`;
}

// ---------------------------------------------------------------- HTML
const P = (style: string) => `margin:0 0 18px;font-size:16px;line-height:26px;color:${TEXT};${style}`;

function bodyHtml(parts: Part[], start: string) {
  return parts.map((p) => {
    switch (p.kind) {
      case 'greeting': return `<p class="e-ink" style="${P(`color:${INK};font-weight:600`)}">${inline(p.lines[0])}</p>`;
      case 'signoff': return `<p class="e-tx" style="${P('margin-top:26px')}">${inline(p.lines[0])}${p.lines.length > 1 ? `<br><span class="e-ink" style="color:${INK};font-weight:600">${p.lines.slice(1).map((l) => inline(l)).join('<br>')}</span>` : ''}</p>`;
      case 'rule': return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 26px"><tr><td class="e-line" height="1" style="height:1px;line-height:1px;font-size:1px;background:${LINE}">&nbsp;</td></tr></table>`;
      case 'quote': {
        const lines = p.lines.map((l) => (l.trim() ? inline(l, MUTED) : '')).join('<br>').replace(/^(<br>)+|(<br>)+$/g, '');
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:30px 0 8px"><tr><td style="padding:0">
${p.attribution ? `<p class="e-mu" style="margin:0 0 10px;font-size:13px;line-height:20px;color:${MUTED}">${inline(p.attribution, MUTED)}</p>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="e-quote e-mu" style="border-${start}:2px solid ${RULE};padding-${start}:16px;font-size:14px;line-height:22px;color:${MUTED}">${lines || '&nbsp;'}</td></tr></table>
</td></tr></table>`;
      }
      default: return `<p class="e-tx" style="${P('')}">${p.lines.map((l) => inline(l)).join('<br>')}</p>`;
    }
  }).join('\n');
}

const DARK = `
:root{color-scheme:light dark;supported-color-schemes:light dark}`;
const DARK_MEDIA = `
@media (prefers-color-scheme:dark){
.e-bg{background:#0C0A09!important}
.e-card{background:#1C1917!important;border-color:#292524!important}
.e-ink{color:#FAFAF9!important}.e-tx{color:#D6D3D1!important}.e-mu{color:#A8A29E!important}
.e-line{background:#292524!important}.e-quote{border-color:#44403C!important}
.e-panel{background:#292524!important;border-color:#44403C!important}
.e-btn{background:#FAFAF9!important}.e-btn a{color:#0C0A09!important}
.e-ink a,.e-tx a{color:#FAFAF9!important}.e-mu a{color:#A8A29E!important}
.e-logo{display:none!important}.e-logod{display:block!important;max-height:none!important;overflow:visible!important}
}`;
// Outlook.com dark mode; its own block, since Gmail drops a whole <style> block with attribute selectors in it
const DARK_OUTLOOK = `
[data-ogsb] .e-bg{background:#0C0A09!important}[data-ogsb] .e-card{background:#1C1917!important}[data-ogsb] .e-panel{background:#292524!important}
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
  const parts = parseBody(c.body);
  const preheader = (c.preheader?.trim() || autoPreheader(parts)).slice(0, 150);
  const note = noteFor(d.footerNote, lang);
  const ltr = (s: string) => `<span dir="ltr" style="unicode-bidi:embed">${s}</span>`;
  const contact = [d.showContact && b.email ? ltr(`<a href="mailto:${esc(b.email)}" class="e-mu" style="color:${MUTED};text-decoration:none">${esc(b.email)}</a>`) : '',
    d.showContact && b.phone ? ltr(`<a href="tel:${esc(b.phone.replace(/[^\d+]/g, ''))}" class="e-mu" style="color:${MUTED};text-decoration:none">${esc(b.phone)}</a>`) : ''].filter(Boolean);
  const social = d.showSocial ? b.social.filter((s) => safeUrl(s.url)) : [];
  const unsubUrl = c.unsubscribe ? safeUrl(c.unsubscribe.url) || (/^http:\/\/localhost[:/]/.test(c.unsubscribe.url) ? c.unsubscribe.url : '') : '';
  const host = b.siteUrl.replace(/^https:\/\//, '').replace(/\/$/, '');
  const dot = `<span class="e-mu" style="color:${SOFT}">&nbsp;&nbsp;·&nbsp;&nbsp;</span>`;
  const small = (inner: string, color = MUTED, margin = '0 0 8px', extra = '') => `<p class="e-mu" style="margin:${margin};font-size:12px;line-height:19px;color:${color}${extra}">${inner}</p>`;

  const logo = `<a href="${esc(url())}" style="text-decoration:none;display:inline-block">`
    + `<img class="e-logo" src="${esc(b.logoUrl)}" width="168" height="35" alt="${esc(b.siteName)}" style="display:block;border:0;outline:none;width:168px;height:35px;max-width:168px">`
    + (b.logoDarkUrl ? `<!--[if !mso]><!--><div class="e-logod" style="display:none;max-height:0;overflow:hidden;mso-hide:all"><img src="${esc(b.logoDarkUrl)}" width="168" height="35" alt="${esc(b.siteName)}" style="display:block;border:0;outline:none;width:168px;height:35px"></div><!--<![endif]-->` : '')
    + '</a>';

  const button = btnUrl ? `<table role="presentation" class="e-btnt" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 28px"><tr><td class="e-btn" align="center" bgcolor="${INK}" style="border-radius:10px;background:${INK};mso-padding-alt:14px 26px"><a href="${esc(btnUrl)}" target="_blank" style="display:inline-block;padding:14px 26px;font-family:${font};font-size:15px;font-weight:600;line-height:20px;color:#FFFFFF;text-decoration:none;border-radius:10px">${esc(c.button!.label)}</a></td></tr></table>` : '';

  const details = rows.length || c.details?.title?.trim() ? `<table role="presentation" class="e-panel" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 28px;background:${PANEL};border:1px solid ${LINE};border-radius:12px"><tr><td style="padding:20px 22px 12px">
${c.details?.title?.trim() ? `<p class="e-mu" style="margin:0 0 14px;font-size:12px;line-height:16px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:${MUTED}">${esc(c.details.title.trim())}</p>` : ''}
${rows.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.map((r) => r.label.trim()
    ? `<tr><td class="e-dl e-mu" valign="top" width="38%" style="padding:0 12px 10px 0;${rtl ? 'padding:0 0 10px 12px;' : ''}font-size:14px;line-height:21px;color:${MUTED};text-align:${start}">${esc(r.label.trim())}</td><td class="e-dv e-ink" valign="top" style="padding:0 0 10px;font-size:14px;line-height:21px;font-weight:600;color:${INK};text-align:${start}">${inline(r.value)}</td></tr>`
    : `<tr><td colspan="2" class="e-tx" style="padding:0 0 10px;font-size:14px;line-height:21px;color:${TEXT};text-align:${start}">${inline(r.value)}</td></tr>`).join('')}</table>` : ''}
</td></tr></table>` : '';

  const signature = c.signature?.trim() ? (() => {
    const ls = c.signature!.trim().split('\n');
    return `<p class="e-tx" style="${P('margin:8px 0 0')}">${ls.length > 1 && SIGNOFF.test(ls[0].trim())
      ? `${inline(ls[0])}<br><span class="e-ink" style="color:${INK};font-weight:600">${ls.slice(1).map((l) => inline(l)).join('<br>')}</span>`
      : ls.map((l) => inline(l)).join('<br>')}</p>`;
  })() : '';

  const footer = [
    `<p class="e-ink" style="margin:0 0 6px;font-size:13px;line-height:20px;font-weight:600;color:${TEXT}">${esc(b.siteName)}</p>`,
    contact.length ? small(contact.join(dot)) : '',
    social.length ? small(social.map((s) => `<a href="${esc(safeUrl(s.url))}" class="e-mu" style="color:${MUTED};text-decoration:underline">${esc(s.label)}</a>`).join(dot)) : '',
    note ? small(inline(note, MUTED), SOFT, '14px auto 8px', ';max-width:440px') : '',
    unsubUrl ? small(`${esc(c.unsubscribe!.text)} <a href="${esc(unsubUrl)}" class="e-mu" style="color:${MUTED};text-decoration:underline">${esc(c.unsubscribe!.label)}</a>`) : '',
    small(`<a href="${esc(url())}" class="e-mu" style="color:${SOFT};text-decoration:none">${esc(host)}</a>${dot}© ${year} ${esc(b.siteName)}`, SOFT),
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
<table role="presentation" class="e-bg" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${CANVAS}" style="background:${CANVAS}"${dirAttr}><tr><td class="e-outer" align="center" style="padding:40px 12px 24px">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td><![endif]-->
<table role="presentation" class="e-card" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#FFFFFF"${dirAttr} style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid ${LINE};border-radius:16px;font-family:${font};direction:${rtl ? 'rtl' : 'ltr'};text-align:${start}">
<tr><td class="e-pad" align="${start}" style="padding:32px 44px 0">${logo}</td></tr>
<tr><td class="e-pad" style="padding:26px 44px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="e-line" height="1" style="height:1px;line-height:1px;font-size:1px;background:${LINE}">&nbsp;</td></tr></table></td></tr>
<tr><td class="e-pad" style="padding:32px 44px 36px;font-family:${font};text-align:${start}">
${c.heading?.trim() ? `<h1 class="e-ink e-h1" style="margin:0 0 20px;font-family:${font};font-size:24px;line-height:31px;font-weight:700;letter-spacing:${rtl ? '0' : '-0.02em'};color:${INK}">${esc(c.heading.trim())}</h1>` : ''}
${bodyHtml(parts.filter((p) => p.kind !== 'quote'), start)}
${button}
${details}
${signature}
${bodyHtml(parts.filter((p) => p.kind === 'quote'), start)}
</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"${dirAttr} style="width:100%;max-width:600px;font-family:${font}"><tr><td class="e-pad" align="center" style="padding:28px 44px 8px;text-align:center">
${footer}
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;

  const text = [
    c.heading ?? '', c.body.trim(),
    btnUrl ? `${c.button!.label}: ${btnUrl}` : '',
    rows.length || c.details?.title ? [c.details?.title ?? '', ...rows.map((r) => (r.label.trim() ? `${r.label.trim()}: ${r.value}` : r.value))].filter(Boolean).join('\n') : '',
    c.signature?.trim() ?? '',
    ['--', b.siteName, d.showContact ? [b.email, b.phone].filter(Boolean).join(' · ') : '', social.map((s) => `${s.label}: ${s.url}`).join('\n'), note, unsubUrl ? `${c.unsubscribe!.text} ${c.unsubscribe!.label}: ${unsubUrl}` : '', b.siteUrl].filter(Boolean).join('\n'),
  ].filter((x) => x.trim()).join('\n\n');
  return { html, text };
}

/** The organisation's details from Settings (General, Contact & social), as saved in Studio. */
export async function brand(db: DB): Promise<Brand> {
  const s = await loadRows(db);
  const g = s.general.draft, c = s.contact.draft;
  const siteUrl = /\/$/.test(g.canonicalUrl) ? g.canonicalUrl : `${g.canonicalUrl}/`;
  return {
    siteName: g.siteName, siteUrl, logoUrl: `${siteUrl}assets/brand/afcd-logo.png`, logoDarkUrl: `${siteUrl}assets/brand/afcd-logo-white.png`,
    email: c.generalEmail, phone: c.phone,
    social: [['Facebook', c.social.facebook], ['Instagram', c.social.instagram], ['LinkedIn', c.social.linkedin]].filter(([, u]) => u).map(([label, url]) => ({ label, url })),
  };
}

/** A message ready for deliver(): the branded HTML and its text version, or text only when branding is off.
 *  `vars` fill the design's signature and footer note (sender_name, organization, today…); a given `signature` wins. */
export async function compose(db: DB, c: EmailContent, vars: Record<string, string> = {}): Promise<{ text: string; html?: string }> {
  const d0 = await loadDesign(db);
  const d: Design = { ...d0, footerNote: fillVars(d0.footerNote, vars) };
  const msg: EmailContent = { ...c, signature: c.signature ?? fillVars(d0.signature, vars) };
  if (!d.branded) {
    const text = [msg.heading ?? '', msg.body.trim(), msg.button && safeUrl(msg.button.url) ? `${msg.button.label}: ${safeUrl(msg.button.url)}` : '',
      msg.details ? [msg.details.title ?? '', ...msg.details.rows.map((r) => (r.label ? `${r.label}: ${r.value}` : r.value))].filter(Boolean).join('\n') : '', msg.signature ?? '',
      msg.unsubscribe ? `--\n${msg.unsubscribe.text} ${msg.unsubscribe.label}: ${msg.unsubscribe.url}` : ''].filter((x) => x.trim()).join('\n\n');
    return { text };
  }
  return renderEmail(msg, await brand(db), d);
}
