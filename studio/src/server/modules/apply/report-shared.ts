// AFCD Apply → pieces of a call's report shared by the server (Excel) and Studio (PDF, Word): no database, no DOM.
import type { QuestionStats } from './analytics.ts';

/** Chart colours for categories, validated for colour-blind separation; single-series charts use the first. */
export const REPORT_SERIES = ['#257DE0', '#F47230', '#00B894', '#F2A600', '#EE7FAC', '#008A17', '#6A4CE2', '#EC4647'];
export const QUESTION_KIND: Record<string, string> = { bars: 'Choice', histogram: 'Number', months: 'Date', top: 'Short answer', count: 'Written / file' };
/** The rows a question's chart is drawn from: label, count, share. */
export function questionRows(q: QuestionStats): { label: string; n: number }[] {
  if (q.chart === 'bars') return [...q.buckets.map((b) => ({ label: b.label, n: b.n })), ...(q.other ? [{ label: 'Other answers', n: q.other }] : [])];
  if (q.chart === 'histogram') return q.bins.map((b) => ({ label: b.from === b.to ? String(b.from) : `${+b.from.toFixed(1)} to ${+b.to.toFixed(1)}`, n: b.n }));
  if (q.chart === 'months') return q.months.map((m) => ({ label: new Date(`${m.month}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }), n: m.n }));
  if (q.chart === 'top') return q.top.map((t) => ({ label: t.value, n: t.n }));
  return [];
}
/** Every day from the first application to the last, days without one included (so a chart shows the gaps). */
export function everyDay(days: { day: string; n: number }[]) {
  if (!days.length) return [];
  const by = new Map(days.map((x) => [x.day, x.n])); const out: { day: string; n: number }[] = [];
  const end = Date.parse(`${days[days.length - 1].day}T12:00:00Z`);
  for (let t = Date.parse(`${days[0].day}T12:00:00Z`), i = 0; t <= end && i < 800; t += 864e5, i++) { const k = new Date(t).toISOString().slice(0, 10); out.push({ day: k, n: by.get(k) ?? 0 }); }
  return out;
}

