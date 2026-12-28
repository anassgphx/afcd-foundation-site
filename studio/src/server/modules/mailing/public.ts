// Mailing list pages for subscribers (/mail/v1, outside /studio: no session, no cookie). The link in an email only
// opens a page with a button; the change happens on POST, so link scanners in mail servers can't confirm or unsubscribe
// anyone. Email apps' one-click unsubscribe (RFC 8058) POSTs to the same address.
import type { Context, Hono } from 'hono';
import type { Env } from '../../http.ts';
import { bodyLimit } from 'hono/body-limit';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { WORDS, isLang, type Lang } from './i18n.ts';
import * as MS from './service.ts';
import { openLink } from './links.ts';
import { queueWelcome } from './welcome.ts';
import { emailImage } from './images.ts';
import { langPrefix } from './sources.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function guessLang(c: Context<Env>): Lang {
  const q = c.req.query('lang'); if (isLang(q)) return q;
  const al = (c.req.header('accept-language') ?? '').toLowerCase();
  const m = al.match(/\b(ar|fr|en)\b/); return m && isLang(m[1]) ? m[1] : 'en';
}

export function page(cfg: Config, lang: Lang, o: { title: string; text: string; button?: { label: string; action: string }; done?: boolean; prefix?: string }) {
  const w = WORDS[lang].page;
  // prefix: '/fr' or '/ar' only while that language is public on the website (else the English home)
  const site = cfg.publicSiteUrl.replace(/\/+$/, '') + (o.prefix ?? (lang === 'en' ? '' : `/${lang}`)) + '/';
  const rtl = lang === 'ar';
  return `<!doctype html><html lang="${lang}"${rtl ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(o.title)} · AFCD</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:#0A0A0A;color:#fff;
font:16px/1.6 ${rtl ? "'Noto Sans Arabic','Segoe UI',Tahoma," : ''}-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif}
.card{width:100%;max-width:520px;padding:40px 32px;border-radius:28px;background:linear-gradient(160deg,#1a1a1a,#0f0f0f);border:1px solid rgba(255,255,255,.08)}
.k{display:flex;align-items:center;gap:10px;font-size:13px;color:rgba(255,255,255,.6)}.dot{width:8px;height:8px;border-radius:50%;background:${o.done ? '#4ADE80' : '#fff'};box-shadow:0 0 0 4px ${o.done ? 'rgba(74,222,128,.18)' : 'rgba(255,255,255,.12)'}}
h1{margin:18px 0 10px;font-size:28px;line-height:1.15;letter-spacing:${rtl ? '0' : '-.03em'};font-weight:650}p{margin:0;color:rgba(255,255,255,.68)}
button{margin-top:28px;min-height:48px;padding:0 26px;border:0;border-radius:999px;background:#fff;color:#000;font:inherit;font-weight:600;cursor:pointer}
button:focus-visible,a:focus-visible{outline:2px solid #fff;outline-offset:3px}
a.back{display:inline-block;margin-top:28px;color:rgba(255,255,255,.7);font-size:14px}form{margin:0}
</style></head><body><main class="card"><div class="k"><span class="dot" aria-hidden="true"></span>AFCD</div>
<h1>${esc(o.title)}</h1><p>${esc(o.text)}</p>
${o.button ? `<form method="post" action="${esc(o.button.action)}"><button type="submit">${esc(o.button.label)}</button></form>` : ''}
<a class="back" href="${esc(site)}">${esc(w.back)}</a></main></body></html>`;
}

export function registerMailingPublicRoutes(app: Hono<Env>, db: DB, cfg: Config) {
  const pg = async (lang: Lang, o: Parameters<typeof page>[2]) => page(cfg, lang, { ...o, prefix: await langPrefix(db, cfg, lang) });
  const html = (c: Context<Env>, body: string, status: 200 | 404 = 200) => { c.header('Cache-Control', 'no-store'); c.header('X-Robots-Tag', 'noindex'); return c.html(body, status); };
  const limit = bodyLimit({ maxSize: 4 * 1024 });

  app.get('/mail/v1/confirm/:token', async (c) => {
    const s = await MS.byConfirmToken(db, c.req.param('token'));
    const lang = s && isLang(s.lang) ? s.lang : guessLang(c), w = WORDS[lang].page;
    if (!s) return html(c, await pg(lang, { title: w.badTitle, text: w.badText }), 404);
    return html(c, await pg(lang, { title: w.confirmTitle, text: w.confirmText, button: { label: w.confirmButton, action: c.req.path } }));
  });
  app.post('/mail/v1/confirm/:token', limit, async (c) => {
    const s = await MS.confirm(db, c.req.param('token'));
    if (s) await queueWelcome(db, s).catch((e) => console.error('[mailing] welcome email', e));   // they are subscribed either way
    const lang = s && isLang(s.lang) ? s.lang : guessLang(c), w = WORDS[lang].page;
    if (!s) return html(c, await pg(lang, { title: w.badTitle, text: w.badText }), 404);
    return html(c, await pg(lang, { title: w.confirmedTitle, text: w.confirmedText, done: true }));
  });

  // pictures in emails as JPEG (only images used in a campaign or an application email); cached for a day by email clients and proxies
  app.get('/mail/v1/img/:file', async (c) => {
    const buf = await emailImage(db, cfg, c.req.param('file'));
    if (!buf) return c.body(null, 404);
    c.header('Content-Type', 'image/jpeg'); c.header('Cache-Control', 'public, max-age=86400'); c.header('Cross-Origin-Resource-Policy', 'cross-origin');
    return c.body(new Uint8Array(buf));
  });
  // a link in a newsletter: counts the click (a total, never who) and goes to the page
  app.get('/mail/v1/l/:id', async (c) => {
    const url = await openLink(db, c.req.param('id'), c.req.method === 'GET');
    c.header('Cache-Control', 'no-store'); c.header('X-Robots-Tag', 'noindex'); c.header('Referrer-Policy', 'no-referrer');
    return c.redirect(url ?? cfg.publicSiteUrl, 302);
  });
  app.get('/mail/v1/unsubscribe/:token', async (c) => {
    const s = await MS.byToken(db, c.req.param('token'));
    const lang = s && isLang(s.lang) ? s.lang : guessLang(c), w = WORDS[lang].page;
    if (!s) return html(c, await pg(lang, { title: w.badTitle, text: w.badText }), 404);
    if (s.status === 'unsubscribed') return html(c, await pg(lang, { title: w.unsubDoneTitle, text: w.unsubDoneText, done: true }));
    const camp = c.req.query('c');
    return html(c, await pg(lang, { title: w.unsubTitle, text: w.unsubText, button: { label: w.unsubButton, action: c.req.path + (camp && /^[0-9a-f-]{36}$/.test(camp) ? `?c=${camp}` : '') } }));
  });
  app.post('/mail/v1/unsubscribe/:token', limit, async (c) => {
    const oneClick = /List-Unsubscribe=One-Click/i.test(await c.req.text().catch(() => ''));
    const camp = c.req.query('c');
    const s = await MS.unsubscribeByToken(db, c.req.param('token'), oneClick ? 'one_click' : 'link', new Date(), camp && /^[0-9a-f-]{36}$/.test(camp) ? camp : null);
    const lang = s && isLang(s.lang) ? s.lang : guessLang(c), w = WORDS[lang].page;
    if (!s) return html(c, await pg(lang, { title: w.badTitle, text: w.badText }), 404);
    return html(c, await pg(lang, { title: w.unsubDoneTitle, text: w.unsubDoneText, done: true }));
  });
}
