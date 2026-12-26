// AFCD Community emails to people with an account: "your post is online" and "you have a reply". Sent by the scheduler, never while
// someone waits. A message is claimed before it is sent, so it can't go out twice; one that fails is marked failed.
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { communityMembers as M, communityPosts as P } from '../../db/schema.ts';
import { deliver, mailSettings } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { loadRows } from '../settings/service.ts';
import { fileOf } from './render.ts';
import { stateOf } from './shared.ts';

const PER_RUN = 10;
export async function sendCommunityEmails(db: DB, cfg: Config, now = new Date()) {
  // too old to be useful (email was not set up, or the community was off): dropped, not sent late
  const old = new Date(now.getTime() - 2 * 864e5);
  await db.update(P).set({ tell: null }).where(and(eq(P.tell, 'due'), lt(P.publishedAt, old)));
  await db.update(P).set({ alert: null }).where(and(eq(P.alert, 'due'), lt(P.publishedAt, old)));
  if (!mailSettings(cfg).ready || await stateOf(db) === 'hidden') return 0;
  const org = (await loadRows(db)).general.draft.siteName; let sent = 0;
  const member = async (id: string | null) => { const [m] = id ? await db.select().from(M).where(eq(M.id, id)) : []; return m?.email && m.mailToken && m.notify && !m.blockedAt ? { ...m, email: m.email, mailToken: m.mailToken } : null; };
  async function mail(to: string, token: string, o: { subject: string; heading: string; body: string; slug: string }) {
    const stop = `${cfg.origin}/community/v1/emails/stop/${token}`;
    const msg = await compose(db, { subject: o.subject, heading: o.heading, body: o.body, lang: 'en', button: { label: 'Open the discussion', url: new URL(fileOf(o.slug), cfg.publicSiteUrl).href },
      unsubscribe: { url: stop, text: 'You get this email because you joined the AFCD Community.', label: 'Stop these emails' } }, { organization: org });
    try { await deliver(cfg, { to, subject: o.subject, text: msg.text, html: msg.html, headers: { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }); sent++; return 'sent' as const; }
    catch (e) { console.error('[community] email not sent', (e as Error)?.message ?? e); return 'failed' as const; }
  }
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
    const words = first.body.length > 600 ? `${first.body.slice(0, 600).trimEnd()}…` : first.body;
    const r = await mail(m.email, m.mailToken, { subject: `${org}: ${heading.charAt(0).toLowerCase()}${heading.slice(1)}`, heading, slug: d.slug, body: `Hello ${m.name},\n\nThere is something new in your discussion “${d.title}”:\n\n${words.split('\n').map((l) => `> ${l}`).join('\n')}` });
    await db.update(P).set({ alert: r }).where(inArray(P.id, live.map((p) => p.id)));
  }
  return sent;
}
