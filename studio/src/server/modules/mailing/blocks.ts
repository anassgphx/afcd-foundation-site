// Newsletter blocks: the building pieces of a campaign (heading, text, image, button, divider, text + image, quote, and
// cards inserted from the website). Rendered into the body of Studio's branded email layout (settings/email-layout.ts)
// as email-safe HTML: tables, inline styles, no web fonts, images as JPEG from Studio (/mail/v1/img, see images.ts)
// because Outlook does not show the website's WebP files. Two-column blocks use "hybrid" columns that stack on phones
// without media queries. Every text is escaped; links must be https:// (or mailto:). Each block also has a plain-text
// version for the text part of the email.
import { z } from 'zod';

export const BLOCK_TYPES = ['heading', 'text', 'image', 'button', 'divider', 'columns', 'quote', 'card'] as const;
export const CARD_SOURCES = ['news', 'event', 'call', 'opportunity', 'publication'] as const;
export type CardSource = (typeof CARD_SOURCES)[number];

const id = z.string().regex(/^[\w-]{1,40}$/).catch(() => Math.random().toString(36).slice(2, 10));
const line = (max: number) => z.string().max(max).transform((v) => v.replace(/[\r\n]+/g, ' ').trim()).catch('');
const para = (max: number) => z.string().max(max).transform((v) => v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()).catch('');
const url = z.string().max(500).transform((v) => v.trim()).catch('');
const media = z.string().uuid().nullable().catch(null);

export const blockSchema = z.discriminatedUnion('type', [
  z.object({ id, type: z.literal('heading'), text: line(200).default('') }),
  z.object({ id, type: z.literal('text'), text: para(8000).default('') }),
  z.object({ id, type: z.literal('image'), mediaId: media.default(null), alt: line(250).default(''), caption: line(300).default(''), href: url.default('') }),
  z.object({ id, type: z.literal('button'), label: line(60).default(''), url: url.default('') }),
  z.object({ id, type: z.literal('divider') }),
  z.object({ id, type: z.literal('columns'), text: para(3000).default(''), mediaId: media.default(null), alt: line(250).default(''), side: z.enum(['left', 'right']).catch('left').default('left') }),
  z.object({ id, type: z.literal('quote'), text: para(1500).default(''), cite: line(200).default('') }),
  z.object({
    id, type: z.literal('card'), source: z.enum(CARD_SOURCES).catch('news'), refId: z.string().max(80).catch('').default(''),
    title: line(200).default(''), text: para(600).default(''), meta: line(120).default(''), url: url.default(''),
    mediaId: media.default(null), alt: line(250).default(''), cta: line(60).default(''), layout: z.enum(['full', 'compact']).catch('compact').default('compact'),
  }),
]);
export type Block = z.infer<typeof blockSchema>;
export const blocksSchema = z.array(blockSchema).max(60, 'Keep it to 60 blocks.');

export const okUrl = (u: string) => /^(https:\/\/|mailto:)[^\s"'<>]+$/i.test(u.trim());

// ---------------------------------------------------------------- Inline text: **bold**, *italic*, [label](https://…)
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const LINK = /\[([^\]\n]{1,200})\]\(((?:https:\/\/|mailto:)[^\s)<>"']{1,500})\)/g;

/** Links written in a text, for the pre-send check. */
export function textLinks(text: string) {
  const out: { label: string; url: string }[] = [];
  for (const m of text.matchAll(/\[([^\]\n]{1,200})\]\(([^)\s]{0,500})\)/g)) out.push({ label: m[1], url: m[2] });
  return out;
}

export function inlineHtml(text: string, linkColor: string) {
  const links: string[] = [];
  let s = text.replace(LINK, (_m, label: string, href: string) => { links.push(`<a href="${esc(href)}" target="_blank" style="color:${linkColor};text-decoration:underline">${esc(label)}</a>`); return `\u0000${links.length - 1}\u0000`; });
  s = esc(s)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => links[Number(i)]);
  return s;
}
export const inlineText = (text: string) => text.replace(LINK, (_m, label: string, href: string) => `${label} (${href})`).replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2');

