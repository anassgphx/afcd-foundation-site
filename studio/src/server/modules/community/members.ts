// AFCD Community, who is posting. Two ways, chosen by the team for the community or for one discussion:
// - Without an account: a first name typed with the post. The browser keeps a random token, so the person can see their
//   waiting posts, delete their own and mark a post as helpful once.
// - With an account: a code sent by email (no password), then a session. The email is never public.
// Only hashes of tokens and codes are stored. Asking for a code always gets the same answer, so nobody can find out who
// has an account or who is blocked. Separate from staff accounts and from the mailing list.
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { and, count, eq, gt, gte, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { communityCodes, communityFollows, communityMembers, communityPosts, communitySessions, communityVotes } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit } from '../../audit.ts';
import { hashIp, ipSalt } from '../forms/service.ts';
import { deliver, mailSettings } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { loadRows } from '../settings/service.ts';
import { EMAIL, accountsOn, followOn, mustBeOpen, oneLine, parse, peppered, sha } from './shared.ts';

const M = communityMembers, C = communityCodes, SS = communitySessions, MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export type Member = typeof M.$inferSelect;
/** New visitors without an account in an hour: from one connection (a school or an event shares one) and in all. */
const VISITORS = { ip: 40, all: 300 };
const CODE = { minutes: 15, tries: 5 }, SESSION_DAYS = 60;
/** Codes per email address, per connection and for everyone together (the mailbox has a daily sending limit). */
const LIMIT = { emailHour: 4, emailDay: 8, ipHour: 10, allHour: 60, allDay: 200 };

/** What a post without an account carries: the shown name, and yes to the age and the rules. */
export const signature = {
  name: oneLine(2, 40, 'Add your first name.', 'Keep the name under 40 characters.').refine((v) => !/[@/<>]|www\.|\d{4}/i.test(v), 'Use your first name only.')
    .refine((v) => !/afcd|admin|moderator/i.test(v), 'This name is kept for the AFCD team.'),
  consent: z.literal(true, { message: 'Please accept the community rules first.' }),
};
/** Who is asking: the Authorization header and the IP address of the request. */
export type Caller = { auth: string | undefined; ip: string | null };

const bearer = (header: string | undefined) => /^Bearer ([\w-]{43})$/.exec(header ?? '')?.[1] ?? null;
export async function memberFrom(db: DB, header: string | undefined, now = new Date()): Promise<Member | null> {
  const t = bearer(header); if (!t) return null;
  const [v] = await db.select().from(M).where(eq(M.tokenHash, sha(t))); if (v) return v;
  const [r] = await db.select({ m: M }).from(SS).innerJoin(M, eq(M.id, SS.memberId)).where(and(eq(SS.tokenHash, sha(t)), gt(SS.expiresAt, now)));
  if (r && now.getTime() - r.m.lastSeenAt.getTime() > DAY) await db.update(M).set({ lastSeenAt: now }).where(eq(M.id, r.m.id));
  return r?.m ?? null;
}
/** The visitor behind a request, remembered from now on if this browser is new (then with the token it must keep). */
export async function visitor(db: DB, cfg: Config, by: Caller, name = ''): Promise<{ m: Member; token?: string }> {
  const now = new Date(), said = name ? { name, consentAt: now } : {}, known = await memberFrom(db, by.auth);
  if (known?.email) return { m: known };
  if (known) return { m: (await db.update(M).set({ ...said, lastSeenAt: now }).where(eq(M.id, known.id)).returning())[0] };
  const ipHash = hashIp(by.ip, ipSalt(cfg)), recent = gte(M.createdAt, new Date(now.getTime() - HOUR));
  const n = async (own: boolean) => (await db.select({ n: count() }).from(M).where(and(recent, isNull(M.email), own ? eq(M.ipHash, ipHash!) : undefined)))[0].n;
  if ((ipHash && await n(true) >= VISITORS.ip) || await n(false) >= VISITORS.all) throw new AppError(429, 'Too many people are posting right now. Please try again later.');
  const token = randomBytes(32).toString('base64url');
  const [m] = await db.insert(M).values({ name: '', ...said, tokenHash: sha(token), ipHash }).returning();
  return { m, token };
}

