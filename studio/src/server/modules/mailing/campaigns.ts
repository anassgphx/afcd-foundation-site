// Mailing list: campaigns (newsletters). Written in English, and optionally French and Arabic; each person gets the
// version in their language, or English. Sent one email per person through the mailing queue (queue.ts), never with
// CC/BCC lists. Sending or scheduling needs mailing.send; writing drafts needs mailing.manage.
import { and, count, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { auditLog, newsletterCampaigns, newsletterListMembers as LM, newsletterMessages, newsletterSubscribers, type CampaignAudience, type CampaignLang, type CampaignVersion } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { deliver, mailSettings } from '../inbox/mail.ts';
import { brand, compose, renderEmail, safeUrl } from '../settings/email-layout.ts';
import { design } from '../settings/templates.ts';
import { LANGS, WORDS, type Lang } from './i18n.ts';
import { unsubscribeUrl } from './service.ts';
import { toCsv } from '../forms/service.ts';
import { blockProblems, blocksSchema, renderBlocks, okUrl, type Block } from './blocks.ts';
import { imgUrl } from './images.ts';
import { readMoreIn, siteBase, siteLangLive, toEnglishLinks } from './sources.ts';
import { utcToLocal, zonedToUtc } from '../apply/time.ts';
import { folders, listIds, loadFolder } from './groups.ts';
import { campaignLinks } from './links.ts';

type Me = NonNullable<Actor>;
const C = newsletterCampaigns, M = newsletterMessages, S = newsletterSubscribers;
export type Campaign = typeof C.$inferSelect;
export const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'sending', 'sent', 'cancelled', 'archived'] as const;
export const TEST_LIMIT_PER_HOUR = 10;

const oneLine = (max: number) => z.string().trim().max(max).refine((v) => !/[\r\n]/.test(v), 'One line only.');
const versionSchema = z.object({
  subject: oneLine(200).default(''), preheader: oneLine(200).default(''), heading: oneLine(200).default(''),
  body: z.string().trim().max(20_000).default(''), buttonLabel: oneLine(60).default(''), buttonUrl: z.string().trim().max(500).default(''),
  blocks: blocksSchema.optional(),
}).strict();
export const TZ = 'Africa/Casablanca';   // schedules are entered and shown in Morocco time
const LANG_NAME: Record<Lang, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const saveSchema = z.object({
  title: z.string().trim().min(1, 'Give the campaign a name.').max(120),
  content: z.object({ en: versionSchema.optional(), fr: versionSchema.optional(), ar: versionSchema.optional() }).strict().default({}),
  audience: z.object({ langs: z.array(z.enum(LANGS)).max(3).default([]), tags: z.array(z.string().trim().toLowerCase().max(40)).max(20).default([]), lists: listIds.default([]) }).strict().default({ langs: [], tags: [], lists: [] }),
}).strict();
const createSchema = saveSchema.extend({ folderId: z.string().uuid().nullable().default(null) }).strict();

const blocksOf = (v?: Partial<CampaignVersion>) => (v?.blocks ?? []) as Block[];
const filled = (v?: Partial<CampaignVersion>) => !!v && !!(v.subject?.trim() || v.body?.trim() || blocksOf(v).length);
/** The versions a campaign will actually send (English is required; French/Arabic only when written). */
export function versions(c: Pick<Campaign, 'content'>) { return LANGS.filter((l) => filled(c.content[l])); }
export const versionFor = (c: Pick<Campaign, 'content'>, lang: string): { lang: CampaignLang; v: CampaignVersion } => {
  const l = (LANGS as readonly string[]).includes(lang) && filled(c.content[lang as Lang]) ? (lang as Lang) : 'en';
  return { lang: l, v: c.content[l] as CampaignVersion };
};

/** What must be fixed before sending: one line per problem, empty when ready. */
export function problems(c: Pick<Campaign, 'content' | 'audience'>): string[] {
  const out: string[] = [];
  if (!filled(c.content.en)) out.push('Write the English version: every person without a version in their language gets it.');
  for (const l of LANGS) {
    const v = c.content[l]; if (!filled(v)) continue;
    const name = LANG_NAME[l];
    if ((v!.subject ?? '').trim().length < 3) out.push(`${name}: add a subject.`);
    if (blocksOf(v).length) { out.push(...blockProblems(blocksOf(v), name)); continue; }
    if ((v!.body ?? '').trim().length < 10) out.push(`${name}: write the message.`);
    if (v!.buttonUrl?.trim() && !safeUrl(v!.buttonUrl)) out.push(`${name}: the button link must start with https://.`);
    if (!!v!.buttonUrl?.trim() !== !!v!.buttonLabel?.trim()) out.push(`${name}: a button needs both a label and a link.`);
  }
  return out;
}

