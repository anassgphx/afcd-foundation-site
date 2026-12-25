// When the "someone is waiting for an answer" pop-up shows, kept apart from the screen so it can be tested.
export type Person = { id: string; name: string; topic: string; preview: string; createdAt: string; late: boolean; mine: boolean; assigneeName: string | null };
export type Waiting = { enabled: boolean; repeatMinutes: number; total: number; late: boolean; ids: string[]; people: Person[] };
/** "Remind me later": quiet until then, unless someone who was not in the list starts waiting too. */
export type Snooze = { until: number; ids: string[] };

export function isDue(w: Waiting | null, s: Snooze | null, now: number) {
  if (!w?.enabled || !w.total) return false;
  return !s || now >= s.until || w.ids.some((id) => !s.ids.includes(id));
}
export function parseSnooze(raw: string | null): Snooze | null {
  try { const s = JSON.parse(raw ?? 'null'); return s && typeof s.until === 'number' && Array.isArray(s.ids) ? s : null; } catch { return null; }
}
/** 9:00 the next day, on this computer's clock. */
export function tomorrowMorning(now: number) { const d = new Date(now); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); }
const n = (x: number, one: string) => `${x} ${one}${x === 1 ? '' : 's'}`;
export function waitedFor(since: string, now: number) {
  const h = Math.max(0, Math.floor((now - new Date(since).getTime()) / 3600_000));
  return h < 1 ? 'less than an hour' : h < 48 ? n(h, 'hour') : n(Math.floor(h / 24), 'day');
}
export const every = (minutes: number) => (minutes < 60 ? n(minutes, 'minute') : minutes < 1440 ? n(minutes / 60, 'hour') : n(minutes / 1440, 'day'));
export const headline = (total: number) => (total === 1 ? '1 person is waiting for your answer' : `${total} people are waiting for your answer`);
