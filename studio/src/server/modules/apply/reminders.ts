// AFCD Apply → the one deadline reminder an applicant can ask for ("Finish later"). Opt-in only: the address they gave is
// kept in apply_reminders with the time they agreed, used for one email in the last three days, in the daytime, and then
// deleted. It is also deleted when they apply, take it back, or the call closes. The email never contains answers.
import { randomBytes } from 'node:crypto';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyDrafts, applyReminders, applyResumeTokens } from '../../db/schema.ts';
import { audit } from '../../audit.ts';
import { deliver, mailPaused, MailServerDown } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { publicState, isFull, sha, RESUME_HOURS } from './applicant.ts';

const HOUR = 3600_000;
const WINDOW = 72 * HOUR;        // sent in the last three days
const SETTLE = 24 * HOUR;        // never within a day of asking for it
export const REMIND_CUTOFF = 48 * HOUR;   // asked for later than this, there is no useful moment left to send it
const RETRY = 30 * 60_000, TRIES = 3, PER_TICK = 20;

type Lng = 'en' | 'fr' | 'ar';
/** The deadline in words; a deadline at midnight is shown as 23:59 of the day before, which is how people read it. */
export function deadlineText(at: Date, tz: string, lang: Lng) {
  const time = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  const d = time(at) === '00:00' ? new Date(at.getTime() - 60_000) : at;
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-MA' : lang === 'fr' ? 'fr-FR' : 'en-GB', { timeZone: tz, dateStyle: 'full', timeStyle: 'short' }).format(d);
}
const TEXT: Record<Lng, { subject: string; heading: string; body: string; button: string }> = {
  en: { subject: 'Reminder: finish your application for {t}', heading: 'Finish your application', button: 'Continue my application',
    body: 'You asked us to remind you about your application for “{t}”. It has not been submitted yet.\n\nDeadline: {d}.\n\nYour answers are saved. The link below opens your application; it works once, for {h} hours. This is the only reminder we will send.\n\nIf the button does not work, copy this address into your browser:\n{u}' },
  fr: { subject: 'Rappel : terminez votre candidature à {t}', heading: 'Terminez votre candidature', button: 'Continuer ma candidature',
    body: 'Vous nous avez demandé de vous rappeler votre candidature à « {t} ». Elle n’a pas encore été envoyée.\n\nDate limite : {d}.\n\nVos réponses sont enregistrées. Le lien ci-dessous ouvre votre candidature ; il est valable une fois, pendant {h} heures. C’est le seul rappel que nous enverrons.\n\nSi le bouton ne fonctionne pas, copiez cette adresse dans votre navigateur :\n{u}' },
  ar: { subject: 'تذكير: أكمل طلبك إلى {t}', heading: 'أكمل طلبك', button: 'متابعة طلبي',
    body: 'طلبت منا تذكيرك بطلبك إلى «{t}». لم يتم إرساله بعد.\n\nآخر أجل: {d}.\n\nإجاباتك محفوظة. الرابط أدناه يفتح طلبك، وهو صالح مرة واحدة لمدة {h} ساعة. هذا هو التذكير الوحيد الذي سنرسله.\n\nإذا لم يعمل الزر، انسخ هذا العنوان في متصفحك:\n{u}' },
};

/** Whether a reminder can still be promised for this call. */
export const canRemind = (c: { closesAt: Date | null }, now: Date) => !!c.closesAt && c.closesAt.getTime() - now.getTime() > REMIND_CUTOFF;

/** Keeps the draft at least until the deadline: a promised reminder must find it (drafts otherwise go after 30 days). */
const keepUntil = (db: DB, draftId: string, at: Date) => db.update(applyDrafts).set({ expiresAt: at }).where(and(eq(applyDrafts.id, draftId), eq(applyDrafts.status, 'active'), lt(applyDrafts.expiresAt, at)));

