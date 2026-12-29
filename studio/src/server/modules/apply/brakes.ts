// The brakes on automatic emails, per call: pause everything, the hours they may leave, weekends, and a daily maximum.
// Read when rules queue emails (rules.ts) and again when each one is about to leave (messages.ts).
import { eq } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import { applyMailSettings } from '../../db/schema.ts';
import { utcToLocal } from './time.ts';

const HOUR = 3600_000;
export type Brakes = { paused: boolean; fromHour: number; toHour: number; weekends: boolean; dailyMax: number };
const BRAKES: Brakes = { paused: false, fromHour: 9, toHour: 19, weekends: true, dailyMax: 100 };
export async function brakes(db: DB, callId: string): Promise<Brakes> {
  const [s] = await db.select().from(applyMailSettings).where(eq(applyMailSettings.callId, callId));
  return s ? { paused: s.paused, fromHour: s.fromHour, toHour: s.toHour, weekends: s.weekends, dailyMax: s.dailyMax } : { ...BRAKES };
}
export function inHours(b: Brakes, tz: string, at: Date) {
  const l = utcToLocal(at, tz), h = Number(l.slice(11, 13)), day = new Date(`${l.slice(0, 10)}T12:00:00Z`).getUTCDay();
  return h >= b.fromHour && h < b.toHour && (b.weekends || (day !== 0 && day !== 6));
}
/** The first moment from `at` on when an automatic email may leave. */
export function nextAllowed(b: Brakes, tz: string, at: Date) {
  if (inHours(b, tz, at)) return at;
  let t = Math.ceil(at.getTime() / HOUR) * HOUR;
  for (let i = 0; i < 24 * 8 && !inHours(b, tz, new Date(t)); i++) t += HOUR;
  return new Date(t);
}
/** When the last of `n` emails that are due at `at` can leave, with the hours, weekends and the daily maximum. */
export function lastAllowed(b: Brakes, tz: string, at: Date, n: number) {
  let t = nextAllowed(b, tz, at);
  for (let left = n - b.dailyMax; left > 0; left -= b.dailyMax) t = nextAllowed(b, tz, new Date(t.getTime() + 24 * HOUR));
  return t;
}
