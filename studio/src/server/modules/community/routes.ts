// AFCD Community, staff side. Same rights as the Inbox (personal data): forms.read to see, forms.manage to change.
import type { Context, Hono } from 'hono';
import { AppError, perm, type Env } from '../../http.ts';
import * as S from './service.ts';

export function registerCommunityRoutes(api: Hono<Env>) {
  type C = Context<Env>;
  const me = (c: C) => ({ id: c.var.user!.id, email: c.var.user!.email });
  const id = (c: C) => { const v = c.req.param('id') ?? ''; if (!/^[0-9a-f-]{36}$/i.test(v)) throw new AppError(404, 'Not found.'); return v; };
  const one = <T extends string>(all: readonly T[], v: string | undefined) => { if (!all.includes(v as T)) throw new AppError(404, 'Not found.'); return v as T; };
  const read = perm('forms.read'), manage = perm('forms.manage');
  api.get('/community', read, async (c) => c.json(await S.list(c.var.db, c.var.cfg, one(S.VIEWS, c.req.query('view') ?? 'review'))));
  api.get('/community/count', read, async (c) => { const n = await S.counts(c.var.db); return c.json({ waiting: n.review + n.reported }); });
  api.get('/community/members', read, async (c) => c.json({ members: await S.members(c.var.db) }));
  api.get('/community/discussions/:id', read, async (c) => c.json(await S.thread(c.var.db, id(c))));
  api.put('/community/state', manage, async (c) => c.json(await S.setState(c.var.db, c.var.publisher, me(c), await c.req.json())));
  api.put('/community/accounts', manage, async (c) => c.json(await S.setAccounts(c.var.db, c.var.cfg, c.var.publisher, me(c), await c.req.json())));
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
