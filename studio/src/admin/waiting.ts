// When the "someone is waiting for an answer" pop-up shows, kept apart from the screen so it can be tested.
export type Person = { id: string; name: string; topic: string; createdAt: string; late: boolean; mine: boolean; assigneeName: string | null };
export type Waiting = { enabled: boolean; repeatMinutes: number; total: number; late: boolean; ids: string[]; people: Person[]; community?: Posts };
/** AFCD Community posts nobody checked in time (view: where the oldest one is). */
export type Posts = { total: number; late: boolean; ids: string[]; since: string | null; view: 'review' | 'reported' };
/** "Remind me later": quiet until then, unless someone who was not in the list starts waiting too. */
export type Snooze = { until: number; ids: string[] };

export function isDue(w: Waiting | null, s: Snooze | null, now: number) {
  if (!w?.enabled || !(w.total || w.community?.total)) return false;
  return !s || now >= s.until || idsOf(w).some((id) => !s.ids.includes(id));
}
export const idsOf = (w: Waiting | null) => [...(w?.ids ?? []), ...(w?.community?.ids ?? [])];
export function parseSnooze(raw: string | null): Snooze | null {
  try { const s = JSON.parse(raw ?? 'null'); return s && typeof s.until === 'number' && Array.isArray(s.ids) ? s : null; } catch { return null; }
}
const n = (x: number, one: string) => `${x} ${one}${x === 1 ? '' : 's'}`;
export function waitedFor(since: string, now: number) {
  const h = Math.max(0, Math.floor((now - new Date(since).getTime()) / 3600_000));
  return h < 1 ? 'less than an hour' : h < 48 ? n(h, 'hour') : n(Math.floor(h / 24), 'day');
}
