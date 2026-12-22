// Settings → Security: Super Administrators only (the user's decision, 22 Dec 2026). See service.ts.
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { clientIp, requireUser, type Env } from '../../http.ts';
import * as SEC from './service.ts';

export function registerSecurityRoutes(api: Hono<Env>) {
  const me = (c: { var: Env['Variables'] }) => ({ id: c.var.user!.id, email: c.var.user!.email });
  api.use('/security/*', async (c, next) => {
    if (requireUser(c).role !== 'super_admin') throw new HTTPException(403, { message: 'Only a Super Administrator can open Security.' });
    await next();
  });
  api.get('/security/overview', async (c) => c.json(await SEC.overview(c.var.db, c.var.cfg)));
  api.get('/security/sessions', async (c) => c.json(await SEC.listSessions(c.var.db)));
  api.post('/security/sessions/revoke', async (c) => c.json(await SEC.revokeSessions(c.var.db, me(c), c.var.sessionId ?? null, await c.req.json().catch(() => ({})), clientIp(c))));
  api.get('/security/sign-ins', async (c) => c.json(await SEC.signIns(c.var.db, c.req.query())));
  api.post('/security/unlock', async (c) => c.json(await SEC.unlock(c.var.db, me(c), await c.req.json().catch(() => ({})), clientIp(c))));
  api.get('/security/activity', async (c) => c.json(await SEC.activity(c.var.db, c.req.query())));
  api.post('/security/activity/export', async (c) => {
    const csv = await SEC.exportActivity(c.var.db, me(c), await c.req.json().catch(() => ({})), clientIp(c));
    return c.body(csv, 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="studio-activity-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store' });
  });
  api.get('/security/data-protection', async (c) => c.json(await SEC.dataProtection(c.var.db)));
  api.put('/security/data-protection', async (c) => c.json(await SEC.saveDataProtection(c.var.db, me(c), await c.req.json().catch(() => ({})), clientIp(c))));
}