// ---------------------------------------------------------------- Rendering
export type RenderCtx = {
  lang: 'en' | 'fr' | 'ar';
  img: (mediaId: string, width: number) => string;   // absolute URL of a JPEG of that image
  readMore: string;                                    // "Read more" in the email's language
};
const INK = '#0C0A09', TEXT = '#44403C', MUTED = '#6B6560', LINE = '#E7E5E4', PANEL = '#FAFAF9', RULE = '#D6D3D1';
const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const FONT_AR = "-apple-system,BlinkMacSystemFont,'Segoe UI',Tahoma,'Geeza Pro',Arial,sans-serif";
export const CONTENT_W = 512;   // the layout's card is 600px with 44px padding

const paras = (text: string) => text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
function textHtml(text: string, font: string, size = 16, lh = 26, color = TEXT, cls = 'e-tx', margin = '0 0 18px') {
  return paras(text).map((p) => `<p class="${cls}" style="margin:${margin};font-family:${font};font-size:${size}px;line-height:${lh}px;color:${color}">${p.split('\n').map((l) => inlineHtml(l, INK)).join('<br>')}</p>`).join('\n');
}
const imgTag = (src: string, alt: string, w: number, extra = '') =>
  `<img src="${esc(src)}" width="${w}" alt="${esc(alt)}" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;outline:none;border-radius:12px${extra}">`;
function button(label: string, href: string, font: string, margin = '6px 0 28px') {
  return `<table role="presentation" class="e-btnt" cellpadding="0" cellspacing="0" border="0" style="margin:${margin}"><tr><td class="e-btn" align="center" bgcolor="${INK}" style="border-radius:999px;background:${INK};mso-padding-alt:15px 30px"><a href="${esc(href)}" target="_blank" style="display:inline-block;padding:15px 30px;font-family:${font};font-size:15px;font-weight:600;line-height:20px;color:#FFFFFF;text-decoration:none;border-radius:999px">${esc(label)}</a></td></tr></table>`;
}
/** Two columns that sit side by side on wide screens and stack on narrow ones (no media query needed). */
function hybrid(first: { w: number; html: string }, second: { w: number; html: string }, rtl: boolean, gap = 16) {
  const col = (c: { w: number; html: string }, pad: string) => `<!--[if mso]><td width="${c.w}" valign="top"><![endif]--><div style="display:inline-block;width:100%;max-width:${c.w}px;vertical-align:top;${pad}">${c.html}</div><!--[if mso]></td><![endif]-->`;
  return `<div dir="${rtl ? 'rtl' : 'ltr'}" style="font-size:0;text-align:${rtl ? 'right' : 'left'};margin:0 0 24px"><!--[if mso]><table role="presentation" width="${CONTENT_W}" cellpadding="0" cellspacing="0" border="0"><tr><![endif]-->`
    + col(first, '') + `<!--[if mso]><td width="${gap}"></td><![endif]--><div style="display:inline-block;width:${gap}px;height:12px"></div>` + col(second, '')
    + `<!--[if mso]></tr></table><![endif]--></div>`;
}
const linkWrap = (href: string, inner: string) => (okUrl(href) ? `<a href="${esc(href)}" target="_blank" style="text-decoration:none">${inner}</a>` : inner);

