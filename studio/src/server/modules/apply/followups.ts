// AFCD Apply → unfinished applications: who started and did not submit, how far they got, and the one follow-up email
// staff can send them. Rules, all checked here and again just before each email goes out:
//   - one email per person and call, ever, however many times they started;
//   - never to someone who applied, who worked on it in the last 24 hours, or who asked for the deadline reminder
//     themselves (reminders.ts sends that one);
//   - only while the call is open and not full.
// Staff see a person's name, email and progress, never their answers: they have not submitted those.
import { randomBytes } from 'node:crypto';
import { and, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyDrafts, applyFollowups, applyFormVersions, applyReminders, applyResumeTokens, applySubmissions } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { deliver, mailSettings } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { applicantOf, EMAIL, isFull, publicState, sha } from './applicant.ts';
import { startedDraft } from './drafts.ts';
import type { Answers, FormDef } from './engine.ts';
import { deadlineText } from './reminders.ts';

const HOUR = 3600_000;
const IDLE = 24 * HOUR;          // someone still working on it is left alone
const RETRY = 30 * 60_000, TRIES = 3, PER_TICK = 20;

type Me = NonNullable<Actor>;
type Call = typeof applyCalls.$inferSelect;
type Lng = 'en' | 'fr' | 'ar';
const lng = (l: string | undefined): Lng => (l === 'fr' || l === 'ar' ? l : 'en');

/** Where a person stands for the follow-up. Only "ready" and "failed" can be emailed. */
export type UnfinishedState = 'ready' | 'failed' | 'queued' | 'reminded' | 'asked' | 'active' | 'applied' | 'duplicate' | 'no_email';
export type Unfinished = { id: string; name: string; email: string; lang: string; step: number; steps: number; stepTitle: string; startedAt: Date; updatedAt: Date; state: UnfinishedState; remindedAt: Date | null };

const TEXT: Record<Lng, { subject: string; heading: string; body: string; button: string }> = {
  en: { subject: 'Finish your application: {t}', heading: 'Finish your application', button: 'Continue my application',
    body: 'You started an application for “{t}” but have not submitted it yet. Your answers are saved.\n\nDeadline: {d}.\n\nThe button opens your application where you left off. The link is personal and works once, so please do not forward this email.\n\nIf you no longer wish to apply, you can ignore this email. We will not send another reminder like this one.\n\nIf the button does not work, copy this address into your browser:\n{u}' },
  fr: { subject: 'Terminez votre candidature : {t}', heading: 'Terminez votre candidature', button: 'Continuer ma candidature',
    body: 'Vous avez commencé une candidature à « {t} », mais vous ne l’avez pas encore envoyée. Vos réponses sont enregistrées.\n\nDate limite : {d}.\n\nLe bouton ouvre votre candidature là où vous vous êtes arrêté(e). Le lien est personnel et valable une seule fois : merci de ne pas transférer cet e-mail.\n\nSi vous ne souhaitez plus postuler, vous pouvez ignorer cet e-mail. Nous ne vous enverrons pas d’autre rappel de ce type.\n\nSi le bouton ne fonctionne pas, copiez cette adresse dans votre navigateur :\n{u}' },
  ar: { subject: 'أكمل طلبك: {t}', heading: 'أكمل طلبك', button: 'متابعة طلبي',
    body: 'بدأت طلبًا إلى «{t}» ولم ترسله بعد. إجاباتك محفوظة.\n\nآخر أجل: {d}.\n\nيفتح الزر طلبك من حيث توقفت. الرابط شخصي وصالح مرة واحدة، لذا يرجى عدم إعادة توجيه هذه الرسالة.\n\nإذا لم تعد ترغب في التقديم، يمكنك تجاهل هذه الرسالة. لن نرسل إليك تذكيرًا آخر من هذا النوع.\n\nإذا لم يعمل الزر، انسخ هذا العنوان في متصفحك:\n{u}' },
};

async function loadCall(db: DB, id: string) {
  const [c] = z.string().uuid().safeParse(id).success ? await db.select().from(applyCalls).where(eq(applyCalls.id, id)) : [];
  if (!c) throw new AppError(404, 'Call not found.');
  return c;
}

async function email(db: DB, cfg: Config, c: Call, l: Lng, token: string) {
  const url = `${cfg.publicSiteUrl.replace(/\/?$/, '/')}apply-${c.slug}.html#resume=${token}`;
  const vars: Record<string, string> = { t: c.title, d: deadlineText(c.closesAt!, c.timeZone, l), u: url };
  const fill = (s: string) => s.replace(/\{([tdu])\}/g, (_, k: string) => vars[k]);
  const x = TEXT[l], subject = fill(x.subject).replace(/[\r\n]+/g, ' ').slice(0, 180);
  return { subject, ...(await compose(db, { lang: l, subject, heading: x.heading, preheader: subject.slice(0, 140), body: fill(x.body), button: { label: x.button, url } })) };
}

