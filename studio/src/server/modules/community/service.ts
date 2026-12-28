// AFCD Community: discussions (questions, ideas, experiences) and replies from visitors and the AFCD team.
// Every visitor's post waits until the team approves it, with or without an account (members.ts), except those of people
// the team marked as trusted: they appear at once and are checked afterwards. Staff rights are those of the Inbox: forms.read to see, forms.manage to
// change. The audit log never copies anyone's words, name or email.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, notExists, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { communityCodes, communityFollows, communityMembers, communityPosts, communityReports, communitySavedReplies, communitySessions, communityVotes, formSettings, users, type CommunityStatus } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { can as allowed, type Role } from '../../rbac.ts';
import { hashIp, ipSalt } from '../forms/service.ts';
import type { Publisher } from '../publish/service.ts';
import { mailSettings } from '../inbox/mail.ts';
import { load as notifications } from '../settings/notify.ts';
import { EVERYTHING, follow as followAs, memberFrom, removeMember, signature, tellFollowers, visitor, type Caller, type Member } from './members.ts';
import { GENERAL, linkable, mustExist, spaces, topics, used } from './places.ts';
import { indexPosts, says } from './search.ts';
import { ACCOUNTS_KEY, FOLLOW_KEY, REASON_KEYS, accountsOn, fields, followOn, mustBeOpen, oneLine, parse, stateOf, text, type State } from './shared.ts';

const P = communityPosts, V = communityVotes, R = communityReports, M = communityMembers;
export type Post = typeof P.$inferSelect;
type Me = NonNullable<Actor>;
const MIN = 60_000, DAY = 864e5;
export const KEEP = { refusedDays: 30, waitingDays: 365, ipDays: 30, reportDays: 90, idleMemberDays: 730 };

const slugOf = (title: string) => `${title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'discussion'}-${randomBytes(4).toString('hex')}`;
const online = and(eq(P.status, 'published'), eq(P.spam, false))!;

// ---------------------------------------------------------------- Visitors: posting
const LINK = /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|info|ma|fr|io|xyz|shop|ru)\b/gi;
const CONTACT = /[\w.+-]+@[\w-]+\.\w{2,}|(?:\+|\b0)\d(?:[ .()-]?\d){7,}/;
/** Where a visitor's post goes: to the team's check (with the reason to look twice), or to spam. */
function sort(m: Member, words: string, website: string) {
  const links = (words.match(LINK) ?? []).length;
  if (m.blockedAt) return { spam: true, hold: 'blocked' };
  if (website) return { spam: true, hold: 'bot' };
  const hold = links ? 'links' : CONTACT.test(words) ? 'contact_details' : null;
  // trusted: online at once, unless there is a reason to look twice
  if (!hold && m.email && m.trustedAt) return { spam: false, hold, status: 'published' as const, publishedAt: new Date(), checkAfter: true };
  return { spam: links > 2, hold: hold ?? 'check' };
}
async function pace(db: DB, m: Member, words: { title: string; body: string }) {
  const recent = await db.select({ title: P.title, body: P.body, at: P.createdAt }).from(P).where(and(eq(P.memberId, m.id), gte(P.createdAt, new Date(Date.now() - DAY))));
  if (recent.some((r) => r.title === words.title && r.body === words.body)) throw new AppError(409, 'You already sent this.');
  if (recent.length >= 30 || recent.filter((r) => r.at.getTime() > Date.now() - 10 * MIN).length >= 5) throw new AppError(429, 'You are posting very fast. Please wait a few minutes.');
}
/** Who may post here. Where an account is needed, only a signed-in person; elsewhere anyone, with a first name. */
async function poster(db: DB, by: Caller, needed: boolean) {
  const known = await memberFrom(db, by.auth), account = known?.email ? known : null;
  if (needed && !account) throw new HTTPException(401, { message: 'Please join first.' });
  return { known, account, sign: (account ? { name: z.unknown().optional(), consent: z.unknown().optional() } : signature) as typeof signature };
}
const needsAccount = async (db: DB, d: Post | null) => d?.account ?? await accountsOn(db);
const extra = { website: z.string().max(200).optional().default('') };