export function renderBlocks(blocks: Block[], ctx: RenderCtx): { html: string; text: string } {
  const rtl = ctx.lang === 'ar', font = rtl ? FONT_AR : FONT, start = rtl ? 'right' : 'left';
  const html: string[] = [], text: string[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case 'heading':
        if (!b.text) break;
        html.push(`<h2 class="e-ink" style="margin:8px 0 12px;font-family:${font};font-size:21px;line-height:28px;font-weight:700;letter-spacing:${rtl ? '0' : '-0.01em'};color:${INK};text-align:${start}">${esc(b.text)}</h2>`);
        text.push(b.text.toUpperCase() === b.text ? b.text : `${b.text}\n${'-'.repeat(Math.min(60, b.text.length))}`);
        break;
      case 'text':
        if (!b.text) break;
        html.push(textHtml(b.text, font)); text.push(paras(b.text).map(inlineText).join('\n\n'));
        break;
      case 'image': {
        if (!b.mediaId) break;
        const img = imgTag(ctx.img(b.mediaId, CONTENT_W * 2), b.alt, CONTENT_W);
        html.push(`<div style="margin:4px 0 ${b.caption ? 8 : 24}px">${linkWrap(b.href, img)}</div>`
          + (b.caption ? `<p class="e-mu" style="margin:0 0 24px;font-family:${font};font-size:13px;line-height:20px;color:${MUTED};text-align:${start}">${esc(b.caption)}</p>` : ''));
        text.push([b.alt ? `[${b.alt}]` : '', b.caption, okUrl(b.href) ? b.href : ''].filter(Boolean).join('\n'));
        break;
      }
      case 'button':
        if (!b.label || !okUrl(b.url)) break;
        html.push(button(b.label, b.url, font)); text.push(`${b.label}: ${b.url}`);
        break;
      case 'divider':
        html.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 26px"><tr><td class="e-line" height="1" style="height:1px;line-height:1px;font-size:1px;background:${LINE}">&nbsp;</td></tr></table>`);
        text.push('---');
        break;
      case 'columns': {
        if (!b.text && !b.mediaId) break;
        const t = { w: 288, html: `<div style="font-size:16px">${textHtml(b.text, font, 15, 24, TEXT, 'e-tx', '0 0 12px')}</div>` };
        const i = { w: 208, html: b.mediaId ? imgTag(ctx.img(b.mediaId, 416), b.alt, 208) : '' };
        html.push(b.mediaId ? hybrid(b.side === 'left' ? i : t, b.side === 'left' ? t : i, rtl) : textHtml(b.text, font));
        text.push([b.alt ? `[${b.alt}]` : '', paras(b.text).map(inlineText).join('\n\n')].filter(Boolean).join('\n'));
        break;
      }
      case 'quote':
        if (!b.text) break;
        html.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 26px"><tr><td class="e-quote" style="border-${start}:3px solid ${INK};padding-${start}:18px">`
          + `<p class="e-ink" style="margin:0 0 8px;font-family:${font};font-size:19px;line-height:29px;font-weight:500;color:${INK}">${paras(b.text).map((p) => inlineHtml(p, INK)).join('<br><br>')}</p>`
          + (b.cite ? `<p class="e-mu" style="margin:0;font-family:${font};font-size:13px;line-height:20px;color:${MUTED}">${esc(b.cite)}</p>` : '') + `</td></tr></table>`);
        text.push(`“${inlineText(b.text)}”${b.cite ? `\n— ${b.cite}` : ''}`);
        break;
      case 'card': {
        if (!b.title) break;
        const href = okUrl(b.url) ? b.url : '';
        const cta = b.cta || ctx.readMore;
        const body = `${b.meta ? `<p class="e-mu" style="margin:0 0 6px;font-family:${font};font-size:12px;line-height:18px;font-weight:600;letter-spacing:${rtl ? '0' : '0.04em'};text-transform:${rtl ? 'none' : 'uppercase'};color:${MUTED}">${esc(b.meta)}</p>` : ''}`
          + `<p class="e-ink" dir="auto" style="margin:0 0 8px;font-family:${font};font-size:18px;line-height:25px;font-weight:700;color:${INK}">${href ? `<a href="${esc(href)}" target="_blank" class="e-ink" style="color:${INK};text-decoration:none">${esc(b.title)}</a>` : esc(b.title)}</p>`
          + (b.text ? `<p class="e-tx" dir="auto" style="margin:0 0 10px;font-family:${font};font-size:15px;line-height:23px;color:${TEXT}">${esc(b.text)}</p>` : '')
          + (href ? `<p style="margin:0;font-family:${font};font-size:14px;line-height:20px;font-weight:600"><a href="${esc(href)}" target="_blank" class="e-ink" style="color:${INK};text-decoration:underline">${esc(cta)} ${rtl ? '←' : '→'}</a></p>` : '');
        if (b.mediaId && b.layout === 'full') {
          html.push(`<table role="presentation" class="e-panel" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;background:${PANEL};border:1px solid ${LINE};border-radius:14px"><tr><td style="padding:0">${linkWrap(href, imgTag(ctx.img(b.mediaId, (CONTENT_W - 2) * 2), b.alt, CONTENT_W - 2, ';border-radius:14px 14px 0 0'))}</td></tr><tr><td style="padding:18px 20px 20px;text-align:${start}">${body}</td></tr></table>`);
        } else if (b.mediaId) {
          html.push(`<table role="presentation" class="e-panel" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;background:${PANEL};border:1px solid ${LINE};border-radius:14px"><tr><td style="padding:14px">`
            + hybrid({ w: 160, html: linkWrap(href, imgTag(ctx.img(b.mediaId, 320), b.alt, 160)) }, { w: 300, html: `<div style="padding-top:4px;text-align:${start}">${body}</div>` }, rtl, 16).replace('margin:0 0 24px', 'margin:0')
            + `</td></tr></table>`);
        } else {
          html.push(`<table role="presentation" class="e-panel" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;background:${PANEL};border:1px solid ${LINE};border-radius:14px"><tr><td style="padding:18px 20px;text-align:${start}">${body}</td></tr></table>`);
        }
        text.push([b.meta, b.title, b.text, href ? `${cta}: ${href}` : ''].filter(Boolean).join('\n'));
        break;
      }
    }
  }
  return { html: html.join('\n'), text: text.filter(Boolean).join('\n\n') };
}