/** Why no follow-up can go out for this call now, or null. */
async function blocked(db: DB, cfg: Config, c: Call, now: Date) {
  if (publicState(c, now) !== 'open') return 'Reminders can be sent only while the call is open.';
  if (!c.closesAt) return 'Reminders need a deadline. Set one in the call’s details.';
  if (await isFull(db, c)) return 'This call has received as many applications as it can take.';
  if (!mailSettings(cfg).ready) return 'Email sending isn’t set up. An administrator can set it up in Inbox → Settings.';
  return null;
}

async function people(db: DB, c: Call, now: Date): Promise<Unfinished[]> {
  const rows = await db.select({ d: applyDrafts, f: applyFollowups, asked: applyReminders.draftId }).from(applyDrafts)
    .leftJoin(applyFollowups, eq(applyFollowups.draftId, applyDrafts.id))
    .leftJoin(applyReminders, and(eq(applyReminders.draftId, applyDrafts.id), lt(applyReminders.attempts, 3)))
    .where(and(eq(applyDrafts.callId, c.id), startedDraft()));
  const vids = [...new Set(rows.map((r) => r.d.versionId))];
  const defs = new Map(vids.length ? (await db.select({ id: applyFormVersions.id, def: applyFormVersions.definition }).from(applyFormVersions).where(inArray(applyFormVersions.id, vids))).map((v) => [v.id, v.def as unknown as FormDef]) : []);
  // every application counts here, also a withdrawn or deleted one: those people are not chased
  const applied = new Set((await db.select({ e: applySubmissions.applicantEmail }).from(applySubmissions).where(eq(applySubmissions.callId, c.id))).map((s) => s.e.toLowerCase()).filter(Boolean));
  const all = rows.map((r) => {
    const def = defs.get(r.d.versionId), who = def ? applicantOf(def, r.d.answers as Answers) : { name: '', email: '' };
    return { ...r, def, name: who.name.trim(), email: EMAIL.test(who.email) ? who.email : '' };
  }).sort((a, b) => b.d.updatedAt.getTime() - a.d.updatedAt.getTime());
  // the same person can have started more than once: what happened to any of their drafts counts for all of them
  const by = new Map<string, typeof all>();
  for (const x of all) if (x.email) by.set(x.email, [...(by.get(x.email) ?? []), x]);
  return all.map((x) => {
    const mine = by.get(x.email) ?? [x];
    const sent = mine.find((m) => m.f?.status === 'sent');
    const state: UnfinishedState = !x.email ? 'no_email' : applied.has(x.email) ? 'applied' : sent ? 'reminded' : mine[0] !== x ? 'duplicate'
      : mine.some((m) => m.f?.status === 'queued') ? 'queued' : mine.some((m) => m.asked) ? 'asked'
      : now.getTime() - x.d.updatedAt.getTime() < IDLE ? 'active' : x.f?.status === 'failed' ? 'failed' : 'ready';
    const steps = [...(x.def?.pages ?? []).map((p) => ({ id: p.id, title: (p.title?.en || p.id).trim() })), { id: 'review', title: 'Review & submit' }];
    const at = Math.max(0, steps.findIndex((s) => s.id === x.d.page));
    return { id: x.d.id, name: x.name, email: x.email, lang: x.d.lang, step: at + 1, steps: steps.length, stepTitle: steps[at].title, startedAt: x.d.createdAt, updatedAt: x.d.updatedAt, state, remindedAt: sent?.f?.sentAt ?? null };
  });
}

/** The Unfinished list of a call. `returned`: how many of the people reminded have since applied. */
export async function listUnfinished(db: DB, cfg: Config, callId: string, now = new Date()) {
  const c = await loadCall(db, callId);
  const [{ returned }] = await db.select({ returned: sql<number>`count(*)::int` }).from(applyFollowups).innerJoin(applyDrafts, eq(applyDrafts.id, applyFollowups.draftId))
    .where(and(eq(applyDrafts.callId, c.id), eq(applyFollowups.status, 'sent'), ne(applyDrafts.status, 'active')));
  return { items: await people(db, c, now), returned, blocked: await blocked(db, cfg, c, now), closesAt: c.closesAt, timeZone: c.timeZone };
}

