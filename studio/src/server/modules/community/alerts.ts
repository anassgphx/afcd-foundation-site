// AFCD Community emails to people with an account: "your post is online", "you have a reply", and for what they follow, "a
// new reply" and the weekly summary. Sent by the scheduler, never while
// someone waits. A message is claimed before it is sent, so it can't go out twice; one that fails is marked failed.
import { and, count, desc, eq, exists, gt, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { communityFollows as F, communityMembers as M, communityPosts as P } from '../../db/schema.ts';
import { deliver, mailSettings } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { loadRows } from '../settings/service.ts';
import { EVERYTHING } from './members.ts';
import { HOME_FILE, fileOf } from './render.ts';
import { followOn, stateOf } from './shared.ts';

const PER_RUN = 10, HOUR = 36e5, DAY = 24 * HOUR;
/** Weekly summaries: a few each minute, and not more than this in a day (the mailbox has a daily sending limit). */
const WEEKLY = { perRun: 3, perDay: 150, titles: 10 };
export async function sendCommunityEmails(db: DB, cfg: Config, now = new Date()) {
  // too old to be useful (email was not set up, or the community was off): dropped, not sent late
  const old = new Date(now.getTime() - 2 * DAY);
  await db.update(P).set({ tell: null }).where(and(eq(P.tell, 'due'), lt(P.publishedAt, old)));
  await db.update(P).set({ alert: null }).where(and(eq(P.alert, 'due'), lt(P.publishedAt, old)));
  await db.update(F).set({ dueAt: null }).where(lt(F.dueAt, old));
  if (!mailSettings(cfg).ready || await stateOf(db) === 'hidden') return 0;
  const org = (await loadRows(db)).general.draft.siteName; let sent = 0;
  const member = async (id: string | null) => { const [m] = id ? await db.select().from(M).where(eq(M.id, id)) : []; return m?.email && m.mailToken && m.notify && !m.blockedAt ? { ...m, email: m.email, mailToken: m.mailToken } : null; };
  const link = (file: string) => new URL(file, cfg.publicSiteUrl).href;
  async function mail(to: string, token: string, o: { subject: string; heading: string; body: string; slug?: string; why?: string }) {
    const stop = `${cfg.origin}/community/v1/emails/stop/${token}`;
    const msg = await compose(db, { subject: o.subject, heading: o.heading, body: o.body, lang: 'en', button: o.slug ? { label: 'Open the discussion', url: link(fileOf(o.slug)) } : { label: 'Open the community', url: link(HOME_FILE) },
      unsubscribe: { url: stop, text: o.why ?? 'You get this email because you joined the AFCD Community.', label: 'Stop these emails' } }, { organization: org });
    try { await deliver(cfg, { to, subject: o.subject, text: msg.text, html: msg.html, headers: { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }); sent++; return 'sent' as const; }
    catch (e) { console.error('[community] email not sent', (e as Error)?.message ?? e); return 'failed' as const; }
  }
  const quote = (s: string) => (s.length > 600 ? `${s.slice(0, 600).trimEnd()}…` : s).split('\n').map((l) => `> ${l}`).join('\n');
  const discussion = async (id: string) => (await db.select().from(P).where(and(eq(P.id, id), eq(P.status, 'published'))))[0];

  for (const { id } of await db.select({ id: P.id }).from(P).where(eq(P.tell, 'due')).orderBy(P.publishedAt).limit(PER_RUN)) {
    const [p] = await db.update(P).set({ tell: null }).where(and(eq(P.id, id), eq(P.tell, 'due'))).returning(); if (!p) continue;
    const m = await member(p.memberId), d = p.parentId ? await discussion(p.parentId) : p; if (!m || !d?.slug || p.status !== 'published') continue;
    const r = await mail(m.email, m.mailToken, { subject: `${org}: your post is online`, heading: 'Your post is online', slug: d.slug, body: `Hello ${m.name},\n\nThe AFCD team checked your ${p.parentId ? 'reply' : 'post'} and it is now in the community, under “${d.title}”.\n\nThank you for taking part.` });
    await db.update(P).set({ tell: r }).where(eq(P.id, id));
  }
  // several new replies to one discussion make one email
  const due = await db.select({ d: P.parentId, ids: sql<string[]>`array_agg(${P.id})` }).from(P).where(eq(P.alert, 'due')).groupBy(P.parentId).limit(PER_RUN);
  for (const g of due) {
    const got = await db.update(P).set({ alert: null }).where(and(inArray(P.id, g.ids), eq(P.alert, 'due'))).returning();
    const live = got.filter((p) => p.status === 'published'), d = await discussion(g.d!), m = await member(d?.memberId ?? null); if (!live.length || !m || !d?.slug) continue;
    const team = live.some((p) => p.author === 'team'), first = live.find((p) => p.author === 'team') ?? live[0];
    const heading = team ? 'The AFCD team replied to you' : live.length > 1 ? `You have ${live.length} new replies` : 'You have a new reply';
    const r = await mail(m.email, m.mailToken, { subject: `${org}: ${heading.charAt(0).toLowerCase()}${heading.slice(1)}`, heading, slug: d.slug, body: `Hello ${m.name},\n\nThere is something new in your discussion “${d.title}”:\n\n${quote(first.body)}` });
    await db.update(P).set({ alert: r }).where(inArray(P.id, live.map((p) => p.id)));
  }
  if (!await followOn(db)) return sent;

  // followers of a discussion: the replies since the last email, at most one email an hour for each discussion
  for (const f of await db.select().from(F).where(and(isNotNull(F.dueAt), or(isNull(F.mailedAt), lt(F.mailedAt, new Date(now.getTime() - HOUR))))).orderBy(F.dueAt).limit(PER_RUN)) {
    const [got] = await db.update(F).set({ dueAt: null, mailedAt: now }).where(and(eq(F.memberId, f.memberId), eq(F.kind, f.kind), eq(F.target, f.target), isNotNull(F.dueAt))).returning(); if (!got) continue;
    const m = await member(f.memberId), d = await discussion(f.target); if (!m || !d?.slug) continue;
    const live = await db.select().from(P).where(and(eq(P.parentId, d.id), eq(P.status, 'published'), eq(P.spam, false), gte(P.publishedAt, f.dueAt!), or(isNull(P.memberId), ne(P.memberId, m.id)))).orderBy(P.publishedAt); if (!live.length) continue;
    const first = live.find((p) => p.author === 'team') ?? live[0], heading = live.length > 1 ? `${live.length} new replies in a discussion you follow` : 'A new reply in a discussion you follow';
    await mail(m.email, m.mailToken, { subject: `${org}: ${heading.charAt(0).toLowerCase()}${heading.slice(1)}`, heading, slug: d.slug, why: 'You get this email because you follow this discussion in the AFCD Community.', body: `Hello ${m.name},\n\nThere is something new in “${d.title}”:\n\n${quote(first.body)}` });
  }

  // the weekly summary: new discussions in the topics and spaces someone follows; nothing new, no email
  const today = (await db.select({ n: count() }).from(M).where(gt(M.weeklyAt, new Date(now.getTime() - DAY))))[0].n, places = and(eq(F.memberId, M.id), inArray(F.kind, ['topic', 'space']));
  const week = new Date(now.getTime() - 7 * DAY), who = today >= WEEKLY.perDay ? [] : await db.select().from(M).where(and(eq(M.weekly, true), isNotNull(M.email), isNull(M.blockedAt), lt(M.weeklyAt, week), exists(db.select({ x: sql`1` }).from(F).where(places)))).orderBy(M.weeklyAt).limit(WEEKLY.perRun);
  for (const m of who) {
    const [got] = await db.update(M).set({ weeklyAt: now }).where(and(eq(M.id, m.id), eq(M.weekly, true), lt(M.weeklyAt, week))).returning(); if (!got?.email || !got.mailToken) continue;
    const on = await db.select().from(F).where(and(eq(F.memberId, m.id), inArray(F.kind, ['topic', 'space']))), of = (k: string) => on.filter((f) => f.kind === k).map((f) => f.target), topics = of('topic'), spaces = of('space'); if (!on.length) continue;
    const mine = and(eq(P.status, 'published'), eq(P.spam, false), isNull(P.parentId), gt(P.publishedAt, new Date(Math.max(+m.weeklyAt!, now.getTime() - 14 * DAY))), or(isNull(P.memberId), ne(P.memberId, m.id)),
      topics.includes(EVERYTHING) ? undefined : or(topics.length ? inArray(P.topic, topics) : undefined, spaces.length ? inArray(P.spaceId, spaces) : undefined));
    const found = await db.select({ title: P.title, slug: P.slug }).from(P).where(mine).orderBy(desc(P.publishedAt)).limit(WEEKLY.titles); if (!found.length) continue;
    const n = (await db.select({ n: count() }).from(P).where(mine))[0].n, heading = n === 1 ? 'One new discussion this week' : `${n} new discussions this week`;
    await mail(got.email, got.mailToken, { subject: `${org}: ${heading.charAt(0).toLowerCase()}${heading.slice(1)}`, heading, why: 'You get this email once a week, when there is something new, because you follow topics or spaces in the AFCD Community.',
      body: `Hello ${m.name},\n\nNew in what you follow in the AFCD Community:\n\n${found.map((d) => `“${d.title}”\n${link(fileOf(d.slug!))}`).join('\n\n')}${n > found.length ? `\n\nAnd ${n - found.length} more in the community.` : ''}` });
  }
  return sent;
}
