// Settings → Security (security audit phase 5, step 1). Super Administrators only (routes.ts). Read from data Studio
// already keeps: sessions, sign-in attempts, the audit log, backups, retention settings. Nothing here shows a password
// hash, a session token, a CSRF token or a reset link. Every action (sign out, unlock, export, data-protection details)
// is written to the audit log.
import { and, count, desc, eq, gte, ilike, inArray, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyDrafts, applySubmissions, auditLog, formSubmissions, loginAttempts, newsletterSubscribers, seoSettings, sessions, users } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { SESSION_MAX_AGE_MS } from '../../auth/session.ts';
import { listBackups } from '../settings/ops.ts';
import { settingsOf, toCsv } from '../forms/service.ts';
import { UNCONFIRMED_KEEP_DAYS } from '../mailing/service.ts';
import { BIN_DAYS } from '../apply/erase.ts';

type Me = NonNullable<Actor>;
const DAY = 864e5;
const SESSION_TTL_MS = 12 * 3600e3;          // as in auth/session.ts (sliding)
const LOCK_MS = 15 * 60e3, LOCK_EMAIL = 5;   // as in auth/session.ts tooManyAttempts
/** How long each kind of security record is kept (the user's decisions, 22 Dec 2026). */
export const KEEP = { signInDays: 7, auditYears: 2 } as const;
const BACKUP_MAX_HOURS = 36;
const INACTIVE_DAYS = 90;

// ---------------------------------------------------------------- Overview
/** ok: true passed, false a problem, null not applicable; warn: worth a look (shown amber) */
export type Check = { id: string; label: string; ok: boolean | null; warn?: boolean; detail: string; link?: string };
export async function overview(db: DB, cfg: Config, now = new Date()) {
  const local = /localhost|127\.0\.0\.1/.test(cfg.origin);
  const n = (q: Promise<{ n: number }[]>) => q.then((r) => Number(r[0]?.n ?? 0));
  const day = new Date(now.getTime() - DAY);
  const [supers, failed, refused, sess, never, idle, localPw, pastRetention] = await Promise.all([
    n(db.select({ n: count() }).from(users).where(and(eq(users.active, true), eq(users.role, 'super_admin')))),
    n(db.select({ n: count() }).from(loginAttempts).where(and(eq(loginAttempts.success, false), gte(loginAttempts.createdAt, day)))),
    n(db.select({ n: count() }).from(auditLog).where(and(eq(auditLog.action, 'auth.permission_denied'), gte(auditLog.at, day)))),
    n(db.select({ n: count() }).from(sessions).where(gte(sessions.expiresAt, now))),
    n(db.select({ n: count() }).from(users).where(and(eq(users.active, true), isNull(users.lastLoginAt)))),
    n(db.select({ n: count() }).from(users).where(and(eq(users.active, true), lt(users.lastLoginAt, new Date(now.getTime() - INACTIVE_DAYS * DAY))))),
    n(db.select({ n: count() }).from(users).where(and(eq(users.active, true), eq(users.localOnlyPassword, true)))),
    n(db.select({ n: count() }).from(applyCalls).where(and(ne(applyCalls.status, 'archived'), sql`${applyCalls.retention}->>'flaggedAt' is not null`))),
  ]);
  let newest: Date | null = null;
  try { newest = listBackups(cfg).backups[0]?.createdAt ?? null; } catch { newest = null; }
  const ageH = newest ? (now.getTime() - newest.getTime()) / 3600e3 : null;
  const checks: Check[] = [
    { id: 'https', label: 'Studio is served over HTTPS with secure sign-in cookies', ok: cfg.origin.startsWith('https://') && cfg.secureCookies ? true : local ? null : false,
      detail: cfg.origin.startsWith('https://') ? (cfg.secureCookies ? cfg.origin : 'HTTPS is on but cookies are not marked secure.') : local ? 'Local copy: HTTPS not needed.' : `${cfg.origin}: sign-in cookies travel unencrypted.` },
    { id: 'key', label: 'Stored secrets use the server’s encryption key', ok: cfg.encryptionKey ? true : local ? null : false,
      detail: cfg.encryptionKey ? 'STUDIO_ENCRYPTION_KEY is set on the server.' : 'A random key in the data folder is used. Set STUDIO_ENCRYPTION_KEY on the server.' },
    { id: 'backup', label: `A backup less than ${BACKUP_MAX_HOURS} hours old`, ok: ageH !== null && ageH <= BACKUP_MAX_HOURS ? true : local ? null : false, link: '/studio/settings/backups',
      detail: ageH === null ? 'No backup found.' : `Newest backup ${ageH < 1 ? 'less than an hour' : `${Math.round(ageH)} hours`} old.` },
    { id: 'supers', label: 'Two or three Super Administrators', ok: supers >= 2 && supers <= 3, link: '/studio/users',
      detail: supers < 2 ? `Only ${supers}. If that person is unavailable or loses access, nobody can manage accounts.` : supers > 3 ? `${supers}. Each one can do everything: keep this to the few people who need it.` : `${supers} active.` },
    { id: 'failed', label: 'Failed sign-ins in the last 24 hours', ok: failed < 20 ? true : false, detail: `${failed}. ${failed >= 20 ? 'More than usual: look at Sign-ins.' : 'Normal.'}` },
    { id: 'refused', label: 'Refused actions in the last 24 hours', ok: refused < 10 ? true : false, detail: `${refused}. ${refused >= 10 ? 'Someone is trying things their role does not allow: look at the Activity log.' : 'Normal.'}` },
    { id: 'idle', label: 'No unused accounts', ok: never + idle === 0 ? true : null, warn: never + idle > 0, link: '/studio/users',
      detail: never + idle === 0 ? 'Every active account was used in the last 90 days.' : `${never} never signed in, ${idle} not for ${INACTIVE_DAYS} days. Deactivate accounts nobody uses.` },
    { id: 'localpw', label: 'No local-only passwords', ok: localPw === 0 ? true : local ? null : false, link: '/studio/users', detail: localPw ? `${localPw} account(s) need a strong password before they can sign in here.` : 'None.' },
    { id: 'retention', label: 'No calls past their retention date', ok: pastRetention === 0 ? true : null, warn: pastRetention > 0, link: '/studio/apply',
      detail: pastRetention ? `${pastRetention} call(s) keep applications past their date. Decide what to keep, then archive and delete.` : 'None.' },
  ];
  return { checks, activeSessions: sess, at: now };
}