/** The email as it will look, with an address that opens nothing. */
export async function previewFollowup(db: DB, cfg: Config, callId: string, lang?: string) {
  const c = await loadCall(db, callId);
  if (!c.closesAt) throw new AppError(422, 'Reminders need a deadline. Set one in the call’s details.');
  return email(db, cfg, c, lng(lang), 'personal-link');
}

/** Queues the follow-up for the people staff chose; anyone who can no longer get it is left out and counted. */
export async function queueFollowups(db: DB, cfg: Config, me: Me, callId: string, raw: unknown, now = new Date()) {
  const b = z.object({ draftIds: z.array(z.string().uuid()).min(1).max(2000) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose who gets the reminder.');
  const c = await loadCall(db, callId);
  const why = await blocked(db, cfg, c, now);
  if (why) throw new AppError(409, why);
  const ids = new Set(b.data.draftIds);
  const go = (await people(db, c, now)).filter((p) => ids.has(p.id) && (p.state === 'ready' || p.state === 'failed'));
  let queued = 0;
  if (go.length) await db.transaction(async (tx) => {
    const row = { status: 'queued', queuedBy: me.id, queuedAt: now, attempts: 0, triedAt: null };
    // a row already queued or sent stays as it is, so two people pressing the button never send two emails
    queued = (await tx.insert(applyFollowups).values(go.map((p) => ({ draftId: p.id, ...row }))).onConflictDoUpdate({ target: applyFollowups.draftId, set: row, setWhere: eq(applyFollowups.status, 'failed') }).returning({ id: applyFollowups.draftId })).length;
    if (queued) await audit(tx, me, 'apply.followup', { type: 'apply_call', id: c.id }, `Follow-up email to ${queued} unfinished application${queued === 1 ? '' : 's'} of ${c.reference}`, { count: queued });
  });
  return { queued, skipped: ids.size - queued };
}

/** Sends the queued follow-ups, a few at a time. Called from the server's minute tick. */
export async function runFollowups(db: DB, cfg: Config, now = new Date()) {
  let sent = 0, failed = 0;
  const due = and(eq(applyFollowups.status, 'queued'), or(isNull(applyFollowups.triedAt), lt(applyFollowups.triedAt, new Date(now.getTime() - RETRY))));
  const rows = await db.select({ id: applyFollowups.draftId, callId: applyDrafts.callId, attempts: applyFollowups.attempts }).from(applyFollowups).innerJoin(applyDrafts, eq(applyDrafts.id, applyFollowups.draftId))
    .where(due).orderBy(applyFollowups.queuedAt).limit(PER_TICK);
  if (!rows.length || !mailSettings(cfg).ready) return { sent, failed };   // sending switched off meanwhile: they wait
  for (const callId of new Set(rows.map((r) => r.callId))) {
    const c = await loadCall(db, callId);
    const open = !(await blocked(db, cfg, c, now));
    const current = new Map((await people(db, c, now)).map((p) => [p.id, p]));
    for (const r of rows.filter((x) => x.callId === callId)) {
      const p = current.get(r.id);
      // they applied, came back to it, or the call closed since the button was pressed: nothing is sent
      if (!open || !p || p.state !== 'queued' || now.getTime() - p.updatedAt.getTime() < IDLE) { await db.delete(applyFollowups).where(and(eq(applyFollowups.draftId, r.id), eq(applyFollowups.status, 'queued'))); continue; }
      // claimed first, so two runs never send the same email
      const claim = await db.update(applyFollowups).set({ triedAt: now, attempts: r.attempts + 1 }).where(and(eq(applyFollowups.draftId, r.id), eq(applyFollowups.attempts, r.attempts), due)).returning();
      if (!claim.length) continue;
      const raw = randomBytes(32).toString('base64url');
      const [tok] = await db.insert(applyResumeTokens).values({ draftId: r.id, tokenHash: sha(raw), expiresAt: c.closesAt! }).returning();   // works until the deadline
      try {
        const { subject, ...msg } = await email(db, cfg, c, lng(p.lang), raw);
        await deliver(cfg, { to: p.email, subject, ...msg });
      } catch (e) {
        await db.delete(applyResumeTokens).where(eq(applyResumeTokens.id, tok.id));
        if (r.attempts + 1 >= TRIES) await db.update(applyFollowups).set({ status: 'failed' }).where(eq(applyFollowups.draftId, r.id));
        console.error(`[apply] follow-up for ${c.reference} not sent: ${(e as Error).message.replace(/\S+@\S+/g, '(address)')}`);
        failed++; continue;
      }
      await db.update(applyFollowups).set({ status: 'sent', sentAt: now }).where(eq(applyFollowups.draftId, r.id));
      sent++;
    }
  }
  return { sent, failed };
}
