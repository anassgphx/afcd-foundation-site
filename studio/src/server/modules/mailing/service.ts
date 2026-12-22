// Mailing list: the subscribers. One store (newsletter_subscribers) for website sign-ups, people added by staff and
// imports. Website sign-ups are double opt-in: the form stores an unconfirmed address and queues a confirmation email;
// the person is subscribed only after they click it. Unsubscribes are final for staff: only the person can subscribe
// again (by signing up). Personal data: views, exports, imports and deletions are written to the audit log, which never
// copies email addresses.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { auditLog, newsletterListMembers as LM, newsletterMessages, newsletterSubscribers, SUBSCRIBER_STATUSES, type Consent, type SubscriberStatus } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { ipSalt, toCsv } from '../forms/service.ts';
import { CONSENT_TEXT, LANGS, isLang, type Lang } from './i18n.ts';
import { addToLists, assertLists, listIds, listsOf, setLists } from './groups.ts';

type Me = NonNullable<Actor>;
const S = newsletterSubscribers;
export type Subscriber = typeof S.$inferSelect;
export const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;
const like = (q: string) => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

export const CONFIRM_TTL_MS = 7 * 864e5;            // a confirmation link works for 7 days
export const CONFIRM_RESEND_GAP_MS = 10 * 60_000;   // at most one confirmation email per address every 10 minutes…
export const CONFIRM_MAX_SENDS = 5;                 // …and 5 in all until they confirm (nobody can flood a stranger's inbox)
export const UNCONFIRMED_KEEP_DAYS = 30;            // addresses that never confirmed are deleted after 30 days

// ---------------------------------------------------------------- Links (confirm / unsubscribe)
const key = (cfg: Config) => createHash('sha256').update(`mailing-confirm:${ipSalt(cfg)}`).digest();
/** The confirmation token: an HMAC of the subscriber and the time the email was requested, so the queue can rebuild
 *  the link and the database only keeps its hash. A new request makes the previous link stop working. */
export const confirmToken = (cfg: Config, s: Pick<Subscriber, 'id' | 'confirmSentAt'>) =>
  createHmac('sha256', key(cfg)).update(`${s.id}:${s.confirmSentAt?.getTime() ?? 0}`).digest('base64url');
const sha = (x: string) => createHash('sha256').update(x).digest('hex');
export const confirmUrl = (cfg: Config, s: Pick<Subscriber, 'id' | 'confirmSentAt'>) => `${cfg.origin}/mail/v1/confirm/${confirmToken(cfg, s)}`;
export const unsubscribeUrl = (cfg: Config, s: Pick<Subscriber, 'token'>) => `${cfg.origin}/mail/v1/unsubscribe/${s.token}`;

// ---------------------------------------------------------------- Website sign-up (called by the forms intake)
/** Records a website sign-up and queues the confirmation email. Says nothing about whether the address was already
 *  on the list (the website shows the same message either way). */
export async function signup(db: DB, cfg: Config, d: { email: string; lang: Lang; page: string; ipHash: string | null }, now = new Date()) {
  const email = d.email.toLowerCase();
  const [cur] = await db.select().from(S).where(eq(S.email, email));
  if (cur?.status === 'subscribed') return { queued: false };
  if (cur?.confirmSentAt && now.getTime() - cur.confirmSentAt.getTime() < CONFIRM_RESEND_GAP_MS) return { queued: false };
  if (cur && cur.status === 'unconfirmed' && cur.confirmSends >= CONFIRM_MAX_SENDS) return { queued: false };
  const consent: Consent = { method: 'double_opt_in', at: now.toISOString(), ipHash: d.ipHash, form: 'newsletter', page: d.page, lang: d.lang, text: CONSENT_TEXT };
  const sends = cur?.status === 'unconfirmed' ? cur.confirmSends + 1 : 1;
  const base = { status: 'unconfirmed', lang: d.lang, source: d.page, consentAt: now, consent, confirmedAt: null, confirmSentAt: now, confirmSends: sends, updatedAt: now };
  const [row] = cur
    ? await db.update(S).set(base).where(eq(S.id, cur.id)).returning()
    : await db.insert(S).values({ email, ...base }).returning();
  await db.update(S).set({ confirmTokenHash: sha(confirmToken(cfg, row)) }).where(eq(S.id, row.id));
  // an older confirmation email still waiting in the queue would carry a link that no longer works
  await db.update(newsletterMessages).set({ status: 'cancelled', updatedAt: now }).where(and(eq(newsletterMessages.subscriberId, row.id), eq(newsletterMessages.kind, 'confirm'), eq(newsletterMessages.status, 'queued')));
  await db.insert(newsletterMessages).values({ kind: 'confirm', subscriberId: row.id, toEmail: email, lang: d.lang });
  return { queued: true };
}

