// Contact form confirmation: one short "we received your message" email per website message, in the language of the
// page it was sent from (English, French or Arabic, right to left), in Studio's branded email layout, quoting the message.
// It is queued in form_ack_messages when the message arrives and sent by the background worker (index.ts jobsTick),
// never while the visitor waits. Staff edit the texts and switch it on or off in Settings → Email templates; the
// settings live in seo_settings 'settings:contact-ack'. Every outcome is recorded on the message's Inbox thread.
//
// So the form cannot be used to send email to other people: nothing is sent for messages in Spam (honeypot, too fast,
// too many from one connection), one address gets at most one confirmation a day, one connection at most three an hour,
// and Studio at most 30 an hour in all; links in the quoted message are removed. Anything over a limit is skipped and
// noted on the thread, and the message itself still reaches the Inbox.
import { and, asc, count, eq, gte, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyMessages, formAckMessages, formSubmissions, seoSettings, submissionEvents } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { compose } from '../settings/email-layout.ts';
import { loadRows } from '../settings/service.ts';
import { deliver, mailSettings } from './mail.ts';

type Me = NonNullable<Actor>;
export const ACK_LANGS = ['en', 'fr', 'ar'] as const;
export type AckLang = (typeof ACK_LANGS)[number];
const isLang = (x: unknown): x is AckLang => typeof x === 'string' && (ACK_LANGS as readonly string[]).includes(x);
const KEY = 'settings:contact-ack';

/** The form's topics as the French and Arabic pages show them (src/i18n/fr.json, ar.json). */
const TOPIC: Record<'fr' | 'ar', Record<string, string>> = {
  fr: { 'General question': 'Question générale', Volunteering: 'Bénévolat', 'Joining a programme': 'Rejoindre un programme', Partnership: 'Partenariat', 'Alumni club': 'Club des anciens', Press: 'Presse', 'Board & governance': 'Conseil et gouvernance' },
  ar: { 'General question': 'سؤال عام', Volunteering: 'التطوع', 'Joining a programme': 'الانضمام إلى برنامج', Partnership: 'شراكة', 'Alumni club': 'نادي الخريجين', Press: 'الصحافة', 'Board & governance': 'المجلس والحكامة' },
};
export const topicIn = (topic: string, lang: AckLang) => (lang === 'en' ? topic : TOPIC[lang][topic] ?? topic);
/** The line above the quoted message (it ends with a colon, so the layout shows the quote as a quote). */
const QUOTE_LABEL: Record<AckLang, string> = { en: 'Your message:', fr: 'Votre message :', ar: 'رسالتك:' };

export const ACK_VARIABLES = [
  { name: 'contact_name', label: 'Full name of the person who wrote', example: 'Amina Test' },
  { name: 'contact_first_name', label: 'Their first name', example: 'Amina' },
  { name: 'topic', label: 'Topic they chose, in the email’s language', example: 'Volunteering' },
  { name: 'organization', label: 'Site name (Settings → General)', example: 'AFCD Foundation' },
] as const;
const NAMES = new Set<string>(ACK_VARIABLES.map((v) => v.name));
const VAR = /\{\{\s*([^{}]*?)\s*\}\}/g;
const unknownVars = (s: string) => [...s.matchAll(VAR)].map((m) => m[1]).filter((v) => !NAMES.has(v));
const fill = (s: string, vars: Record<string, string>) => s.replace(VAR, (_, v: string) => vars[v] ?? '');

const one = (max: number) => z.string().trim().max(max).refine((v) => !/[\r\n]/.test(v), 'Keep it to one line.');
const textSchema = z.object({
  subject: one(200).pipe(z.string().min(1, 'Add a subject.')),
  heading: one(120),
  body: z.string().trim().min(1, 'Write the text.').max(3000),
}).strict();
const schema = z.object({
  enabled: z.boolean(),
  quoteMessage: z.boolean(),
  texts: z.object({ en: textSchema, fr: textSchema, ar: textSchema }).strict(),
}).strict();
export type AckSettings = z.infer<typeof schema>;
export type AckText = z.infer<typeof textSchema>;