// ---------------------------------------------------------------- Audience
/** Subscribed people matching every filter chosen: one of the languages, one of the tags and one of the lists. */
export function audienceWhere(a: CampaignAudience): SQL {
  const parts: SQL[] = [eq(S.status, 'subscribed')];
  if (a.langs.length) parts.push(inArray(S.lang, a.langs));
  if (a.tags.length) parts.push(sql`${S.tags} ?| array[${sql.join(a.tags.map((t) => sql`${t}`), sql`, `)}]::text[]`);
  if (a.lists?.length) parts.push(sql`${S.id} in (select ${LM.subscriberId} from ${LM} where ${inArray(LM.listId, a.lists)})`);
  return and(...parts)!;
}
export async function audienceCount(db: DB, a: CampaignAudience) {
  const rows = await db.select({ lang: S.lang, n: count() }).from(S).where(audienceWhere(a)).groupBy(S.lang);
  return { total: rows.reduce((s, r) => s + r.n, 0), byLang: Object.fromEntries(LANGS.map((l) => [l, rows.find((r) => r.lang === l)?.n ?? 0])) as Record<Lang, number> };
}

// ---------------------------------------------------------------- CRUD
async function load(db: DB, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new AppError(404, 'Campaign not found.');
  const [c] = await db.select().from(C).where(eq(C.id, id));
  if (!c) throw new AppError(404, 'Campaign not found.');
  return c;
}
/** A newsletter: the automatic welcome email can't be sent, archived, deleted or filed like one. */
async function loadCampaign(db: DB, id: string) {
  const c = await load(db, id);
  if (c.kind !== 'campaign') throw new AppError(409, 'The welcome email is sent automatically: switch it on or off instead.');
  return c;
}
export async function stats(db: DB, ids: string[]) {
  if (!ids.length) return new Map<string, Record<string, number>>();
  const rows = await db.select({ id: M.campaignId, status: M.status, bounced: M.bounced, n: count() }).from(M).where(inArray(M.campaignId, ids)).groupBy(M.campaignId, M.status, M.bounced);
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const s = out.get(r.id!) ?? { total: 0, queued: 0, sending: 0, sent: 0, failed: 0, skipped: 0, cancelled: 0, bounced: 0 };
    s.total += r.n; s[r.status] = (s[r.status] ?? 0) + r.n; if (r.bounced) s.bounced += r.n;
    out.set(r.id!, s);
  }
  return out;
}
const view = (c: Campaign, st?: Record<string, number>) => ({ ...c, scheduledLocal: c.scheduledAt ? utcToLocal(c.scheduledAt, TZ) : null, versions: versions(c), problems: problems(c), stats: st ?? { total: 0, queued: 0, sending: 0, sent: 0, failed: 0, skipped: 0, cancelled: 0, bounced: 0 } });

// ---------------------------------------------------------------- List (search, filters, sort)
export const listQuery = z.object({
  q: z.string().trim().max(80).optional().default(''),
  status: z.enum(['', 'active', ...CAMPAIGN_STATUSES]).catch('active').default('active'),   // 'active' = everything but archived
  lang: z.enum(['', ...LANGS]).catch(''),
  sort: z.enum(['updated', 'newest', 'sent', 'title']).catch('updated'),
  folder: z.union([z.literal(''), z.literal('none'), z.string().uuid()]).catch(''),   // 'none' = in no folder
}).partial().transform((v) => ({ folder: v.folder ?? '', q: v.q ?? '', status: v.status ?? 'active', lang: v.lang ?? '', sort: v.sort ?? 'updated' }));
export type ListQuery = z.infer<typeof listQuery>;

