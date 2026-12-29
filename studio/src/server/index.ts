// Starts AFCD Studio: opens the database (applying migrations) and serves the app.
import { serve } from '@hono/node-server';
import { loadConfig } from './config.ts';
import { openDb } from './db/client.ts';
import { createApp } from './app.ts';
import { purgeExpired } from './modules/forms/service.ts';
import * as GSC from './modules/google/gsc.ts';
import { enqueue } from './modules/jobs/service.ts';
import { runCallSchedule } from './modules/apply/calls.ts';
import { purgeExpiredDrafts } from './modules/apply/applicant.ts';
import { processQueue } from './modules/apply/messages.ts';
import { checkMailbox } from './modules/apply/replies.ts';
import { runRules } from './modules/apply/rules.ts';
import { sweepUnsent } from './modules/apply/comms-files.ts';
import { runReminders } from './modules/apply/reminders.ts';
import { runFollowups } from './modules/apply/followups.ts';
import { runCheckins } from './modules/apply/checkin.ts';
import { runFollowUp } from './modules/apply/pforms.ts';
import { syncAll as syncSheets } from './modules/apply/sheets.ts';
import { runAlerts } from './modules/apply/monitor.ts';
import { runRetention } from './modules/apply/retention.ts';
import { BIN_DAYS, emptyBin } from './modules/apply/erase.ts';
import { purgeSecurityRecords } from './modules/security/service.ts';
import { eraseCommunityData } from './modules/community/service.ts';
import { sendCommunityEmails } from './modules/community/alerts.ts';
import { processAcks } from './modules/inbox/ack.ts';
import { processQueue as processMailing } from './modules/mailing/queue.ts';
import { purgeUnconfirmed } from './modules/mailing/service.ts';
import * as HEALTH from './modules/health/service.ts';

const cfg = loadConfig();
const { db } = await openDb(cfg);
const { app, publisher, runJobs } = createApp(db, cfg);

// Scheduled publishing: checks every minute. Each publish is verified like a manual one; failures return the story
// to "approved" and are shown on the Publishing page. Both loops run through HEALTH.loop: a run still going when the
// next tick comes is never started twice (that tick is skipped), and each part that fails is reported on the
// Dashboard's site checks and at /studio/api/health/details as well as in the server log.
const report = (fail: (m: string) => void, part: string) => (e: unknown) => { console.error(`[scheduler] ${part}`, e); fail(`${part}: ${(e as Error)?.message ?? String(e)}`); };
const tick = HEALTH.loop('scheduler', 'The scheduler (scheduled publishing, calls, events)', 60_000, async (fail) => {
  try { for (const r of await publisher.runScheduled()) { console.log(`[scheduler] ${r.ok ? 'published' : 'FAILED'} ${r.id}${r.error ? `: ${r.error}` : ''}`); if (!r.ok) fail(`scheduled publish failed: ${r.error ?? r.id}`); } }
  catch (e) { report(fail, 'scheduled publishing')(e); }
  // AFCD Apply: calls open and close on server time
  try { for (const r of await runCallSchedule(db)) console.log(`[scheduler] call ${r.reference} ${r.to}`); }
  catch (e) { report(fail, 'apply calls')(e); }
  try { if (await publisher.refreshApplyPages()) console.log('[scheduler] application pages rebuilt'); }
  catch (e) { report(fail, 'application pages')(e); }
  try { if (await publisher.refreshCommunityPages()) console.log('[scheduler] community pages rebuilt'); }
  catch (e) { report(fail, 'community pages')(e); }
  try { const n = await sendCommunityEmails(db, cfg); if (n) console.log(`[scheduler] sent ${n} community email(s)`); }
  catch (e) { report(fail, 'community emails')(e); }
  try { const n = await purgeExpiredDrafts(db, cfg); if (n) console.log(`[scheduler] deleted ${n} expired application draft(s)`); }
  catch (e) { report(fail, 'application drafts')(e); }
  // AFCD Apply: the deadline reminder applicants asked for
  try { const n = await runReminders(db, cfg); if (n.sent || n.failed) console.log(`[scheduler] deadline reminders sent ${n.sent}, failed ${n.failed}`); if (n.failed) fail(`deadline reminders: ${n.failed} not sent`); }
  catch (e) { report(fail, 'deadline reminders')(e); }
  // AFCD Apply: the follow-up emails staff asked for, to people who started an application and stopped
  try { const n = await runFollowups(db, cfg); if (n.sent || n.failed) console.log(`[scheduler] follow-up emails sent ${n.sent}, failed ${n.failed}`); if (n.failed) fail(`follow-up emails: ${n.failed} not sent`); }
  catch (e) { report(fail, 'follow-up emails')(e); }
  // AFCD Apply: the event check-in email, 48 hours before each event, and the reminders staff asked for
  try { const n = await runCheckins(db, cfg); if (n.sent || n.failed) console.log(`[scheduler] check-in emails sent ${n.sent}, failed ${n.failed}`); if (n.failed) fail(`check-in emails: ${n.failed} not sent`); }
  catch (e) { report(fail, 'check-in emails')(e); }
  // AFCD Apply → communication centre: emails people sent back, then what the automatic rules have to send
  try { const r = await checkMailbox(db, cfg); if (r.kept) console.log(`[scheduler] ${r.kept} email(s) from applicants received`); if (r.on && r.error) fail(`mailbox: ${r.error}`); }
  catch (e) { report(fail, 'mailbox')(e); }
  try { const r = await runRules(db, cfg); if (r.queued || r.alerts) console.log(`[scheduler] automatic emails queued ${r.queued}, notes to the team ${r.alerts}`); }
  catch (e) { report(fail, 'automatic emails')(e); }
  // AFCD Apply: the forms selected people answer (a call's Follow-up tab): due emails and reminders staff asked for
  try { const n = await runFollowUp(db, cfg); if (n.sent || n.failed) console.log(`[scheduler] participant form emails sent ${n.sent}, failed ${n.failed}`); if (n.failed) fail(`participant form emails: ${n.failed} not sent`); }
  catch (e) { report(fail, 'participant form emails')(e); }
  // Events move from "upcoming" to "past" when their last day ends (Morocco time): rebuild then. At most every 15 minutes.
  if (Date.now() - lastEventCheck > 15 * 60_000) {
    lastEventCheck = Date.now();
    try { if (await publisher.refreshEventStates()) console.log('[scheduler] events calendar rebuilt'); }
    catch (e) { report(fail, 'events refresh')(e); }
    try { if (await publisher.refreshOpportunityStates()) console.log('[scheduler] opportunities rebuilt'); }
    catch (e) { report(fail, 'opportunities refresh')(e); }
    try { const n = await purgeExpired(db); if (n) console.log(`[scheduler] deleted ${n} form message(s) past retention`); }
    catch (e) { report(fail, 'forms retention')(e); }
    try { const n = await eraseCommunityData(db); if (n) console.log(`[scheduler] erased ${n} community record(s)`); }
    catch (e) { report(fail, 'community retention')(e); }
    try { const n = await purgeUnconfirmed(db); if (n) console.log(`[scheduler] deleted ${n} unconfirmed newsletter address(es)`); }
    catch (e) { report(fail, 'mailing list retention')(e); }
    // AFCD Apply → intake alerts (weekly summary, behind target) for calls that chose people to get them
    try { const n = await runAlerts(db, cfg); if (n) console.log(`[scheduler] sent ${n} intake alert email(s)`); }
    catch (e) { report(fail, 'intake alerts')(e); }
    // Security records: expired sessions, sign-in attempts after 7 days, activity log after 2 years (modules/security)
    try { const n = await purgeSecurityRecords(db); if (n.sessions + n.signIns + n.audit) console.log(`[scheduler] security clean-up: ${n.sessions} expired session(s), ${n.signIns} sign-in record(s), ${n.audit} activity entr(ies)`); }
    catch (e) { report(fail, 'security clean-up')(e); }
    // AFCD Apply → the bin: applications deleted more than 30 days ago are erased for good (Law 09-08)
    try { const n = await emptyBin(db, cfg); if (n) console.log(`[scheduler] erased ${n} application(s) from Deleted after ${BIN_DAYS} days`); }
    catch (e) { report(fail, 'applications bin')(e); }
    // AFCD Apply → retention: flags calls whose applications passed their retention date (nothing is deleted)
    try { await sweepUnsent(db, cfg); }
    catch (e) { report(fail, 'unsent files')(e); }
    try { const n = await runRetention(db); if (n) console.log(`[scheduler] ${n} call(s) flagged as past their retention date`); }
    catch (e) { report(fail, 'retention flags')(e); }
  }
});
let lastEventCheck = 0;
setInterval(() => { void tick().then((r) => { if (r === 'skipped') console.log('[scheduler] previous run still going; this tick skipped'); }); }, 60_000).unref();