// ---------------------------------------------------------------- Sessions
/** A short handle for a session, never the stored id itself. */
const handle = (id: string) => id.slice(0, 16);
export async function listSessions(db: DB, now = new Date()) {
  const rows = await db.select({ id: sessions.id, userId: sessions.userId, email: users.email, name: users.name, role: users.role, createdAt: sessions.createdAt, expiresAt: sessions.expiresAt, ip: sessions.ip, userAgent: sessions.userAgent })
    .from(sessions).innerJoin(users, eq(users.id, sessions.userId)).where(gte(sessions.expiresAt, now)).orderBy(desc(sessions.expiresAt)).limit(500);
  return rows.map(({ id, expiresAt, ...r }) => {
    // the session slides 12 hours from the last request, up to 7 days after sign-in: "last active" follows from that
    const capped = expiresAt.getTime() >= r.createdAt.getTime() + SESSION_MAX_AGE_MS - 1000;
    const seen = new Date(Math.max(r.createdAt.getTime(), expiresAt.getTime() - SESSION_TTL_MS));
    return { ref: handle(id), ...r, lastActiveAt: capped ? null : seen, expiresAt };
  });
}
export async function revokeSessions(db: DB, me: Me, current: string | null, raw: unknown, ip: string | null) {
  const b = z.union([z.object({ ref: z.string().regex(/^[0-9a-f]{16}$/) }).strict(), z.object({ userId: z.string().uuid() }).strict()]).safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose a session or a person.');
  const where = 'ref' in b.data ? sql`${sessions.id} like ${b.data.ref + '%'}` : eq(sessions.userId, b.data.userId);
  const rows = await db.select({ id: sessions.id, userId: sessions.userId, email: users.email }).from(sessions).innerJoin(users, eq(users.id, sessions.userId)).where(where);
  const gone = rows.filter((r) => r.id !== current);   // your own current session: use Sign out
  if (!gone.length) throw new AppError(404, rows.length ? 'That is the session you are using now. Use Sign out instead.' : 'No such session. It may have ended already.');
  await db.delete(sessions).where(inArray(sessions.id, gone.map((r) => r.id)));
  const who = [...new Set(gone.map((r) => r.email))].join(', ');
  await audit(db, me, 'security.sessions_revoked', { type: 'user', id: gone[0].userId }, `Signed out ${gone.length} session${gone.length === 1 ? '' : 's'} of ${who}`, { count: gone.length }, ip);
  return { signedOut: gone.length };
}