const subjectOf = (c: Pick<Campaign, 'content'>) => c.content.en?.subject || c.content.fr?.subject || c.content.ar?.subject || '';
export async function list(db: DB, raw: unknown = {}, limit = 500) {
  const q = listQuery.parse(raw ?? {});
  const every = await db.select().from(C).where(eq(C.kind, 'campaign')).orderBy(desc(C.updatedAt)).limit(limit);
  const open = every.filter((c) => c.status !== 'archived');
  const inFolder = (id: string | null) => open.filter((c) => c.folderId === id).length;
  const rail = { folders: (await folders(db)).map((f) => ({ id: f.id, name: f.name, color: f.color, n: inFolder(f.id) })), unfiled: inFolder(null), total: open.length };
  const all = every.filter((c) => !q.folder || c.folderId === (q.folder === 'none' ? null : q.folder));
  const counts = Object.fromEntries(CAMPAIGN_STATUSES.map((k) => [k, all.filter((c) => c.status === k).length])) as Record<(typeof CAMPAIGN_STATUSES)[number], number>;
  const needle = q.q.toLowerCase();
  let rows = all.filter((c) => (q.status === 'active' ? c.status !== 'archived' : !q.status || c.status === q.status)
    && (!q.lang || versions(c).includes(q.lang as Lang))
    && (!needle || c.title.toLowerCase().includes(needle) || LANGS.some((l) => (c.content[l]?.subject ?? '').toLowerCase().includes(needle))));
  const when = (c: Campaign) => (c.finishedAt ?? c.startedAt ?? c.scheduledAt)?.getTime() ?? 0;
  rows = rows.sort((a, b) => q.sort === 'title' ? a.title.localeCompare(b.title) : q.sort === 'newest' ? b.createdAt.getTime() - a.createdAt.getTime()
    : q.sort === 'sent' ? when(b) - when(a) || b.updatedAt.getTime() - a.updatedAt.getTime() : b.updatedAt.getTime() - a.updatedAt.getTime());
  const st = await stats(db, rows.map((r) => r.id));
  const out = [];
  for (const r of rows) {
    const s = st.get(r.id);
    // drafts and scheduled: who would get it now; sent: how many it was sent to
    const audience = r.status === 'draft' || r.status === 'scheduled' ? (await audienceCount(db, r.audience)).total : s?.total ?? 0;
    out.push({ ...view(r, s), subject: subjectOf(r), audienceSize: audience, report: await report(db, r) });
  }
  return { rows: out, counts: { ...counts, active: all.length - counts.archived, all: all.length }, ...rail };
}

/** What needs attention, for the overview: drafts, what is scheduled next, and how the last newsletter did. */
export async function desk(db: DB) {
  const of = (...st: string[]) => and(eq(C.kind, 'campaign'), inArray(C.status, st));
  const drafts = await db.select({ id: C.id, title: C.title, updatedAt: C.updatedAt }).from(C).where(of('draft')).orderBy(desc(C.updatedAt)).limit(3);
  const [{ n: draftCount }] = await db.select({ n: count() }).from(C).where(of('draft'));
  const scheduled = await db.select({ id: C.id, title: C.title, scheduledAt: C.scheduledAt }).from(C).where(of('scheduled')).orderBy(C.scheduledAt).limit(3);
  const [last] = await db.select().from(C).where(of('sending', 'sent')).orderBy(desc(C.startedAt)).limit(1);
  return {
    drafts, draftCount, scheduled: scheduled.map((c) => ({ ...c, scheduledLocal: c.scheduledAt ? utcToLocal(c.scheduledAt, TZ) : null })),
    last: last ? { id: last.id, title: last.title, startedAt: last.startedAt, stats: (await stats(db, [last.id])).get(last.id) ?? null, report: await report(db, last) } : null,
  };
}

// ---------------------------------------------------------------- Row actions: rename, archive, export, bulk
const renameSchema = z.object({ title: z.string().trim().min(1, 'Give the campaign a name.').max(120) }).strict();
export async function rename(db: DB, me: Me, id: string, raw: unknown) {
  const c = await load(db, id);
  const r = renameSchema.safeParse(raw); if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Give the campaign a name.');
  if (r.data.title === c.title) return view(c);
  const [u] = await db.update(C).set({ title: r.data.title, updatedBy: me.id }).where(eq(C.id, id)).returning();   // the name is internal: renaming does not count as editing the email
  await audit(db, me, 'mailing.campaign_rename', { type: 'campaign', id }, `Renamed campaign “${c.title}” to “${u.title}”`);
  return view(u);
}
/** Archived campaigns leave the default list but keep everything (content, delivery records, report). Restoring puts
 *  back the status it had: sent, stopped or draft. Scheduled and sending campaigns can't be archived. */