// ---------------------------------------------------------------- Accounts
/** Are accounts needed anywhere: in the whole community, or in a discussion that is online? */
export async function accountsUsed(db: DB) {
  return await accountsOn(db) || !!(await db.select({ id: communityPosts.id }).from(communityPosts).where(and(eq(communityPosts.account, true), eq(communityPosts.status, 'published'), eq(communityPosts.spam, false))).limit(1))[0];
}
const joinSchema = z.object({
  ...signature, website: z.string().max(200).optional().default(''),
  email: oneLine(3, 160, 'Add a valid email address.', 'Add a valid email address.').refine((v) => EMAIL.test(v), 'Add a valid email address.').transform((v) => v.toLowerCase()),
}).strict();
export async function requestCode(db: DB, cfg: Config, raw: unknown, ip: string | null, now = new Date()) {
  await mustBeOpen(db);
  if (!await accountsUsed(db) && !await followOn(db)) throw new AppError(409, 'Accounts are not needed any more. Reload the page.');
  const d = parse(joinSchema, raw), ipHash = hashIp(ip, ipSalt(cfg));
  const id = crypto.randomUUID();
  if (d.website) return { id };   // a bot filled the hidden field: same answer, no email
  if (!mailSettings(cfg).ready) throw new AppError(503, 'We can’t send codes right now. Please try again later.');
  const since = (ms: number) => new Date(now.getTime() - ms);
  const n = async (ms: number, ...w: Parameters<typeof and>) => (await db.select({ n: count() }).from(C).where(and(gte(C.createdAt, since(ms)), ...w)))[0].n;
  const many = new AppError(429, 'Too many codes were asked for. Please try again later.');
  if (await n(HOUR, eq(C.email, d.email)) >= LIMIT.emailHour || await n(DAY, eq(C.email, d.email)) >= LIMIT.emailDay) throw many;
  if (ipHash && await n(HOUR, eq(C.ipHash, ipHash)) >= LIMIT.ipHour) throw many;
  if (await n(HOUR) >= LIMIT.allHour || await n(DAY) >= LIMIT.allDay) throw many;
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await db.insert(C).values({ id, email: d.email, name: d.name, codeHash: peppered(cfg, `${id}:${code}`), expiresAt: new Date(now.getTime() + CODE.minutes * MIN), ipHash, createdAt: now });
  const org = (await loadRows(db)).general.draft.siteName, subject = `${org}: your community code`;
  const msg = await compose(db, { subject, heading: 'Your code', lang: 'en', body: `Hello,\n\nUse this code to join the AFCD Community:\n\n${code}\n\nIt works for ${CODE.minutes} minutes. If you didn’t ask for it, you can ignore this email.` }, { organization: org });
  try { await deliver(cfg, { to: d.email, subject, text: msg.text, html: msg.html }); }
  catch (e) { console.error('[community] code email not sent', (e as Error)?.message ?? e); throw new AppError(503, 'We couldn’t send the code. Please try again in a moment.'); }
  return { id };
}

const wrong = () => new AppError(422, 'This code is not right or has expired.');
export async function verifyCode(db: DB, cfg: Config, raw: unknown, auth: string | undefined, now = new Date()) {
  const d = parse(z.object({ id: z.string().uuid('This code is not right or has expired.'), code: z.string().transform((v) => v.replace(/\D/g, '')) }).strict(), raw);
  // the try is counted before the code is compared, so parallel guesses can't get past the limit
  const [c] = await db.update(C).set({ tries: sql`${C.tries} + 1` }).where(and(eq(C.id, d.id), isNull(C.usedAt), gt(C.expiresAt, now), lt(C.tries, CODE.tries))).returning();
  if (!c) throw wrong();
  if (!timingSafeEqual(Buffer.from(c.codeHash), Buffer.from(peppered(cfg, `${c.id}:${d.code}`)))) throw wrong();
  const [used] = await db.update(C).set({ usedAt: now }).where(and(eq(C.id, c.id), isNull(C.usedAt))).returning();
  if (!used) throw wrong();
  await db.insert(M).values({ name: c.name, email: c.email, mailToken: randomBytes(24).toString('base64url'), consentAt: now }).onConflictDoNothing({ target: M.email });
  const [m] = await db.select().from(M).where(eq(M.email, c.email));
  if (!m) throw wrong();
  const token = randomBytes(32).toString('base64url');
  await db.insert(SS).values({ tokenHash: sha(token), memberId: m.id, expiresAt: new Date(now.getTime() + SESSION_DAYS * DAY) });
  await db.update(M).set({ lastSeenAt: now }).where(eq(M.id, m.id));
  const before = await memberFrom(db, auth, now); if (before && !before.email) await takeOver(db, before, m);
  return { token, ...shown(m) };
}
/** What this browser did before it had an account goes to the account; a block goes with it. */
async function takeOver(db: DB, from: Member, to: Member) {
  await db.transaction(async (tx) => {
    await tx.update(communityPosts).set({ memberId: to.id }).where(eq(communityPosts.memberId, from.id));
    const own = new Set((await tx.select({ id: communityPosts.id }).from(communityPosts).where(eq(communityPosts.memberId, to.id))).map((p) => p.id));
    const votes = (await tx.select({ postId: communityVotes.postId }).from(communityVotes).where(eq(communityVotes.memberId, from.id))).filter((v) => !own.has(v.postId));
    if (votes.length) await tx.insert(communityVotes).values(votes.map((v) => ({ ...v, memberId: to.id }))).onConflictDoNothing();
    if (from.blockedAt && !to.blockedAt) await tx.update(M).set({ blockedAt: from.blockedAt }).where(eq(M.id, to.id));
    await tx.delete(M).where(eq(M.id, from.id));
  });
}
export const shown = (m: Member) => ({ name: m.name, account: !!m.email, notify: m.notify, weekly: m.weekly });
export async function signOut(db: DB, header: string | undefined) { const t = bearer(header); if (t) await db.delete(SS).where(eq(SS.tokenHash, sha(t))); return { ok: true }; }
export async function setNotify(db: DB, m: Member, raw: unknown) {
  const d = parse(z.object({ notify: z.boolean().optional(), weekly: z.boolean().optional() }).strict(), raw), set = { notify: d.notify ?? m.notify, weekly: d.weekly ?? m.weekly };
  if (!m.email) throw new AppError(409, 'Only accounts get emails.');
  await db.update(M).set({ ...set, ...(set.weekly && !m.weekly ? { weeklyAt: new Date() } : {}) }).where(eq(M.id, m.id)); return { ...shown(m), ...set };
}
export async function stopEmails(db: DB, token: string) {
  const [m] = await db.update(M).set({ notify: false, weekly: false }).where(eq(M.mailToken, token)).returning({ id: M.id }); return !!m;
}
export const knownMailToken = async (db: DB, token: string) => !!(await db.select({ id: M.id }).from(M).where(eq(M.mailToken, token)))[0];

