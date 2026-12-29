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
import { deliver, mailPaused, MailServerDown, mailSettings } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { applicantOf, EMAIL, isFull, publicState, sha } from './applicant.ts';
import { startedDraft } from './drafts.ts';
import type { Answers, FormDef } from './engine.ts';
import { BUILT_IN, UNFINISHED, effective, render } from './messages.ts';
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

async function loadCall(db: DB, id: string) {
  const [c] = z.string().uuid().safeParse(id).success ? await db.select().from(applyCalls).where(eq(applyCalls.id, id)) : [];
  if (!c) throw new AppError(404, 'Call not found.');
  return c;
}

/** The name as the person typed it, unless it holds an address or a link: those never go into an email. */
const NAME: Record<Lng, string> = { en: 'applicant', fr: 'Madame, Monsieur', ar: 'السيدة، السيد' };
const safeName = (n: string, l: Lng) => (!n.trim() || /[/@:<>{}]|www\.|[^\s.]{2,}\.[a-z]{2,}/i.test(n) ? NAME[l] : n.replace(/\s+/g, ' ').trim().slice(0, 80));

/** The email in one language, with the text staff saved for the call, else Studio's default, else the built-in one. */
async function email(db: DB, cfg: Config, c: Call, l: Lng, token: string, name: string) {
  const url = `${cfg.publicSiteUrl.replace(/\/?$/, '/')}apply-${c.slug}.html#resume=${token}`;
  const vars = { applicant_name: name, call_title: c.title, contact_email: c.contactEmail, deadline: deadlineText(c.closesAt!, c.timeZone, l), continue_link: url };
  const own = (await effective(db, c.id, UNFINISHED)).variants[l], x = { ...BUILT_IN[UNFINISHED][l], ...own };
  const subject = render(x.subject, vars, true);
  return { subject, ...(await compose(db, { lang: l, subject, heading: render(x.heading!, vars, true), preheader: subject.slice(0, 140), body: render(x.body, vars), button: { label: x.button!, url } })) };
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
  const l = lng(lang);
  return email(db, cfg, c, l, 'personal-link', { en: '[name]', fr: '[nom]', ar: '[الاسم]' }[l]);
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
  if (!rows.length || !mailSettings(cfg).ready || mailPaused()) return { sent, failed };   // sending switched off meanwhile: they wait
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
        const { subject, ...msg } = await email(db, cfg, c, lng(p.lang), raw, safeName(p.name, lng(p.lang)));
        await deliver(cfg, { to: p.email, subject, ...msg });
      } catch (e) {
        await db.delete(applyResumeTokens).where(eq(applyResumeTokens.id, tok.id));
        if (e instanceof MailServerDown) { await db.update(applyFollowups).set({ triedAt: null, attempts: r.attempts }).where(eq(applyFollowups.draftId, r.id)); return { sent, failed }; }   // not counted as a try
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