/** Finds the unconfirmed subscriber a confirmation link belongs to (null when unknown, used or expired). */
export async function byConfirmToken(db: DB, token: string, now = new Date()) {
  if (!/^[\w-]{20,80}$/.test(token)) return null;
  const [s] = await db.select().from(S).where(eq(S.confirmTokenHash, sha(token)));
  if (!s || s.status !== 'unconfirmed' || !s.confirmSentAt || now.getTime() - s.confirmSentAt.getTime() > CONFIRM_TTL_MS) return null;
  return s;
}
export async function confirm(db: DB, token: string, now = new Date()) {
  const s = await byConfirmToken(db, token, now);
  if (!s) return null;
  const [r] = await db.update(S).set({ status: 'subscribed', confirmedAt: now, confirmTokenHash: null, confirmSends: 0, unsubscribedAt: null, unsubscribeReason: null, bouncedAt: null, lastError: null, updatedAt: now })
    .where(and(eq(S.id, s.id), eq(S.status, 'unconfirmed'))).returning();
  if (r) await audit(db, null, 'mailing.confirm', { type: 'subscriber', id: r.id }, 'A subscriber confirmed their email address');
  return r ?? null;
}

export async function byToken(db: DB, token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const [s] = await db.select().from(S).where(eq(S.token, token));
  return s ?? null;
}
/** The person's own unsubscribe (link or one-click). Works whatever the current status; idempotent. */
export async function unsubscribeByToken(db: DB, token: string, how: 'link' | 'one_click', now = new Date(), campaignId: string | null = null) {
  const s = await byToken(db, token);
  if (!s) return null;
  if (s.status !== 'unsubscribed') {
    await db.update(S).set({ status: 'unsubscribed', unsubscribedAt: now, unsubscribeReason: how, confirmTokenHash: null, updatedAt: now }).where(eq(S.id, s.id));
    await cancelQueuedFor(db, [s.id], now);
    await audit(db, null, 'mailing.unsubscribe', { type: 'subscriber', id: s.id }, how === 'one_click' ? 'A subscriber unsubscribed (one-click, from their email app)' : 'A subscriber unsubscribed from the link in an email', campaignId ? { campaign: campaignId } : undefined);
  }
  return s;
}
async function cancelQueuedFor(db: DB, ids: string[], now = new Date()) {
  if (!ids.length) return;
  await db.update(newsletterMessages).set({ status: 'cancelled', updatedAt: now }).where(and(inArray(newsletterMessages.subscriberId, ids), eq(newsletterMessages.status, 'queued')));
}

/** Before deleting people: stop their queued emails and erase their address from the outbox (Law 09-08 art. 8).
 *  Used by Mailing's delete and by the Inbox's subscriber delete. */
export async function forgetOutbox(db: DB, ids: string[]) {
  if (!ids.length) return;
  await cancelQueuedFor(db, ids);
  await db.update(newsletterMessages).set({ toEmail: 'deleted' }).where(inArray(newsletterMessages.subscriberId, ids));
}

// ---------------------------------------------------------------- Staff: list
export const listQuery = z.object({
  q: z.string().trim().max(80).optional().default(''),
  status: z.enum(['', ...SUBSCRIBER_STATUSES]).catch(''),
  lang: z.enum(['', ...LANGS]).catch(''),
  source: z.string().max(200).optional().default(''),
  tag: z.string().max(40).optional().default(''),
  list: z.string().uuid().or(z.literal('')).optional().catch('').default(''),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).catch('').optional().default(''),   // date added, inclusive (UTC days)
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).catch('').optional().default(''),
  sort: z.enum(['newest', 'oldest', 'email']).catch('newest'),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});
export type ListQuery = z.infer<typeof listQuery>;
const PAGE = 50;