// ---------------------------------------------------------------- Following, for people with an account
const F = communityFollows, MOST = 200;
export type FollowKind = 'discussion' | 'topic' | 'space';
/** The topic "all": everything new in the community. */
export const EVERYTHING = 'all';
export const follows = async (db: DB, m: Member) => (await db.select({ kind: F.kind, target: F.target }).from(F).where(eq(F.memberId, m.id)).limit(MOST)).map((f) => `${f.kind}:${f.target}`);
/** A discussion: an email when someone replies. A topic or a space: its new discussions in the weekly summary. */
export async function follow(db: DB, m: Member, raw: unknown, there: (kind: FollowKind, target: string) => Promise<boolean>) {
  const { kind, target, on } = parse(z.object({ kind: z.enum(['discussion', 'topic', 'space']), target: z.string().min(1).max(40), on: z.boolean() }).strict(), raw);
  if (!m.email) throw new HTTPException(401, { message: 'Please join first.' });
  if (!on) await db.delete(F).where(and(eq(F.memberId, m.id), eq(F.kind, kind), eq(F.target, target)));
  else {
    if (!await followOn(db)) throw new AppError(409, 'Following by email is not available right now.');
    if (!await there(kind, target)) throw new AppError(404, 'This is no longer online.');
    if ((await follows(db, m)).length >= MOST) throw new AppError(409, 'You already follow a lot. Stop following something first.');
    await db.insert(F).values({ memberId: m.id, kind, target }).onConflictDoNothing();
    // asking for these emails turns them on again
    await db.update(M).set(kind === 'discussion' ? { notify: true } : m.weekly ? { weekly: true } : { weekly: true, weeklyAt: new Date() }).where(eq(M.id, m.id));
  }
  return { on, follows: await follows(db, m) };
}
/** A reply went online: the discussion's followers get an email soon (alerts.ts), not its author (who has their own email) nor who wrote it. */
export async function tellFollowers(db: DB, d: { id: string; memberId: string | null }, by: string | null, at: Date) {
  await db.update(F).set({ dueAt: at }).where(and(eq(F.kind, 'discussion'), eq(F.target, d.id), isNull(F.dueAt), by ? ne(F.memberId, by) : undefined, d.memberId ? ne(F.memberId, d.memberId) : undefined));
}
/** Is anyone trusted: do some posts appear before the team reads them? The website says so. */
export const anyTrusted = async (db: DB) => !!(await db.select({ id: M.id }).from(M).where(and(isNotNull(M.trustedAt), isNull(M.blockedAt))).limit(1))[0];

/** Forgetting someone: their name, email, votes and unpublished posts are deleted; what is online stays without the name. */
export async function removeMember(db: DB, id: string) {
  await db.transaction(async (tx) => {
    const [m] = await tx.select().from(M).where(eq(M.id, id)); if (m?.email) await tx.delete(C).where(eq(C.email, m.email));
    await tx.delete(communityPosts).where(and(eq(communityPosts.memberId, id), inArray(communityPosts.status, ['waiting', 'refused'])));
    await tx.update(communityPosts).set({ name: '', original: '', ipHash: null, tell: null, rev: sql`${communityPosts.rev} + 1` }).where(eq(communityPosts.memberId, id));
    await tx.delete(M).where(eq(M.id, id));
  });
}
export async function leave(db: DB, m: Member) {
  await removeMember(db, m.id);
  await audit(db, null, 'community.leave', { type: 'community_member', id: m.id }, 'A community visitor removed their details');
  return { ok: true };
}