export async function archive(db: DB, me: Me, id: string, on: boolean) {
  const c = await loadCampaign(db, id);
  if (on) {
    if (c.status === 'archived') return view(c);
    if (c.status === 'scheduled' || c.status === 'sending') throw new AppError(409, c.status === 'scheduled' ? 'Unschedule the campaign before archiving it.' : 'Stop the campaign before archiving it.');
    const [u] = await db.update(C).set({ status: 'archived', updatedBy: me.id }).where(eq(C.id, id)).returning();
    await audit(db, me, 'mailing.campaign_archive', { type: 'campaign', id }, `Archived campaign “${c.title}”`, { from: c.status });
    return view(u);
  }
  if (c.status !== 'archived') return view(c);
  const [last] = await db.select({ meta: auditLog.meta }).from(auditLog).where(and(eq(auditLog.action, 'mailing.campaign_archive'), eq(auditLog.entityId, id))).orderBy(desc(auditLog.at)).limit(1);
  const was = (last?.meta as { from?: string } | null)?.from;
  const back = was === 'sent' || was === 'cancelled' || was === 'draft' ? was : c.finishedAt ? 'sent' : 'draft';
  const [u] = await db.update(C).set({ status: back, updatedBy: me.id }).where(eq(C.id, id)).returning();
  await audit(db, me, 'mailing.campaign_unarchive', { type: 'campaign', id }, `Restored campaign “${c.title}” from the archive`, { to: back });
  return view(u);
}
const deletable = async (db: DB, c: Campaign) => c.status === 'draft' || c.status === 'cancelled' || (c.status === 'archived' && !c.startedAt);
/** Per-recipient results as CSV (personal data: mailing.manage, written to the audit log without addresses). */
export async function exportResults(db: DB, me: Me, id: string, ip: string | null) {
  const c = await load(db, id);
  const rows = await db.select({ email: M.toEmail, lang: M.lang, status: M.status, bounced: M.bounced, attempts: M.attempts, sentAt: M.sentAt, lastError: M.lastError })
    .from(M).where(eq(M.campaignId, id)).orderBy(M.toEmail);
  await audit(db, me, 'mailing.campaign_export', { type: 'campaign', id }, `Exported the results of “${c.title}” (${rows.length} recipient(s)) as CSV`, undefined, ip);
  return { title: c.title, csv: toCsv(['email', 'language', 'result', 'bounced', 'attempts', 'sent_at', 'error'],
    rows.map((r) => [r.email, r.lang, r.status, r.bounced ? 'yes' : '', r.attempts, r.sentAt?.toISOString() ?? '', r.lastError ?? ''])) };
}
const bulkSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(100), action: z.enum(['delete', 'archive', 'unarchive', 'duplicate']) }).strict();
/** Bulk actions: each campaign is handled on its own; the ones an action doesn't apply to are reported, not forced. */
export async function bulk(db: DB, me: Me, raw: unknown) {
  const r = bulkSchema.safeParse(raw); if (!r.success) throw new AppError(422, 'Choose campaigns and an action.');
  const done: string[] = [], skipped: { id: string; title: string; why: string }[] = [];
  for (const id of r.data.ids) {
    const [c] = await db.select().from(C).where(and(eq(C.id, id), eq(C.kind, 'campaign')));
    if (!c) continue;
    try {
      if (r.data.action === 'delete') {
        if (!(await deletable(db, c))) { skipped.push({ id, title: c.title, why: 'only drafts and stopped campaigns can be deleted; sent ones stay as a record' }); continue; }
        await db.delete(C).where(eq(C.id, id));
        await audit(db, me, 'mailing.campaign_delete', { type: 'campaign', id }, `Deleted campaign “${c.title}”`);
      } else if (r.data.action === 'duplicate') await duplicate(db, me, id);
      else await archive(db, me, id, r.data.action === 'archive');
      done.push(id);
    } catch (e) { skipped.push({ id, title: c.title, why: (e as Error).message }); }
  }
  return { done: done.length, skipped };
}

export async function get(db: DB, cfg: Config, id: string) {
  const c = await load(db, id);
  const aud = await audienceCount(db, c.audience);
  return { ...view(c, (await stats(db, [c.id])).get(c.id)), audienceCount: aud, checks: await checklist(db, cfg, c, aud), report: await report(db, c) };
}