function where(q: ListQuery): SQL | undefined {
  const parts: SQL[] = [];
  if (q.status) parts.push(eq(S.status, q.status));
  if (q.lang) parts.push(eq(S.lang, q.lang));
  // source: 'website' (any page of the site), 'import', 'studio' (added by a teammate), or one exact page
  if (q.source) parts.push(q.source === 'website' ? sql`${S.source} like '/%'` : eq(S.source, q.source));
  if (q.from && !Number.isNaN(Date.parse(q.from))) parts.push(gte(S.createdAt, new Date(`${q.from}T00:00:00Z`)));
  if (q.to && !Number.isNaN(Date.parse(q.to))) parts.push(lt(S.createdAt, new Date(Date.parse(`${q.to}T00:00:00Z`) + 864e5)));
  if (q.tag) parts.push(sql`${S.tags} @> ${JSON.stringify([q.tag])}::jsonb`);
  if (q.list) parts.push(sql`${S.id} in (select ${LM.subscriberId} from ${LM} where ${LM.listId} = ${q.list})`);
  if (q.q.length >= 2) parts.push(or(ilike(S.email, like(q.q)), ilike(S.name, like(q.q)))!);
  return parts.length ? and(...parts) : undefined;
}

/** What Studio shows about a person: never the unsubscribe token or the confirmation hash. */
const pub = (s: Subscriber) => ({
  id: s.id, email: s.email, name: s.name, status: s.status as SubscriberStatus, lang: s.lang, tags: s.tags, source: s.source,
  consent: s.consent ? { ...s.consent, ipHash: s.consent.ipHash ? 'recorded' : null } : null,
  consentAt: s.consentAt, confirmedAt: s.confirmedAt, confirmSentAt: s.confirmSentAt, unsubscribedAt: s.unsubscribedAt, unsubscribeReason: s.unsubscribeReason,
  bouncedAt: s.bouncedAt, lastError: s.lastError, createdAt: s.createdAt, updatedAt: s.updatedAt,
});

async function auditView(db: DB, me: Me, ip: string | null) {
  const [seen] = await db.select({ id: auditLog.id }).from(auditLog).where(and(eq(auditLog.action, 'mailing.subscribers_view'), eq(auditLog.actorId, me.id), gte(auditLog.at, new Date(Date.now() - 30 * 60_000)))).limit(1);
  if (!seen) await audit(db, me, 'mailing.subscribers_view', { type: 'mailing' }, 'Viewed the mailing list', undefined, ip);
}

export async function list(db: DB, me: Me, q: ListQuery, ip: string | null) {
  const w = where(q);
  const order = q.sort === 'oldest' ? asc(S.createdAt) : q.sort === 'email' ? asc(S.email) : desc(S.createdAt);
  const rows = await db.select().from(S).where(w).orderBy(order, asc(S.id)).limit(PAGE).offset((q.page - 1) * PAGE);
  const [{ total }] = await db.select({ total: count() }).from(S).where(w);
  await auditView(db, me, ip);
  const on = await listsOf(db, rows.map((r) => r.id));
  return { rows: rows.map((r) => ({ ...pub(r), lists: on.get(r.id) ?? [] })), total, page: q.page, pageSize: PAGE, facets: await facets(db) };
}

export async function facets(db: DB) {
  const st = await db.select({ status: S.status, n: count() }).from(S).groupBy(S.status);
  const lg = await db.select({ lang: S.lang, n: count() }).from(S).where(eq(S.status, 'subscribed')).groupBy(S.lang);
  const src = await db.select({ source: S.source, n: count() }).from(S).groupBy(S.source).orderBy(desc(count())).limit(30);
  const kinds = await db.select({ kind: sql<string>`case when ${S.source} like '/%' then 'website' when ${S.source} = 'import' then 'import' when ${S.source} = 'studio' then 'studio' when ${S.source} = 'application' then 'application' else 'other' end`, n: count() }).from(S).groupBy(sql`1`);
  const tags = (await db.execute(sql`select t as tag, count(*)::int as n from ${S}, jsonb_array_elements_text(${S.tags}) as t group by t order by t`)).rows as { tag: string; n: number }[];
  return {
    statuses: Object.fromEntries(SUBSCRIBER_STATUSES.map((s) => [s, st.find((x) => x.status === s)?.n ?? 0])) as Record<SubscriberStatus, number>,
    langs: Object.fromEntries(LANGS.map((l) => [l, lg.find((x) => x.lang === l)?.n ?? 0])) as Record<Lang, number>,
    sources: src.map((r) => ({ source: r.source, n: r.n })),
    sourceKinds: Object.fromEntries(['website', 'import', 'studio', 'application', 'other'].map((k) => [k, kinds.find((x) => x.kind === k)?.n ?? 0])) as Record<'website' | 'import' | 'studio' | 'application' | 'other', number>,
    tags: tags.map((t) => ({ tag: t.tag, n: Number(t.n) })),
  };
}

