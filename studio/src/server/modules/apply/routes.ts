// AFCD Apply staff routes (under /studio/api/apply). Applicants never reach these: their API will live at /apply/v1,
// outside /studio, with no staff session (docs/adr/0004-afcd-apply.md).
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import * as t from '../../db/schema.ts';
import { AppError, perm, requireUser, type Env } from '../../http.ts';
import { publicRef, type MediaRow } from '../media/service.ts';
import * as C from './calls.ts';
import * as F from './forms.ts';
import { pageStatus } from './publish.ts';
import * as S from './submissions.ts';
import * as EX from './export.ts';
import * as BK from './export-book.ts';
import * as E from './evaluation.ts';
import * as D from './decisions.ts';
import * as MSG from './messages.ts';
import * as R from './responses.ts';
import * as P from './participants.ts';
import * as AL from './alumni.ts';
import * as MON from './monitor.ts';
import * as RET from './retention.ts';
import * as PU from './purge.ts';
import * as ER from './erase.ts';
import { applyGuard, scopeOf } from './access.ts';
import * as A from './access.ts';
import { callAnalytics, callAnswers, callCross, callFunnel, overviewTrends, programAnalytics } from './analytics.ts';
import { filePath } from './files.ts';
import * as REP from './report.ts';
import * as FU from './followups.ts';
import * as CI from './checkin.ts';
import * as PF from './pforms.ts';
import * as PFP from './pforms-public.ts';
import * as TM from './team.ts';
import { registerCommsRoutes } from './comms-routes.ts';
import { previewLogo } from '../settings/routes.ts';
import { existsSync, readFileSync } from 'node:fs';
import { HTTPException } from 'hono/http-exception';
import { can } from '../../rbac.ts';

/** After a change that can affect a public page: rebuild if needed. The change itself is already saved; a failed build is
 *  reported, never hidden, and the minute tick retries. */
async function refreshSite(c: Context<Env>) {
  try { return { refreshed: await c.var.publisher.refreshApplyPages(), error: null as string | null }; }
  catch (e) { console.error('[apply] page refresh failed', e); return { refreshed: false, error: `The website page could not be rebuilt yet: ${(e as Error).message}`.slice(0, 300) }; }
}

const mediaOut = (m: MediaRow) => ({ ...m, url: `/studio/media-file/${m.storageKey}-480.webp`, large: `/studio/media-file/${publicRef(m).src.split('/').pop()}` });

