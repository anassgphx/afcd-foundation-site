// Mailing list: campaigns (newsletters). Written in English, and optionally French and Arabic; each person gets the
// version in their language, or English. Sent one email per person through the mailing queue (queue.ts), never with
// CC/BCC lists. Sending or scheduling needs mailing.send; writing drafts needs mailing.manage.
import { and, count, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { auditLog, newsletterCampaigns, newsletterMessages, newsletterSubscribers, type CampaignAudience, type CampaignLang, type CampaignVersion } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { deliver, mailSettings } from '../inbox/mail.ts';
import { brand, compose, renderEmail, safeUrl } from '../settings/email-layout.ts';
import { design } from '../settings/templates.ts';
import { LANGS, WORDS, type Lang } from './i18n.ts';
import { unsubscribeUrl } from './service.ts';

type Me = NonNullable<Actor>;
const C = newsletterCampaigns, M = newsletterMessages, S = newsletterSubscribers;
export type Campaign = typeof C.$inferSelect;
export const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'sending', 'sent', 'cancelled'] as const;
export const TEST_LIMIT_PER_HOUR = 10;

const oneLine = (max: number) => z.string().trim().max(max).refine((v) => !/[\r\n]/.test(v), 'One line only.');
const versionSchema = z.object({
  subject: oneLine(200).default(''), preheader: oneLine(200).default(''), heading: oneLine(200).default(''),
  body: z.string().trim().max(20_000).default(''), buttonLabel: oneLine(60).default(''), buttonUrl: z.string().trim().max(500).default(''),
}).strict();
const saveSchema = z.object({
  title: z.string().trim().min(1, 'Give the campaign a name.').max(120),
  content: z.object({ en: versionSchema.optional(), fr: versionSchema.optional(), ar: versionSchema.optional() }).strict().default({}),
  audience: z.object({ langs: z.array(z.enum(LANGS)).max(3).default([]), tags: z.array(z.string().trim().toLowerCase().max(40)).max(20).default([]) }).strict().default({ langs: [], tags: [] }),
}).strict();

const filled = (v?: Partial<CampaignVersion>) => !!v && !!(v.subject?.trim() || v.body?.trim());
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
    const name = { en: 'English', fr: 'French', ar: 'Arabic' }[l];
    if ((v!.subject ?? '').trim().length < 3) out.push(`${name}: add a subject.`);
    if ((v!.body ?? '').trim().length < 10) out.push(`${name}: write the message.`);
    if (v!.buttonUrl?.trim() && !safeUrl(v!.buttonUrl)) out.push(`${name}: the button link must start with https://.`);
    if (!!v!.buttonUrl?.trim() !== !!v!.buttonLabel?.trim()) out.push(`${name}: a button needs both a label and a link.`);
  }
  return out;
}