export async function one(db: DB, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new AppError(404, 'Subscriber not found.');
  const [s] = await db.select().from(S).where(eq(S.id, id));
  if (!s) throw new AppError(404, 'Subscriber not found.');
  return s;
}
export async function detail(db: DB, id: string) {
  const s = await one(db, id);
  const mails = await db.select({ id: newsletterMessages.id, kind: newsletterMessages.kind, campaignId: newsletterMessages.campaignId, status: newsletterMessages.status, sentAt: newsletterMessages.sentAt, lastError: newsletterMessages.lastError, createdAt: newsletterMessages.createdAt })
    .from(newsletterMessages).where(eq(newsletterMessages.subscriberId, id)).orderBy(desc(newsletterMessages.createdAt)).limit(50);
  return { subscriber: { ...pub(s), lists: (await listsOf(db, [id])).get(id) ?? [] }, messages: mails };
}

// ---------------------------------------------------------------- Staff: add, edit, unsubscribe, delete, tags
const tagSchema = z.string().trim().toLowerCase().min(1).max(40).regex(/^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u, 'Tags use letters, numbers, spaces, - and _.');
const tagsSchema = z.array(tagSchema).max(20).transform((t) => [...new Set(t)]);
const addSchema = z.object({
  email: z.string().trim().max(160).regex(EMAIL, 'Add a valid email address.'),
  name: z.string().trim().max(120).optional().default(''),
  lang: z.enum(LANGS).default('en'),
  tags: tagsSchema.optional().default([]),
  lists: listIds.optional().default([]),
  // confirm: send them a confirmation email (they're on the list once they click it)
  // consented: they already agreed elsewhere (a paper form, an event) — say where, it goes into their consent record
  mode: z.enum(['confirm', 'consented']),
  note: z.string().trim().max(300).optional().default(''),
}).strict().refine((v) => v.mode === 'confirm' || v.note.length >= 3, { message: 'Say how this person agreed to receive the newsletter.', path: ['note'] });

export async function add(db: DB, cfg: Config, me: Me, raw: unknown, ip: string | null) {
  const r = addSchema.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the details.', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const d = r.data, email = d.email.toLowerCase(), now = new Date();
  const [cur] = await db.select().from(S).where(eq(S.email, email));
  if (cur?.status === 'subscribed') throw new AppError(409, 'This address is already subscribed.');
  if (cur?.status === 'unsubscribed') throw new AppError(409, 'This person unsubscribed. Only they can subscribe again, from the form on the website.');
  await assertLists(db, d.lists);
  if (d.mode === 'confirm') {
    const q = await signup(db, cfg, { email, lang: d.lang, page: 'studio', ipHash: null }, now);
    const [row] = await db.update(S).set({ name: d.name || cur?.name || '', tags: d.tags.length ? d.tags : cur?.tags ?? [], addedBy: me.id, source: cur?.source && cur.source !== 'studio' ? cur.source : 'studio',
      consent: { method: 'double_opt_in', at: now.toISOString(), form: 'studio', lang: d.lang, text: CONSENT_TEXT, by: me.email } }).where(eq(S.email, email)).returning();
    await addToLists(db, d.lists, [row.id]);
    await audit(db, me, 'mailing.subscriber_add', { type: 'subscriber', id: row.id }, q.queued ? 'Added a subscriber; a confirmation email is queued' : 'Added a subscriber (a confirmation email was sent recently)', undefined, ip);
    return { subscriber: pub(row), queued: q.queued };
  }
  const consent: Consent = { method: 'staff_added', at: now.toISOString(), by: me.email, note: d.note, lang: d.lang, text: CONSENT_TEXT };
  const v = { status: 'subscribed', name: d.name, lang: d.lang, tags: d.tags, source: 'studio', consentAt: now, consent, confirmedAt: now, confirmTokenHash: null, bouncedAt: null, lastError: null, addedBy: me.id, updatedAt: now };
  const [row] = cur ? await db.update(S).set(v).where(eq(S.id, cur.id)).returning() : await db.insert(S).values({ email, ...v }).returning();
  await addToLists(db, d.lists, [row.id]);
  await audit(db, me, 'mailing.subscriber_add', { type: 'subscriber', id: row.id }, 'Added a subscriber who already agreed', { note: d.note }, ip);
  return { subscriber: pub(row), queued: false };
}