// ---------------------------------------------------------------- Pre-send checklist and report
export type Check = { key: string; label: string; ok: boolean; required: boolean; detail: string };
/** What the send dialog and the editor show before sending. Required items block sending; the others are advice. */
export async function checklist(db: DB, cfg: Config, c: Campaign, aud: Awaited<ReturnType<typeof audienceCount>>): Promise<Check[]> {
  const written = versions(c);
  const all = written.flatMap((l) => blocksOf(c.content[l]).map((b) => ({ l, b })));
  const noSubject = written.filter((l) => (c.content[l]?.subject ?? '').trim().length < 3);
  const noPre = written.filter((l) => !(c.content[l]?.preheader ?? '').trim());
  const noAlt = all.filter(({ b }) => 'mediaId' in b && b.mediaId && ('alt' in b ? b.alt : '').trim().length < 3);
  const urls = all.flatMap(({ l, b }) => [
    ...('url' in b && b.url ? [b.url] : []), ...('href' in b && b.href ? [b.href] : []),
    ...('text' in b && typeof b.text === 'string' ? [...b.text.matchAll(/\[[^\]\n]{1,200}\]\(([^)\s]{0,500})\)/g)].map((m) => m[1]) : []),
  ].map((u) => ({ l, u }))).concat(written.flatMap((l) => (c.content[l]?.buttonUrl ? [{ l, u: c.content[l]!.buttonUrl }] : [])));
  const badLinks = urls.filter((x) => !okUrl(x.u));
  const other = problems(c).filter((p) => !/subject|alt text|link/i.test(p));
  const [lastTest] = await db.select({ at: auditLog.at }).from(auditLog).where(and(eq(auditLog.action, 'mailing.test'), eq(auditLog.entityId, c.id))).orderBy(desc(auditLog.at)).limit(1);
  const tested = !!lastTest && lastTest.at >= c.updatedAt;
  let unsub = false;
  if (written.length) { try { const r = await render(db, cfg, c, 'en', { token: 'f'.repeat(64) }); unsub = r.text.includes('/mail/v1/unsubscribe/') && (r.html ?? r.text).includes('/mail/v1/unsubscribe/'); } catch { unsub = false; } }
  const missing = (['fr', 'ar'] as const).filter((l) => !written.includes(l) && aud.byLang[l] > 0);
  const names = (ls: readonly Lang[]) => ls.map((l) => LANG_NAME[l]).join(', ');
  const out: Check[] = [
    { key: 'content', label: 'Message written', ok: written.includes('en') && !other.length, required: true, detail: other[0] ?? (written.includes('en') ? names(written) : 'Write the English version first.') },
    { key: 'subject', label: 'Subject line', ok: written.length > 0 && !noSubject.length, required: true, detail: noSubject.length ? `Missing in ${names(noSubject)}.` : '' },
    { key: 'preheader', label: 'Preview text', ok: written.length > 0 && !noPre.length, required: false, detail: noPre.length ? `Missing in ${names(noPre)}: inboxes show the first line instead.` : '' },
    { key: 'alt', label: 'Images described (alt text)', ok: !noAlt.length, required: true, detail: noAlt.length ? `${noAlt.length} image(s) without a description.` : '' },
    { key: 'links', label: 'Links valid', ok: !badLinks.length, required: true, detail: badLinks.length ? `${badLinks.length} link(s) don’t start with https://, e.g. “${badLinks[0].u.slice(0, 60)}”.` : `${urls.length} link(s) checked.` },
    { key: 'unsubscribe', label: 'Unsubscribe link', ok: unsub, required: true, detail: unsub ? 'One-click unsubscribe in every email.' : 'The unsubscribe link is missing from the email.' },
    { key: 'audience', label: 'Audience chosen', ok: aud.total > 0, required: true, detail: aud.total ? `${aud.total} subscribed ${aud.total === 1 ? 'person' : 'people'}.` : 'Nobody subscribed matches this audience.' },
    { key: 'languages', label: 'Every language covered', ok: !missing.length, required: false, detail: missing.length ? missing.map((l) => `${aud.byLang[l]} ${LANG_NAME[l]} reader(s) will get English`).join('; ') + '.' : '' },
    { key: 'test', label: 'Test sent to yourself', ok: tested, required: false, detail: tested ? 'You have been sent the current version.' : lastTest ? 'Edited since the last test: send another.' : 'Send yourself a test before sending.' },
  ];
  return c.kind === 'welcome' ? out.filter((x) => x.key !== 'audience' && x.key !== 'languages') : out;   // the welcome goes out one by one as people join
}