export const ACK_DEFAULTS: AckSettings = {
  enabled: true,
  quoteMessage: true,
  texts: {
    en: { subject: 'We received your message', heading: 'Thank you for contacting us',
      body: 'Dear {{contact_first_name}},\n\nThank you for writing to {{organization}}. We have received your message about “{{topic}}”, and a member of our team will get back to you as soon as possible, usually within a few working days.\n\nThere is no need to send it again. If you would like to add something, simply reply to this email.\n\nBest regards,\nThe {{organization}} team' },
    fr: { subject: 'Nous avons bien reçu votre message', heading: 'Merci de nous avoir écrit',
      body: 'Bonjour {{contact_first_name}},\n\nMerci d’avoir écrit à {{organization}}. Nous avons bien reçu votre message au sujet de « {{topic}} », et un membre de notre équipe vous répondra dès que possible, en général sous quelques jours ouvrés.\n\nInutile de le renvoyer. Pour ajouter une précision, répondez simplement à cet e-mail.\n\nCordialement,\nL’équipe {{organization}}' },
    ar: { subject: 'لقد استلمنا رسالتك', heading: 'شكرًا على تواصلك معنا',
      body: 'مرحبًا {{contact_first_name}}،\n\nشكرًا لتواصلك مع {{organization}}. لقد استلمنا رسالتك بخصوص «{{topic}}»، وسيتواصل معك أحد أعضاء فريقنا في أقرب وقت ممكن، عادةً خلال بضعة أيام عمل.\n\nلا حاجة لإعادة إرسالها. إن أردت إضافة شيء، يكفي أن ترد على هذه الرسالة.\n\nمع أطيب التحيات،\nفريق {{organization}}' },
  },
};

export async function load(db: DB): Promise<AckSettings> {
  const [row] = await db.select({ draft: seoSettings.draft }).from(seoSettings).where(eq(seoSettings.key, KEY));
  const s = (row?.draft ?? {}) as Partial<AckSettings>;
  return { ...ACK_DEFAULTS, ...s, texts: { ...ACK_DEFAULTS.texts, ...(s.texts ?? {}) } };
}

export async function view(db: DB, cfg: Config) {
  const since = new Date(Date.now() - 7 * 864e5);
  const rows = await db.select({ status: formAckMessages.status, n: count() }).from(formAckMessages).where(gte(formAckMessages.createdAt, since)).groupBy(formAckMessages.status);
  const week = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
  return { settings: await load(db), defaults: ACK_DEFAULTS, variables: ACK_VARIABLES, mailReady: mailSettings(cfg).ready, limits: LIMITS, lastWeek: week };
}

export async function save(db: DB, cfg: Config, me: Me, raw: unknown) {
  const r = schema.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the confirmation email.', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const bad = ACK_LANGS.flatMap((l) => (['subject', 'heading', 'body'] as const).flatMap((k) => unknownVars(r.data.texts[l][k]).map((v) => ({ path: `texts.${l}.${k}`, v }))));
  if (bad.length) throw new AppError(422, `Unknown variable {{${bad[0].v}}}. Use only: ${[...NAMES].map((n) => `{{${n}}}`).join(', ')}.`, bad.map((x) => ({ path: x.path, message: `Unknown variable {{${x.v}}}` })));
  if (r.data.enabled && !mailSettings(cfg).ready) throw new AppError(422, 'Set up email sending first (Settings → Email & SMTP): confirmations are sent through it.', [{ path: 'enabled', message: 'Email sending is not set up' }]);
  const cur = await load(db);
  const changed = [
    ...(cur.enabled !== r.data.enabled ? [r.data.enabled ? 'switched on' : 'switched off'] : []),
    ...(cur.quoteMessage !== r.data.quoteMessage ? [r.data.quoteMessage ? 'quotes the message' : 'no quote'] : []),
    ...ACK_LANGS.filter((l) => (['subject', 'heading', 'body'] as const).some((k) => cur.texts[l][k] !== r.data.texts[l][k])).map((l) => `${l.toUpperCase()} text`),
  ];
  if (!changed.length) return { ...(await view(db, cfg)), changed };
  const [row] = await db.select({ key: seoSettings.key }).from(seoSettings).where(eq(seoSettings.key, KEY));
  if (row) await db.update(seoSettings).set({ draft: r.data, updatedBy: me.id, updatedAt: new Date() }).where(eq(seoSettings.key, KEY));
  else await db.insert(seoSettings).values({ key: KEY, draft: r.data, updatedBy: me.id });
  await audit(db, me, 'inbox.ack_settings', { type: 'settings', id: 'contact-ack' }, `Contact form confirmation: ${changed.join(', ')}`, { changed });
  return { ...(await view(db, cfg)), changed };
}

