// AFCD Community: topics, kinds and the rules for text people send. Keys are stored; labels are shown (French and
// Arabic: lib/i18n-apply.mjs → COMMUNITY_STRINGS).
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { formSettings } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { ipSalt } from '../forms/service.ts';

export const KIND_KEYS = ['question', 'idea', 'experience'] as const;
export type Kind = (typeof KIND_KEYS)[number];
export const KIND_LABEL: Record<Kind, string> = { question: 'Question', idea: 'Idea', experience: 'Experience' };
export const REASON_KEYS = ['rude', 'spam', 'private', 'false', 'other'] as const;
export const REASON_LABEL: Record<(typeof REASON_KEYS)[number], string> = { rude: 'Rude or hateful', spam: 'Advertising or spam', private: 'Shows private details', false: 'Wrong information', other: 'Something else' };
/** The youngest age to post. */
export const MIN_AGE = 16;

const strip = (v: string) => v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B\u202A-\u202E\u2060-\u2069\uFEFF]/g, '');
export const text = (min: number, max: number, short: string, long: string) => z.string().transform((v) => strip(v).replace(/\n{3,}/g, '\n\n').trim()).pipe(z.string().min(min, short).max(max, long));
export const oneLine = (min: number, max: number, short: string, long: string) => z.string().transform((v) => strip(v).replace(/\s+/g, ' ').trim()).pipe(z.string().min(min, short).max(max, long));
export const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;
export const fields = {
  kind: z.enum(KIND_KEYS, { message: 'Choose what it is.' }), topic: z.string().regex(/^[a-z0-9-]{1,40}$/, 'Choose a topic.'), space: z.string().uuid('Choose a space.').nullable().optional().default(null),
  title: oneLine(12, 140, 'Write a title of at least 12 characters.', 'Keep the title under 140 characters.'),
  body: text(10, 2000, 'Write a little more, so others can understand you.', 'Keep it under 2,000 characters.'),
  reply: text(2, 2000, 'Write a reply first.', 'Keep it under 2,000 characters.'),
  team: text(2, 4000, 'Write a reply first.', 'Keep it under 4,000 characters.'),
};
export function parse<S extends z.ZodTypeAny>(s: S, raw: unknown): z.infer<S> {
  const r = s.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Some fields need attention.', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
}
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** Hash of a short secret (the email code), useless without the server's own salt. */
export const peppered = (cfg: Config, s: string) => sha(`${ipSalt(cfg)}:community:${s}`);

/** hidden: no page on the website (the state after an update, until the team opens it) · open · paused: read only. */
export type State = 'hidden' | 'open' | 'paused';
export async function stateOf(db: DB): Promise<State> {
  const [s] = await db.select({ on: formSettings.enabled }).from(formSettings).where(eq(formSettings.key, 'community'));
  return !s ? 'hidden' : s.on ? 'open' : 'paused';
}
export async function mustBeOpen(db: DB) {
  if (await stateOf(db) !== 'open') throw new AppError(503, 'The community is not taking new posts right now.');
}

/** Does the community ask for an account? Off until the team turns it on. A discussion can have its own setting. */
export const ACCOUNTS_KEY = 'community_accounts';
export async function accountsOn(db: DB) {
  const [s] = await db.select({ on: formSettings.enabled }).from(formSettings).where(eq(formSettings.key, ACCOUNTS_KEY)); return !!s?.on;
}
/** Can people follow by email (discussions, topics, spaces, the weekly summary)? Off until the team turns it on. */
export const FOLLOW_KEY = 'community_follow';
export async function followOn(db: DB) {
  const [s] = await db.select({ on: formSettings.enabled }).from(formSettings).where(eq(formSettings.key, FOLLOW_KEY)); return !!s?.on;
}