const editSchema = z.object({ name: z.string().trim().max(120).optional(), lang: z.enum(LANGS).optional(), tags: tagsSchema.optional(), lists: listIds.optional() }).strict();
export async function edit(db: DB, me: Me, id: string, raw: unknown) {
  const s = await one(db, id);
  const r = editSchema.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the details.');
  const { lists: onLists, ...person } = r.data;
  if (onLists) await setLists(db, id, onLists);
  const [row] = await db.update(S).set({ ...person, updatedAt: new Date() }).where(eq(S.id, s.id)).returning();
  await audit(db, me, 'mailing.subscriber_edit', { type: 'subscriber', id }, `Edited a subscriber: ${Object.keys(r.data).join(', ') || 'nothing'}`);
  return pub(row);
}

const idsSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).strict();
export async function unsubscribeMany(db: DB, me: Me, raw: unknown) {
  const r = idsSchema.safeParse(raw); if (!r.success) throw new AppError(422, 'Choose who to unsubscribe.');
  const now = new Date();
  const rows = await db.update(S).set({ status: 'unsubscribed', unsubscribedAt: now, unsubscribeReason: 'staff', confirmTokenHash: null, updatedAt: now })
    .where(and(inArray(S.id, r.data.ids), sql`${S.status} <> 'unsubscribed'`)).returning({ id: S.id });
  await cancelQueuedFor(db, rows.map((x) => x.id), now);
  if (rows.length) await audit(db, me, 'mailing.subscriber_unsubscribe', { type: 'mailing' }, `Unsubscribed ${rows.length} subscriber(s)`, { ids: rows.map((x) => x.id) });
  return rows.length;
}
/** Erases people (a deletion request). Their delivery records stay, without a link to them, for the campaign counts. */
export async function removeMany(db: DB, me: Me, raw: unknown, ip: string | null) {
  const r = idsSchema.safeParse(raw); if (!r.success) throw new AppError(422, 'Choose who to delete.');
  await forgetOutbox(db, r.data.ids);
  const rows = await db.delete(S).where(inArray(S.id, r.data.ids)).returning({ id: S.id });
  if (rows.length) await audit(db, me, 'mailing.subscriber_delete', { type: 'mailing' }, `Deleted ${rows.length} subscriber(s) and their personal data`, { ids: rows.map((x) => x.id) }, ip);
  return rows.length;
}
const tagManySchema = idsSchema.extend({ add: tagsSchema.optional().default([]), remove: tagsSchema.optional().default([]) }).strict();
export async function tagMany(db: DB, me: Me, raw: unknown) {
  const r = tagManySchema.safeParse(raw); if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the tags.');
  const rows = await db.select({ id: S.id, tags: S.tags }).from(S).where(inArray(S.id, r.data.ids));
  let changed = 0;
  for (const s of rows) {
    const next = [...new Set([...s.tags.filter((t) => !r.data.remove.includes(t)), ...r.data.add])].slice(0, 20);
    if (next.join('\u0000') === s.tags.join('\u0000')) continue;
    await db.update(S).set({ tags: next, updatedAt: new Date() }).where(eq(S.id, s.id)); changed++;
  }
  if (changed) await audit(db, me, 'mailing.subscriber_tag', { type: 'mailing' }, `Changed tags of ${changed} subscriber(s)${r.data.add.length ? `: added ${r.data.add.join(', ')}` : ''}${r.data.remove.length ? `; removed ${r.data.remove.join(', ')}` : ''}`);
  return changed;
}