// ---------------------------------------------------------------- The email
/** Links in a visitor's text are not repeated in our email (the form must not carry someone else's link to a stranger). */
const unlinked = (s: string) => s.replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link]').replace(/(?<![@\w.-])[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|info|xyz|top|ru|io|co|ly|me|biz|click|link)\b(?:\/\S*)?/gi, '[link]');

type Who = { name: string; topic: string; message: string };
/** The confirmation for one message: subject, the branded HTML and its text version. */
export async function render(db: DB, s: AckSettings, lang: AckLang, who: Who) {
  const t = s.texts[lang];
  const org = (await loadRows(db)).general.draft.siteName;
  const name = who.name.trim().replace(/\s+/g, ' ');
  const vars = { contact_name: name, contact_first_name: name.split(' ')[0] ?? '', topic: topicIn(who.topic, lang), organization: org };
  const subject = fill(t.subject, vars).replace(/[\r\n]+/g, ' ').slice(0, 200);
  const quote = s.quoteMessage && who.message.trim()
    ? `\n\n---\n\n${QUOTE_LABEL[lang]}\n${unlinked(who.message).trim().split(/\r?\n/).map((l) => `> ${l}`).join('\n')}` : '';
  const body = fill(t.body, vars) + quote;
  const msg = await compose(db, { subject, heading: fill(t.heading, vars), body, lang, signature: '' }, { organization: org });
  return { subject, body, ...msg };
}

// ---------------------------------------------------------------- Queue (called by the public form)
export const LIMITS = { perAddressPerDay: 1, perConnectionPerHour: 3, perHour: 30 };
const SKIP: Record<string, string> = {
  spam: 'the message is in Spam', address: 'this address already got a confirmation in the last 24 hours',
  connection: 'too many messages from one connection in the last hour', hourly: 'Studio’s hourly limit for confirmations was reached',
  no_email: 'the message has no valid email address', mail_off: 'email sending was switched off', too_old: 'it could not be sent within a day',
  deleted: 'the message was deleted', failed: 'the email server did not accept it',
};
export const skipReason = (k: string) => SKIP[k] ?? k;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;

async function note(db: DB, submissionId: string, kind: 'ack_sent' | 'ack_skipped' | 'ack_failed', meta: Record<string, unknown>, body = '') {
  await db.insert(submissionEvents).values({ submissionId, actorId: null, kind, body, meta });
}

/** Queues the confirmation for a contact message that just arrived. Never throws: the visitor's message is already saved. */
export async function queueAck(db: DB, cfg: Config, m: { id: string; email: string; spam: boolean; ipHash: string | null }, lang: AckLang) {
  try {
    const s = await load(db);
    if (!s.enabled || !mailSettings(cfg).ready) return { queued: false, reason: 'off' };
    const skip = async (reason: string) => { await note(db, m.id, 'ack_skipped', { reason, lang }); return { queued: false, reason }; };
    if (m.spam) return skip('spam');
    if (!EMAIL.test(m.email)) return skip('no_email');
    const A = formAckMessages, now = Date.now();
    const counted = and(sql`${A.status} <> 'skipped'`, gte(A.createdAt, new Date(now - 3600_000)));
    const [{ addr }] = await db.select({ addr: count() }).from(A).where(and(eq(A.toEmail, m.email), sql`${A.status} <> 'skipped'`, gte(A.createdAt, new Date(now - 864e5))));
    if (addr >= LIMITS.perAddressPerDay) return skip('address');
    if (m.ipHash) {
      const [{ conn }] = await db.select({ conn: count() }).from(A).where(and(eq(A.ipHash, m.ipHash), counted));
      if (conn >= LIMITS.perConnectionPerHour) return skip('connection');
    }
    const [{ all }] = await db.select({ all: count() }).from(A).where(counted);
    if (all >= LIMITS.perHour) return skip('hourly');
    await db.insert(A).values({ submissionId: m.id, toEmail: m.email, lang, ipHash: m.ipHash });
    return { queued: true };
  } catch (e) {
    console.error('[contact-ack] could not queue', (e as Error)?.message ?? e);
    return { queued: false, reason: 'error' };
  }
}

