// Mailing list outbox worker. Every 10 seconds (index.ts): starts campaigns whose time has come (one queued email per
// subscribed person in the audience), then sends what is due, slowly enough for Gmail's limits. Confirmation emails go
// first. A person who unsubscribed or bounced after the campaign was queued is skipped at send time. An address the
// server refuses outright (5xx) is marked bounced and never mailed again; other failures retry with backoff.
import { and, asc, count, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyAttendees, applyMessages, applyParticipantAnswers, applyResumeTokens, newsletterCampaigns, newsletterMessages, newsletterSubscribers } from '../../db/schema.ts';
import { deliver, mailSettings, mailPaused, MailServerDown } from '../inbox/mail.ts';
import { ackSentSince } from '../inbox/ack.ts';
import { compose } from '../settings/email-layout.ts';
import { audienceWhere, render, versionFor } from './campaigns.ts';
import { WORDS, isLang } from './i18n.ts';
import { confirmUrl } from './service.ts';
import { trackLinks } from './links.ts';

const C = newsletterCampaigns, M = newsletterMessages, S = newsletterSubscribers;
const BACKOFF_MIN = [2, 10, 30, 90, 240];
const MAX_ATTEMPTS = 5;

/** Sending pace. Gmail allows about 500 messages a day from a normal account (2,000 with Google Workspace); the day
 *  budget counts the emails Studio sent in the last 24 hours (newsletter, AFCD Apply messages, event check-in, follow-up
 *  forms, continue-later links, contact-form confirmations), so a newsletter never takes the room those need. Override with
 *  MAILING_PER_MINUTE / MAILING_PER_DAY. */
export function pace() {
  const n = (v: string | undefined, d: number, max: number) => { const x = Math.floor(Number(v)); return Number.isFinite(x) && x > 0 ? Math.min(x, max) : d; };
  return { perMinute: n(process.env.MAILING_PER_MINUTE, 20, 120), perDay: n(process.env.MAILING_PER_DAY, 400, 10_000) };
}

export async function sentSince(db: DB, since: Date) {
  const [{ a }] = await db.select({ a: count() }).from(M).where(and(eq(M.status, 'sent'), gte(M.sentAt, since)));
  const [{ b }] = await db.select({ b: count() }).from(applyMessages).where(and(eq(applyMessages.status, 'sent'), gte(applyMessages.sentAt, since)));
  const n = (c: PgColumn) => sql<number>`count(*) filter (where ${c} >= ${since.toISOString()}::timestamptz)::int`;
  const [ev] = await db.select({ i: n(applyAttendees.invitedAt), r: n(applyAttendees.remindedAt) }).from(applyAttendees);
  const [pf] = await db.select({ i: n(applyParticipantAnswers.invitedAt), r: n(applyParticipantAnswers.remindedAt) }).from(applyParticipantAnswers);
  const [{ l }] = await db.select({ l: count() }).from(applyResumeTokens).where(gte(applyResumeTokens.createdAt, since));
  return a + b + ev.i + ev.r + pf.i + pf.r + l + await ackSentSince(db, since);   // contact-form confirmations (modules/inbox/ack.ts) share the Gmail budget
}

/** Campaigns whose time has come: one queued email per subscribed person in the audience. */
export async function startDue(db: DB, now = new Date()) {
  const due = await db.select().from(C).where(and(eq(C.status, 'scheduled'), lte(C.scheduledAt, now)));
  let started = 0;
  for (const c of due) {
    const [claimed] = await db.update(C).set({ status: 'sending', startedAt: now, updatedAt: now }).where(and(eq(C.id, c.id), eq(C.status, 'scheduled'))).returning();
    if (!claimed) continue;
    const people = await db.select({ id: S.id, email: S.email, lang: S.lang }).from(S).where(audienceWhere(c.audience));
    for (let i = 0; i < people.length; i += 500) {
      const chunk = people.slice(i, i + 500);
      await db.insert(M).values(chunk.map((p) => ({ kind: 'campaign', campaignId: c.id, subscriberId: p.id, toEmail: p.email, lang: versionFor(c, p.lang).lang, nextAttemptAt: now }))).onConflictDoNothing();
    }
    started++;
  }
  return started;
}

const permanent = (err: string) => /\b55[0-4]\b|\b5\.1\.[0-9]\b|\b5\.7\.1\b|user unknown|does not exist|no such user|mailbox unavailable/i.test(err);