/** Problems that block sending, for one language version's blocks (one line each). */
export function blockProblems(blocks: Block[], name: string): string[] {
  const out: string[] = [];
  const has = blocks.some((b) => (b.type === 'text' && b.text) || (b.type === 'card' && b.title) || (b.type === 'columns' && b.text) || (b.type === 'image' && b.mediaId) || (b.type === 'quote' && b.text));
  if (!has) out.push(`${name}: add some content (a text, an image or an item from the website).`);
  blocks.forEach((b, i) => {
    const n = `${name}, block ${i + 1}`;
    if ((b.type === 'image' || b.type === 'columns' || b.type === 'card') && b.mediaId && b.alt.trim().length < 3) out.push(`${n}: describe the image (alt text) for people who can’t see it.`);
    if (b.type === 'image' && !b.mediaId) out.push(`${n}: choose an image or remove the block.`);
    if (b.type === 'image' && b.href && !okUrl(b.href)) out.push(`${n}: the image link must start with https://.`);
    if (b.type === 'button' && (!b.label || !b.url)) out.push(`${n}: a button needs a label and a link.`);
    if (b.type === 'button' && b.url && !okUrl(b.url)) out.push(`${n}: the button link must start with https://.`);
    if (b.type === 'card' && b.url && !okUrl(b.url)) out.push(`${n}: the link must start with https://.`);
    if (b.type === 'card' && !b.title) out.push(`${n}: the card needs a title.`);
    for (const l of 'text' in b ? textLinks(b.text) : []) if (!okUrl(l.url)) out.push(`${n}: the link “${l.label}” must start with https://.`);
  });
  return out;
}

/** Media used by blocks (for the image endpoint's allow-list and the media library's "used by"). */
export const blockMedia = (blocks: Block[]) => blocks.flatMap((b) => ('mediaId' in b && b.mediaId ? [b.mediaId] : []));