/** Language of the page the message was sent from: the form's own lang, else the page address (fr/…, ar/…). */
export function langOf(lang: unknown, page: string): AckLang {
  if (isLang(lang)) return lang;
  const p = page.replace(/^\/+/, '');
  return p.startsWith('fr/') ? 'fr' : p.startsWith('ar/') ? 'ar' : 'en';
}

// ---------------------------------------------------------------- Worker (index.ts, every 10 seconds)
const BACKOFF_MIN = [1, 5, 30];
const MAX_ATTEMPTS = 3;
const PER_TICK = 5;

/** Emails Studio sent in a period that count toward Gmail's daily limit: confirmations, Apply emails and, when the
 *  mailing list module is installed, newsletter emails. */
export async function ackSentSince(db: DB, since: Date) {
  const [{ n }] = await db.select({ n: count() }).from(formAckMessages).where(and(eq(formAckMessages.status, 'sent'), gte(formAckMessages.sentAt, since)));
  return n;
}
async function allSentSince(db: DB, since: Date) {
  const [{ a }] = await db.select({ a: count() }).from(applyMessages).where(and(eq(applyMessages.status, 'sent'), gte(applyMessages.sentAt, since)));
  const r = await db.execute(sql`select case when to_regclass('newsletter_messages') is null then 0 else (select count(*) from newsletter_messages where status = 'sent' and sent_at >= ${since.toISOString()}::timestamptz) end as n`);
  const rows = (Array.isArray(r) ? r : (r as { rows?: unknown[] }).rows ?? []) as { n: number | string }[];
  return a + (await ackSentSince(db, since)) + Number(rows[0]?.n ?? 0);
}
const perDay = () => { const x = Math.floor(Number(process.env.MAILING_PER_DAY)); return Number.isFinite(x) && x > 0 ? Math.min(x, 10_000) : 400; };