export async function processQueue(db: DB, cfg: Config, now = new Date()) {
  const out = { started: 0, sent: 0, failed: 0, skipped: 0, waiting: false, budget: 0 };
  out.started = await startDue(db, now);
  if (!mailSettings(cfg).ready || mailPaused()) { out.waiting = true; return out; }
  await db.update(M).set({ status: 'queued', updatedAt: now }).where(and(eq(M.status, 'sending'), lte(M.updatedAt, new Date(now.getTime() - 10 * 60_000))));
  const p = pace();
  const budget = Math.min(Math.ceil(p.perMinute / 6), p.perMinute - await sentSince(db, new Date(now.getTime() - 60_000)), p.perDay - await sentSince(db, new Date(now.getTime() - 864e5)));
  out.budget = Math.max(0, budget);
  if (budget > 0) {
    const due = await db.select().from(M).where(and(eq(M.status, 'queued'), lte(M.nextAttemptAt, now)))
      .orderBy(sql`case when ${M.kind} = 'confirm' then 0 when ${M.kind} = 'welcome' then 1 else 2 end`, asc(M.nextAttemptAt), asc(M.createdAt)).limit(budget);
    const campaigns = new Map<string, typeof C.$inferSelect | null>(), links = new Map<string, Map<string, string>>();
    for (const m of due) {
      const [claimed] = await db.update(M).set({ status: 'sending', attempts: m.attempts + 1, updatedAt: new Date() }).where(and(eq(M.id, m.id), eq(M.status, 'queued'))).returning();
      if (!claimed) continue;
      const [sub] = m.subscriberId ? await db.select().from(S).where(eq(S.id, m.subscriberId)) : [];
      const skip = async (why: string) => { await db.update(M).set({ status: 'skipped', lastError: why, updatedAt: new Date() }).where(eq(M.id, m.id)); out.skipped++; };
      try {
        let msg: { subject: string; text: string; html?: string; headers?: Record<string, string> };
        if (m.kind === 'confirm') {
          if (!sub || sub.status !== 'unconfirmed' || !sub.confirmSentAt) { await skip('No longer waiting for confirmation'); continue; }
          const w = WORDS[isLang(sub.lang) ? sub.lang : 'en'].confirm;
          const url = confirmUrl(cfg, sub);
          msg = { subject: w.subject, ...(await compose(db, { subject: w.subject, preheader: w.preheader, heading: w.heading, body: `${w.body}\n\n${w.fallback}\n${url}`, button: { label: w.button, url }, lang: isLang(sub.lang) ? sub.lang : 'en', signature: '' })) };
        } else {
          if (!sub || sub.status !== 'subscribed') { await skip(sub ? `Not subscribed any more (${sub.status})` : 'Subscriber deleted'); continue; }
          if (!campaigns.has(m.campaignId!)) campaigns.set(m.campaignId!, (await db.select().from(C).where(eq(C.id, m.campaignId!)))[0] ?? null);
          const c = campaigns.get(m.campaignId!);
          if (!c || c.status === 'cancelled') { await skip('Campaign stopped'); continue; }
          if (m.kind === 'welcome' && c.status !== 'live') { await skip('The welcome email was switched off'); continue; }
          const r = await render(db, cfg, c, m.lang, sub);
          if (r.html) {   // counting clicks must never stop an email: if it fails, links go straight to their page
            if (!links.has(c.id)) links.set(c.id, new Map());
            const html = r.html;
            r.html = await trackLinks(db, cfg, c.id, html, links.get(c.id)!).catch((e) => { console.error('[mailing] click links', e); return html; });
          }
          msg = { subject: r.subject, text: r.text, html: r.html, headers: { 'List-Unsubscribe': `<${r.unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', Precedence: 'bulk' } };
        }
        const res = await deliver(cfg, { to: sub.email, ...msg });
        const at = new Date();
        await db.update(M).set({ status: 'sent', sentAt: at, toEmail: sub.email, providerMessageId: res.messageId.slice(0, 300), lastError: null, updatedAt: at }).where(eq(M.id, m.id));
        out.sent++;
      } catch (e) {
        const err = String((e as Error)?.message ?? e).split('\n')[0].slice(0, 400);
        if (e instanceof MailServerDown) { await db.update(M).set({ status: 'queued', attempts: m.attempts, lastError: err, updatedAt: new Date() }).where(eq(M.id, m.id)); break; }
        const bounce = permanent(err);
        const last = bounce || claimed.attempts >= MAX_ATTEMPTS;
        await db.update(M).set({ status: last ? 'failed' : 'queued', bounced: bounce, lastError: err, nextAttemptAt: new Date(Date.now() + BACKOFF_MIN[Math.min(claimed.attempts - 1, BACKOFF_MIN.length - 1)] * 60_000), updatedAt: new Date() }).where(eq(M.id, m.id));
        if (bounce && sub && sub.status === 'subscribed') {
          await db.update(S).set({ status: 'bounced', bouncedAt: new Date(), lastError: err, updatedAt: new Date() }).where(eq(S.id, sub.id));
          await db.update(M).set({ status: 'cancelled', updatedAt: new Date() }).where(and(eq(M.subscriberId, sub.id), eq(M.status, 'queued')));
        }
        if (last) out.failed++;
      }
    }
  }
  // campaigns with nothing left to send are finished
  await db.update(C).set({ status: 'sent', finishedAt: now, updatedAt: now }).where(and(eq(C.status, 'sending'), isNull(C.finishedAt),
    sql`not exists (select 1 from ${M} where ${M.campaignId} = ${C.id} and ${M.status} in ('queued', 'sending'))`));
  return out;
}

/** For the overview: what is waiting and how much of today's budget is used. */
export async function queueState(db: DB, cfg: Config, now = new Date()) {
  const [{ queued }] = await db.select({ queued: count() }).from(M).where(eq(M.status, 'queued'));
  const [{ failed }] = await db.select({ failed: count() }).from(M).where(and(eq(M.status, 'failed'), gte(M.updatedAt, new Date(now.getTime() - 7 * 864e5))));
  const p = pace();
  const today = await sentSince(db, new Date(now.getTime() - 864e5));
  return { queued, failedThisWeek: failed, sentLast24h: today, pace: p, mailReady: mailSettings(cfg).ready, etaMinutes: queued ? Math.ceil(queued / p.perMinute) + (queued > Math.max(0, p.perDay - today) ? 24 * 60 : 0) : 0 };
}
