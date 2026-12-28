// AFCD Community, staff side. Same rights as the Inbox (personal data): forms.read to see, forms.manage to change.
import type { Context, Hono } from 'hono';
import { AppError, perm, type Env } from '../../http.ts';
import * as L from './places.ts';
import * as S from './service.ts';

export function registerCommunityRoutes(api: Hono<Env>) {
  type C = Context<Env>;
  const me = (c: C) => ({ id: c.var.user!.id, email: c.var.user!.email });
  const id = (c: C) => { const v = c.req.param('id') ?? ''; if (!/^[0-9a-f-]{36}$/i.test(v)) throw new AppError(404, 'Not found.'); return v; };
  const one = <T extends string>(all: readonly T[], v: string | undefined) => { if (!all.includes(v as T)) throw new AppError(404, 'Not found.'); return v as T; };
  const read = perm('forms.read'), manage = perm('forms.manage');
  api.get('/community', read, async (c) => {
    const q = (k: string, max = 40) => (c.req.query(k) ?? '').trim().slice(0, max), uuid = (v: string) => (/^[0-9a-f-]{36}$/i.test(v) ? v : ''), who = q('who');
    return c.json(await S.list(c.var.db, c.var.cfg, one(S.VIEWS, c.req.query('view') ?? 'review'), { q: q('q', 100), topic: q('topic'), space: uuid(q('space')), who: who === 'me' ? me(c).id : who === 'none' ? who : uuid(who), from: Math.min(1e5, Math.max(0, Math.trunc(Number(q('from'))) || 0)) }));
  });
  api.get('/community/count', read, async (c) => { const n = await S.counts(c.var.db); return c.json({ waiting: n.review + n.check + n.reported }); });
  api.get('/community/members', read, async (c) => c.json({ members: await S.members(c.var.db) }));
  api.get('/community/discussions/:id', read, async (c) => c.json(await S.thread(c.var.db, id(c))));
  api.put('/community/state', manage, async (c) => c.json(await S.setState(c.var.db, c.var.publisher, me(c), await c.req.json())));
  api.put('/community/accounts', manage, async (c) => c.json(await S.setAccounts(c.var.db, c.var.cfg, c.var.publisher, me(c), await c.req.json())));
  api.put('/community/follow', manage, async (c) => c.json(await S.setFollow(c.var.db, c.var.cfg, c.var.publisher, me(c), await c.req.json())));
  // topics and spaces
  const key = (c: C) => { const v = c.req.param('key') ?? ''; if (!/^[a-z0-9-]{1,40}$/.test(v)) throw new AppError(404, 'Not found.'); return v; };
  const done = <T>(c: C, change: Promise<T>) => S.placed(c.var.publisher, change);
  api.get('/community/places', read, async (c) => c.json(await S.places(c.var.db, c.var.cfg)));
  api.put('/community/topics/order', manage, async (c) => c.json(await done(c, L.reorder(c.var.db, me(c), 'topic', await c.req.json()))));
  api.post('/community/topics', manage, async (c) => c.json(await done(c, L.saveTopic(c.var.db, me(c), null, await c.req.json()))));
  api.put('/community/topics/:key', manage, async (c) => c.json(await done(c, L.saveTopic(c.var.db, me(c), key(c), await c.req.json()))));
  api.delete('/community/topics/:key', manage, async (c) => c.json(await done(c, L.deleteTopic(c.var.db, me(c), key(c)))));
  api.put('/community/spaces/order', manage, async (c) => c.json(await done(c, L.reorder(c.var.db, me(c), 'space', await c.req.json()))));
  api.post('/community/spaces', manage, async (c) => c.json(await done(c, L.saveSpace(c.var.db, me(c), c.var.cfg, null, await c.req.json()))));
  api.put('/community/spaces/:id', manage, async (c) => c.json(await done(c, L.saveSpace(c.var.db, me(c), c.var.cfg, id(c), await c.req.json()))));
  api.delete('/community/spaces/:id', manage, async (c) => c.json(await done(c, L.deleteSpace(c.var.db, me(c), id(c)))));
  api.put('/community/posts/:id/account', manage, async (c) => c.json(await S.setAccount(c.var.db, c.var.cfg, c.var.publisher, me(c), id(c), await c.req.json())));
  api.post('/community/bulk', manage, async (c) => c.json(await S.bulk(c.var.db, c.var.publisher, me(c), await c.req.json())));
  api.put('/community/posts/:id/assigned', manage, async (c) => c.json(await S.assign(c.var.db, me(c), id(c), await c.req.json())));
  api.get('/community/saved-replies', read, async (c) => c.json({ replies: await S.savedReplies(c.var.db) }));
  api.post('/community/saved-replies', manage, async (c) => c.json(await S.saveReply(c.var.db, me(c), null, await c.req.json())));
  api.put('/community/saved-replies/:id', manage, async (c) => c.json(await S.saveReply(c.var.db, me(c), id(c), await c.req.json())));
  api.delete('/community/saved-replies/:id', manage, async (c) => { await S.deleteReply(c.var.db, me(c), id(c)); return c.json({ ok: true }); });
  api.post('/community/import-contact', manage, async (c) => c.json(await S.importContact(c.var.db, c.var.cfg, me(c))));
  api.post('/community/discussions', manage, async (c) => c.json(await S.teamDiscussion(c.var.db, c.var.cfg, c.var.publisher, me(c), await c.req.json())));
  api.post('/community/discussions/:id/reply', manage, async (c) => c.json(await S.teamReply(c.var.db, me(c), id(c), await c.req.json())));
  api.put('/community/posts/:id', manage, async (c) => c.json(await S.edit(c.var.db, c.var.publisher, me(c), id(c), await c.req.json())));
  api.post('/community/posts/:id/:action', manage, async (c) => c.json(await S.act(c.var.db, c.var.publisher, me(c), id(c), one(S.ACTIONS, c.req.param('action')), await c.req.json())));
  api.delete('/community/posts/:id', manage, async (c) => { await S.destroy(c.var.db, me(c), id(c)); return c.json({ ok: true }); });
  api.post('/community/members/:id/:action', manage, async (c) => c.json(await S.memberAct(c.var.db, c.var.publisher, me(c), id(c), one(S.MEMBER_ACTIONS, c.req.param('action')), await c.req.json().catch(() => ({})))));
}