export async function processAcks(db: DB, cfg: Config, now = new Date()) {
  const out = { sent: 0, failed: 0, skipped: 0, waiting: false };
  const A = formAckMessages;
  // older than a day: a late "we received your message" helps nobody
  const stale = await db.update(A).set({ status: 'skipped', lastError: 'too_old', updatedAt: now })
    .where(and(eq(A.status, 'queued'), lte(A.createdAt, new Date(now.getTime() - 864e5)))).returning({ id: A.id, submissionId: A.submissionId, lang: A.lang });
  for (const x of stale) if (x.submissionId) await note(db, x.submissionId, 'ack_skipped', { reason: 'too_old', lang: x.lang });
  out.skipped += stale.length;
  // a worker that stopped mid-send: try again after ten minutes
  await db.update(A).set({ status: 'queued', updatedAt: now }).where(and(eq(A.status, 'sending'), lte(A.updatedAt, new Date(now.getTime() - 10 * 60_000))));
  if (!mailSettings(cfg).ready) { out.waiting = true; return out; }
  const budget = Math.min(PER_TICK, perDay() - await allSentSince(db, new Date(now.getTime() - 864e5)));
  if (budget <= 0) { out.waiting = true; return out; }
  const due = await db.select().from(A).where(and(eq(A.status, 'queued'), lte(A.nextAttemptAt, now))).orderBy(asc(A.nextAttemptAt), asc(A.createdAt)).limit(budget);
  if (!due.length) return out;
  const s = await load(db);
  for (const a of due) {
    const [claimed] = await db.update(A).set({ status: 'sending', attempts: a.attempts + 1, updatedAt: new Date() }).where(and(eq(A.id, a.id), eq(A.status, 'queued'))).returning();
    if (!claimed) continue;
    const lang = isLang(a.lang) ? a.lang : 'en';
    const skip = async (reason: string) => {
      await db.update(A).set({ status: 'skipped', lastError: reason, updatedAt: new Date() }).where(eq(A.id, a.id));
      if (a.submissionId) await note(db, a.submissionId, 'ack_skipped', { reason, lang });
      out.skipped++;
    };
    const [m] = a.submissionId ? await db.select().from(formSubmissions).where(eq(formSubmissions.id, a.submissionId)) : [];
    if (!m) { await skip('deleted'); continue; }
    if (m.spam) { await skip('spam'); continue; }
    if (!s.enabled) { await skip('mail_off'); continue; }
    try {
      const msg = await render(db, s, lang, { name: m.name, topic: m.topic, message: String((m.data as { message?: string } | null)?.message ?? '') });
      const res = await deliver(cfg, { to: a.toEmail, subject: msg.subject, text: msg.text, html: msg.html, headers: { 'Auto-Submitted': 'auto-replied' } });
      const at = new Date();
      await db.update(A).set({ status: 'sent', sentAt: at, providerMessageId: String(res.messageId ?? '').slice(0, 300), lastError: null, updatedAt: at }).where(eq(A.id, a.id));
      await note(db, m.id, 'ack_sent', { to: a.toEmail, from: res.from, subject: msg.subject, lang, messageId: String(res.messageId ?? '').slice(0, 300) }, msg.body);
      out.sent++;
    } catch (e) {
      const err = String((e as Error)?.message ?? e).split('\n')[0].slice(0, 400);
      const last = claimed.attempts >= MAX_ATTEMPTS || /\b55[0-4]\b|\b5\.1\.\d\b/.test(err);
      await db.update(A).set({ status: last ? 'failed' : 'queued', lastError: err, nextAttemptAt: new Date(Date.now() + BACKOFF_MIN[Math.min(claimed.attempts - 1, BACKOFF_MIN.length - 1)] * 60_000), updatedAt: new Date() }).where(eq(A.id, a.id));
      if (last) { await note(db, m.id, 'ack_failed', { reason: 'failed', error: err.slice(0, 200), lang }); out.failed++; }
    }
  }
  return out;
}

// ---------------------------------------------------------------- Staff: preview and test
const previewSchema = z.object({ lang: z.enum(ACK_LANGS), settings: schema.optional() }).strict();
const EXAMPLE: Record<AckLang, Who> = {
  en: { name: 'Amina Test', topic: 'Volunteering', message: 'Hello, I would like to volunteer at your next event in Marrakech. When does it start?' },
  fr: { name: 'Amina Test', topic: 'Volunteering', message: 'Bonjour, j’aimerais être bénévole lors de votre prochain événement à Marrakech. Quand commence-t-il ?' },
  ar: { name: 'أمينة تجربة', topic: 'Volunteering', message: 'مرحبًا، أود التطوع في فعاليتكم القادمة في مراكش. متى تبدأ؟' },
};
/** The confirmation with made-up example values (no personal data), from the saved or the unsaved settings. */
export async function preview(db: DB, raw: unknown) {
  const r = previewSchema.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the text.');
  const s = r.data.settings ?? await load(db);
  const t = s.texts[r.data.lang];
  return { ...(await render(db, s, r.data.lang, EXAMPLE[r.data.lang])), unknown: [...new Set([t.subject, t.heading, t.body].flatMap(unknownVars))] };
}
/** Sends the confirmation with the example values to the signed-in user (a test, not a real confirmation). */
export async function sendTest(db: DB, cfg: Config, me: Me, raw: unknown) {
  const lang = z.object({ lang: z.enum(ACK_LANGS) }).strict().safeParse(raw);
  if (!lang.success) throw new AppError(422, 'Choose a language.');
  if (!mailSettings(cfg).ready) throw new AppError(409, 'Set up email sending first (Settings → Email & SMTP).');
  const msg = await render(db, await load(db), lang.data.lang, EXAMPLE[lang.data.lang]);
  const res = await deliver(cfg, { to: me.email, subject: `[Test] ${msg.subject}`, text: msg.text, html: msg.html });
  await audit(db, me, 'inbox.ack_test', { type: 'settings', id: 'contact-ack' }, `Sent a test contact confirmation (${lang.data.lang.toUpperCase()}) to themselves`);
  return { ok: true, to: me.email, messageId: res.messageId };
}