/** After sending: delivery from the outbox, and unsubscribes made from this campaign's link. */
export async function report(db: DB, c: Pick<Campaign, 'id' | 'status'>) {
  if (c.status === 'draft' || c.status === 'scheduled') return null;
  const [{ unsubscribes }] = await db.select({ unsubscribes: count() }).from(auditLog).where(and(eq(auditLog.action, 'mailing.unsubscribe'), sql`${auditLog.meta}->>'campaign' = ${c.id}`));
  const links = await campaignLinks(db, c.id);
  return { unsubscribes, links, clicks: links.reduce((s, l) => s + l.clicks, 0) };
}
export async function create(db: DB, me: Me, raw: unknown) {
  const r = createSchema.safeParse(raw ?? {});
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the campaign.');
  if (r.data.folderId) await loadFolder(db, r.data.folderId);
  const [c] = await db.insert(C).values({ title: r.data.title, content: r.data.content, audience: r.data.audience, folderId: r.data.folderId, createdBy: me.id, updatedBy: me.id }).returning();
  await audit(db, me, 'mailing.campaign_create', { type: 'campaign', id: c.id }, `Created campaign “${c.title}”`);
  return view(c);
}
export async function save(db: DB, me: Me, id: string, raw: unknown) {
  const c = await load(db, id);
  if (c.status !== 'draft') throw new AppError(409, c.status === 'live' ? 'Switch the welcome email off before editing it.' : c.status === 'scheduled' ? 'Unschedule the campaign before editing it.' : 'This campaign was sent and can no longer be edited. Duplicate it to send a new one.');
  const r = saveSchema.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the campaign.', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const [u] = await db.update(C).set({ title: r.data.title, content: r.data.content, audience: c.kind === 'welcome' ? c.audience : r.data.audience, updatedBy: me.id, updatedAt: new Date() }).where(and(eq(C.id, id), eq(C.status, 'draft'))).returning();
  if (!u) throw new AppError(409, 'This email was just sent or switched on and can no longer be edited.');
  return view(u);
}
export async function duplicate(db: DB, me: Me, id: string) {
  const c = await load(db, id);
  const [d] = await db.insert(C).values({ title: `${c.title.replace(/ \(copy( \d+)?\)$/, '')} (copy)`.slice(0, 120), content: c.content, audience: c.audience, folderId: c.folderId, createdBy: me.id, updatedBy: me.id }).returning();
  await audit(db, me, 'mailing.campaign_create', { type: 'campaign', id: d.id }, `Duplicated campaign “${c.title}”`);
  return view(d);
}
export async function remove(db: DB, me: Me, id: string) {
  const c = await loadCampaign(db, id);
  if (!(await deletable(db, c))) throw new AppError(409, 'Only drafts and stopped campaigns can be deleted; sent campaigns stay as a record. Archive it instead.');
  await db.delete(C).where(eq(C.id, id));
  await audit(db, me, 'mailing.campaign_delete', { type: 'campaign', id }, `Deleted campaign “${c.title}”`);
}

// ---------------------------------------------------------------- Rendering, preview, test
const MARK = 'NLBLOCKS7Q2';   // stands in the layout's body for the rendered blocks
/** The email for one person (or a preview when `sub` is null): blocks go into the branded layout's body. The unsubscribe
 *  link carries the campaign, so the report can count who left after it. */
export async function render(db: DB, cfg: Config, c: Pick<Campaign, 'content'> & { id?: string }, lang: string, sub: { token: string } | null, override?: CampaignVersion) {
  const picked = versionFor(c, lang);
  const l = override ? ((LANGS as readonly string[]).includes(lang) ? lang as Lang : 'en') : picked.lang;
  const v = override ?? picked.v;
  const w = WORDS[l].footer;
  const q = c.id ? `?c=${c.id}` : '';
  const unsub = sub ? `${unsubscribeUrl(cfg, sub)}${q}` : `${cfg.origin}/mail/v1/unsubscribe/preview`;
  const blocks = blocksOf(v);
  const rb = blocks.length ? renderBlocks(blocks, { lang: l, img: (id, width) => imgUrl(cfg, id, width), readMore: readMoreIn(l) }) : null;
  const firstText = blocks.find((b): b is Extract<Block, { type: 'text' }> => b.type === 'text' && !!b.text)?.text.replace(/\s+/g, ' ').replace(/[*[\]]/g, '').slice(0, 150);
  const content = {
    subject: v.subject, preheader: v.preheader || (rb ? firstText : undefined) || undefined, heading: v.heading || undefined, body: rb ? MARK : v.body, lang: l, signature: '',
    button: !rb && v.buttonLabel && v.buttonUrl ? { label: v.buttonLabel, url: v.buttonUrl } : null,
    unsubscribe: { url: unsub, text: w.text, label: w.label },
  };
  const out = await compose(db, content);
  // French / Arabic switched off on the website: their /fr and /ar pages don't exist, so links go to the English pages
  // (applied to the finished email, blocks included, so drafts saved earlier are covered too)
  const english = l !== 'en' && !(await siteLangLive(db, cfg, l));
  const base = english ? await siteBase(db) : '';
  const fix = <T extends string | undefined>(x: T): T => (english && x ? toEnglishLinks(x, base, l) as T : x);
  if (rb) {
    const html = out.html?.replace(new RegExp(`<p\\b[^>]*>${MARK}</p>`), rb.html);
    if (out.html && html === out.html) throw new Error('The email layout changed: the newsletter blocks could not be placed. Nothing was sent.');
    return { lang: l, subject: v.subject, unsubscribe: unsub, text: fix(out.text.replace(MARK, rb.text)), html: fix(html) };
  }
  return { lang: l, subject: v.subject, unsubscribe: unsub, text: fix(out.text), html: fix(out.html) };
}
/** Always the branded HTML (even when branding is off, the preview shows the layout people would get with it on).
 *  `raw` previews unsaved edits of one language. */
