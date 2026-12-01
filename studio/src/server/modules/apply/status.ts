// AFCD Apply → the applicant's status page. The receipt email carries a private link (signed with a server secret, so it
// cannot be guessed and needs no database row) to the call's page; the page shows three steps only: Received → Under
// review → Decision. Eligibility checks, reviews, shortlist and interview all read "Under review", and the decision
// appears only once its email has been sent, so the page never announces anything before the team does.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyDecisions, applySubmissions } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { ipSalt } from '../forms/service.ts';

const key = (cfg: Config) => createHash('sha256').update(`apply-status:${ipSalt(cfg)}`).digest();
const sign = (cfg: Config, id: string) => createHmac('sha256', key(cfg)).update(id).digest('base64url').slice(0, 32);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const statusToken = (cfg: Config, submissionId: string) => `${submissionId}.${sign(cfg, submissionId)}`;
export const statusUrl = (cfg: Config, slug: string, submissionId: string) => `${cfg.publicSiteUrl.replace(/\/?$/, '/')}apply-${slug}.html#status=${statusToken(cfg, submissionId)}`;
export const STATUS_BUTTON = { en: 'Check my application', fr: 'Suivre ma candidature', ar: 'متابعة طلبي' } as const;

type Step = 'received' | 'review' | 'decision' | 'withdrawn';
const REVIEW = ['eligibility_review', 'under_evaluation', 'shortlisted', 'interview'];
const OUTCOME = ['selected', 'waitlisted', 'not_selected'];

/** What the link shows. A wrong or tampered link, or a deleted application, gets the same "not found". */
export async function statusView(db: DB, cfg: Config, raw: unknown) {
  const b = z.object({ token: z.string().max(120) }).strict().safeParse(raw);
  const fail = () => new AppError(404, 'This link does not work. Use the link in your latest email from us.');
  if (!b.success) throw fail();
  const [id, sig] = b.data.token.split('.');
  if (!id || !sig || !UUID.test(id)) throw fail();
  const want = Buffer.from(sign(cfg, id)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw fail();
  const [s] = await db.select({ id: applySubmissions.id, reference: applySubmissions.reference, status: applySubmissions.status, submittedAt: applySubmissions.submittedAt, lang: applySubmissions.lang,
    callId: applySubmissions.callId }).from(applySubmissions).where(and(eq(applySubmissions.id, id), isNull(applySubmissions.deletedAt)));
  if (!s) throw fail();
  const [c] = await db.select({ title: applyCalls.title, i18n: applyCalls.i18n, timeZone: applyCalls.timeZone, contactEmail: applyCalls.contactEmail }).from(applyCalls).where(eq(applyCalls.id, s.callId));
  let step: Step = s.status === 'submitted' ? 'received' : s.status === 'withdrawn' ? 'withdrawn' : 'review';
  let outcome: string | null = null;
  if (OUTCOME.includes(s.status)) {
    // only once the decision email has gone out
    const [d] = await db.select({ outcome: applyDecisions.outcome }).from(applyDecisions)
      .where(and(eq(applyDecisions.submissionId, s.id), eq(applyDecisions.status, 'approved'), isNotNull(applyDecisions.notifiedAt))).orderBy(desc(applyDecisions.decidedAt)).limit(1);
    if (d && d.outcome === s.status) { step = 'decision'; outcome = d.outcome; }
  } else if (!REVIEW.includes(s.status) && s.status !== 'submitted' && s.status !== 'withdrawn') step = 'review';
  const i18n = (c?.i18n ?? {}) as Record<string, { title?: string }>;
  return { reference: s.reference, submittedAt: s.submittedAt, lang: s.lang, step, outcome, timeZone: c?.timeZone ?? 'Africa/Casablanca', contactEmail: c?.contactEmail ?? '',
    title: { en: c?.title ?? '', fr: i18n.fr?.title || c?.title || '', ar: i18n.ar?.title || c?.title || '' } };
}