// ---------------------------------------------------------------- Import (CSV) and export
/** Minimal RFC 4180 reader: quoted fields, "" escapes, commas or semicolons, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const first = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) { if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** Addresses typed or pasted in any common form: one per line, separated by commas, semicolons or spaces, or as
 *  "Name <email>" (what email apps copy). Returns CSV-like rows [email, name]. Text that is not an address is reported. */
export function parsePasted(text: string): { rows: string[][]; junk: string[] } {
  const rows: string[][] = [], junk: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split(/[\n,;]+/)) {
    const line = raw.trim(); if (!line) continue;
    const named = /^"?([^"<>]*?)"?\s*<\s*([^<>\s]+)\s*>$/.exec(line);
    if (named) { rows.push([named[2], named[1].trim()]); continue; }
    const tokens = line.split(/\s+/).map((t) => t.replace(/^[<("'\[]+|[>)"'\].]+$/g, ''));
    const mails = tokens.filter((t) => t.includes('@'));
    if (!mails.length) { junk.push(line.slice(0, 80)); continue; }
    const name = mails.length === 1 ? tokens.filter((t) => !t.includes('@')).join(' ') : '';
    for (const m of mails) rows.push([m, name]);
  }
  return { rows, junk };
}

const importSchema = z.object({
  csv: z.string().max(2_000_000, 'The file is too large (2 MB at most).').optional(),
  text: z.string().max(500_000, 'That is too much text: paste at most 5,000 addresses at a time.').optional(),
  mode: z.enum(['confirm', 'consented']),
  note: z.string().trim().max(300).optional().default(''),
  lang: z.enum(LANGS).default('en'),
  tags: tagsSchema.optional().default([]),
  lists: listIds.optional().default([]),
  dryRun: z.boolean().optional().default(true),
}).strict().refine((v) => v.mode === 'confirm' || v.note.length >= 3, { message: 'Say how these people agreed to receive the newsletter.', path: ['note'] })
  .refine((v) => !!(v.csv?.trim() || v.text?.trim()), { message: 'Paste some email addresses or choose a CSV file.', path: ['text'] });
export const IMPORT_MAX = 5000;

/** Imports people from a CSV (columns: email, and optionally name, lang/language, tags). Never changes anyone already
 *  on the list and never brings back someone who unsubscribed. `dryRun` (the default) only reports what would happen. */
export async function importCsv(db: DB, cfg: Config, me: Me, raw: unknown, ip: string | null) {
  const r = importSchema.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the import.');
  const d = r.data;
  const pasted = !d.csv?.trim() && d.text ? parsePasted(d.text) : null;
  const rows = pasted ? [['email', 'name'], ...pasted.rows] : parseCsv(d.csv ?? '');
  if (rows.length <= (pasted ? 1 : 0)) throw new AppError(422, pasted ? 'No email address found in what you pasted.' : 'The file has no rows.');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const hasHead = head.some((h) => ['email', 'e-mail', 'email address', 'mail'].includes(h));
  const col = (names: string[]) => head.findIndex((h) => names.includes(h));
  const ci = hasHead ? col(['email', 'e-mail', 'email address', 'mail']) : 0;
  const ni = hasHead ? col(['name', 'full name', 'nom', 'الاسم']) : -1;
  const li = hasHead ? col(['lang', 'language', 'langue']) : -1;
  const ti = hasHead ? col(['tags', 'tag']) : -1;
  const body = hasHead ? rows.slice(1) : rows;
  if (body.length > IMPORT_MAX) throw new AppError(422, `Import at most ${IMPORT_MAX} people at a time.`);
  const seen = new Set<string>();
  const report = { rows: body.length, added: 0, invalid: [] as { row: number; value: string }[], duplicates: 0, existing: 0, unsubscribed: 0,
    existingByStatus: { subscribed: 0, unconfirmed: 0, bounced: 0 }, notAddresses: pasted?.junk.slice(0, 20) ?? [], source: pasted ? 'pasted' as const : 'csv' as const };
  const fresh: { email: string; name: string; lang: Lang; tags: string[] }[] = [];
  const emails = body.map((r) => (r[ci] ?? '').trim().toLowerCase());
  const known = new Map<string, string>();
  for (let i = 0; i < emails.length; i += 500) {
    const chunk = emails.slice(i, i + 500).filter(Boolean);
    if (chunk.length) for (const k of await db.select({ email: S.email, status: S.status }).from(S).where(inArray(S.email, chunk))) known.set(k.email, k.status);
  }
  body.forEach((row, i) => {
    const email = emails[i];
    if (!EMAIL.test(email) || email.length > 160) { if (report.invalid.length < 50) report.invalid.push({ row: i + (pasted ? 1 : hasHead ? 2 : 1), value: (row[ci] ?? '').slice(0, 80) }); else report.invalid.push({ row: -1, value: '' }); return; }
    if (seen.has(email)) { report.duplicates++; return; }
    seen.add(email);
    const st = known.get(email);
    if (st === 'unsubscribed') { report.unsubscribed++; return; }
    if (st) { report.existing++; if (st in report.existingByStatus) report.existingByStatus[st as 'subscribed']++; return; }
    const lang = (li >= 0 ? (row[li] ?? '').trim().toLowerCase().slice(0, 2) : '') as Lang;
    const extra = ti >= 0 ? (row[ti] ?? '').split(/[|;,]/).map((t) => tagSchema.safeParse(t)).filter((x) => x.success).map((x) => x.data!) : [];
    fresh.push({ email, name: ni >= 0 ? (row[ni] ?? '').trim().slice(0, 120) : '', lang: isLang(lang) ? lang : d.lang, tags: [...new Set([...d.tags, ...extra])].slice(0, 20) });
  });
  report.added = fresh.length;
  const result = { ...report, invalid: report.invalid.filter((x) => x.row > 0), invalidCount: report.invalid.length, dryRun: d.dryRun, mode: d.mode, people: fresh.slice(0, 8).map((p) => ({ email: p.email, name: p.name, lang: p.lang })) };
  if (d.dryRun) return result;
  await assertLists(db, d.lists);
  const now = new Date();
  for (const p of fresh) {
    if (d.mode === 'confirm') {
      await signup(db, cfg, { email: p.email, lang: p.lang, page: 'import', ipHash: null }, now);
      await db.update(S).set({ name: p.name, tags: p.tags, addedBy: me.id, source: 'import', consent: { method: 'double_opt_in', at: now.toISOString(), form: 'import', lang: p.lang, text: CONSENT_TEXT, by: me.email } }).where(eq(S.email, p.email));
    } else {
      await db.insert(S).values({ email: p.email, name: p.name, lang: p.lang, tags: p.tags, status: 'subscribed', source: 'import', consentAt: now, confirmedAt: now, addedBy: me.id,
        consent: { method: 'import', at: now.toISOString(), by: me.email, note: d.note, lang: p.lang, text: CONSENT_TEXT } }).onConflictDoNothing();
    }
  }
  if (d.lists.length) {   // everyone in the import joins the lists, people already on the mailing list too (not those who left)
    const all = [...seen];
    for (let i = 0; i < all.length; i += 500) await addToLists(db, d.lists, (await db.select({ id: S.id }).from(S).where(and(inArray(S.email, all.slice(i, i + 500)), sql`${S.status} <> 'unsubscribed'`))).map((x) => x.id));
  }
  await audit(db, me, 'mailing.import', { type: 'mailing' }, `Imported ${fresh.length} subscriber(s) ${pasted ? 'from pasted addresses' : 'from CSV'} (${d.mode === 'confirm' ? 'confirmation emails queued' : 'already agreed'}); skipped ${report.existing} already on the list, ${report.unsubscribed} unsubscribed, ${report.invalid.length} invalid`, { mode: d.mode, note: d.note || null }, ip);
  return result;
}

export async function exportCsv(db: DB, me: Me, q: ListQuery, ip: string | null) {
  const rows = await db.select().from(S).where(where(q)).orderBy(asc(S.createdAt));
  await audit(db, me, 'mailing.export', { type: 'mailing' }, `Exported ${rows.length} subscriber(s) as CSV${q.status ? ` (${q.status})` : ''}`, { filter: { ...q, page: undefined } }, ip);
  return toCsv(['email', 'name', 'status', 'language', 'tags', 'source', 'signed_up_at', 'confirmed_at', 'consent', 'unsubscribed_at'],
    rows.map((r) => [r.email, r.name, r.status, r.lang, r.tags.join('|'), r.source, r.consentAt.toISOString(), r.confirmedAt?.toISOString() ?? '', r.consent?.method ?? '', r.unsubscribedAt?.toISOString() ?? '']));
}

// ---------------------------------------------------------------- Retention
/** Deletes addresses that never confirmed within UNCONFIRMED_KEEP_DAYS (they never agreed, so nothing is kept). */
export async function purgeUnconfirmed(db: DB, now = new Date()) {
  const rows = await db.delete(S).where(and(eq(S.status, 'unconfirmed'), lt(S.updatedAt, new Date(now.getTime() - UNCONFIRMED_KEEP_DAYS * 864e5)))).returning({ id: S.id });
  if (rows.length) await audit(db, null, 'mailing.purge', { type: 'mailing' }, `Deleted ${rows.length} address(es) that never confirmed within ${UNCONFIRMED_KEEP_DAYS} days`);
  return rows.length;
}

// ---------------------------------------------------------------- Overview (real numbers only)
export async function growth(db: DB, weeks = 12, now = new Date()) {
  const start = new Date(now); start.setUTCHours(0, 0, 0, 0); start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7) - (weeks - 1) * 7);   // Monday, `weeks` weeks ago
  const joined = await db.select({ at: S.confirmedAt }).from(S).where(and(isNotNull(S.confirmedAt), gte(S.confirmedAt, start)));
  const left = await db.select({ at: S.unsubscribedAt }).from(S).where(and(isNotNull(S.unsubscribedAt), gte(S.unsubscribedAt, start)));
  const out = Array.from({ length: weeks }, (_, i) => ({ week: new Date(start.getTime() + i * 7 * 864e5).toISOString().slice(0, 10), joined: 0, left: 0 }));
  const idx = (d: Date) => Math.floor((d.getTime() - start.getTime()) / (7 * 864e5));
  for (const j of joined) { const i = idx(j.at!); if (out[i]) out[i].joined++; }
  for (const l of left) { const i = idx(l.at!); if (out[i]) out[i].left++; }
  return out;
}

