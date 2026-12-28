// Follow-up's shared types and words (FollowUp*.tsx). The shapes come from server/modules/apply/pforms.ts.
import { ApiError } from '../api.ts';
import type { L10n, PFEmail, PFQuestion, PFTiming } from '../../server/db/schema.ts';
import type { Kind } from '../../server/modules/apply/pf-defaults.ts';
export type { L10n, PFQuestion, PFTiming, PFEmail, Kind };
export type Lang = 'en' | 'fr' | 'ar';
export const LANGS: [Lang, string][] = [['en', 'English'], ['fr', 'Français'], ['ar', 'العربية']];

export type Part = { id: string | null; asked: number; answered: number; on: boolean };
export type FForm = { id: string; kind: Kind; title: L10n; intro: L10n; groups: string[] | null; questions: PFQuestion[]; repeated: PFQuestion[]; pairId: string | null; timing: PFTiming; due: string | null; dateMissing: string | null;
  auto: boolean; status: 'draft' | 'live' | 'closed'; hideNames: boolean; qrOpen: boolean; roomUrl: string; email: PFEmail; rev: number; asked: number; answered: number; invited: number; sending: number; failed: number; noEmail: number; early: string[]; toInvite: number; toRemind: number; byGroup: Part[] };
export type FPerson = { id: string; name: string; email: string; groupId: string | null; teamMember: boolean; reference: string | null };
export type Thumb = { url: string; kind: 'logo' | 'image' } | null;
export type FView = { call: { id: string; reference: string; title: string; timeZone: string; thumb: Thumb }; dates: { startDate: string | null; endDate: string | null }; mailReady: boolean; groups: { id: string; name: string }[]; people: FPerson[]; forms: FForm[] };

export const KIND: Record<Kind, { label: string; icon: string; tone: 'info' | 'warn' | 'violet' | 'ok'; colour: string; help: string }> = {
  logistics: { label: 'Logistics', icon: 'folder', tone: 'info', colour: '#1D4ED8', help: 'Will they come, food, transport, emergency contact' },
  pre: { label: 'Pre-evaluation', icon: 'clock', tone: 'warn', colour: '#A16207', help: 'Before the programme: where each person stands' },
  session: { label: 'Session evaluation', icon: 'spark', tone: 'violet', colour: '#6D28D9', help: 'One session or activity' },
  post: { label: 'Post-evaluation', icon: 'checkcircle', tone: 'ok', colour: '#15803D', help: 'After the programme: the same questions again, and the opinion' },
};
export const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Check your connection and try again.');
export const t = (l: L10n | undefined) => l?.en || l?.fr || l?.ar || '';
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const people = (n: number) => plural(n, 'person', 'people');
export const dayText = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
export const at = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');
export function whenText(f: Pick<FForm, 'timing'>) {
  const x = f.timing, d = x.days ?? 0, hour = x.time || '09:00';
  if (x.on === 'selected') return 'In the selection email';
  if (x.on === 'manual') return 'When you send it';
  if (x.on === 'date') return x.date ? `${dayText(x.date)}, ${hour}` : 'On a date to choose';
  const day = x.on === 'before' ? 'first day' : 'last day';
  return d === 0 ? `On the ${day}, ${hour}` : `${plural(d, 'day')} ${x.on === 'before' ? 'before' : 'after'} the ${day}, ${hour}`;
}
/** Who a form is for, in words. */
export const audience = (f: Pick<FForm, 'groups'>, groups: FView['groups']) => (!f.groups ? 'Everyone' : groups.filter((g) => f.groups!.includes(g.id)).map((g) => g.name).join(', ') || 'No group: choose one');
