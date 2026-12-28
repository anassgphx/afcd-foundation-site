// Inbox routes (personal data). Reading needs forms.read; anything that changes a message, exports CSV or changes
// settings needs forms.manage. Starring is personal, so forms.read is enough.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { AppError, clientIp, perm, type Env } from '../../http.ts';
import { isFormKey, saveSettings } from '../forms/service.ts';
import * as I from './service.ts';
import * as MAIL from './mail.ts';
import * as ACK from './ack.ts';
import { LATE, waiting } from './waiting.ts';
import { overdue } from '../community/service.ts';
import { can } from '../../rbac.ts';
import { thumbs } from '../settings/email-pictures.ts';

export function registerInboxRoutes(api: Hono<Env>) {
  const me = (c: { var: Env['Variables'] }) => ({ id: c.var.user!.id, email: c.var.user!.email });
  const csv = (c: Context<Env>, name: string, body: string) => {
    c.header('Content-Type', 'text/csv; charset=utf-8'); c.header('Cache-Control', 'no-store');
    c.header('Content-Disposition', `attachment; filename="afcd-${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
    return c.body(body);
  };
  const ids = z.object({ ids: z.array(z.string().uuid()).min(1).max(200) });

  api.get('/inbox/summary', perm('forms.read'), async (c) => c.json(await I.summary(c.var.db, me(c))));
  api.get('/inbox/unread', perm('forms.read'), async (c) => c.json({ unread: await I.unreadCount(c.var.db) }));
  api.get('/inbox/waiting', perm('forms.manage'), async (c) => c.json({ ...await waiting(c.var.db, me(c)), community: await overdue(c.var.db, me(c), LATE) }));   // the reminder pop-up
  api.get('/inbox/people', perm('forms.read'), async (c) => c.json(await I.people(c.var.db)));
  api.get('/inbox/messages', perm('forms.read'), async (c) => c.json(await I.listMessages(c.var.db, me(c), I.listQuery.parse(c.req.query()))));
  api.get('/inbox/messages/:id', perm('forms.read'), async (c) => c.json(await I.openMessage(c.var.db, me(c), c.req.param('id'), clientIp(c))));
  api.patch('/inbox/messages/:id', perm('forms.manage'), async (c) => { await I.change(c.var.db, me(c), c.req.param('id'), await c.req.json()); return c.json({ ok: true }); });
  api.post('/inbox/messages/:id/star', perm('forms.read'), async (c) => {
    const b = z.object({ starred: z.boolean() }).safeParse(await c.req.json());
    if (!b.success) throw new AppError(422, 'Invalid change.');
    await I.setStar(c.var.db, me(c), c.req.param('id'), b.data.starred); return c.json({ ok: true });
  });
  api.post('/inbox/messages/:id/notes', perm('forms.manage'), async (c) => { await I.addNote(c.var.db, me(c), c.req.param('id'), await c.req.json()); return c.json({ ok: true }); });
  api.delete('/inbox/messages/:id/notes/:note', perm('forms.manage'), async (c) => { await I.deleteNote(c.var.db, me(c), c.req.param('id'), c.req.param('note')); return c.json({ ok: true }); });
  api.post('/inbox/messages/:id/reply', perm('forms.manage'), async (c) => { await I.replyOpened(c.var.db, me(c), c.req.param('id')); return c.json({ ok: true }); });
  api.post('/inbox/flag', perm('forms.manage'), async (c) => {
    const b = ids.extend({ flag: z.enum(I.FLAGS) }).safeParse(await c.req.json());
    if (!b.success) throw new AppError(422, 'Invalid selection.');
    return c.json({ changed: await I.flag(c.var.db, me(c), b.data.ids, b.data.flag) });
  });
  api.post('/inbox/delete', perm('forms.manage'), async (c) => {
    const b = ids.safeParse(await c.req.json());
    if (!b.success) throw new AppError(422, 'Invalid selection.');
    return c.json({ deleted: await I.remove(c.var.db, me(c), b.data.ids) });
  });
  api.get('/inbox/export.csv', perm('forms.manage'), async (c) => csv(c, 'messages', await I.exportMessages(c.var.db, me(c), I.listQuery.parse(c.req.query()), clientIp(c))));

  api.get('/inbox/subscribers', perm('forms.read'), async (c) => c.json(await I.subscribers(c.var.db, me(c), c.req.query(), clientIp(c))));
  api.post('/inbox/subscribers/:id/:action', perm('forms.manage'), async (c) => {
    const a = c.req.param('action'); if (a !== 'unsubscribe' && a !== 'delete') throw new AppError(404, 'Unknown action.');
    await I.setSubscriber(c.var.db, me(c), c.req.param('id'), a); return c.json({ ok: true });
  });
  api.get('/inbox/subscribers/export.csv', perm('forms.manage'), async (c) => csv(c, 'newsletter', await I.exportSubscribers(c.var.db, me(c), clientIp(c))));

  // Email (SMTP): everyone with access learns whether replies can be sent; only managers see and change the settings
  api.get('/inbox/mail', perm('forms.read'), (c) => { const s = MAIL.mailSettings(c.var.cfg); return c.json({ ready: s.ready, fromEmail: s.ready ? s.fromEmail : '', fromName: s.ready ? s.fromName : '' }); });
  api.get('/inbox/mail/settings', perm('forms.manage'), (c) => c.json(MAIL.mailSettings(c.var.cfg)));
  api.put('/inbox/mail/settings', perm('forms.manage'), async (c) => c.json(await MAIL.saveMailSettings(c.var.db, c.var.cfg, me(c), await c.req.json())));
  api.post('/inbox/mail/test', perm('forms.manage'), async (c) => c.json(await MAIL.sendTest(c.var.db, c.var.cfg, me(c))));
  api.post('/inbox/messages/:id/send', perm('forms.manage'), async (c) => c.json(await MAIL.sendReply(c.var.db, c.var.cfg, me(c), c.req.param('id'), await c.req.json())));
  // small pictures for the reply editor, for a draft that already holds some (ids from its markup)
  api.get('/inbox/thumbs', perm('forms.manage'), async (c) => c.json(await thumbs(c.var.db, (c.req.query('ids') ?? '').split(',').filter(Boolean))));
  api.post('/inbox/messages/:id/preview', perm('forms.manage'), async (c) => c.json(await MAIL.previewReply(c.var.db, c.var.cfg, me(c), c.req.param('id'), await c.req.json())));

  // Contact form confirmation ("we received your message"): texts, on/off, preview with example values, a test to yourself
  api.get('/inbox/ack', perm('forms.read'), async (c) => c.json({ ...(await ACK.view(c.var.db, c.var.cfg)), canEdit: can(c.var.user!.role, 'forms.manage') }));
  api.put('/inbox/ack', perm('forms.manage'), async (c) => c.json({ ...(await ACK.save(c.var.db, c.var.cfg, me(c), await c.req.json())), canEdit: true }));
  api.post('/inbox/ack/preview', perm('forms.read'), async (c) => c.json(await ACK.preview(c.var.db, await c.req.json())));
  api.post('/inbox/ack/test', perm('forms.manage'), async (c) => c.json(await ACK.sendTest(c.var.db, c.var.cfg, me(c), await c.req.json())));

  api.put('/inbox/settings/:key', perm('forms.manage'), async (c) => {
    const key = c.req.param('key'); if (!isFormKey(key)) throw new AppError(404, 'Unknown form.');
    await saveSettings(c.var.db, me(c), key, await c.req.json()); return c.json({ ok: true });
  });
}