/** The dashboard: real counts only. Subscribed over time is rebuilt from each person's confirmation, unsubscribe and
 *  bounce dates (week by week, Monday to Sunday, UTC); confirmation rate = sign-ups in the last 30 days that confirmed. */
export async function dashboard(db: DB, weeks = 26, now = new Date()) {
  const rows = await db.select({ status: S.status, createdAt: S.createdAt, confirmedAt: S.confirmedAt, unsubscribedAt: S.unsubscribedAt, bouncedAt: S.bouncedAt, consent: S.consent })
    .from(S);
  const start = new Date(now); start.setUTCHours(0, 0, 0, 0); start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7) - (weeks - 1) * 7);
  const series = Array.from({ length: weeks }, (_, i) => {
    const from = new Date(start.getTime() + i * 7 * 864e5), to = new Date(from.getTime() + 7 * 864e5);
    const end = to > now ? now : to;
    const left = (r: typeof rows[number]) => [r.unsubscribedAt, r.bouncedAt].filter(Boolean).map((d) => d!.getTime()).sort((a, b) => a - b)[0];
    let total = 0, joined = 0, lost = 0;
    for (const r of rows) {
      if (!r.confirmedAt) continue;
      const c = r.confirmedAt.getTime(), l = left(r);
      if (c < end.getTime() && (l === undefined || l >= end.getTime())) total++;
      if (c >= from.getTime() && c < to.getTime()) joined++;
      if (l !== undefined && l >= from.getTime() && l < to.getTime()) lost++;
    }
    return { week: from.toISOString().slice(0, 10), joined, left: lost, total };
  });
  const d30 = now.getTime() - 30 * 864e5;
  const in30 = (d: Date | null) => !!d && d.getTime() >= d30;
  const signups30 = rows.filter((r) => in30(r.createdAt) && r.consent?.method === 'double_opt_in');
  const confirmed30 = signups30.filter((r) => r.confirmedAt).length;
  const joined30 = rows.filter((r) => in30(r.confirmedAt)).length;
  const left30 = rows.filter((r) => in30(r.unsubscribedAt) || in30(r.bouncedAt)).length;
  return {
    series, joined30, left30, net30: joined30 - left30,
    signups30: signups30.length, confirmed30, confirmRate: signups30.length ? Math.round((confirmed30 / signups30.length) * 100) : null,
    subscribedNow: rows.filter((r) => r.status === 'subscribed').length,
  };
}