export async function startDiscussion(db: DB, cfg: Config, by: Caller, raw: unknown) {
  await mustBeOpen(db);
  const who = await poster(db, by, await needsAccount(db, null));
  const { website, name: typed, consent, space, ...words } = parse(z.object({ kind: fields.kind, topic: fields.topic, space: fields.space, title: fields.title, body: fields.body, ...who.sign, ...extra }).strict(), raw);
  await mustExist(db, { topic: words.topic, space });
  const name = who.account?.name ?? typed, { m, token } = await visitor(db, cfg, by, name);
  await pace(db, m, words);
  const placed = sort(m, `${words.title}\n${words.body}`, website);
  await db.insert(P).values({ ...words, spaceId: space, ...placed, memberId: m.id, name, slug: slugOf(words.title), ipHash: hashIp(by.ip, ipSalt(cfg)) });
  return { status: placed.status ?? 'waiting' as const, token };
}
async function openDiscussion(db: DB, id: string) {
  const [d] = await db.select().from(P).where(and(eq(P.id, id), isNull(P.parentId), online));
  if (!d) throw new AppError(404, 'This discussion is no longer online.');
  return d;
}
export async function reply(db: DB, cfg: Config, by: Caller, discussion: string, raw: unknown) {
  await mustBeOpen(db);
  const d = await openDiscussion(db, discussion), who = await poster(db, by, await needsAccount(db, d));
  const { body, website, name: typed } = parse(z.object({ body: fields.reply, ...who.sign, ...extra }).strict(), raw);
  if (d.closed) throw new AppError(409, 'This discussion is closed.');
  const name = who.account?.name ?? typed, { m, token } = await visitor(db, cfg, by, name);
  await pace(db, m, { title: '', body });
  const placed = sort(m, body, website);
  await db.insert(P).values({ body, ...placed, ...(placed.publishedAt ? { alert: alertFor(d, m.id) } : {}), parentId: d.id, memberId: m.id, name, ipHash: hashIp(by.ip, ipSalt(cfg)) });
  if (placed.publishedAt) await tellFollowers(db, d, m.id, placed.publishedAt);
  return { status: placed.status ?? 'waiting' as const, token };
}
/** Is this post, and the discussion it belongs to, online? */
async function onlinePost(db: DB, id: string) {
  const [p] = await db.select().from(P).where(and(eq(P.id, id), online));
  if (!p) throw new AppError(404, 'This post is no longer online.');
  return { p, d: p.parentId ? await openDiscussion(db, p.parentId) : p };
}
/** "Helpful", once per person (or browser, without an account). A blocked visitor's vote is not counted. */
export async function vote(db: DB, cfg: Config, by: Caller, id: string, raw: unknown) {
  await mustBeOpen(db);
  const { on } = parse(z.object({ on: z.boolean() }).strict(), raw), { p, d } = await onlinePost(db, id), { known } = await poster(db, by, await needsAccount(db, d));
  if (known && p.memberId === known.id) throw new AppError(409, 'You can’t mark your own post.');
  const { m, token } = await visitor(db, cfg, by);
  if (on && !m.blockedAt) await db.insert(V).values({ postId: id, memberId: m.id }).onConflictDoNothing();
  if (!on) await db.delete(V).where(and(eq(V.postId, id), eq(V.memberId, m.id)));
  return { on, count: (await db.select({ n: count() }).from(V).where(eq(V.postId, id)))[0].n, token };
}
/** Follow, or stop following, something that is online now (members.ts). */
export const follow = (db: DB, m: Member, raw: unknown) => followAs(db, m, raw, async (kind, target) => kind === 'topic' ? target === EVERYTHING || (await topics(db)).some((t) => t.active && t.key === target)
  : kind === 'space' ? (await spaces(db)).some((s) => s.active && s.id === target) : z.string().uuid().safeParse(target).success && !!(await openDiscussion(db, target)));
/** Anyone may report. A second report of the same post by the same visitor changes nothing. */
export async function report(db: DB, cfg: Config, id: string, raw: unknown, ip: string | null) {
  const d = parse(z.object({ reason: z.enum(REASON_KEYS, { message: 'Choose a reason.' }), note: text(0, 500, '', 'Keep the note under 500 characters.').optional().default(''), ...extra }).strict(), raw);
  await onlinePost(db, id);
  if (d.website) return { ok: true };
  const ipHash = hashIp(ip, ipSalt(cfg));
  if (ipHash) {
    const mine = await db.select({ postId: R.postId, resolvedAt: R.resolvedAt }).from(R).where(and(eq(R.ipHash, ipHash), gte(R.createdAt, new Date(Date.now() - DAY))));
    if (mine.some((r) => r.postId === id && !r.resolvedAt)) return { ok: true };
    if (mine.length >= 10) throw new AppError(429, 'Too many reports. Please try again tomorrow or write to us.');
  }
  await db.insert(R).values({ postId: id, reason: d.reason, note: d.note, ipHash });
  return { ok: true };
}
/** A visitor takes back their own post. A discussion others answered stays: the team can remove it. */
export async function withdraw(db: DB, m: Member, id: string) {
  const [p] = await db.select().from(P).where(and(eq(P.id, id), eq(P.memberId, m.id)));
  if (!p) throw new AppError(404, 'This post no longer exists.');
  if (!p.parentId) {
    const [other] = await db.select({ id: P.id }).from(P).where(and(eq(P.parentId, id), or(isNull(P.memberId), ne(P.memberId, m.id)))).limit(1);
    if (other) throw new AppError(409, 'Others have answered, so you can’t delete this discussion yourself. Write to us and we will help.');
  }
  await db.delete(P).where(eq(P.id, id));
  return { ok: true };
}
/** What the page shows this person only: their votes, their own posts and the ones still waiting. */
export async function mine(db: DB, m: Member, discussion: string | null) {
  const own = await db.select({ id: P.id, parentId: P.parentId, status: P.status, title: P.title, body: P.body, slug: P.slug, createdAt: P.createdAt }).from(P).where(eq(P.memberId, m.id)).orderBy(asc(P.createdAt)).limit(500);
  const votes = await db.select({ id: V.postId }).from(V).where(eq(V.memberId, m.id));
  const here = own.filter((p) => (discussion ? p.parentId === discussion || p.id === discussion : !p.parentId));
  return { votes: votes.map((v) => v.id), own: here.filter((p) => p.status === 'published').map((p) => p.id),
    waiting: here.filter((p) => p.status === 'waiting').map((p) => ({ id: p.id, title: p.title, body: p.body })) };
}

