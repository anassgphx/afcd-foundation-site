// AFCD Apply → communication centre: the groups people are in, the two questions an email can ask with Yes / No buttons,
// and the signed links behind those buttons. The links need no database row and cannot be guessed; opening one changes
// nothing (mail scanners open every link), the answer is given on the page it opens (comms-public.ts).
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Config } from '../../config.ts';
import { ipSalt } from '../forms/service.ts';

export type Lang = 'en' | 'fr' | 'ar';
export const langOf = (l: string | null | undefined): Lang => (l === 'fr' || l === 'ar' ? l : 'en');

/** The groups staff write to. `withdrawn` applications are in none of them. */
export const AUDIENCES = ['all', 'review', 'shortlisted', 'selected', 'waitlisted', 'not_selected'] as const;
export type Audience = (typeof AUDIENCES)[number];
export const AUDIENCE_LABEL: Record<Audience, string> = { all: 'Everyone', review: 'Under review', shortlisted: 'Shortlisted', selected: 'Selected', waitlisted: 'Waiting list', not_selected: 'Not selected' };
const STATUSES: Record<Audience, string[]> = {
  review: ['submitted', 'eligibility_review', 'under_evaluation'], shortlisted: ['shortlisted', 'interview'], selected: ['selected'], waitlisted: ['waitlisted'], not_selected: ['not_selected'],
  all: ['submitted', 'eligibility_review', 'under_evaluation', 'shortlisted', 'interview', 'selected', 'waitlisted', 'not_selected'],
};
export const isAudience = (a: unknown): a is Audience => (AUDIENCES as readonly unknown[]).includes(a);
/** Whether an application with this status is in the group. An unknown group holds nobody. */
export const fits = (a: string, status: string) => isAudience(a) && STATUSES[a].includes(status);
export const statusesOf = (a: Audience) => STATUSES[a];
export const audienceOf = (status: string) => (['review', 'shortlisted', 'selected', 'waitlisted', 'not_selected'] as const).find((a) => fits(a, status)) ?? null;
/** The groups whose people learn a decision: nothing may be sent to them that gives it away before the decision email did. */
export const DECIDED: Audience[] = ['selected', 'waitlisted', 'not_selected'];

// ---------------------------------------------------------------- questions
export type Question = 'coming' | 'place';
/** Who may be asked what: "Are you coming?" is for selected people, a free place is offered to the waiting list. */
export const QUESTION: Record<Question, { status: string; label: string; yes: Record<Lang, string>; no: Record<Lang, string> }> = {
  coming: { status: 'selected', label: 'Are you coming?', yes: { en: 'Yes, I will come', fr: 'Oui, je serai là', ar: 'نعم، سأحضر' }, no: { en: 'No, I can’t come', fr: 'Non, je ne peux pas venir', ar: 'لا، لا أستطيع الحضور' } },
  place: { status: 'waitlisted', label: 'Do you want the place?', yes: { en: 'Yes, I take the place', fr: 'Oui, je prends la place', ar: 'نعم، أقبل المقعد' }, no: { en: 'No, thank you', fr: 'Non, merci', ar: 'لا، شكرًا' } },
};
export const isQuestion = (q: string | null | undefined): q is Question => q === 'coming' || q === 'place';
export const answerClosed = (m: { answerBy: Date | null }, now: Date) => !!m.answerBy && m.answerBy <= now;

const key = (cfg: Config) => createHash('sha256').update(`apply-answer:${ipSalt(cfg)}`).digest();
const sign = (cfg: Config, id: string) => createHmac('sha256', key(cfg)).update(id).digest('base64url').slice(0, 32);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const answerToken = (cfg: Config, messageId: string) => `${messageId}.${sign(cfg, messageId)}`;
export const answerUrl = (cfg: Config, messageId: string) => `${cfg.origin}/checkin/v1/a/${answerToken(cfg, messageId)}`;
/** The message a link belongs to, or null for a link that is not ours. */
export function readAnswerToken(cfg: Config, token: string) {
  const [id, sig, more] = token.split('.');
  if (!id || !sig || more !== undefined || !UUID.test(id)) return null;
  const want = Buffer.from(sign(cfg, id.toLowerCase())), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got) ? id.toLowerCase() : null;
}

export const dateText = (d: Date, tz: string, l: Lang) => new Intl.DateTimeFormat(l === 'ar' ? 'ar-MA' : l === 'fr' ? 'fr-FR' : 'en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const BY: Record<Lang, (d: string) => string> = { en: (d) => `Please answer before ${d}.`, fr: (d) => `Merci de répondre avant le ${d}.`, ar: (d) => `يرجى الإجابة قبل ${d}.` };
/** The buttons as lines of the email markup, added when the email leaves (a stored email never holds anyone's link). */
export function answerButtons(u: string, m: { answerBy: Date | null }, q: Question, l: Lang, tz = 'Africa/Casablanca') {
  return [m.answerBy ? BY[l](dateText(m.answerBy, tz, l)) : '', `[button: ${QUESTION[q].yes[l]}](${u}?a=yes)`, `[button: ${QUESTION[q].no[l]}](${u}?a=no)`].filter(Boolean).join('\n\n');
}
