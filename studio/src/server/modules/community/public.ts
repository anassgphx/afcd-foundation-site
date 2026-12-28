// AFCD Community, what the website uses: /community/v1/*. Outside /studio, so the staff session, its cookie and every
// admin route are out of reach. No cookies: a browser that posted before, or a signed-in one, sends "Authorization: Bearer <token>". Calls from a
// browser are accepted only from the website (PUBLIC_SITE_URL and FORMS_ALLOWED_ORIGINS, as for the contact form).
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { AppError, clientIp, type Env } from '../../http.ts';
import { page } from '../mailing/public.ts';
import * as A from './members.ts';
import * as S from './service.ts';
import { liveDiscussion, liveList, similar } from './render.ts';
import { SORTS } from './search.ts';
import { stateOf } from './shared.ts';

export function registerCommunityPublicRoutes(app: Hono<Env>, db: DB, cfg: Config) {
  const origins = new Set([new URL(cfg.publicSiteUrl).origin, ...(process.env.FORMS_ALLOWED_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean)]);
  const V = '/community/v1', mailPath = `${V}/emails/stop/`;
  app.use(`${V}/*`, async (c, next) => {
    c.header('Cache-Control', 'no-store'); c.header('X-Robots-Tag', 'noindex');
    if (c.req.path.startsWith(mailPath)) return next();   // opened from an email, not from the website
    const o = c.req.header('origin');
    if (o && !origins.has(o)) return c.json({ error: 'This website is not allowed to use the community.' }, 403);
    if (o) { c.header('Access-Control-Allow-Origin', o); c.header('Vary', 'Origin'); }
    if (c.req.method === 'OPTIONS') {
      c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE'); c.header('Access-Control-Allow-Headers', 'Content-Type, Authorization'); c.header('Access-Control-Max-Age', '600');
      return c.body(null, 204);
    }
    if (await stateOf(db) === 'hidden') throw new AppError(404, 'The community is not open.');
    await next();
  });
  const small = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'The message is too long.' }, 413) });
  const json = async (c: Context<Env>) => {
    if (!(c.req.header('content-type') ?? '').includes('application/json')) throw new AppError(422, 'Send JSON.');
    return c.req.json().catch(() => { throw new AppError(422, 'Send JSON.'); });
  };
  const uuid = (v: string) => { if (!/^[0-9a-f-]{36}$/i.test(v)) throw new AppError(404, 'Not found.'); return v; };
  const id = (c: Context<Env>) => uuid(c.req.param('id') ?? '');
  const by = (c: Context<Env>) => ({ auth: c.req.header('authorization'), ip: clientIp(c) });
  const member = async (c: Context<Env>) => { const m = await A.memberFrom(db, c.req.header('authorization')); if (!m) throw new HTTPException(401, { message: 'This browser has not posted yet.' }); return m; };

  app.post(`${V}/code`, small, async (c) => c.json(await A.requestCode(db, cfg, await json(c), clientIp(c))));
  app.post(`${V}/verify`, small, async (c) => c.json(await A.verifyCode(db, cfg, await json(c), c.req.header('authorization'))));
  app.post(`${V}/signout`, small, async (c) => c.json(await A.signOut(db, c.req.header('authorization'))));
  app.put(`${V}/me`, small, async (c) => c.json(await A.setNotify(db, await member(c), await json(c))));
  app.get(`${V}/me`, async (c) => { const m = await member(c), d = c.req.query('discussion'); return c.json({ ...A.shown(m), ...(await S.mine(db, m, d ? uuid(d) : null)), follows: m.email ? await A.follows(db, m) : [] }); });
  app.put(`${V}/follow`, small, async (c) => c.json(await S.follow(db, await member(c), await json(c))));
  app.delete(`${V}/me`, async (c) => c.json(await A.leave(db, await member(c))));
  // reading: the list (search, topic, order, 20 at a time) and look-alikes of a title. The search runs in the database, so each connection has a limit
  const asked = new Map<string, number>(); let since = 0;
  const often = (c: Context<Env>) => {
    const now = Date.now(), ip = clientIp(c) ?? ''; if (now - since > 60_000) { asked.clear(); since = now; }
    const n = (asked.get(ip) ?? 0) + 1; asked.set(ip, n); if (n > 240) throw new AppError(429, 'Too many searches. Please wait a minute.');
  };
  app.get(`${V}/discussions`, async (c) => {
    often(c); const q = (k: string) => c.req.query(k) ?? '', sort = SORTS.find((s) => s === q('sort')) ?? 'latest', space = q('space');
    return c.json(await liveList(db, { sort, topic: /^[a-z0-9-]{1,40}$/.test(q('topic')) ? q('topic') : '', space: space ? uuid(space) : '', q: q('q').trim().slice(0, 100), page: Math.min(5000, Math.max(1, Math.trunc(Number(q('page'))) || 1)) }, q('lang')));
  });
  app.get(`${V}/similar`, async (c) => { often(c); return c.json({ found: await similar(db, (c.req.query('title') ?? '').slice(0, 140)) }); });
  app.get(`${V}/discussions/:id`, async (c) => {
    const d = await liveDiscussion(db, id(c), c.req.query('lang') ?? 'en');
    if (!d) throw new AppError(404, 'This discussion is no longer online.');
    return c.json(d);
  });
  app.post(`${V}/discussions`, small, async (c) => c.json(await S.startDiscussion(db, cfg, by(c), await json(c))));
  app.post(`${V}/discussions/:id/replies`, small, async (c) => c.json(await S.reply(db, cfg, by(c), id(c), await json(c))));
  app.post(`${V}/posts/:id/vote`, small, async (c) => c.json(await S.vote(db, cfg, by(c), id(c), await json(c))));
  app.post(`${V}/posts/:id/report`, small, async (c) => c.json(await S.report(db, cfg, id(c), await json(c), clientIp(c))));
  app.delete(`${V}/posts/:id`, async (c) => c.json(await S.withdraw(db, await member(c), id(c))));

  // "Stop these emails": the link opens a page with a button, so a mail scanner that opens links changes nothing
  const gone = { title: 'This link no longer works', text: 'The account may have been deleted. You will not get more community emails.' };
  app.get(`${mailPath}:token`, async (c) => (await A.knownMailToken(db, c.req.param('token')))
    ? c.html(page(cfg, 'en', { title: 'Stop community emails?', text: 'You will no longer get emails about replies, your posts and what is new. Your account stays.', button: { label: 'Stop these emails', action: c.req.path } }))
    : c.html(page(cfg, 'en', gone), 404));
  app.post(`${mailPath}:token`, small, async (c) => (await A.stopEmails(db, c.req.param('token')))
    ? c.html(page(cfg, 'en', { title: 'Done', text: 'You will not get more community emails. You can turn them on again on the community page.', done: true }))
    : c.html(page(cfg, 'en', gone), 404));
}