// ---------------------------------------------------------------- Staff: reading
export const VIEWS = ['review', 'check', 'reported', 'unanswered', 'online', 'closed', 'spam'] as const;
export type View = (typeof VIEWS)[number];
const child = alias(P, 'child');
const openReport = (db: DB) => db.select({ x: sql`1` }).from(R).where(and(eq(R.postId, P.id), isNull(R.resolvedAt)));
function where(db: DB, v: View): SQL {
  if (v === 'review') return and(eq(P.status, 'waiting'), eq(P.spam, false))!;
  if (v === 'check') return and(online, eq(P.checkAfter, true))!;
  if (v === 'spam') return eq(P.spam, true);
  if (v === 'closed') return and(eq(P.spam, false), inArray(P.status, ['refused', 'removed']))!;
  if (v === 'reported') return and(online, sql`exists (${openReport(db)})`)!;
  const top = and(online, isNull(P.parentId))!;
  return v === 'online' ? top : and(top, eq(P.author, 'member'), eq(P.closed, false), notExists(db.select({ x: sql`1` }).from(child).where(and(eq(child.parentId, P.id), eq(child.author, 'team'), eq(child.status, 'published')))))!;
}
export async function counts(db: DB) {
  return Object.fromEntries(await Promise.all(VIEWS.map(async (v) => [v, (await db.select({ n: count() }).from(P).where(where(db, v)))[0].n]))) as Record<View, number>;
}
const row = (p: Post) => ({ id: p.id, parentId: p.parentId, author: p.author, memberId: p.memberId, name: p.name, kind: p.kind, topic: p.topic, space: p.spaceId, checkAfter: p.checkAfter, title: p.title, slug: p.slug, body: p.body, original: p.original,
  status: p.status, spam: p.spam, hold: p.hold, pinned: p.pinned, closed: p.closed, best: p.best, account: p.account, assignedTo: p.assignedTo, rev: p.rev, publishedAt: p.publishedAt, createdAt: p.createdAt });
export type Row = ReturnType<typeof row> & { parentTitle: string; parentSlug: string; replies: number; votes: number; reports: { reason: string; note: string; at: Date }[] };
async function dress(db: DB, posts: Post[]): Promise<Row[]> {
  if (!posts.length) return [];
  const ids = posts.map((p) => p.id), pick = <T extends { k: string | null }>(xs: T[]) => new Map(xs.map((x) => [x.k!, x]));
  const parents = pick(await db.select({ k: P.id, title: P.title, slug: P.slug }).from(P).where(inArray(P.id, posts.flatMap((p) => p.parentId ?? []).concat('00000000-0000-0000-0000-000000000000'))));
  const reps = pick(await db.select({ k: P.parentId, n: count() }).from(P).where(and(inArray(P.parentId, ids), online)).groupBy(P.parentId));
  const votes = pick(await db.select({ k: V.postId, n: count() }).from(V).where(inArray(V.postId, ids)).groupBy(V.postId));
  const reports = await db.select().from(R).where(and(inArray(R.postId, ids), isNull(R.resolvedAt))).orderBy(asc(R.createdAt));
  return posts.map((p) => ({ ...row(p), parentTitle: (p.parentId && parents.get(p.parentId)?.title) || '', parentSlug: (p.parentId && parents.get(p.parentId)?.slug) || '',
    replies: reps.get(p.id)?.n ?? 0, votes: votes.get(p.id)?.n ?? 0, reports: reports.filter((r) => r.postId === p.id).map((r) => ({ reason: r.reason, note: r.note, at: r.createdAt })) }));
}
export const PER_LOAD = 50;
/** One list of the team's screen, 50 at a time. `who`: posts a teammate looks after ("none": nobody yet). */
export async function list(db: DB, cfg: Config, view: View, o: { q?: string; topic?: string; space?: string; who?: string; from?: number } = {}) {
  if (o.q) await indexPosts(db);
  const wanted = and(where(db, view), o.q ? says(o.q) : undefined, o.topic ? eq(P.topic, o.topic) : undefined, o.space ? eq(P.spaceId, o.space) : undefined, o.topic || o.space ? isNull(P.parentId) : undefined, o.who === 'none' ? isNull(P.assignedTo) : o.who ? eq(P.assignedTo, o.who) : undefined);
  const order = view === 'review' || view === 'check' || view === 'reported' || view === 'unanswered' ? [asc(P.createdAt)] : view === 'online' ? [desc(P.pinned), desc(P.publishedAt)] : [desc(P.updatedAt)];
  const rows = await db.select().from(P).where(wanted).orderBy(...order, asc(P.id)).limit(PER_LOAD).offset(o.from ?? 0), [{ n: total }] = await db.select({ n: count() }).from(P).where(wanted);
  const [any] = await db.select({ id: P.id }).from(P).where(and(eq(P.author, 'team'), isNull(P.parentId))).limit(1);
  const own = await db.select({ account: P.account, n: count() }).from(P).where(and(online, isNull(P.parentId), isNotNull(P.account))).groupBy(P.account), of = (v: boolean) => own.find((x) => x.account === v)?.n ?? 0;
  return { rows: await dress(db, rows), total, topics: await topics(db), spaces: await spaces(db), follow: await followOn(db), trusted: (await db.select({ n: count() }).from(M).where(isNotNull(M.trustedAt)))[0].n, counts: await counts(db), state: await stateOf(db), accounts: await accountsOn(db), own: { needed: of(true), free: of(false) }, mailReady: mailSettings(cfg).ready, contactQuestions: any ? 0 : contactQuestions(cfg).length,
    stats: await stats(db), team: await team(db), lateHours: (await notifications(db)).reminders.afterHours };
}
/** Teammates who can look after a post: those who can answer. */
export async function team(db: DB) {
  const all = await db.select({ id: users.id, name: users.name, role: users.role, active: users.active }).from(users).orderBy(asc(users.name));
  return all.filter((u) => u.active && allowed(u.role as Role, 'forms.manage')).map(({ id, name }) => ({ id, name }));
}
/** The last 30 days in numbers. Not longer: refused posts and spam are deleted after 30 days, so older counts would be wrong. */
export async function stats(db: DB, now = new Date()) {
  const since = new Date(now.getTime() - 30 * DAY), reply = alias(P, 'r');
  const middle = (xs: number[]) => { const s = xs.filter((x) => x >= 0).sort((a, b) => a - b), m = s.length >> 1; return !s.length ? null : Math.round((s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) / 36e4) / 10; };   // hours
  const sent = await db.select({ memberId: P.memberId, createdAt: P.createdAt, publishedAt: P.publishedAt }).from(P).where(and(eq(P.author, 'member'), eq(P.spam, false), gte(P.createdAt, since)));
  const answered = await db.select({ asked: P.publishedAt, at: sql<string | null>`min(${reply.publishedAt})` }).from(P).innerJoin(reply, and(eq(reply.parentId, P.id), eq(reply.author, 'team'), eq(reply.status, 'published')))
    .where(and(online, isNull(P.parentId), eq(P.author, 'member'), gte(P.publishedAt, since))).groupBy(P.id, P.publishedAt);
  return { posts: sent.length, people: new Set(sent.flatMap((p) => p.memberId ?? [])).size, checkHours: middle(sent.flatMap((p) => (p.publishedAt ? [+p.publishedAt - +p.createdAt] : []))),
    replyHours: middle(answered.flatMap((a) => (a.at && a.asked ? [+new Date(a.at) - +a.asked] : []))) };
}
export async function thread(db: DB, id: string) {
  const [d] = await db.select().from(P).where(and(eq(P.id, id), isNull(P.parentId)));
  if (!d) throw new AppError(404, 'This discussion no longer exists.');
  const replies = await db.select().from(P).where(and(eq(P.parentId, id), eq(P.spam, false))).orderBy(asc(P.createdAt));
  const [top, ...rest] = await dress(db, [d, ...replies]);
  return { discussion: top, replies: rest };
}
export async function members(db: DB) {
  const posts = await db.select({ k: P.memberId, online: sql<number>`count(*) filter (where ${P.status} = 'published' and not ${P.spam})`.mapWith(Number), all: count() }).from(P).where(isNotNull(P.memberId)).groupBy(P.memberId);
  const by = new Map(posts.map((p) => [p.k, p]));
  return (await db.select().from(M).where(ne(M.name, '')).orderBy(desc(M.createdAt)).limit(2000)).map((m) => { const n = by.get(m.id); return { id: m.id, name: m.name, email: m.email ?? '', blocked: !!m.blockedAt, trusted: !!m.trustedAt, online: n?.online ?? 0, posts: n?.all ?? 0, joinedAt: m.createdAt }; });
}