export async function preview(db: DB, cfg: Config, id: string, lang: string, raw?: unknown) {
  const c = await load(db, id);
  let override: CampaignVersion | undefined;
  if (raw !== undefined) {
    const r = versionSchema.safeParse(raw);
    if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the campaign.');
    override = r.data as CampaignVersion;
    if (!filled(override)) override = undefined;
  }
  if (!override && !filled(c.content.en) && !filled(c.content[lang as Lang])) return { lang, subject: '', html: '', text: '', empty: true };
  const r = await render(db, cfg, c, lang, null, override);
  const b = await brand(db);
  let html = r.html ?? renderEmail({ subject: r.subject, body: r.text, lang: r.lang }, b, await design(db)).html;
  // the admin page only shows its own images: the logo goes in as a data: URI (real emails link to the website's logo)
  for (const f of ['afcd-logo.png', 'afcd-logo-white.png']) {
    try { html = html.split(`${b.siteUrl}assets/brand/${f}`).join(`data:image/png;base64,${readFileSync(resolve(cfg.siteRoot, 'assets/brand', f)).toString('base64')}`); } catch { /* no file: the alt text shows */ }
  }
  return { lang: r.lang, subject: r.subject, html, text: r.text, empty: false };
}

/** Sends one test email to the signed-in person (never to subscribers). Rate-limited; reports the server's answer. */
export async function sendTest(db: DB, cfg: Config, me: Me, id: string, raw: unknown) {
  const c = await load(db, id);
  const lang = z.object({ lang: z.enum(LANGS).default('en') }).safeParse(raw ?? {}).data?.lang ?? 'en';
  if (!mailSettings(cfg).ready) throw new AppError(409, 'Email sending isn’t set up yet. An administrator can set it up in System → Email & SMTP.');
  if (!filled(c.content.en) && !filled(c.content[lang])) throw new AppError(422, 'Write the message first.');
  const [{ n }] = await db.select({ n: count() }).from(auditLog).where(and(eq(auditLog.action, 'mailing.test'), eq(auditLog.actorId, me.id), sql`${auditLog.at} > now() - interval '1 hour'`));
  if (n >= TEST_LIMIT_PER_HOUR) throw new AppError(429, `You can send ${TEST_LIMIT_PER_HOUR} test emails an hour. Try again later.`);
  const r = await render(db, cfg, c, lang, null);
  const sent = await deliver(cfg, { to: me.email, subject: `[Test] ${r.subject}`, text: r.text, html: r.html });
  await audit(db, me, 'mailing.test', { type: 'campaign', id }, `Sent a ${r.lang.toUpperCase()} test of “${c.title}” to themself`);
  return { ok: true, to: me.email, lang: r.lang, messageId: sent.messageId };
}

