// Mailing list routes (personal data). mailing.read: see subscribers, campaigns and delivery; mailing.manage: add,
// edit, tag, unsubscribe, delete, import, export and write campaigns; mailing.send: send tests, send and schedule.
import type { Context, Hono } from 'hono';
import { desc, eq } from 'drizzle-orm';
import { clientIp, perm, type Env } from '../../http.ts';
import { newsletterCampaigns } from '../../db/schema.ts';
import { LANGS } from './i18n.ts';
import * as MS from './service.ts';
import * as CP from './campaigns.ts';
import * as Q from './queue.ts';
import * as SRC from './sources.ts';
import * as GR from './groups.ts';
import * as WE from './welcome.ts';
import { isLang } from './i18n.ts';
import { AppError } from '../../http.ts';

export function registerMailingRoutes(api: Hono<Env>) {
  const me = (c: { var: Env['Variables'] }) => ({ id: c.var.user!.id, email: c.var.user!.email });
  const csv = (c: Context<Env>, body: string) => {
    c.header('Content-Type', 'text/csv; charset=utf-8'); c.header('Cache-Control', 'no-store');
    c.header('Content-Disposition', `attachment; filename="afcd-mailing-list-${new Date().toISOString().slice(0, 10)}.csv"`);
    return c.body(body);
  };

  api.get('/mailing/overview', perm('mailing.read'), async (c) => {
    const db = c.var.db;
    const recent = await db.select().from(newsletterCampaigns).where(eq(newsletterCampaigns.kind, 'campaign')).orderBy(desc(newsletterCampaigns.updatedAt)).limit(5);
    const st = await CP.stats(db, recent.map((r) => r.id));
    return c.json({
      facets: await MS.facets(db), growth: await MS.growth(db), queue: await Q.queueState(db, c.var.cfg), dashboard: await MS.dashboard(db),
      welcomeOn: (await WE.welcome(db))?.status === 'live', ...(await CP.desk(db)),
      campaigns: await Promise.all(recent.map(async (r) => ({ id: r.id, title: r.title, status: r.status, scheduledAt: r.scheduledAt, startedAt: r.startedAt, finishedAt: r.finishedAt, updatedAt: r.updatedAt, versions: CP.versions(r), stats: st.get(r.id) ?? null, report: await CP.report(db, r) }))),
    });
  });

  // subscribers
  api.get('/mailing/subscribers', perm('mailing.read'), async (c) => c.json(await MS.list(c.var.db, me(c), MS.listQuery.parse(c.req.query()), clientIp(c))));
  api.get('/mailing/subscribers/export.csv', perm('mailing.manage'), async (c) => csv(c, await MS.exportCsv(c.var.db, me(c), MS.listQuery.parse(c.req.query()), clientIp(c))));
  api.get('/mailing/subscribers/:id', perm('mailing.read'), async (c) => c.json(await MS.detail(c.var.db, c.req.param('id'))));
  api.post('/mailing/subscribers', perm('mailing.manage'), async (c) => c.json(await MS.add(c.var.db, c.var.cfg, me(c), await c.req.json(), clientIp(c))));
  api.patch('/mailing/subscribers/:id', perm('mailing.manage'), async (c) => c.json(await MS.edit(c.var.db, me(c), c.req.param('id'), await c.req.json())));
  api.post('/mailing/subscribers/unsubscribe', perm('mailing.manage'), async (c) => c.json({ changed: await MS.unsubscribeMany(c.var.db, me(c), await c.req.json()) }));
  api.post('/mailing/subscribers/delete', perm('mailing.manage'), async (c) => c.json({ deleted: await MS.removeMany(c.var.db, me(c), await c.req.json(), clientIp(c)) }));
  api.post('/mailing/subscribers/tags', perm('mailing.manage'), async (c) => c.json({ changed: await MS.tagMany(c.var.db, me(c), await c.req.json()) }));
  api.post('/mailing/import', perm('mailing.manage'), async (c) => c.json(await MS.importCsv(c.var.db, c.var.cfg, me(c), await c.req.json(), clientIp(c))));

  // folders (newsletters), lists (people) and the automatic welcome email
  for (const kind of ['folder', 'list'] as const) {
    api.post(`/mailing/${kind}s`, perm('mailing.manage'), async (c) => c.json(await GR.createGroup(c.var.db, me(c), kind, await c.req.json())));
    api.patch(`/mailing/${kind}s/:id`, perm('mailing.manage'), async (c) => c.json(await GR.editGroup(c.var.db, me(c), kind, c.req.param('id') as string, await c.req.json())));
    api.delete(`/mailing/${kind}s/:id`, perm('mailing.manage'), async (c) => { await GR.removeGroup(c.var.db, me(c), kind, c.req.param('id') as string); return c.json({ ok: true }); });
  }
  api.get('/mailing/lists', perm('mailing.read'), async (c) => c.json(await GR.lists(c.var.db)));
  api.post('/mailing/lists/:id/members', perm('mailing.manage'), async (c) => c.json({ changed: await GR.changeMembers(c.var.db, me(c), c.req.param('id'), await c.req.json()) }));
  api.post('/mailing/campaigns/move', perm('mailing.manage'), async (c) => c.json({ moved: await GR.moveCampaigns(c.var.db, me(c), await c.req.json()) }));
  api.post('/mailing/welcome', perm('mailing.manage'), async (c) => c.json({ id: (await WE.ensureWelcome(c.var.db, me(c))).id }));
  api.post('/mailing/welcome/on', perm('mailing.send'), async (c) => c.json({ status: (await WE.switchWelcome(c.var.db, c.var.cfg, me(c), true)).status }));
  api.post('/mailing/welcome/off', perm('mailing.send'), async (c) => c.json({ status: (await WE.switchWelcome(c.var.db, c.var.cfg, me(c), false)).status }));

  // campaigns
  api.get('/mailing/campaigns', perm('mailing.read'), async (c) => c.json(await CP.list(c.var.db, c.req.query())));
  api.post('/mailing/campaigns/bulk', perm('mailing.manage'), async (c) => c.json(await CP.bulk(c.var.db, me(c), await c.req.json())));
  api.post('/mailing/campaigns', perm('mailing.manage'), async (c) => c.json(await CP.create(c.var.db, me(c), await c.req.json())));
  api.post('/mailing/audience', perm('mailing.read'), async (c) => {
    const b = await c.req.json().catch(() => ({})) as { langs?: unknown; tags?: unknown; lists?: unknown };
    const langs = Array.isArray(b.langs) ? b.langs.filter((l): l is (typeof LANGS)[number] => (LANGS as readonly string[]).includes(l as string)) : [];
    const tags = Array.isArray(b.tags) ? b.tags.filter((t): t is string => typeof t === 'string').slice(0, 20) : [];
    return c.json(await CP.audienceCount(c.var.db, { langs, tags, lists: GR.listIds.catch([]).parse(b.lists ?? []) }));
  });
  api.get('/mailing/campaigns/:id', perm('mailing.read'), async (c) => c.json(await CP.get(c.var.db, c.var.cfg, c.req.param('id'))));
  // live preview of unsaved edits of one language version
  api.post('/mailing/campaigns/:id/preview', perm('mailing.read'), async (c) => {
    const b = await c.req.json().catch(() => ({})) as { lang?: string; version?: unknown };
    return c.json(await CP.preview(c.var.db, c.var.cfg, c.req.param('id'), isLang(b.lang) ? b.lang : 'en', b.version));
  });
  // "Insert from the website" and starting points (templates), from what is live on the website
  api.get('/mailing/sources', perm('mailing.read'), async (c) => {
    const lang = c.req.query('lang'); return c.json(await SRC.sources(c.var.db, c.var.cfg, c.var.publisher, isLang(lang) ? lang : 'en'));
  });
  api.get('/mailing/templates', perm('mailing.read'), (c) => c.json(SRC.TEMPLATES.map((k) => ({ key: k, ...SRC.TEMPLATE_LABEL[k] }))));
  api.post('/mailing/templates/:key', perm('mailing.manage'), async (c) => {
    const key = c.req.param('key') as SRC.TemplateKey;
    if (!SRC.TEMPLATES.includes(key)) throw new AppError(404, 'Unknown template.');
    const [en, fr, ar] = await Promise.all((['en', 'fr', 'ar'] as const).map((l) => SRC.starter(c.var.db, c.var.cfg, c.var.publisher, key, l)));
    return c.json({ en, fr, ar });
  });
  api.put('/mailing/campaigns/:id', perm('mailing.manage'), async (c) => c.json(await CP.save(c.var.db, me(c), c.req.param('id'), await c.req.json())));
  api.delete('/mailing/campaigns/:id', perm('mailing.manage'), async (c) => { await CP.remove(c.var.db, me(c), c.req.param('id')); return c.json({ ok: true }); });
  api.patch('/mailing/campaigns/:id', perm('mailing.manage'), async (c) => c.json(await CP.rename(c.var.db, me(c), c.req.param('id'), await c.req.json())));
  api.post('/mailing/campaigns/:id/archive', perm('mailing.manage'), async (c) => c.json(await CP.archive(c.var.db, me(c), c.req.param('id'), true)));
  api.post('/mailing/campaigns/:id/unarchive', perm('mailing.manage'), async (c) => c.json(await CP.archive(c.var.db, me(c), c.req.param('id'), false)));
  api.get('/mailing/campaigns/:id/results.csv', perm('mailing.manage'), async (c) => {
    const r = await CP.exportResults(c.var.db, me(c), c.req.param('id'), clientIp(c));
    c.header('Content-Type', 'text/csv; charset=utf-8'); c.header('Cache-Control', 'no-store');
    c.header('Content-Disposition', `attachment; filename="afcd-campaign-${r.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'results'}-${new Date().toISOString().slice(0, 10)}.csv"`);
    return c.body(r.csv);
  });
  api.post('/mailing/campaigns/:id/duplicate', perm('mailing.manage'), async (c) => c.json(await CP.duplicate(c.var.db, me(c), c.req.param('id'))));
  api.get('/mailing/campaigns/:id/preview', perm('mailing.read'), async (c) => c.json(await CP.preview(c.var.db, c.var.cfg, c.req.param('id'), c.req.query('lang') ?? 'en')));
  api.get('/mailing/campaigns/:id/recipients', perm('mailing.read'), async (c) => c.json(await CP.recipients(c.var.db, c.req.param('id'), c.req.query())));
  api.post('/mailing/campaigns/:id/test', perm('mailing.send'), async (c) => c.json(await CP.sendTest(c.var.db, c.var.cfg, me(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  api.post('/mailing/campaigns/:id/send', perm('mailing.send'), async (c) => c.json(await CP.send(c.var.db, c.var.cfg, me(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  api.post('/mailing/campaigns/:id/cancel', perm('mailing.send'), async (c) => c.json(await CP.cancel(c.var.db, me(c), c.req.param('id'))));
  api.post('/mailing/campaigns/:id/retry', perm('mailing.send'), async (c) => c.json({ retried: await CP.retryFailed(c.var.db, me(c), c.req.param('id')) }));
}