// ---------------------------------------------------------------- Staff: changes
/** Rebuilds the community pages now. If that fails the change stands and the scheduler tries again every minute. */
async function refresh(pub: Publisher): Promise<'updated' | 'later'> {
  try { await pub.refreshCommunityPages(); return 'updated'; } catch (e) { console.error('[community] pages not rebuilt yet', (e as Error)?.message ?? e); return 'later'; }
}
async function get(db: DB, id: string) {
  const [p] = await db.select().from(P).where(eq(P.id, id)); if (!p) throw new AppError(404, 'This post no longer exists.'); return p;
}
async function write(db: DB, p: Post, rev: number, set: Partial<Post>) {
  const [q] = await db.update(P).set({ ...set, rev: rev + 1, updatedAt: new Date() }).where(and(eq(P.id, p.id), eq(P.rev, rev))).returning();
  if (!q) { await get(db, p.id); throw new AppError(409, 'This post changed in the meantime. Reload the page to see the latest version.'); }
  return q;
}
const what = (p: Post) => (p.parentId ? 'a reply' : 'a discussion');
const target = (p: Post) => ({ type: 'community_post', id: p.id });
const resolveReports = (db: DB, ids: string[]) => db.update(R).set({ resolvedAt: new Date() }).where(and(inArray(R.postId, ids), isNull(R.resolvedAt)));