// ---------------------------------------------------------------- Audience
function audienceWhere(a: CampaignAudience): SQL {
  const parts: SQL[] = [eq(S.status, 'subscribed')];
  if (a.langs.length) parts.push(inArray(S.lang, a.langs));
  if (a.tags.length) parts.push(sql`${S.tags} ?| array[${sql.join(a.tags.map((t) => sql`${t}`), sql`, `)}]::text[]`);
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
const view = (c: Campaign, st?: Record<string, number>) => ({ ...c, versions: versions(c), problems: problems(c), stats: st ?? { total: 0, queued: 0, sending: 0, sent: 0, failed: 0, skipped: 0, cancelled: 0, bounced: 0 } });

export async function list(db: DB, limit = 200) {
  const rows = await db.select().from(C).orderBy(desc(C.updatedAt)).limit(limit);
  const st = await stats(db, rows.map((r) => r.id));
  return rows.map((r) => view(r, st.get(r.id)));
}
export async function get(db: DB, id: string) {
  const c = await load(db, id);
  return { ...view(c, (await stats(db, [c.id])).get(c.id)), audienceCount: await audienceCount(db, c.audience) };
}
export async function create(db: DB, me: Me, raw: unknown) {
  const r = saveSchema.safeParse(raw ?? {});
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the campaign.');
  const [c] = await db.insert(C).values({ title: r.data.title, content: r.data.content, audience: r.data.audience, createdBy: me.id, updatedBy: me.id }).returning();
  await audit(db, me, 'mailing.campaign_create', { type: 'campaign', id: c.id }, `Created campaign “${c.title}”`);
  return view(c);
}
export async function save(db: DB, me: Me, id: string, raw: unknown) {
  const c = await load(db, id);
  if (c.status !== 'draft') throw new AppError(409, c.status === 'scheduled' ? 'Unschedule the campaign before editing it.' : 'This campaign was sent and can no longer be edited. Duplicate it to send a new one.');
  const r = saveSchema.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the campaign.', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const [u] = await db.update(C).set({ title: r.data.title, content: r.data.content, audience: r.data.audience, updatedBy: me.id, updatedAt: new Date() }).where(eq(C.id, id)).returning();
  return view(u);
}
export async function duplicate(db: DB, me: Me, id: string) {
  const c = await load(db, id);
  const [d] = await db.insert(C).values({ title: `${c.title} (copy)`.slice(0, 120), content: c.content, audience: c.audience, createdBy: me.id, updatedBy: me.id }).returning();
  await audit(db, me, 'mailing.campaign_create', { type: 'campaign', id: d.id }, `Duplicated campaign “${c.title}”`);
  return view(d);
}
export async function remove(db: DB, me: Me, id: string) {
  const c = await load(db, id);
  if (c.status !== 'draft' && c.status !== 'cancelled') throw new AppError(409, 'Only drafts and cancelled campaigns can be deleted; sent campaigns stay as a record.');
  await db.delete(C).where(eq(C.id, id));
  await audit(db, me, 'mailing.campaign_delete', { type: 'campaign', id }, `Deleted campaign “${c.title}”`);
}

// ---------------------------------------------------------------- Rendering, preview, test
export async function render(db: DB, cfg: Config, c: Pick<Campaign, 'content'>, lang: string, sub: { token: string } | null) {
  const { lang: l, v } = versionFor(c, lang);
  const w = WORDS[l].footer;
  const unsub = sub ? unsubscribeUrl(cfg, sub) : `${cfg.origin}/mail/v1/unsubscribe/preview`;
  const content = {
    subject: v.subject, preheader: v.preheader || undefined, heading: v.heading || undefined, body: v.body, lang: l, signature: '',
    button: v.buttonLabel && v.buttonUrl ? { label: v.buttonLabel, url: v.buttonUrl } : null,
    unsubscribe: { url: unsub, text: w.text, label: w.label },
  };
  return { lang: l, subject: v.subject, unsubscribe: unsub, ...(await compose(db, content)) };
}
/** Always the branded HTML (even when branding is off, the preview shows the layout people would get with it on). */
export async function preview(db: DB, cfg: Config, id: string, lang: string) {
  const c = await load(db, id);
  if (!filled(c.content.en) && !filled(c.content[lang as Lang])) return { lang, subject: '', html: '', text: '', empty: true };
  const r = await render(db, cfg, c, lang, null);
  const html = r.html ?? renderEmail({ subject: r.subject, body: r.text, lang: r.lang }, await brand(db), await design(db)).html;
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
const sendSchema = z.object({ at: z.string().datetime({ offset: true }).nullable().optional() }).strict();
export async function send(db: DB, cfg: Config, me: Me, id: string, raw: unknown) {
  const c = await load(db, id);
  if (c.status !== 'draft') throw new AppError(409, 'This campaign was already scheduled or sent.');
  const r = sendSchema.safeParse(raw ?? {}); if (!r.success) throw new AppError(422, 'Choose a valid date and time.');
  const p = problems(c); if (p.length) throw new AppError(422, p[0], p.map((message) => ({ path: 'content', message })));
  const aud = await audienceCount(db, c.audience);
  if (!aud.total) throw new AppError(422, 'Nobody subscribed matches this audience.');
  const at = r.data.at ? new Date(r.data.at) : new Date();
  if (r.data.at && at.getTime() < Date.now() - 60_000) throw new AppError(422, 'Choose a time in the future.');
  if (at.getTime() > Date.now() + 366 * 864e5) throw new AppError(422, 'Schedule within the next year.');
  const ready = mailSettings(cfg).ready;
  const [u] = await db.update(C).set({ status: 'scheduled', scheduledAt: at, sentBy: me.id, updatedBy: me.id, updatedAt: new Date() }).where(and(eq(C.id, id), eq(C.status, 'draft'))).returning();
  if (!u) throw new AppError(409, 'This campaign was already scheduled or sent.');
  await audit(db, me, 'mailing.campaign_send', { type: 'campaign', id }, `${r.data.at ? `Scheduled “${c.title}” for ${at.toISOString()}` : `Started sending “${c.title}”`} to ${aud.total} subscriber(s)`, { audience: c.audience, count: aud.total });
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