// ---------------------------------------------------------------- Sign-ins
export async function signIns(db: DB, raw: Record<string, string | undefined>, now = new Date()) {
  const q = (raw.q ?? '').trim().toLowerCase().slice(0, 200);
  const where: SQL[] = [];
  if (q) where.push(or(ilike(loginAttempts.email, `%${q.replace(/[%_\\]/g, '\\$&')}%`), eq(loginAttempts.ip, q))!);
  if (raw.failed === '1') where.push(eq(loginAttempts.success, false));
  const rows = await db.select({ email: loginAttempts.email, ip: loginAttempts.ip, success: loginAttempts.success, at: loginAttempts.createdAt }).from(loginAttempts)
    .where(where.length ? and(...where) : undefined).orderBy(desc(loginAttempts.createdAt)).limit(300);
  // a successful sign-in from an address that person never used before (in the 2 years of the activity log)
  const ok = await db.select({ email: auditLog.actorEmail, ip: auditLog.ip, at: auditLog.at }).from(auditLog)
    .where(and(eq(auditLog.action, 'auth.login'), isNotNull(auditLog.ip))).orderBy(auditLog.at).limit(20000);
  const firstSeen = new Map<string, number>();
  for (const r of ok) { const k = `${r.email}|${r.ip}`; if (!firstSeen.has(k)) firstSeen.set(k, r.at.getTime()); }
  const since = new Date(now.getTime() - LOCK_MS);
  const locked = await db.select({ email: loginAttempts.email, n: count(), last: sql<Date>`max(${loginAttempts.createdAt})` }).from(loginAttempts)
    .where(and(eq(loginAttempts.success, false), gte(loginAttempts.createdAt, since))).groupBy(loginAttempts.email).having(gte(count(), LOCK_EMAIL));
  return {
    keptDays: KEEP.signInDays,
    attempts: rows.map((r) => ({ ...r, newAddress: r.success && !!r.ip && Math.abs((firstSeen.get(`${r.email}|${r.ip}`) ?? 0) - r.at.getTime()) < 5000 && ok.some((x) => x.email === r.email && x.at.getTime() < r.at.getTime() - 5000) })),
    locked: locked.map((l) => ({ email: l.email, failures: Number(l.n), until: new Date(new Date(l.last).getTime() + LOCK_MS) })),
  };
}
/** Lifts the 15-minute block on one email address (its recent failures are cleared). */
export async function unlock(db: DB, me: Me, raw: unknown, ip: string | null, now = new Date()) {
  const b = z.object({ email: z.string().trim().toLowerCase().email().max(200) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose an account.');
  const gone = await db.delete(loginAttempts).where(and(eq(loginAttempts.email, b.data.email), eq(loginAttempts.success, false), gte(loginAttempts.createdAt, new Date(now.getTime() - LOCK_MS)))).returning({ id: loginAttempts.id });
  if (!gone.length) throw new AppError(404, 'That account is not blocked.');
  await audit(db, me, 'security.unlock', { type: 'login', id: b.data.email }, `Unblocked sign-in for ${b.data.email}`, { cleared: gone.length }, ip);
  return { ok: true };
}

// ---------------------------------------------------------------- Activity log
const auditFilter = z.object({
  who: z.string().trim().max(200).optional(), action: z.string().trim().regex(/^[a-z_.]*$/).max(80).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  refused: z.enum(['1', '']).optional(), before: z.string().datetime().optional().or(z.literal('')),
}).strip();
function auditWhere(raw: unknown) {
  const f = auditFilter.safeParse(raw ?? {});
  if (!f.success) throw new AppError(422, 'Check the filters.');
  const w: SQL[] = [];
  const d = f.data;
  if (d.who) w.push(ilike(auditLog.actorEmail, `%${d.who.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`));
  if (d.refused === '1') w.push(eq(auditLog.action, 'auth.permission_denied'));
  else if (d.action) w.push(d.action.endsWith('.') ? sql`${auditLog.action} like ${d.action + '%'}` : eq(auditLog.action, d.action));
  if (d.from) w.push(gte(auditLog.at, new Date(`${d.from}T00:00:00Z`)));
  if (d.to) w.push(lte(auditLog.at, new Date(`${d.to}T23:59:59.999Z`)));
  if (d.before) w.push(lt(auditLog.at, new Date(d.before)));
  return w.length ? and(...w) : undefined;
}
export async function activity(db: DB, raw: unknown) {
  const rows = await db.select().from(auditLog).where(auditWhere(raw)).orderBy(desc(auditLog.at)).limit(101);
  const actions = await db.selectDistinct({ a: auditLog.action }).from(auditLog).orderBy(auditLog.action).limit(500);
  return { items: rows.slice(0, 100), next: rows.length > 100 ? rows[99].at.toISOString() : null, actions: actions.map((r) => r.a), keptYears: KEEP.auditYears };
}
/** CSV of the filtered log (at most 20,000 rows). The export itself is recorded. */
export async function exportActivity(db: DB, me: Me, raw: unknown, ip: string | null) {
  const rows = await db.select().from(auditLog).where(auditWhere(raw)).orderBy(desc(auditLog.at)).limit(20000);
  await audit(db, me, 'security.audit_export', { type: 'audit' }, `Exported ${rows.length} activity log entr${rows.length === 1 ? 'y' : 'ies'}`, { count: rows.length }, ip);
  return toCsv(['When (UTC)', 'Who', 'Action', 'Item type', 'Item', 'Summary', 'Address'],
    rows.map((r) => [r.at.toISOString(), r.actorEmail ?? 'Studio', r.action, r.entityType ?? '', r.entityId ?? '', r.summary, r.ip ?? '']));
}

// ---------------------------------------------------------------- Data protection (Law 09-08)
const DP_KEY = 'security:dataprotection';
const dpSchema = z.object({ cndpNumber: z.string().trim().max(80), contactName: z.string().trim().max(120), contactEmail: z.union([z.literal(''), z.string().trim().toLowerCase().email().max(200)]) }).strict();
type DP = z.infer<typeof dpSchema>;
async function dpValues(db: DB): Promise<DP> {
  const [r] = await db.select({ v: seoSettings.published }).from(seoSettings).where(eq(seoSettings.key, DP_KEY));
  return { cndpNumber: '', contactName: '', contactEmail: '', ...(r?.v as Partial<DP> | null ?? {}) };
}
export async function dataProtection(db: DB) {
  const n = (q: Promise<{ n: number }[]>) => q.then((r) => Number(r[0]?.n ?? 0));
  const [contact, news] = [await settingsOf(db, 'contact'), await settingsOf(db, 'newsletter')];
  const [contactN, newsN, subsN, appsN, binN, draftsN, staffN, sessN, attemptsN, auditN] = await Promise.all([
    n(db.select({ n: count() }).from(formSubmissions).where(eq(formSubmissions.formKey, 'contact'))),
    n(db.select({ n: count() }).from(formSubmissions).where(eq(formSubmissions.formKey, 'newsletter'))),
    n(db.select({ n: count() }).from(newsletterSubscribers)),
    n(db.select({ n: count() }).from(applySubmissions).where(isNull(applySubmissions.deletedAt))),
    n(db.select({ n: count() }).from(applySubmissions).where(isNotNull(applySubmissions.deletedAt))),
    n(db.select({ n: count() }).from(applyDrafts).where(eq(applyDrafts.status, 'active'))),
    n(db.select({ n: count() }).from(users)),
    n(db.select({ n: count() }).from(sessions)),
    n(db.select({ n: count() }).from(loginAttempts)),
    n(db.select({ n: count() }).from(auditLog)),
  ]);
  const register = [
    { what: 'Contact messages', data: 'Name, email, phone, organisation, message', count: contactN, kept: `${contact.retentionDays} days${contact.closedRetentionMonths ? `; closed ones ${contact.closedRetentionMonths} months` : ''}`, where: 'Inbox' },
    { what: 'Newsletter sign-up messages', data: 'Email, page', count: newsN, kept: `${news.retentionDays} days`, where: 'Inbox' },
    { what: 'Mailing list', data: 'Email, name, consent record, language', count: subsN, kept: `Until they unsubscribe or are deleted; never confirmed: ${UNCONFIRMED_KEEP_DAYS} days`, where: 'Mailing list' },
    { what: 'Applications', data: 'Name, email, phone, answers, uploaded files, reviews', count: appsN, kept: 'Per call (6 to 36 months after the deadline; selected people 5 years). Studio warns; staff decide.', where: 'Applicants' },
    { what: 'Applications in Deleted', data: 'As above', count: binN, kept: `Erased for good after ${BIN_DAYS} days`, where: 'Applicants → Deleted' },
    { what: 'Unfinished applications', data: 'Answers typed so far', count: draftsN, kept: '30 days after the last change', where: 'Not shown to staff' },
    { what: 'Staff accounts', data: 'Name, email, role, password hash, photo', count: staffN, kept: 'While the person works with AFCD', where: 'Users & roles' },
    { what: 'Sessions', data: 'Address, browser', count: sessN, kept: 'Until signed out or expired (at most 7 days)', where: 'Security → Sessions' },
    { what: 'Sign-in attempts', data: 'Email, address, success', count: attemptsN, kept: `${KEEP.signInDays} days`, where: 'Security → Sign-ins' },
    { what: 'Activity log', data: 'Who did what, address', count: auditN, kept: `${KEEP.auditYears} years`, where: 'Security → Activity log' },
  ];
  const erasures = await db.select({ at: auditLog.at, action: auditLog.action, summary: auditLog.summary, by: auditLog.actorEmail }).from(auditLog)
    .where(inArray(auditLog.action, ['apply.submission.erase', 'apply.call.purge', 'inbox.delete', 'mailing.subscriber_delete'])).orderBy(desc(auditLog.at)).limit(100);
  return { details: await dpValues(db), register, erasures: erasures.map((e) => ({ ...e, by: e.by ?? 'Studio (automatic)' })) };
}
export async function saveDataProtection(db: DB, me: Me, raw: unknown, ip: string | null) {
  const b = dpSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, 'Check the details.', b.error.issues);
  const v = b.data as Record<string, unknown>;
  await db.insert(seoSettings).values({ key: DP_KEY, draft: v, published: v, status: 'published', updatedBy: me.id, publishedAt: new Date() })
    .onConflictDoUpdate({ target: seoSettings.key, set: { draft: v, published: v, status: 'published', updatedBy: me.id, updatedAt: new Date(), publishedAt: new Date() } });
  await audit(db, me, 'security.dataprotection', { type: 'settings', id: DP_KEY }, 'Updated the data-protection details', undefined, ip);
  return dpValues(db);
}

// ---------------------------------------------------------------- Nightly clean-up
/** Expired sessions, sign-in attempts past KEEP.signInDays and activity-log entries past KEEP.auditYears. */
export async function purgeSecurityRecords(db: DB, now = new Date()) {
  const s = await db.delete(sessions).where(lt(sessions.expiresAt, now)).returning({ id: sessions.id });
  const a = await db.delete(loginAttempts).where(lt(loginAttempts.createdAt, new Date(now.getTime() - KEEP.signInDays * DAY))).returning({ id: loginAttempts.id });
  const cut = new Date(now); cut.setUTCFullYear(cut.getUTCFullYear() - KEEP.auditYears);
  const l = await db.delete(auditLog).where(lt(auditLog.at, cut)).returning({ id: auditLog.id });
  if (l.length) await audit(db, null, 'security.audit_purge', { type: 'audit' }, `Deleted ${l.length} activity log entr${l.length === 1 ? 'y' : 'ies'} older than ${KEEP.auditYears} years`, { count: l.length, before: cut.toISOString() });
  return { sessions: s.length, signIns: a.length, audit: l.length };
}