/** Is an email due about this new reply? Not to people without an account, nor about one's own reply (alerts.ts). */
const alertFor = (d: Post, by: string | null) => (d.memberId && d.memberId !== by ? 'due' : null);
export const ACTIONS = ['approve', 'refuse', 'remove', 'reopen', 'spam', 'not_spam', 'best', 'not_best', 'pin', 'unpin', 'close', 'open', 'keep', 'checked'] as const;
type Action = (typeof ACTIONS)[number];
const can = (ok: unknown) => { if (!ok) throw new AppError(409, 'This is no longer possible for this post. Reload the page.'); };
export async function act(db: DB, pub: Publisher, me: Me, id: string, action: Action, raw: unknown) {
  const { rev } = parse(z.object({ rev: z.number().int().positive() }).strict(), raw), site = await change(db, me, id, action, rev);
  return { site: site === 'build' ? await refresh(pub) : site };
}
/** Several waiting posts at once. Those a colleague changed meanwhile are left as they are and counted as skipped; the website is built once, at the end. */
export async function bulk(db: DB, pub: Publisher, me: Me, raw: unknown) {
  const { action, posts } = parse(z.object({ action: z.enum(['approve', 'refuse', 'spam', 'checked']), posts: z.array(z.object({ id: z.string().uuid(), rev: z.number().int().positive() }).strict()).min(1, 'Choose at least one post.').max(100, 'Choose 100 posts at most.') }).strict(), raw);
  const tops = new Set((await db.select({ id: P.id }).from(P).where(and(inArray(P.id, posts.map((p) => p.id)), isNull(P.parentId)))).map((p) => p.id));
  let done = 0, site: 'build' | 'later' | null = null;
  for (const p of [...posts].sort((a, b) => Number(tops.has(b.id)) - Number(tops.has(a.id)))) {   // discussions first: a reply needs its discussion online
    try { const s = await change(db, me, p.id, action, p.rev); done++; if (site !== 'build') site = s ?? site; } catch (e) { if (!(e instanceof AppError)) throw e; }
  }
  return { done, skipped: posts.length - done, site: site === 'build' ? await refresh(pub) : site };
}
/** One change to one post. Says if the website must be built, shows it by itself ('later'), or is not concerned (null). */
async function change(db: DB, me: Me, id: string, action: Action, rev: number): Promise<'build' | 'later' | null> {
  const p = await get(db, id), now = new Date(), by = { handledBy: me.id, handledAt: now }, live = p.status === 'published' && !p.spam;
  if (action === 'approve') {
    can(p.status === 'waiting' && !p.spam);
    const d = p.parentId ? await get(db, p.parentId) : null;
    if (d && d.status !== 'published') throw new AppError(409, 'The discussion this reply belongs to is not online.');
    await write(db, p, rev, { status: 'published', ...by, hold: null, publishedAt: p.publishedAt ?? now, tell: p.memberId && !p.publishedAt ? 'due' : null, alert: d && !p.publishedAt ? alertFor(d, p.memberId) : null });
    if (d && !p.publishedAt) await tellFollowers(db, d, p.memberId, now);
  } else if (action === 'refuse') { can(p.status === 'waiting' && !p.spam); await write(db, p, rev, { status: 'refused', ...by }); }
  else if (action === 'remove') { can(live); await write(db, p, rev, { status: 'removed', ...by, best: false, pinned: false, checkAfter: false }); await resolveReports(db, [id]); }
  else if (action === 'reopen') { can(!p.spam && (p.status === 'refused' || p.status === 'removed')); await write(db, p, rev, { status: 'waiting', ...by, hold: 'manual' }); }
  else if (action === 'spam') { can(p.status === 'waiting' && !p.spam); await write(db, p, rev, { spam: true, ...by, hold: 'manual' }); }
  else if (action === 'not_spam') { can(p.spam); await write(db, p, rev, { spam: false, hold: 'manual' }); }
  else if (action === 'keep') { can(live); await resolveReports(db, [id]); }
  else if (action === 'checked') { can(live && p.checkAfter); await write(db, p, rev, { checkAfter: false, ...by }); }
  else if (action === 'best') { can(live && p.parentId); await db.update(P).set({ best: false, rev: sql`${P.rev} + 1` }).where(and(eq(P.parentId, p.parentId!), eq(P.best, true), ne(P.id, id))); await write(db, p, rev, { best: true }); }
  else if (action === 'not_best') { can(p.best); await write(db, p, rev, { best: false }); }
  else { can(live && !p.parentId); await write(db, p, rev, action === 'pin' || action === 'unpin' ? { pinned: action === 'pin' } : { closed: action === 'close' }); }
  const say: Record<Action, string> = { approve: `Approved ${what(p)}`, refuse: `Refused ${what(p)}`, remove: `Removed ${what(p)} from the website`, reopen: `Moved ${what(p)} back to review`, spam: `Marked ${what(p)} as spam`, not_spam: `Moved ${what(p)} out of spam`,
    best: 'Chose the best answer', not_best: 'Cleared the best answer', pin: 'Pinned a discussion', unpin: 'Unpinned a discussion', close: 'Closed a discussion', open: 'Reopened a discussion', keep: `Kept ${what(p)} after a report`, checked: `Checked ${what(p)} from a trusted person` };
  await audit(db, me, `community.${action}`, target(p), say[action]);
  // a reply shows at once on its discussion (the page asks for fresh replies), so approving a list of them doesn't wait for a build each time
  return action === 'approve' && p.parentId ? 'later' : ['approve', 'remove', 'best', 'not_best', 'pin', 'unpin', 'close', 'open'].includes(action) ? 'build' : null;
}
/** Who looks after a post. Not a change to the post itself (no new rev): the website doesn't show it. */
export async function assign(db: DB, me: Me, id: string, raw: unknown) {
  const { to } = parse(z.object({ to: z.string().uuid().nullable() }).strict(), raw), p = await get(db, id);
  if (to && !(await team(db)).some((u) => u.id === to)) throw new AppError(422, 'This person can’t answer in the community.');
  if (to === p.assignedTo) return { ok: true };
  await db.update(P).set({ assignedTo: to, updatedAt: p.updatedAt }).where(eq(P.id, id));
  await audit(db, me, 'community.assign', target(p), to ? `Assigned ${what(p)} to a teammate` : `Cleared who looks after ${what(p)}`);
  return { ok: true };
}

// ---------------------------------------------------------------- Topics and spaces (places.ts): the website follows each change
export const places = async (db: DB, cfg: Config) => ({ topics: await topics(db), spaces: await spaces(db), used: await used(db), pages: linkable(cfg) });
export async function placed<T>(pub: Publisher, change: Promise<T>) { const r = await change; return { ...r, site: await refresh(pub) }; }