// ---------------------------------------------------------------- Send, schedule, cancel
const sendSchema = z.object({ at: z.string().datetime({ offset: true }).nullable().optional(), atLocal: z.string().max(20).nullable().optional() }).strict();
export async function send(db: DB, cfg: Config, me: Me, id: string, raw: unknown) {
  const c = await loadCampaign(db, id);
  if (c.status !== 'draft') throw new AppError(409, 'This campaign was already scheduled or sent.');
  const r = sendSchema.safeParse(raw ?? {}); if (!r.success) throw new AppError(422, 'Choose a valid date and time.');
  const p = problems(c); if (p.length) throw new AppError(422, p[0], p.map((message) => ({ path: 'content', message })));
  const aud = await audienceCount(db, c.audience);
  if (!aud.total) throw new AppError(422, 'Nobody subscribed matches this audience.');
  const later = r.data.atLocal ? zonedToUtc(r.data.atLocal, TZ) : r.data.at ? new Date(r.data.at) : null;
  if (r.data.atLocal && !later) throw new AppError(422, 'Choose a valid date and time.');
  const at = later ?? new Date();
  if (later && at.getTime() < Date.now() - 60_000) throw new AppError(422, 'Choose a time in the future.');
  if (at.getTime() > Date.now() + 366 * 864e5) throw new AppError(422, 'Schedule within the next year.');
  const ready = mailSettings(cfg).ready;
  const [u] = await db.update(C).set({ status: 'scheduled', scheduledAt: at, sentBy: me.id, updatedBy: me.id, updatedAt: new Date() }).where(and(eq(C.id, id), eq(C.status, 'draft'))).returning();
  if (!u) throw new AppError(409, 'This campaign was already scheduled or sent.');
  await audit(db, me, 'mailing.campaign_send', { type: 'campaign', id }, `${later ? `Scheduled “${c.title}” for ${utcToLocal(at, TZ).replace('T', ' ')} Morocco time` : `Started sending “${c.title}”`} to ${aud.total} subscriber(s)`, { audience: c.audience, count: aud.total });
  return { ...view(u), audienceCount: aud, mailReady: ready };
}
/** Unschedules a scheduled campaign (back to draft), or stops a campaign that is sending: emails not yet sent are cancelled. */
export async function cancel(db: DB, me: Me, id: string) {
  const c = await load(db, id);
  const now = new Date();
  if (c.status === 'scheduled') {
    await db.update(C).set({ status: 'draft', scheduledAt: null, updatedBy: me.id, updatedAt: now }).where(eq(C.id, id));
    await audit(db, me, 'mailing.campaign_cancel', { type: 'campaign', id }, `Unscheduled “${c.title}”`);
    return { status: 'draft' };
  }
  if (c.status !== 'sending') throw new AppError(409, 'Only a scheduled or sending campaign can be stopped.');
  const stopped = await db.update(M).set({ status: 'cancelled', updatedAt: now }).where(and(eq(M.campaignId, id), eq(M.status, 'queued'))).returning({ id: M.id });
  await db.update(C).set({ status: 'cancelled', finishedAt: now, updatedBy: me.id, updatedAt: now }).where(eq(C.id, id));
  await audit(db, me, 'mailing.campaign_cancel', { type: 'campaign', id }, `Stopped sending “${c.title}”: ${stopped.length} email(s) not sent`);
  return { status: 'cancelled', stopped: stopped.length };
}

/** Per-recipient delivery for one campaign (personal data: mailing.read). */
export async function recipients(db: DB, id: string, raw: { status?: string; page?: string }) {
  await load(db, id);
  const status = ['queued', 'sending', 'sent', 'failed', 'skipped', 'cancelled'].includes(raw.status ?? '') ? raw.status! : '';
  const page = Math.max(1, Math.min(10_000, Number(raw.page) || 1));
  const w = and(eq(M.campaignId, id), status ? eq(M.status, status) : undefined);
  const rows = await db.select({ id: M.id, email: M.toEmail, lang: M.lang, status: M.status, attempts: M.attempts, lastError: M.lastError, bounced: M.bounced, sentAt: M.sentAt, nextAttemptAt: M.nextAttemptAt })
    .from(M).where(w).orderBy(desc(M.updatedAt), M.id).limit(50).offset((page - 1) * 50);
  const [{ total }] = await db.select({ total: count() }).from(M).where(w);
  return { rows, total, page, pageSize: 50 };
}
export async function retryFailed(db: DB, me: Me, id: string) {
  const c = await load(db, id);
  if (c.status !== 'sending' && c.status !== 'sent') throw new AppError(409, 'Nothing to retry.');
  const rows = await db.update(M).set({ status: 'queued', attempts: 0, nextAttemptAt: new Date(), updatedAt: new Date() }).where(and(eq(M.campaignId, id), eq(M.status, 'failed'), eq(M.bounced, false))).returning({ id: M.id });
  if (rows.length) {
    await db.update(C).set({ status: 'sending', finishedAt: null, updatedAt: new Date() }).where(eq(C.id, id));
    await audit(db, me, 'mailing.campaign_retry', { type: 'campaign', id }, `Retrying ${rows.length} failed email(s) of “${c.title}”`);
  }
  return rows.length;
}