export function registerApplyRoutes(api: Hono<Env>) {
  const actor = (c: { var: Env['Variables'] }) => ({ id: c.var.user!.id, email: c.var.user!.email });
  // program-level access: every /apply route below is checked against the user's programs first (access.ts)
  api.use('/apply/*', applyGuard());
  // who is limited to which programs (Users & roles)
  api.get('/apply/access', perm('users.read'), async (c) => c.json(await A.accessOverview(c.var.db)));
  api.put('/apply/access/:userId', perm('users.manage'), async (c) => c.json(await A.setAccess(c.var.db, actor(c), c.req.param('userId'), await c.req.json().catch(() => ({})))));

  registerCommsRoutes(api);   // a call's communication centre (comms-routes.ts)

  api.get('/apply/overview', perm('apply.read'), async (c) => {
    const { db } = c.var; const u = requireUser(c);
    const sc = scopeOf(c);
    const o = await C.overview(db, new Date(), sc);
    // application counts are not personal data; the list of recent applications is, so only for those who may read them
    const counts = await S.submissionCounts(db, undefined, sc);
    const recent = can(u.role, 'apply.submission.read') ? (await S.listSubmissions(db, { limit: '10' }, sc)).items : null;
    const reviews = can(u.role, 'apply.evaluation.manage') ? await E.workloadSummary(db, sc) : null;
    const mine = can(u.role, 'apply.review') ? (await E.myAssignments(db, actor(c), sc)).filter((a) => a.status !== 'final' && a.status !== 'conflict').length : null;
    const outbox = can(u.role, 'apply.message') ? await MSG.outboxSummary(db, c.var.cfg, sc) : null;
    const toApprove = can(u.role, 'apply.decide') ? await D.awaitingApproval(db, u.id, u.role, sc) : null;
    const trends = await overviewTrends(db, new Date(), sc);
    const retention = await RET.retentionDue(db, sc);
    return c.json({ ...o, applications: counts, trends, recent, reviews, myPending: mine, toApprove, outbox, retention });
  });

  // ---------------------------------------------------------------- Applications (personal data)
  api.get('/apply/submissions', perm('apply.submission.read'), async (c) => c.json(await S.listSubmissions(c.var.db, c.req.query(), scopeOf(c))));
  api.get('/apply/submissions/by-call', perm('apply.submission.read'), async (c) => c.json(await S.countsByCall(c.var.db, scopeOf(c))));
  api.get('/apply/submissions/counts', perm('apply.read'), async (c) => c.json(await S.submissionCounts(c.var.db, c.req.query('call') || undefined, scopeOf(c))));
  api.get('/apply/submissions/:id', perm('apply.submission.read'), async (c) => c.json(await S.getSubmission(c.var.db, c.req.param('id'))));
  api.get('/apply/submissions/:id/files/:file', perm('apply.submission.read'), async (c) => {
    const f = await S.fileForDownload(c.var.db, c.var.cfg, actor(c), c.req.param('id'), c.req.param('file'));
    c.header('Content-Type', f.mime); c.header('Cache-Control', 'private, no-store'); c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    // ?inline=1 shows a PDF or an image in Studio's viewer (still signed in, still recorded); everything else downloads
    const inline = c.req.query('inline') === '1' && (f.mime === 'application/pdf' || /^image\/(jpeg|png|webp)$/.test(f.mime));
    c.header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${f.name.replace(/[^\w.\- ()]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    return c.body(f.bytes);
  });
  // applications people started and did not submit: who, how far they got, and the one follow-up email (followups.ts)
  api.get('/apply/calls/:id/unfinished', perm('apply.submission.read'), async (c) => c.json(await FU.listUnfinished(c.var.db, c.var.cfg, c.req.param('id'))));
  api.get('/apply/calls/:id/unfinished/preview', perm('apply.submission.read'), async (c) => {
    const p = await FU.previewFollowup(c.var.db, c.var.cfg, c.req.param('id'), c.req.query('lang'));
    // Studio's pages load no pictures from other addresses, so the preview carries the logo itself
    const logo = previewLogo(c.var.cfg.siteRoot);
    return c.json({ ...p, html: p.html?.replace(/https?:\/\/[^"]*\/assets\/brand\/afcd-logo(-white)?\.png/g, (u, w) => (w ? logo.dark : logo.uri) || u) });
  });
  api.post('/apply/calls/:id/unfinished/remind', perm('apply.submission.read'), perm('apply.message'), async (c) => c.json(await FU.queueFollowups(c.var.db, c.var.cfg, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  // event check-in: the selected participants and guests, the check-in email 48 hours before, QR codes at the door (checkin.ts)
  const jb = (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => ({}));
  api.get('/apply/calls/:id/checkin', perm('apply.submission.read'), async (c) => c.json(await CI.checkinView(c.var.db, c.var.cfg, c.req.param('id'))));
  api.put('/apply/calls/:id/checkin/event', perm('apply.call.manage'), async (c) => c.json(await CI.saveEvent(c.var.db, actor(c), c.req.param('id'), await jb(c))));
  api.post('/apply/calls/:id/checkin/links/:which', perm('apply.call.manage'), async (c) => c.json(await CI.newLink(c.var.db, actor(c), c.req.param('id'), c.req.param('which'))));
  api.get('/apply/calls/:id/checkin/preview', perm('apply.submission.read'), async (c) => {
    const p = await CI.previewEmail(c.var.db, c.var.cfg, c.req.param('id'), c.req.query('kind') ?? 'invite', c.req.query('lang'));
    const logo = previewLogo(c.var.cfg.siteRoot);
    // the QR picture in the preview is a sample (Studio's pages load no pictures from other addresses)
    const sample = `data:image/svg+xml;base64,${Buffer.from(CI.qrSvg('https://example.org/checkin-preview', 6)).toString('base64')}`;
    return c.json({ ...p, html: p.html?.replace(/https?:\/\/[^"]*\/assets\/brand\/afcd-logo(-white)?\.png/g, (u, w) => (w ? logo.dark : logo.uri) || u).replace(/https?:\/\/[^"]*\/checkin\/v1\/qr\/[^"]+\.png/g, sample) });
  });
  api.post('/apply/calls/:id/checkin/send', perm('apply.submission.read'), perm('apply.message'), async (c) => c.json(await CI.sendInvites(c.var.db, c.var.cfg, actor(c), c.req.param('id'), await jb(c))));
  api.post('/apply/calls/:id/checkin/remind', perm('apply.submission.read'), perm('apply.message'), async (c) => c.json(await CI.sendReminders(c.var.db, c.var.cfg, actor(c), c.req.param('id'), await jb(c))));
  api.post('/apply/calls/:id/checkin/guests', perm('apply.submission.manage'), async (c) => c.json(await CI.addGuest(c.var.db, actor(c), c.req.param('id'), await jb(c)), 201));
  api.post('/apply/calls/:id/checkin/guests/decide', perm('apply.submission.manage'), async (c) => c.json(await CI.decideGuests(c.var.db, actor(c), c.req.param('id'), await jb(c))));
  api.delete('/apply/calls/:id/checkin/guests/:gid', perm('apply.submission.manage'), async (c) => c.json(await CI.removeGuest(c.var.db, actor(c), c.req.param('id'), c.req.param('gid'))));
  api.post('/apply/calls/:id/checkin/scan', perm('apply.submission.read'), async (c) => c.json(await CI.scan(c.var.db, actor(c), c.req.param('id'), await jb(c))));
  api.put('/apply/calls/:id/checkin/people/:pid', perm('apply.submission.read'), async (c) => c.json(await CI.setArrived(c.var.db, actor(c), c.req.param('id'), c.req.param('pid'), await jb(c))));
  api.post('/apply/calls/:id/checkin/export', perm('apply.submission.read'), perm('apply.export'), async (c) => {
    const b = await jb(c) as { which?: string };
    const x = await CI.exportList(c.var.db, actor(c), c.req.param('id'), b.which ?? 'all');
    c.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); c.header('Cache-Control', 'private, no-store'); c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Disposition', `attachment; filename="${x.name.replace(/[^\w.-]/g, '_')}"`);
    return c.body(new Uint8Array(x.bytes));
  });
  // participant follow-up: programme dates, groups, forms, their emails, answers and analytics (pforms.ts)
  // Every account may read applications to evaluate them, but these answers hold health needs and contacts: only people who manage applications
  const FP = '/apply/calls/:id/follow-up' as const, see = perm('apply.submission.manage'), plan = perm('apply.call.manage'), mail = perm('apply.message');
  api.get('/apply/follow-up', see, async (c) => c.json(await PF.followUpList(c.var.db, c.var.cfg, scopeOf(c))));
  api.get(FP, see, async (c) => c.json(await PF.followUpView(c.var.db, c.var.cfg, c.req.param('id'))));
  api.put(`${FP}/dates`, see, plan, async (c) => c.json(await PF.saveDates(c.var.db, actor(c), c.req.param('id'), await jb(c))));
  api.post(`${FP}/groups`, see, plan, async (c) => c.json(await PF.addGroup(c.var.db, actor(c), c.req.param('id'), await jb(c)), 201));
  api.post(`${FP}/groups/split`, see, plan, async (c) => c.json(await PF.splitPeople(c.var.db, actor(c), c.req.param('id'))));
  api.post(`${FP}/groups/move`, see, plan, async (c) => c.json(await PF.movePeople(c.var.db, actor(c), c.req.param('id'), await jb(c))));
  api.put(`${FP}/groups/:gid`, see, plan, async (c) => c.json(await PF.renameGroup(c.var.db, actor(c), c.req.param('id'), c.req.param('gid'), await jb(c))));
  api.delete(`${FP}/groups/:gid`, see, plan, async (c) => c.json(await PF.deleteGroup(c.var.db, actor(c), c.req.param('id'), c.req.param('gid'))));
  api.post(`${FP}/groups/:gid/restore`, see, plan, async (c) => c.json(await PF.deleteGroup(c.var.db, actor(c), c.req.param('id'), c.req.param('gid'), true)));
  api.post(`${FP}/forms`, see, plan, async (c) => c.json(await PF.addForm(c.var.db, actor(c), c.req.param('id'), await jb(c)), 201));
  api.put(`${FP}/order`, see, plan, async (c) => c.json(await PF.orderForms(c.var.db, c.req.param('id'), await jb(c))));
  api.put(`${FP}/forms/:fid`, see, plan, async (c) => c.json(await PF.saveForm(c.var.db, actor(c), c.req.param('id'), c.req.param('fid'), await jb(c))));
  api.delete(`${FP}/forms/:fid`, see, plan, async (c) => c.json(await PF.deleteForm(c.var.db, actor(c), c.req.param('id'), c.req.param('fid'))));
  api.post(`${FP}/forms/:fid/restore`, see, plan, async (c) => c.json(await PF.deleteForm(c.var.db, actor(c), c.req.param('id'), c.req.param('fid'), true)));
  api.post(`${FP}/forms/:fid/duplicate`, see, plan, async (c) => c.json(await PF.duplicateForm(c.var.db, actor(c), c.req.param('id'), c.req.param('fid')), 201));
  api.put(`${FP}/forms/:fid/status`, see, plan, async (c) => c.json(await PF.setStatus(c.var.db, actor(c), c.req.param('id'), c.req.param('fid'), await jb(c))));
  api.post(`${FP}/forms/:fid/send`, see, mail, async (c) => c.json(await PF.send(c.var.db, c.var.cfg, actor(c), c.req.param('id'), c.req.param('fid'), 'invite', await jb(c))));
  api.post(`${FP}/forms/:fid/remind`, see, mail, async (c) => c.json(await PF.send(c.var.db, c.var.cfg, actor(c), c.req.param('id'), c.req.param('fid'), 'reminder', await jb(c))));
  api.get(`${FP}/forms/:fid/email`, see, async (c) => {
    const p = await PF.previewEmail(c.var.db, c.var.cfg, c.req.param('id'), c.req.param('fid'), c.req.query('lang'), c.req.query('kind')), logo = previewLogo(c.var.cfg.siteRoot);
    const html = p.html?.replace(/https?:\/\/[^"]*\/assets\/brand\/afcd-logo(-white)?\.png/g, (u, w) => (w ? logo.dark : logo.uri) || u);
    return c.json({ ...p, html: html && await PF.withPictures(c.var.db, c.var.cfg, html) });
  });
  api.get(`${FP}/forms/:fid/page`, see, async (c) => c.json({ html: await PFP.previewPage(c.var.db, c.var.cfg, c.req.param('id'), c.req.param('fid'), c.req.query('lang')) }));
  api.get(`${FP}/forms/:fid/qr`, see, async (c) => c.json(await PF.roomQr(c.var.db, c.var.cfg, c.req.param('id'), c.req.param('fid'))));
  api.get(`${FP}/forms/:fid/answers`, see, async (c) => c.json(await PF.answersView(c.var.db, c.req.param('id'), c.req.param('fid'))));
  api.get(`${FP}/people/:pid`, see, async (c) => c.json(await PF.personView(c.var.db, c.req.param('id'), c.req.param('pid'))));
  api.get(`${FP}/analytics`, see, async (c) => c.json(await PF.followUpAnalytics(c.var.db, c.req.param('id'), c.req.query('by'))));
  api.post(`${FP}/printed`, see, perm('apply.export'), async (c) => c.json(await PF.printed(c.var.db, actor(c), c.req.param('id'), await jb(c))));
  api.post(`${FP}/export`, see, perm('apply.export'), async (c) => {
    const x = await PF.exportFollowUp(c.var.db, actor(c), c.req.param('id'));
    c.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); c.header('Cache-Control', 'private, no-store'); c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Disposition', `attachment; filename="${x.name.replace(/[^\w.-]/g, '_')}"`);
    return c.body(new Uint8Array(x.bytes));
  });
  // Excel export of chosen applications: needs both reading applications and exporting; recorded in the audit log
  api.post('/apply/submissions/export.xlsx', perm('apply.submission.read'), perm('apply.export'), async (c) => {
    const x = await EX.exportApplicants(c.var.db, actor(c), await c.req.json().catch(() => ({})));
    c.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); c.header('Cache-Control', 'private, no-store'); c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Disposition', `attachment; filename="${x.filename}"`);
    return c.body(new Uint8Array(x.bytes));
  });
  api.post('/apply/submissions/bulk-eligibility', perm('apply.submission.manage'), async (c) => c.json(await S.bulkEligibility(c.var.db, actor(c), await c.req.json().catch(() => ({})))));
  api.post('/apply/submissions/bulk-status', perm('apply.submission.manage'), async (c) => c.json(await S.bulkStatus(c.var.db, actor(c), await c.req.json().catch(() => ({})))));
  api.post('/apply/submissions/:id/undo-decision', perm('apply.submission.manage'), async (c) => c.json(await S.undoDecision(c.var.db, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  api.post('/apply/submissions/:id/status', perm('apply.submission.manage'), async (c) => c.json(await S.setStatus(c.var.db, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  api.post('/apply/submissions/:id/eligibility', perm('apply.submission.manage'), async (c) => c.json(await S.setEligibility(c.var.db, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  // Delete moves an application to the bin (nothing erased); Restore brings it back. Both are audited.
  api.delete('/apply/submissions/:id', perm('apply.submission.manage'), async (c) => c.json(await S.deleteSubmission(c.var.db, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  api.post('/apply/submissions/:id/restore', perm('apply.submission.manage'), async (c) => c.json(await S.restoreSubmission(c.var.db, actor(c), c.req.param('id'))));
  // erase for good (Law 09-08, right to erasure): an application in the bin, Super Administrator only, the reference typed to confirm
  api.post('/apply/submissions/:id/erase', perm('apply.submission.manage'), async (c) => {
    if (requireUser(c).role !== 'super_admin') throw new HTTPException(403, { message: 'Only a Super Administrator can erase an application for good.' });
    return c.json(await ER.eraseSubmission(c.var.db, c.var.cfg, actor(c), c.req.param('id'), await c.req.json().catch(() => ({}))));
  });
  api.post('/apply/submissions/:id/printed', perm('apply.submission.read'), perm('apply.export'), async (c) => c.json(await S.recordPrint(c.var.db, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  api.post('/apply/submissions/:id/applicant', perm('apply.submission.manage'), async (c) => c.json(await S.correctApplicant(c.var.db, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  // teams: correct the list of team members (or read it from the answers again), and ask the lead for missing emails
  api.put('/apply/submissions/:id/team', perm('apply.submission.manage'), async (c) => c.json(await TM.setTeam(c.var.db, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  api.post('/apply/submissions/:id/team/ask', perm('apply.submission.read'), perm('apply.message'), async (c) => c.json(await TM.askLead(c.var.db, c.var.cfg, actor(c), c.req.param('id'))));
  api.get('/apply/calls/:id/team/preview', perm('apply.submission.read'), async (c) => {
    const p = await TM.previewLeadEmail(c.var.db, c.var.cfg, c.req.param('id'), c.req.query('lang'));
    const logo = previewLogo(c.var.cfg.siteRoot);
    return c.json({ ...p, html: p.html?.replace(/https?:\/\/[^"]*\/assets\/brand\/afcd-logo(-white)?\.png/g, (u, w) => (w ? logo.dark : logo.uri) || u) });
  });
  api.post('/apply/submissions/:id/notes', perm('apply.submission.manage'), async (c) => c.json(await S.addNote(c.var.db, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})))));
  api.get('/apply/calls', perm('apply.read'), async (c) => c.json(await C.listCalls(c.var.db, scopeOf(c))));
  api.get('/apply/calls/export.csv', perm('apply.export'), async (c) => {
    const csv = await C.exportCallsCsv(c.var.db, actor(c), scopeOf(c));
    c.header('Content-Type', 'text/csv; charset=utf-8'); c.header('Cache-Control', 'private, no-store');
    c.header('Content-Disposition', `attachment; filename="afcd-calls-${new Date().toISOString().slice(0, 10)}.csv"`);
    return c.body(csv);
  });
  api.post('/apply/calls', perm('apply.call.manage'), async (c) => c.json(await C.createCall(c.var.db, actor(c), await c.req.json().catch(() => ({}))), 201));
  api.get('/apply/calls/:id', perm('apply.read'), async (c) => {
    const { db } = c.var;
    const call = await C.loadCall(db, c.req.param('id'));
    const [m] = call.heroMediaId ? await db.select().from(t.media).where(eq(t.media.id, call.heroMediaId)) : [];
    const u = requireUser(c);
    return c.json({ ...call, media: m ? mediaOut(m) : null, problems: await C.callProblems(db, call), history: await C.callHistory(db, call.id),
      actions: C.allowedActions(u.role, call.status), serverTime: new Date().toISOString(), page: await pageStatus(db, c.var.cfg, call.id) });
  });
  api.put('/apply/calls/:id', perm('apply.call.manage'), async (c) => {
    const r = await C.updateCall(c.var.db, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})));
    return c.json({ ...r, site: await refreshSite(c) });
  });
  api.post('/apply/calls/:id/transition', perm('apply.read'), async (c) => {
    const r = await C.transitionCall(c.var.db, actor(c), requireUser(c).role, c.req.param('id'), await c.req.json().catch(() => ({})));
    return c.json({ ...r, site: await refreshSite(c) });
  });
  // delete for good (archived calls only, Super Administrator only, the reference typed to confirm)
  const superOnly: MiddlewareHandler<Env> = async (c, next) => { if (requireUser(c).role !== 'super_admin') throw new HTTPException(403, { message: 'Only a Super Administrator can delete a call for good.' }); await next(); };
  api.get('/apply/calls/:id/purge', perm('apply.call.manage'), superOnly, async (c) => c.json(await PU.purgePreview(c.var.db, c.req.param('id'))));
  api.post('/apply/calls/:id/purge', perm('apply.call.manage'), superOnly, async (c) => {
    const r = await PU.purgeCall(c.var.db, c.var.cfg, actor(c), c.req.param('id'), await c.req.json().catch(() => ({})));
    return c.json({ ...r, site: await refreshSite(c) });
  });
  api.post('/apply/calls/:id/duplicate', perm('apply.call.manage'), async (c) => c.json(await C.duplicateCall(c.var.db, actor(c), c.req.param('id')), 201));
}

/** Application forms and templates (Form builder, Templates). */
export function registerApplyFormRoutes(api: Hono<Env>) {
  const actor = (c: { var: Env['Variables'] }) => ({ id: c.var.user!.id, email: c.var.user!.email });
  const body = (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => ({}));
  const download = (c: Context<Env>, name: string, data: unknown) => {
    c.header('Content-Type', 'application/json; charset=utf-8'); c.header('Cache-Control', 'private, no-store');
    c.header('Content-Disposition', `attachment; filename="${name.replace(/[^a-z0-9._-]+/gi, '-')}.json"`);
    return c.body(JSON.stringify(data, null, 2));
  };

  api.get('/apply/forms', perm('apply.read'), async (c) => c.json(await F.listForms(c.var.db, scopeOf(c))));
  api.get('/apply/calls/:id/form', perm('apply.read'), async (c) => c.json(await F.loadForm(c.var.db, c.req.param('id'))));
  api.post('/apply/calls/:id/form', perm('apply.form.edit'), async (c) => c.json(await F.createForm(c.var.db, actor(c), c.req.param('id'), await body(c)), 201));
  api.put('/apply/calls/:id/form', perm('apply.form.edit'), bodyLimit({ maxSize: 1_100_000, onError: () => { throw new AppError(422, 'The form is too large.'); } }),
    async (c) => c.json(await F.saveForm(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.post('/apply/calls/:id/form/publish', perm('apply.call.publish'), async (c) => {
    const r = await F.publishForm(c.var.db, actor(c), c.req.param('id'), await body(c));
    return c.json({ ...r, site: await refreshSite(c) });
  });
  api.post('/apply/calls/:id/form/import', perm('apply.form.edit'), bodyLimit({ maxSize: 1_100_000, onError: () => { throw new AppError(422, 'The file is too large.'); } }), async (c) => {
    const b = z.object({ data: z.unknown(), rev: z.number().int() }).strict().safeParse(await body(c));
    if (!b.success) throw new AppError(422, 'Send the file and the revision you loaded.');
    return c.json(await F.saveForm(c.var.db, actor(c), c.req.param('id'), { definition: F.unwrapImport(b.data.data), rev: b.data.rev }, 'import'));
  });
  api.post('/apply/calls/:id/form/template', perm('apply.form.edit'), async (c) => {
    const b = z.object({ template: z.string().max(80), rev: z.number().int() }).strict().safeParse(await body(c));
    if (!b.success) throw new AppError(422, 'Choose a template.');
    const src = await F.templateDefinition(c.var.db, b.data.template);
    return c.json(await F.saveForm(c.var.db, actor(c), c.req.param('id'), { definition: src.def, rev: b.data.rev }, 'template', src.label));
  });
  api.get('/apply/calls/:id/form/export', perm('apply.read'), async (c) => {
    const d = await F.exportForm(c.var.db, actor(c), c.req.param('id'));
    return download(c, `${d.source.reference}-form`, d);
  });
  api.get('/apply/calls/:id/form/versions/:n', perm('apply.read'), async (c) => c.json(await F.formVersion(c.var.db, c.req.param('id'), Number(c.req.param('n')) || 0)));

  api.get('/apply/templates', perm('apply.read'), async (c) => c.json(await F.listTemplates(c.var.db, c.req.query('archived') === '1')));
  api.get('/apply/templates/:id', perm('apply.read'), async (c) => c.json(await F.getTemplate(c.var.db, c.req.param('id'))));
  api.get('/apply/templates/:id/export', perm('apply.read'), async (c) => { const d = await F.exportTemplate(c.var.db, c.req.param('id')); return download(c, `template-${d.name}-v${d.version}`, d); });
  api.post('/apply/templates', perm('apply.form.edit'), bodyLimit({ maxSize: 1_100_000, onError: () => { throw new AppError(422, 'The file is too large.'); } }),
    async (c) => c.json(await F.createTemplate(c.var.db, actor(c), await body(c)), 201));
  api.put('/apply/templates/:id', perm('apply.form.edit'), bodyLimit({ maxSize: 1_100_000, onError: () => { throw new AppError(422, 'The template is too large.'); } }),
    async (c) => c.json(await F.updateTemplate(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.post('/apply/templates/:id/archive', perm('apply.form.edit'), async (c) => c.json(await F.archiveTemplate(c.var.db, actor(c), c.req.param('id'), true)));
  api.post('/apply/templates/:id/restore', perm('apply.form.edit'), async (c) => c.json(await F.archiveTemplate(c.var.db, actor(c), c.req.param('id'), false)));
}

/** Evaluation (rubric, assignments, reviews) and decisions. Reviewers reach only their own assignments. */
export function registerApplyEvaluationRoutes(api: Hono<Env>) {
  const actor = (c: { var: Env['Variables'] }) => ({ id: c.var.user!.id, email: c.var.user!.email });
  const body = (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => ({}));
  const reviewer: MiddlewareHandler<Env> = async (c, next) => {
    const u = requireUser(c);
    if (!can(u.role, 'apply.review') && !can(u.role, 'apply.evaluation.manage')) throw new HTTPException(403, { message: 'Your role cannot do this (apply.review).' });
    await next();
  };

  api.get('/apply/calls/:id/rubric', perm('apply.evaluation.manage'), async (c) => c.json(await E.getRubric(c.var.db, c.req.param('id'))));
  api.put('/apply/calls/:id/rubric', perm('apply.evaluation.manage'), async (c) => c.json(await E.saveRubric(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.post('/apply/calls/:id/rubric/publish', perm('apply.evaluation.manage'), async (c) => c.json(await E.publishRubric(c.var.db, actor(c), c.req.param('id'))));
  api.get('/apply/calls/:id/evaluation', perm('apply.evaluation.manage'), async (c) => c.json(await E.progress(c.var.db, c.req.param('id'))));
  api.post('/apply/calls/:id/assignments', perm('apply.evaluation.manage'), async (c) => c.json(await E.assign(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.delete('/apply/assignments/:id', perm('apply.evaluation.manage'), async (c) => c.json(await E.unassign(c.var.db, actor(c), c.req.param('id'))));
  api.get('/apply/reviewers', perm('apply.evaluation.manage'), async (c) => c.json(await E.reviewerPool(c.var.db, c.req.query('call') || undefined)));
  api.get('/apply/submissions/:id/reviews', perm('apply.evaluation.manage'), async (c) => c.json(await E.reviewsOf(c.var.db, c.req.param('id'))));

  api.get('/apply/my-reviews', reviewer, async (c) => c.json(await E.myAssignments(c.var.db, actor(c), scopeOf(c))));
  api.get('/apply/my-reviews/rubrics', reviewer, async (c) => c.json(await E.myRubrics(c.var.db, actor(c), scopeOf(c))));
  api.get('/apply/reviews/:id', reviewer, async (c) => c.json(await E.reviewView(c.var.db, actor(c), c.req.param('id'))));
  api.post('/apply/reviews/:id/coi', reviewer, async (c) => c.json(await E.declare(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.put('/apply/reviews/:id', reviewer, async (c) => c.json(await E.saveReview(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.post('/apply/reviews/:id/final', reviewer, async (c) => c.json(await E.finalizeReview(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.get('/apply/reviews/:id/files/:file', reviewer, async (c) => {
    const f = await E.reviewerFile(c.var.db, actor(c), c.req.param('id'), c.req.param('file'));
    const p = filePath(c.var.cfg, f.storageKey);
    if (!existsSync(p)) throw new AppError(404, 'File not found.');
    c.header('Content-Type', f.mime); c.header('Cache-Control', 'private, no-store'); c.header('X-Content-Type-Options', 'nosniff'); c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    c.header('Content-Disposition', `attachment; filename="${f.originalName.replace(/[^\w.\- ()]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.originalName)}`);
    return c.body(new Uint8Array(readFileSync(p)));
  });

  api.get('/apply/decisions', perm('apply.submission.read'), async (c) => c.json(await D.listDecisions(c.var.db, { call: c.req.query('call'), status: c.req.query('status') }, scopeOf(c))));
  api.post('/apply/decisions', perm('apply.submission.manage'), async (c) => c.json(await D.propose(c.var.db, actor(c), await body(c)), 201));
  api.post('/apply/decisions/decide', perm('apply.decide'), async (c) => c.json(await D.decide(c.var.db, actor(c), requireUser(c).role, await body(c))));
  api.post('/apply/decisions/:id/withdraw', perm('apply.submission.manage'), async (c) => c.json(await D.withdrawDecision(c.var.db, actor(c), c.req.param('id'))));
}

/** Communications: email templates, receipts, decision notices, messages to applicants, the outbox. */
export function registerApplyMessageRoutes(api: Hono<Env>) {
  const actor = (c: { var: Env['Variables'] }) => ({ id: c.var.user!.id, email: c.var.user!.email });
  const body = (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => ({}));
  const callOrNull = (v: string | undefined) => (v && v !== 'default' ? v : null);
  api.get('/apply/email-templates', perm('apply.message'), async (c) => c.json(await MSG.listTemplates(c.var.db, callOrNull(c.req.query('call')))));
  api.put('/apply/email-templates/:key', perm('apply.message'), async (c) => c.json(await MSG.saveTemplate(c.var.db, actor(c), callOrNull(c.req.query('call')), c.req.param('key'), await body(c))));
  api.delete('/apply/email-templates/:key', perm('apply.message'), async (c) => c.json(await MSG.resetTemplate(c.var.db, actor(c), c.req.query('call') ?? '', c.req.param('key'))));
  // data retention: when applications pass their retention date (nothing is deleted), the period, and postponing with a reason
  api.get('/apply/calls/:id/retention', perm('apply.read'), async (c) => c.json(await RET.getRetention(c.var.db, c.req.param('id'))));
  api.put('/apply/calls/:id/retention', perm('apply.call.manage'), async (c) => c.json(await RET.setRetentionMonths(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.post('/apply/calls/:id/retention/postpone', perm('apply.call.manage'), async (c) => c.json(await RET.postpone(c.var.db, actor(c), c.req.param('id'), await body(c))));
  // intake monitoring: the target, a forecast, and alert emails to chosen Studio users (counts only)
  api.get('/apply/intake', perm('apply.read'), async (c) => c.json(await MON.intakeAll(c.var.db, scopeOf(c))));
  api.get('/apply/calls/:id/monitoring', perm('apply.read'), async (c) => c.json(await MON.getMonitoring(c.var.db, c.var.cfg, c.req.param('id'), can(requireUser(c).role, 'apply.call.manage'))));
  api.put('/apply/calls/:id/monitoring', perm('apply.call.manage'), async (c) => c.json(await MON.setMonitoring(c.var.db, c.var.cfg, actor(c), c.req.param('id'), await body(c))));
  api.post('/apply/calls/:id/monitoring/test', perm('apply.call.manage'), async (c) => c.json(await MON.sendTest(c.var.db, c.var.cfg, actor(c), c.req.param('id'))));
  api.put('/apply/calls/:id/auto-emails', perm('apply.message'), async (c) => c.json(await MSG.setAutoStageEmails(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.get('/apply/calls/:id/outbox', perm('apply.message'), async (c) => c.json(await MSG.outboxSummary(c.var.db, c.var.cfg, [c.req.param('id')])));
  api.put('/apply/calls/:id/receipts', perm('apply.message'), async (c) => c.json(await MSG.setReceipt(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.put('/apply/calls/:id/submission-settings', perm('apply.call.manage'), async (c) => c.json(await MSG.setSubmissionSettings(c.var.db, actor(c), c.req.param('id'), await body(c))));
  api.post('/apply/messages/preview', perm('apply.message'), async (c) => c.json(await MSG.preview(c.var.db, await body(c))));
  api.post('/apply/messages/decisions', perm('apply.message'), async (c) => c.json(await MSG.queueDecisionNotices(c.var.db, actor(c), await body(c))));
  api.post('/apply/messages/stage', perm('apply.message'), async (c) => c.json(await MSG.queueStage(c.var.db, actor(c), await body(c))));
  // the responses table (spreadsheet view of one call): columns, server-side filters, saved views
  api.get('/apply/calls/:id/responses/columns', perm('apply.submission.read'), async (c) => c.json(await R.listColumns(c.var.db, c.req.param('id'))));
  api.post('/apply/calls/:id/responses', perm('apply.submission.read'), async (c) => c.json(await R.queryResponses(c.var.db, c.req.param('id'), await body(c), scopeOf(c))));
  api.post('/apply/calls/:id/responses/count', perm('apply.submission.read'), async (c) => c.json(await R.countResponses(c.var.db, c.req.param('id'), await body(c))));
  api.post('/apply/calls/:id/responses/ids', perm('apply.submission.read'), async (c) => c.json(await R.matchingIds(c.var.db, c.req.param('id'), await body(c))));
  api.post('/apply/calls/:id/responses/export', perm('apply.submission.read'), perm('apply.export'), async (c) => {
    const x = await EX.exportResponses(c.var.db, actor(c), c.req.param('id'), await body(c));
    c.header('Content-Type', x.type); c.header('Cache-Control', 'private, no-store'); c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Disposition', `attachment; filename="${x.filename}"`);
    return c.body(new Uint8Array(x.bytes));
  });
  // the Applicants tab's Export screen: live counts and first rows, then the Excel workbook or the PDF's content (recorded)
  api.post('/apply/calls/:id/export/preview', perm('apply.submission.read'), perm('apply.export'), async (c) => { c.header('Cache-Control', 'private, no-store'); return c.json(await BK.exportPreview(c.var.db, c.req.param('id'), await body(c))); });
  api.post('/apply/calls/:id/export', perm('apply.submission.read'), perm('apply.export'), async (c) => {
    const x = await BK.exportCall(c.var.db, c.var.cfg, actor(c), c.req.param('id'), await body(c));
    c.header('Cache-Control', 'private, no-store'); c.header('X-Content-Type-Options', 'nosniff');
    if ('pdf' in x) return c.json(x.pdf);
    c.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    c.header('Content-Disposition', `attachment; filename="${x.filename}"`);
    return c.body(new Uint8Array(x.bytes));
  });
  api.get('/apply/analytics', perm('apply.submission.read'), async (c) => c.json(await programAnalytics(c.var.db, c.req.query(), scopeOf(c))));
  api.post('/apply/calls/:id/analytics', perm('apply.submission.read'), async (c) => c.json(await callAnalytics(c.var.db, c.req.param('id'), await body(c))));
  // the deeper reading (depth.ts) with its findings in plain sentences, over the applications the filter selects
  api.post('/apply/calls/:id/analytics/depth', perm('apply.submission.read'), async (c) => c.json(await REP.callReading(c.var.db, c.req.param('id'), await body(c))));
  api.get('/apply/calls/:id/analytics/funnel', perm('apply.submission.read'), async (c) => c.json(await callFunnel(c.var.db, c.req.param('id'))));
  api.post('/apply/calls/:id/analytics/cross', perm('apply.submission.read'), async (c) => c.json(await callCross(c.var.db, c.req.param('id'), await body(c))));
  api.post('/apply/calls/:id/analytics/answers', perm('apply.submission.read'), async (c) => c.json(await callAnswers(c.var.db, c.req.param('id'), await body(c))));
  // the call's report: the dataset for PDF and Word (put together in the browser), or the Excel workbook. Including
  // applicants' answers needs the export permission; every report is recorded in the audit log
  api.get('/apply/calls/:id/report', perm('apply.submission.read'), async (c) => c.json(await REP.reportCover(c.var.db, c.req.param('id'))));
  api.post('/apply/calls/:id/report', perm('apply.submission.read'), async (c) => {
    const format = c.req.query('format') === 'docx' ? 'docx' : 'pdf';
    const d = await REP.reportData(c.var.db, actor(c), c.req.param('id'), await body(c), can(requireUser(c).role, 'apply.export'));
    await REP.recordReport(c.var.db, actor(c), d, format);
    c.header('Cache-Control', 'private, no-store');
    return c.json({ ...d, method: REP.METHOD(d) });
  });
  api.post('/apply/calls/:id/report.xlsx', perm('apply.submission.read'), async (c) => {
    const d = await REP.reportData(c.var.db, actor(c), c.req.param('id'), await body(c), can(requireUser(c).role, 'apply.export'));
    const x = REP.reportXlsx(d, await REP.reportLogos(c.var.cfg, d));
    await REP.recordReport(c.var.db, actor(c), d, 'xlsx');
    c.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); c.header('Cache-Control', 'private, no-store'); c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Disposition', `attachment; filename="${x.filename}"`);
    return c.body(new Uint8Array(x.bytes));
  });
  // participants: the selected applicants (and the waiting list), to export or print; printing is recorded like an export
  api.get('/apply/calls/:id/participants', perm('apply.submission.read'), async (c) => c.json(await P.participants(c.var.db, c.req.param('id'))));
  // who was written to and how it went; writing itself goes through the composer (messages/compose, with `people`)
  api.get('/apply/calls/:id/participants/emails', perm('apply.submission.read'), perm('apply.message'), async (c) => c.json(await MSG.participantEmails(c.var.db, c.req.param('id'))));
  api.post('/apply/calls/:id/participants/printed', perm('apply.submission.read'), perm('apply.export'), async (c) => c.json(await P.recordPrint(c.var.db, actor(c), c.req.param('id'), await body(c))));
  // alumni: the selected participants joining the mailing list (only those who agreed in the form); needs the mailing list rights too
  api.post('/apply/calls/:id/participants/mailing', perm('apply.submission.read'), perm('mailing.manage'), async (c) => c.json(await AL.participantsToMailing(c.var.db, actor(c), c.req.param('id'), await body(c))));
  // alumni across calls and programs: everyone ever selected, and one person's other applications (both within the user's programs)
  api.get('/apply/alumni', perm('apply.submission.read'), async (c) => c.json(await AL.listAlumni(c.var.db, c.req.query(), scopeOf(c))));
  api.get('/apply/alumni/export.csv', perm('apply.submission.read'), perm('apply.export'), async (c) => {
    const csv = await AL.exportAlumni(c.var.db, actor(c), c.req.query(), scopeOf(c));
    c.header('Content-Type', 'text/csv; charset=utf-8'); c.header('Cache-Control', 'private, no-store');
    c.header('Content-Disposition', `attachment; filename="afcd-alumni-${new Date().toISOString().slice(0, 10)}.csv"`);
    return c.body(csv);
  });
  api.post('/apply/alumni/printed', perm('apply.submission.read'), perm('apply.export'), async (c) => c.json(await AL.recordAlumniPrint(c.var.db, actor(c), await body(c))));
  api.get('/apply/submissions/:id/related', perm('apply.submission.read'), async (c) => c.json(await AL.related(c.var.db, c.req.param('id'), scopeOf(c))));
  api.get('/apply/calls/:id/views', perm('apply.submission.read'), async (c) => c.json(await R.listViews(c.var.db, actor(c), c.req.param('id'))));
  api.post('/apply/calls/:id/views', perm('apply.submission.read'), async (c) => c.json(await R.saveView(c.var.db, actor(c), c.req.param('id'), await body(c), can(c.var.user!.role, 'apply.submission.manage')), 201));
  api.put('/apply/calls/:id/views/:view', perm('apply.submission.read'), async (c) => c.json(await R.saveView(c.var.db, actor(c), c.req.param('id'), await body(c), can(c.var.user!.role, 'apply.submission.manage'), c.req.param('view'))));
  api.delete('/apply/calls/:id/views/:view', perm('apply.submission.read'), async (c) => c.json(await R.deleteView(c.var.db, actor(c), c.req.param('id'), c.req.param('view'), can(c.var.user!.role, 'apply.submission.manage'))));
  api.post('/apply/messages/compose/context', perm('apply.message'), async (c) => c.json(await MSG.composeContext(c.var.db, await body(c))));
  api.post('/apply/messages/compose/preview', perm('apply.message'), async (c) => {
    const p = await MSG.composePreview(c.var.db, c.var.cfg, await body(c)), logo = previewLogo(c.var.cfg.siteRoot);   // the preview carries the logo itself, as above
    return c.json({ ...p, html: p.html?.replace(/https?:\/\/[^"]*\/assets\/brand\/afcd-logo(-white)?\.png/g, (u, w) => (w ? logo.dark : logo.uri) || u) });
  });
  api.post('/apply/messages/compose/send', perm('apply.message'), async (c) => c.json(await MSG.composeSend(c.var.db, actor(c), await body(c))));
  api.post('/apply/messages/custom', perm('apply.message'), async (c) => c.json(await MSG.queueCustom(c.var.db, actor(c), await body(c))));
  api.get('/apply/messages', perm('apply.message'), async (c) => c.json(await MSG.listMessages(c.var.db, { call: c.req.query('call'), status: c.req.query('status'), submission: c.req.query('submission') }, scopeOf(c))));
  api.get('/apply/messages/:id', perm('apply.message'), async (c) => c.json(await MSG.messageBody(c.var.db, c.req.param('id'))));
  api.post('/apply/messages/:id/retry', perm('apply.message'), async (c) => c.json(await MSG.retry(c.var.db, actor(c), c.req.param('id'))));
  api.post('/apply/messages/:id/cancel', perm('apply.message'), async (c) => c.json(await MSG.cancel(c.var.db, actor(c), c.req.param('id'))));
}