// ---------------------------------------------------------------- Saved replies
const SR = communitySavedReplies, saved = z.object({ title: oneLine(2, 80, 'Give it a name.', 'Keep the name under 80 characters.'), body: fields.team }).strict();
const oneSaved = async (db: DB, id: string) => { const [r] = await db.select().from(SR).where(eq(SR.id, id)); if (!r) throw new AppError(404, 'This saved reply no longer exists.'); return r; };
export const savedReplies = (db: DB) => db.select({ id: SR.id, title: SR.title, body: SR.body }).from(SR).orderBy(asc(SR.title), asc(SR.id));
export async function saveReply(db: DB, me: Me, id: string | null, raw: unknown) {
  const d = { ...parse(saved, raw), updatedBy: me.id };
  if (id) { await oneSaved(db, id); await db.update(SR).set({ ...d, updatedAt: new Date() }).where(eq(SR.id, id)); }
  else {
    if ((await db.select({ n: count() }).from(SR))[0].n >= 100) throw new AppError(409, 'There are already 100 saved replies. Delete one first.');
    [{ id }] = await db.insert(SR).values(d).returning({ id: SR.id });
  }
  await audit(db, me, 'community.saved_reply', { type: 'community_saved_reply', id }, 'Saved a ready reply');
  return { id };
}
export async function deleteReply(db: DB, me: Me, id: string) {
  await oneSaved(db, id); await db.delete(SR).where(eq(SR.id, id));
  await audit(db, me, 'community.saved_reply_delete', { type: 'community_saved_reply', id }, 'Deleted a ready reply');
}
/** Corrects a post (spelling, private details). The member's own words are kept for staff until they are erased. */
export async function edit(db: DB, pub: Publisher, me: Me, id: string, raw: unknown) {
  const p = await get(db, id); const rev = z.number().int().positive(), body = p.author === 'team' ? fields.team : p.parentId ? fields.reply : fields.body;
  can(!p.spam && (p.status === 'waiting' || p.status === 'published'));
  let at: number, words: Partial<Post>;
  if (p.parentId) { const d = parse(z.object({ body, rev }).strict(), raw); at = d.rev; words = { body: d.body }; }
  else {
    const { rev: r, space, ...d } = parse(z.object({ kind: fields.kind, topic: fields.topic, space: z.string().uuid('Choose a space.').nullable().optional(), title: fields.title, body, rev }).strict(), raw);
    await mustExist(db, { topic: d.topic, space: space ?? null }, p);
    at = r; words = { ...d, ...(space === undefined ? {} : { spaceId: space }), ...(p.publishedAt ? {} : { slug: slugOf(d.title) }) };
  }
  await write(db, p, at, { ...words, search: null, checkAfter: false, ...(p.author === 'member' && !p.original ? { original: [p.title, p.body].filter(Boolean).join('\n\n') } : {}) });
  await audit(db, me, 'community.edit', target(p), `Corrected ${what(p)}`);
  return { site: p.status === 'published' ? await refresh(pub) : null };
}
export async function teamReply(db: DB, me: Me, id: string, raw: unknown) {
  const { body } = parse(z.object({ body: fields.team }).strict(), raw), now = new Date(), d = await openDiscussion(db, id);
  const [p] = await db.insert(P).values({ parentId: id, author: 'team', staffId: me.id, body, status: 'published', publishedAt: now, handledBy: me.id, handledAt: now, alert: alertFor(d, null) }).returning();
  await tellFollowers(db, d, null, now);
  await audit(db, me, 'community.reply', target(p), 'Replied as the AFCD team');
  return { site: 'later' as const };
}
/** The team starts a discussion; with an answer it reads as a question people often ask. */
export async function teamDiscussion(db: DB, cfg: Config, pub: Publisher, me: Me, raw: unknown) {
  const { answer, publish, space, ...d } = parse(z.object({ kind: fields.kind, topic: fields.topic, space: fields.space, title: fields.title, body: text(0, 4000, '', 'Keep it under 4,000 characters.'), answer: text(0, 4000, '', 'Keep the answer under 4,000 characters.').optional().default(''), account: z.boolean().nullable().optional().default(null), publish: z.boolean() }).strict(), raw);
  if (d.account) mustSend(cfg);
  await mustExist(db, { topic: d.topic, space });
  if (!d.body && !answer) throw new AppError(422, 'Write the details or an answer.');
  const now = new Date(), on = publish ? { status: 'published' as const, publishedAt: now } : { status: 'waiting' as const, hold: 'manual' };
  const p = await db.transaction(async (tx) => {
    const [p] = await tx.insert(P).values({ ...d, spaceId: space, ...on, author: 'team', staffId: me.id, slug: slugOf(d.title) }).returning();
    if (answer) await tx.insert(P).values({ parentId: p.id, author: 'team', staffId: me.id, body: answer, status: 'published', publishedAt: now, best: true });
    return p;
  });
  await audit(db, me, 'community.create', target(p), 'Started a discussion as the AFCD team');
  return { id: p.id, site: publish ? await refresh(pub) : null };
}
export async function destroy(db: DB, me: Me, id: string) {
  const p = await get(db, id);
  if (p.status === 'published' && !p.spam) throw new AppError(409, 'Remove it from the website first.');
  await db.delete(P).where(eq(P.id, id));
  await audit(db, me, 'community.delete', target(p), `Deleted ${what(p)} permanently`);
}
export async function setState(db: DB, pub: Publisher, me: Me, raw: unknown) {
  const { state } = parse(z.object({ state: z.enum(['hidden', 'open', 'paused']) }).strict(), raw);
  if (state === 'hidden') await db.delete(formSettings).where(eq(formSettings.key, 'community'));
  else await db.insert(formSettings).values({ key: 'community', enabled: state === 'open', updatedBy: me.id }).onConflictDoUpdate({ target: formSettings.key, set: { enabled: state === 'open', updatedBy: me.id, updatedAt: new Date() } });
  const say: Record<State, string> = { open: 'Opened the AFCD Community on the website', paused: 'Paused the AFCD Community (read only)', hidden: 'Took the AFCD Community off the website' };
  await audit(db, me, 'community.state', { type: 'community' }, say[state]);
  return { state, site: await refresh(pub) };
}
/** Joining needs the emailed code, so accounts can't be asked for while Studio can't send email. */
function mustSend(cfg: Config) { if (!mailSettings(cfg).ready) throw new AppError(409, 'Studio can’t send emails yet, so nobody could get their code. Set up email sending in Settings first.'); }
/** Accounts for the whole community: needed or not. Discussions with their own setting keep it. */
export async function setAccounts(db: DB, cfg: Config, pub: Publisher, me: Me, raw: unknown) {
  const { on } = parse(z.object({ on: z.boolean() }).strict(), raw); if (on) mustSend(cfg);
  await db.insert(formSettings).values({ key: ACCOUNTS_KEY, enabled: on, updatedBy: me.id }).onConflictDoUpdate({ target: formSettings.key, set: { enabled: on, updatedBy: me.id, updatedAt: new Date() } });
  await audit(db, me, 'community.accounts', { type: 'community' }, on ? 'Turned accounts on for the AFCD Community' : 'Turned accounts off for the AFCD Community');
  return { on, site: await refresh(pub) };
}
/** Following by email, for everyone: off, nobody can start and none of these emails go out; what people follow is kept. */
export async function setFollow(db: DB, cfg: Config, pub: Publisher, me: Me, raw: unknown) {
  const { on } = parse(z.object({ on: z.boolean() }).strict(), raw); if (on) mustSend(cfg);
  await db.insert(formSettings).values({ key: FOLLOW_KEY, enabled: on, updatedBy: me.id }).onConflictDoUpdate({ target: formSettings.key, set: { enabled: on, updatedBy: me.id, updatedAt: new Date() } });
  await audit(db, me, 'community.follow', { type: 'community' }, on ? 'Turned following by email on for the AFCD Community' : 'Turned following by email off for the AFCD Community');
  return { on, site: await refresh(pub) };
}
/** One discussion: an account needed to reply (true), not needed (false), or the same as the community (null). */
export async function setAccount(db: DB, cfg: Config, pub: Publisher, me: Me, id: string, raw: unknown) {
  const { account, rev } = parse(z.object({ account: z.boolean().nullable(), rev: z.number().int().positive() }).strict(), raw); if (account) mustSend(cfg);
  const p = await get(db, id); can(!p.parentId && !p.spam && (p.status === 'waiting' || p.status === 'published'));
  await write(db, p, rev, { account });
  await audit(db, me, 'community.account', target(p), account === null ? 'Set a discussion to follow the community’s account setting' : account ? 'Asked for an account in a discussion' : 'Let people reply to a discussion without an account');
  return { site: p.status === 'published' ? await refresh(pub) : null };
}
export const MEMBER_ACTIONS = ['block', 'unblock', 'trust', 'untrust', 'delete'] as const;
export async function memberAct(db: DB, pub: Publisher, me: Me, id: string, action: (typeof MEMBER_ACTIONS)[number], raw: unknown) {
  const { removePosts } = parse(z.object({ removePosts: z.boolean().optional().default(false) }).strict(), raw);
  const [m] = await db.select().from(M).where(eq(M.id, id)); if (!m) throw new AppError(404, 'This person no longer exists.');
  const now = new Date(), by = { handledBy: me.id, handledAt: now, updatedAt: now, rev: sql`${P.rev} + 1` };
  if (action === 'trust') {
    if (!m.email) throw new AppError(409, 'Only someone with an account can be trusted. Without one, we can’t be sure it is the same person.');
    if (m.blockedAt) throw new AppError(409, 'This person is blocked. Unblock them first.');
    await db.update(M).set({ trustedAt: now }).where(eq(M.id, id));
  } else if (action === 'untrust') await db.update(M).set({ trustedAt: null }).where(eq(M.id, id));
  else if (action === 'block') {
    await db.transaction(async (tx) => {
      await tx.update(M).set({ blockedAt: now, trustedAt: null }).where(eq(M.id, id));   // they are not told: what they send next goes to spam
      await tx.update(P).set({ status: 'refused', ...by }).where(and(eq(P.memberId, id), eq(P.status, 'waiting')));
      if (removePosts) await tx.update(P).set({ status: 'removed', best: false, pinned: false, checkAfter: false, ...by }).where(and(eq(P.memberId, id), eq(P.status, 'published')));
    });
  } else if (action === 'unblock') await db.update(M).set({ blockedAt: null }).where(eq(M.id, id));
  else await removeMember(db, id);
  const say = { block: 'Blocked a community visitor', unblock: 'Unblocked a community visitor', trust: 'Marked a community visitor as trusted', untrust: 'No longer trusts a community visitor', delete: 'Deleted a community visitor’s details' }[action];
  await audit(db, me, `community.member_${action}`, { type: 'community_member', id }, say);
  return { site: (action === 'block' && removePosts) || m.trustedAt || ['trust', 'delete'].includes(action) ? await refresh(pub) : null };
}

