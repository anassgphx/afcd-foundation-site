// Routes of a call's communication centre. Everything lives under /apply/calls/:id/, which access.ts checks against the
// programs a user may see. Reading and writing emails needs both rights: applications (personal data) and messages.
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { AppError, perm, type Env } from '../../http.ts';
import { can } from '../../rbac.ts';
import { audit } from '../../audit.ts';
import { deliver } from '../inbox/mail.ts';
import * as BOX from '../inbox/mailbox.ts';
import { previewLogo } from '../settings/routes.ts';
import * as C from './comms.ts';
import * as R from './replies.ts';
import * as RU from './rules.ts';

export function registerCommsRoutes(api: Hono<Env>) {
  const me = (c: { var: Env['Variables'] }) => ({ id: c.var.user!.id, email: c.var.user!.email });
  const read = perm('apply.submission.read'), write = perm('apply.message'), base = '/apply/calls/:id/comms' as const;
  const body = async (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => ({}));
  // Studio's pages load no pictures from other addresses, so a preview carries the logo itself
  const withLogo = <T extends { html?: string }>(root: string, p: T): T => { const l = previewLogo(root); return { ...p, html: p.html?.replace(/https?:\/\/[^"]*\/assets\/brand\/afcd-logo(-white)?\.png/g, (u, w) => (w ? l.dark : l.uri) || u) }; };

  api.get(base, read, write, async (c) => c.json({ ...(await C.control(c.var.db, c.var.cfg, me(c), c.req.param('id'))), mailbox: BOX.mailboxState(c.var.cfg), canConnect: can(c.var.user!.role, 'settings.admin') }));
  api.get(`${base}/people`, read, write, async (c) => c.json(await C.people(c.var.db, c.req.param('id'))));
  api.post(`${base}/preview`, read, write, async (c) => c.json(withLogo(c.var.cfg.siteRoot, await C.preview(c.var.db, c.var.cfg, c.req.param('id'), await body(c)))));
  api.post(`${base}/test`, read, write, async (c) => {
    const p = await C.preview(c.var.db, c.var.cfg, c.req.param('id'), await body(c)), u = me(c);
    if (!p.subject.trim() || !p.text.trim()) throw new AppError(422, 'Write the subject and the message first.');
    await deliver(c.var.cfg, { to: u.email, subject: `Test: ${p.subject}`.slice(0, 200), text: p.text });
    await audit(c.var.db, u, 'apply.messages.test', { type: 'apply_call', id: c.req.param('id') }, 'Sent a test email to themselves');
    return c.json({ to: u.email });
  });
  api.post(`${base}/send`, read, write, async (c) => c.json(await C.send(c.var.db, c.var.cfg, me(c), c.req.param('id'), await body(c))));
  api.post(`${base}/answer`, read, write, async (c) => c.json(await C.markAnswer(c.var.db, me(c), c.req.param('id'), await body(c))));

  api.get(`${base}/sent`, read, write, async (c) => c.json(await C.sentList(c.var.db, c.req.param('id'))));
  api.get(`${base}/sent/:batch`, read, write, async (c) => c.json(await C.sentPeople(c.var.db, c.req.param('id'), c.req.param('batch'))));
  api.post(`${base}/sent/:batch/stop`, read, write, async (c) => c.json(await C.stop(c.var.db, me(c), c.req.param('id'), c.req.param('batch'))));
  api.post(`${base}/sent/:batch/now`, read, write, async (c) => c.json(await C.sendNow(c.var.db, me(c), c.req.param('id'), c.req.param('batch'))));
  api.get(`${base}/email/:mid`, read, write, async (c) => c.json(withLogo(c.var.cfg.siteRoot, await C.message(c.var.db, c.var.cfg, c.req.param('id'), c.req.param('mid')))));

  api.get(`${base}/threads`, read, write, async (c) => c.json(await R.threads(c.var.db, c.var.cfg, me(c), c.req.param('id'))));
  api.get(`${base}/threads/:who`, read, write, async (c) => c.json(await R.thread(c.var.db, c.var.cfg, me(c), c.req.param('id'), c.req.param('who'))));
  api.put(`${base}/threads/:who`, read, write, async (c) => c.json(await R.update(c.var.db, me(c), c.req.param('id'), c.req.param('who'), await body(c))));
  api.post(`${base}/threads/:who/note`, read, write, async (c) => c.json(await R.note(c.var.db, me(c), c.req.param('id'), c.req.param('who'), await body(c)), 201));
  api.post(`${base}/threads/:who/reply`, read, write, async (c) => c.json(await R.reply(c.var.db, c.var.cfg, me(c), c.req.param('id'), c.req.param('who'), await body(c)), 201));
  api.post(`${base}/threads/:who/undo/:mid`, read, write, async (c) => c.json(await R.undo(c.var.db, me(c), c.req.param('id'), c.req.param('who'), c.req.param('mid'))));
  // the file itself is the body (one file a request); its name is in the address
  api.post(`${base}/threads/:who/files`, read, write, bodyLimit({ maxSize: R.MAX_OUT_BYTES + 1024, onError: (c) => c.json({ error: 'This file is too large. Send at most 15 MB.' }, 413) }), async (c) => {
    if (!/^application\/octet-stream/.test(c.req.header('content-type') ?? '')) throw new AppError(422, 'Send the file itself.');
    return c.json(await R.attach(c.var.db, c.var.cfg, me(c), c.req.param('id'), c.req.param('who'), (c.req.query('name') ?? '').slice(0, 200), new Uint8Array(await c.req.arrayBuffer())), 201);
  });
  api.delete(`${base}/files/:file`, read, write, async (c) => c.json(await R.detach(c.var.db, c.var.cfg, c.req.param('id'), c.req.param('file'))));
  api.get(`${base}/files/:file`, read, write, async (c) => {
    const f = await R.openFile(c.var.db, c.var.cfg, me(c), c.req.param('id'), c.req.param('file'));
    c.header('Content-Type', f.mime); c.header('Cache-Control', 'private, no-store'); c.header('X-Content-Type-Options', 'nosniff'); c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    const inline = c.req.query('inline') === '1' && (f.mime === 'application/pdf' || /^image\/(jpeg|png|webp)$/.test(f.mime));
    c.header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\w.\- ()]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    return c.body(f.bytes);
  });
  api.get(`${base}/saved`, read, write, async (c) => c.json(await R.saved(c.var.db, c.req.param('id'))));
  api.post(`${base}/saved`, read, write, async (c) => c.json(await R.saveSaved(c.var.db, me(c), c.req.param('id'), null, await body(c)), 201));
  api.put(`${base}/saved/:sid`, read, write, async (c) => c.json(await R.saveSaved(c.var.db, me(c), c.req.param('id'), c.req.param('sid'), await body(c))));
  api.delete(`${base}/saved/:sid`, read, write, async (c) => c.json(await R.deleteSaved(c.var.db, me(c), c.req.param('id'), c.req.param('sid'))));

  api.get(`${base}/rules`, read, write, async (c) => c.json(await RU.listRules(c.var.db, c.var.cfg, c.req.param('id'))));
  api.put(`${base}/rules/settings`, read, write, async (c) => c.json(await RU.saveBrakes(c.var.db, me(c), c.req.param('id'), await body(c))));
  api.post(`${base}/rules/preview`, read, write, async (c) => c.json(await RU.previewRule(c.var.db, c.req.param('id'), c.req.query('rule') ?? null, await body(c))));
  api.post(`${base}/rules`, read, write, async (c) => c.json(await RU.saveRule(c.var.db, me(c), c.req.param('id'), null, await body(c)), 201));
  api.put(`${base}/rules/:rule`, read, write, async (c) => c.json(await RU.saveRule(c.var.db, me(c), c.req.param('id'), c.req.param('rule'), await body(c))));
  api.delete(`${base}/rules/:rule`, read, write, async (c) => c.json(await RU.deleteRule(c.var.db, me(c), c.req.param('id'), c.req.param('rule'))));

  // the mailbox people's answers arrive in: one for the whole Studio, set up by an administrator
  api.get('/apply/mailbox', perm('settings.admin'), (c) => c.json(BOX.mailboxSettings(c.var.cfg)));
  api.put('/apply/mailbox', perm('settings.admin'), async (c) => c.json(await BOX.saveMailbox(c.var.db, c.var.cfg, me(c), await body(c))));
  api.post('/apply/mailbox/check', perm('settings.admin'), async (c) => c.json(await R.checkMailbox(c.var.db, c.var.cfg)));
}