// SEO Pro background jobs (Search Console sync, ...): one job at a time, every 10 seconds when there is work.
// Search Console is re-synced daily when it is connected and auto sync is on.
const jobsTick = HEALTH.loop('jobs', 'Background jobs and the email outbox', 10_000, async (fail) => {
  try {
    const c = await GSC.connection(db);
    if (c?.status === 'connected' && c.property && (await GSC.settings(db)).autoSync && (!c.lastSyncAt || Date.now() - c.lastSyncAt.getTime() > 20 * 3600_000)) await enqueue(db, 'gsc_sync');
    for (let i = 0; i < 5; i++) { const j = await runJobs(); if (!j) break; console.log(`[jobs] ${j.kind} ${j.status}${j.error ? `: ${j.error}` : ''}`); }
    // AFCD Apply outbox: a few emails every 10 seconds, with retries (modules/apply/messages.ts)
    const m = await processQueue(db, cfg); if (m.sent || m.failed) console.log(`[apply] emails sent ${m.sent}, failed ${m.failed}`);
    // AFCD Apply → Google Sheets: linked sheets whose applications changed, every 5 minutes (modules/apply/sheets.ts)
    if (Date.now() - lastSheets > 5 * 60_000) { lastSheets = Date.now(); const s = await syncSheets(db, cfg, fetch); if (s.synced) console.log(`[apply] google sheets updated ${s.synced}`); }
    // Contact form confirmations ("we received your message"), modules/inbox/ack.ts
    const k = await processAcks(db, cfg); if (k.sent || k.failed) console.log(`[contact-ack] sent ${k.sent}, failed ${k.failed}, skipped ${k.skipped}`);
    // Mailing list outbox: campaigns and confirmation emails, throttled for Gmail (modules/mailing/queue.ts)
    const n = await processMailing(db, cfg); if (n.sent || n.failed || n.started) console.log(`[mailing] campaigns started ${n.started}, emails sent ${n.sent}, failed ${n.failed}, skipped ${n.skipped}`);
  } catch (e) { console.error('[jobs]', e); fail((e as Error)?.message ?? String(e)); }
});
let lastSheets = 0;
setInterval(() => { void jobsTick(); }, 10_000).unref();
void tick();
serve({ fetch: app.fetch, port: cfg.port }, (info) => {
  console.log(`AFCD Studio on ${cfg.origin}/studio/  (site root: ${cfg.siteRoot}, database: ${cfg.databaseUrl ? 'PostgreSQL server' : 'embedded PGlite'})`);
  void info;
});