// ---------------------------------------------------------------- The reminder pop-up (with the Inbox's: same settings, same rules)
/** Posts nobody checked in time (those of trusted people too, already online), and reports nobody looked at. One assigned to a teammate reminds only them, until it is late. */
export async function overdue(db: DB, me: { id: string }, late: number, now = new Date()) {
  const { reminders } = await notifications(db), none = { total: 0, late: false, ids: [] as string[], since: null as Date | null, view: 'review' as View };
  if (!reminders.enabled || await stateOf(db) === 'hidden') return none;
  const before = (h: number) => new Date(now.getTime() - h * 36e5), able = new Set((await team(db)).map((u) => u.id)), limit = before(reminders.afterHours);
  const waiting = await db.select({ id: P.id, to: P.assignedTo, since: P.createdAt, after: P.checkAfter }).from(P).where(and(or(eq(P.status, 'waiting'), and(eq(P.status, 'published'), eq(P.checkAfter, true))), eq(P.spam, false), eq(P.author, 'member'), lte(P.createdAt, limit))).limit(500);
  const reported = await db.select({ id: P.id, to: P.assignedTo, since: sql<string>`min(${R.createdAt})` }).from(R).innerJoin(P, eq(P.id, R.postId)).where(and(isNull(R.resolvedAt), online)).groupBy(P.id, P.assignedTo).limit(500);
  const list = [...waiting.map((r) => ({ ...r, view: (r.after ? 'check' : 'review') as View })), ...reported.map((r) => ({ ...r, since: new Date(r.since), view: 'reported' as View })).filter((r) => r.since <= limit)].map((p) => ({ ...p, late: p.since <= before(reminders.afterHours * late) }))
    .filter((p) => !p.to || p.to === me.id || !able.has(p.to) || p.late).sort((a, b) => +a.since - +b.since);
  return { total: list.length, late: list.some((p) => p.late), ids: list.map((p) => p.id), since: list[0]?.since ?? null, view: list[0]?.view ?? 'review' };
}

