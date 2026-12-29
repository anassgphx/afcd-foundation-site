// The communication centre's shapes and small helpers, shared by its four tabs.
import { ApiError } from '../api.ts';

export type Lang = 'en' | 'fr' | 'ar';
export type Variant = { subject: string; body: string };
export type Variants = Partial<Record<Lang, Variant>>;
export type Aud = 'all' | 'review' | 'shortlisted' | 'selected' | 'waitlisted' | 'not_selected';
export type Asked = { id: string; at: string; answerBy: string | null; answer: string | null; answeredAt: string | null; via: string | null; reminders: number; status: string };
export type Person = { who: string; submissionId: string; memberKey: string; name: string; email: string; canEmail: boolean; lang: Lang; status: string; audience: Aud; reference: string; lead: string | null; submittedAt: string; told: string | null; telling: boolean;
  last: { subject: string; at: string; status: string } | null; emails: number; returned: boolean; coming: 'yes' | 'no' | null; asked: Asked | null; offer: Asked | null };
export type Group = { key: Aud; label: string; people: number; noEmail: number; returned: number; told?: number; telling?: number; toTell?: number };
export type Mailbox = { on: boolean; user: string; lastOkAt: string | null; error: string | null };
export type Control = { call: { id: string; title: string; reference: string; timeZone: string; contactEmail: string }; groups: Group[]; coming: { yes: number; no: number; waiting: number; notAsked: number; closed: number };
  offers: { open: number; yes: number; no: number; accepted: { who: string; name: string; reference: string; at: string | null }[] }; freePlaces: number; replies: { open: number; mine: number; late: number };
  sending: { queued: number; planned: number; failed: number; returned: number }; mailReady: boolean; holdMinutes: number; mailbox: Mailbox; canConnect: boolean };
export type FileOut = { id: string; name: string; kind: string; mime: string; bytes: number };

export const LANGS: [Lang, string][] = [['en', 'English'], ['fr', 'Français'], ['ar', 'العربية']];
/** One dot colour per group, the same everywhere in the centre. */
export const DOT: Record<Aud, string> = { all: '#71717A', review: '#2563EB', shortlisted: '#7C3AED', selected: '#16A34A', waitlisted: '#D97706', not_selected: '#DC2626' };
export const AUD: Record<Aud, string> = { all: 'Everyone', review: 'Under review', shortlisted: 'Shortlisted', selected: 'Selected', waitlisted: 'Waiting list', not_selected: 'Not selected' };
export const DECIDED: Aud[] = ['selected', 'waitlisted', 'not_selected'];
export const HOLE = /\[[^\]\n]{2,120}\](?!\()/;

export const errText = (e: unknown) => (e instanceof ApiError && e.details?.length && e.details.some((d) => d.path !== 'confirm') ? `${e.message} ${e.details.map((d) => d.message).join(' ')}` : (e as Error).message);
export const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;
export const people = (x: number) => n(x, 'person', 'people');
export const kb = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);
/** "Today 14:05", "Mon 4 Jan 09:00", "4 Jan 2025": short, but never ambiguous. */
export function when(d: string | null | undefined, tz?: string) {
  if (!d) return '';
  const x = new Date(d), day = (y: Date) => y.toLocaleDateString('en-CA', { timeZone: tz }), time = x.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz });
  if (day(x) === day(new Date())) return `Today ${time}`;
  if (day(x) === day(new Date(Date.now() - 864e5))) return `Yesterday ${time}`;
  if (day(x) === day(new Date(Date.now() + 864e5))) return `Tomorrow ${time}`;
  if (Math.abs(Date.now() - x.getTime()) < 200 * 864e5) return `${x.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz })}, ${time}`;
  return x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: tz });
}
/** The same inside a sentence: "told today 14:05". */
export const at = (d: string | null | undefined, tz?: string) => when(d, tz).replace(/^(Today|Yesterday|Tomorrow)/, (x) => x.toLowerCase());
export function since(d: string | null | undefined) {
  if (!d) return '';
  const h = Math.max(0, (Date.now() - new Date(d).getTime()) / 36e5);
  return h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`;
}
/** A moment as the value of a date-and-time field, in the call's time zone. */
export const localInput = (d: Date, tz: string, hour?: string) => { const s = d.toLocaleString('sv-SE', { timeZone: tz }).replace(' ', 'T').slice(0, 16); return hour ? `${s.slice(0, 10)}T${hour}` : s; };
export const go = (callId: string, tab: string, more = '') => `/studio/apply/calls/${callId}/emails${tab === 'control' ? '' : `?tab=${tab}${more}`}`;

const t = (en: [string, string], fr: [string, string], ar: [string, string]): Record<Lang, Variant> => ({ en: { subject: en[0], body: en[1] }, fr: { subject: fr[0], body: fr[1] }, ar: { subject: ar[0], body: ar[1] } });
/** Texts to start from when an email asks something (the buttons and the last day are added under them). */
export const ASK: Record<'coming' | 'place', Record<Lang, Variant>> = {
  coming: t(['Are you coming? {{call_title}}', 'Dear {{applicant_name}},\n\nYou have a place in “{{call_title}}”. Please tell us if you are coming, so we can prepare everything.\n\nIf you can’t come, tell us too: someone on the waiting list can then take your place.'],
    ['Serez-vous présent·e ? {{call_title}}', 'Bonjour {{applicant_name}},\n\nVous avez une place pour « {{call_title}} ». Merci de nous dire si vous venez, afin que nous puissions tout préparer.\n\nSi vous ne pouvez pas venir, dites-le-nous aussi : une personne de la liste d’attente pourra prendre votre place.'],
    ['هل ستحضر؟ {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nلديك مقعد في «{{call_title}}». يرجى إخبارنا إن كنت ستحضر حتى نتمكن من تحضير كل شيء.\n\nإذا تعذر عليك الحضور، فأخبرنا أيضًا: يمكن عندها لشخص من لائحة الانتظار أن يأخذ مقعدك.']),
  place: t(['A place is free: {{call_title}}', 'Dear {{applicant_name}},\n\nGood news: a place has become free in “{{call_title}}”. You are on the waiting list, and we would like to offer it to you.\n\nPlease tell us if you want it. The team then confirms your place by email.'],
    ['Une place s’est libérée : {{call_title}}', 'Bonjour {{applicant_name}},\n\nBonne nouvelle : une place s’est libérée pour « {{call_title}} ». Vous êtes sur la liste d’attente et nous souhaitons vous la proposer.\n\nMerci de nous dire si vous la voulez. L’équipe confirmera ensuite votre place par email.'],
    ['أصبح هناك مقعد متاح: {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nخبر سار: أصبح هناك مقعد متاح في «{{call_title}}». أنت في لائحة الانتظار، ونود أن نعرضه عليك.\n\nيرجى إخبارنا إن كنت تريده. سيؤكد الفريق بعد ذلك مقعدك عبر البريد الإلكتروني.']),
};