export async function setReminder(db: DB, draftId: string, email: string, now: Date, closesAt: Date) {
  const row = { email: email.trim().toLowerCase(), consentAt: now, attempts: 0, triedAt: null };
  await db.insert(applyReminders).values({ draftId, ...row }).onConflictDoUpdate({ target: applyReminders.draftId, set: row });
  await keepUntil(db, draftId, closesAt);
}
export const clearReminder = (db: DB, draftId: string) => db.delete(applyReminders).where(eq(applyReminders.draftId, draftId));
export const hasReminder = async (db: DB, draftId: string) => (await db.select({ id: applyReminders.draftId }).from(applyReminders).where(eq(applyReminders.draftId, draftId))).length > 0;

/** Sends the reminders that are due and deletes those no longer needed. Called from the server's minute tick. */
export async function runReminders(db: DB, cfg: Config, now = new Date()) {
  if (mailPaused()) return { sent: 0, failed: 0 };   // the email server refuses everyone for now: they wait
  const rows = await db.select({ r: applyReminders, c: applyCalls, status: applyDrafts.status, lang: applyDrafts.lang, expiresAt: applyDrafts.expiresAt })
    .from(applyReminders).innerJoin(applyDrafts, eq(applyDrafts.id, applyReminders.draftId)).innerJoin(applyCalls, eq(applyCalls.id, applyDrafts.callId));
  let sent = 0, failed = 0, tried = 0;
  for (const { r, c, status, lang, expiresAt } of rows) {
    const state = publicState(c, now);
    if (status !== 'active' || expiresAt <= now || state === 'closed' || state === null) { await clearReminder(db, r.draftId); continue; }
    if (c.closesAt && expiresAt < c.closesAt) await keepUntil(db, r.draftId, c.closesAt);   // also when the deadline was moved later
    const left = c.closesAt ? c.closesAt.getTime() - now.getTime() : Infinity;
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: c.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));
    if (state !== 'open' || left > WINDOW || now.getTime() - r.consentAt.getTime() < SETTLE || hour < 8 || hour >= 20 || r.attempts >= TRIES || tried >= PER_TICK) continue;
    if (await isFull(db, c)) continue;
    // claimed first, so two runs never send the same reminder
    const claim = await db.update(applyReminders).set({ triedAt: now, attempts: sql`${applyReminders.attempts} + 1` })
      .where(and(eq(applyReminders.draftId, r.draftId), lt(applyReminders.attempts, TRIES), or(isNull(applyReminders.triedAt), lt(applyReminders.triedAt, new Date(now.getTime() - RETRY))))).returning();
    if (!claim.length) continue;
    tried++;
    const raw = randomBytes(32).toString('base64url');
    const [tok] = await db.insert(applyResumeTokens).values({ draftId: r.draftId, tokenHash: sha(raw), expiresAt: new Date(now.getTime() + RESUME_HOURS * HOUR) }).returning();
    try {
      const l: Lng = lang === 'fr' || lang === 'ar' ? lang : 'en';
      const url = `${cfg.publicSiteUrl.replace(/\/?$/, '/')}apply-${c.slug}.html#resume=${raw}`;
      const vars: Record<string, string> = { t: c.title, d: deadlineText(c.closesAt!, c.timeZone, l), h: String(RESUME_HOURS), u: url };
      const fill = (s: string) => s.replace(/\{([tdhu])\}/g, (_, k: string) => vars[k]);
      const x = TEXT[l], subject = fill(x.subject).replace(/[\r\n]+/g, ' ').slice(0, 180);
      const msg = await compose(db, { lang: l, subject, heading: x.heading, preheader: subject.slice(0, 140), body: fill(x.body), button: { label: x.button, url } });
      await deliver(cfg, { to: r.email, subject, ...msg });
    } catch (e) {
      await db.delete(applyResumeTokens).where(eq(applyResumeTokens.id, tok.id));
      console.error(`[apply] reminder for ${c.reference} not sent: ${(e as Error).message.replace(/\S+@\S+/g, '(address)')}`);
      if (e instanceof MailServerDown) { await db.update(applyReminders).set({ triedAt: r.triedAt, attempts: r.attempts }).where(eq(applyReminders.draftId, r.draftId)); break; }   // not counted as a try
      failed++; continue;
    }
    await clearReminder(db, r.draftId);
    await audit(db, null, 'apply.reminder', { type: 'apply_draft', id: r.draftId }, `Deadline reminder sent for ${c.reference}`);   // never the address
    sent++;
  }
  return { sent, failed };
}