// ---------------------------------------------------------------- Starting point: the questions already on the Contact page
const decode = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi, (_, d, x, n) => (d ? String.fromCodePoint(+d) : x ? String.fromCodePoint(parseInt(x, 16)) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' } as Record<string, string>)[n.toLowerCase()])).replace(/\s+/g, ' ').trim();
export function contactQuestions(cfg: Config) {
  const f = resolve(cfg.siteRoot, 'contact.html');
  if (!existsSync(f)) return [];
  return [...readFileSync(f, 'utf8').matchAll(/<details class="ct-faq"[^>]*>\s*<summary>\s*<span[^>]*>([\s\S]*?)<\/span>[\s\S]*?<div class="ct-faq-a">\s*<p[^>]*>([\s\S]*?)<\/p>/g)]
    .map((m) => ({ title: decode(m[1]), answer: decode(m[2]) })).filter((x) => x.title.length >= 12 && x.title.length <= 140 && x.answer);
}
const guess = (q: string) => (/volunteer/i.test(q) ? 'volunteering' : /call|appl|programme/i.test(q) ? 'programmes' : 'general');
/** Copies them in to be checked, with their answers: nothing goes online until someone approves each one. */
export async function importContact(db: DB, cfg: Config, me: Me) {
  const found = contactQuestions(cfg); if (!found.length) throw new AppError(404, 'No questions were found on the Contact page.');
  const offered = (await topics(db)).filter((t) => t.active).map((t) => t.key), topicFor = (q: string) => (offered.includes(guess(q)) ? guess(q) : GENERAL);
  const have = new Set((await db.select({ t: P.title }).from(P).where(isNull(P.parentId))).map((x) => x.t)); let added = 0;
  for (const x of found) if (!have.has(x.title)) {
    await db.transaction(async (tx) => {
      const [p] = await tx.insert(P).values({ author: 'team', staffId: me.id, topic: topicFor(x.title), title: x.title, body: '', slug: slugOf(x.title), hold: 'manual' }).returning();
      await tx.insert(P).values({ parentId: p.id, author: 'team', staffId: me.id, body: x.answer, status: 'published', publishedAt: new Date(), best: true });
    }); added++;
  }
  await audit(db, me, 'community.import', { type: 'community' }, `Copied ${added} question(s) from the Contact page`);
  return { added };
}

// ---------------------------------------------------------------- Retention (scheduler, every 15 minutes)
export async function eraseCommunityData(db: DB, now = new Date()) {
  const before = (days: number) => new Date(now.getTime() - days * DAY);
  const gone = await db.delete(P).where(or(
    and(or(eq(P.spam, true), inArray(P.status, ['refused', 'removed'] as CommunityStatus[])), lt(P.updatedAt, before(KEEP.refusedDays))),
    and(eq(P.status, 'waiting'), eq(P.author, 'member'), lt(P.createdAt, before(KEEP.waitingDays))),
  )).returning({ id: P.id });
  await db.update(P).set({ ipHash: null, original: '' }).where(and(or(isNotNull(P.ipHash), ne(P.original, '')), lt(P.createdAt, before(KEEP.ipDays))));
  await db.update(R).set({ ipHash: null }).where(and(isNotNull(R.ipHash), lt(R.createdAt, before(KEEP.ipDays))));
  await db.delete(R).where(lt(R.resolvedAt, before(KEEP.reportDays)));
  await db.delete(communityCodes).where(lt(communityCodes.createdAt, before(1)));
  await db.delete(communitySessions).where(lt(communitySessions.expiresAt, now));
  await db.update(M).set({ ipHash: null }).where(and(isNotNull(M.ipHash), lt(M.createdAt, before(KEEP.ipDays))));
  const idle = await db.select({ id: M.id }).from(M).where(and(isNull(M.blockedAt), lt(M.lastSeenAt, before(KEEP.idleMemberDays))));
  for (const m of idle) await removeMember(db, m.id);
  // a discussion that is gone can't be followed any more
  await db.delete(communityFollows).where(and(eq(communityFollows.kind, 'discussion'), sql`${communityFollows.target} not in (select id::text from community_posts)`));
  const n = gone.length + idle.length;
  if (n) await audit(db, null, 'community.retention', { type: 'community' }, `Community: ${gone.length} post(s) and ${idle.length} unused visitor record(s) deleted after their retention period`);
  return n;
}
