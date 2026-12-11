// Google Analytics 4 for SEO: the property choice and one visitor report, read with the same Google sign-in as Search
// Console. Numbers come straight from Google and are kept in memory for 15 minutes; nothing is stored or estimated.
// A day Google leaves out between two days it reports had no visits, so it is shown as 0; days outside are not shown.
import { eq } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { seoSettings } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { accessToken, connection } from './gsc.ts';
import * as G from './client.ts';
import { PermanentError } from '../jobs/service.ts';

const ROW = 'ga4:property';
export const DAYS = [7, 28, 90] as const;
export type Choice = { property: string; name: string; measurementIds: string[] };

const granted = (c: { scopes: string } | null) => !!c?.scopes.split(' ').includes(G.GA_SCOPE);
export async function choice(db: DB): Promise<Choice | null> {
  const [r] = await db.select().from(seoSettings).where(eq(seoSettings.key, ROW));
  return (r?.published as Choice | null) ?? null;
}

/** Google's refusals in words an administrator can act on. */
function plain(e: unknown): never {
  if (e instanceof AppError) throw e;
  if (e instanceof PermanentError) throw new AppError(409, e.message);
  if (!(e instanceof G.GoogleError)) throw e;
  const api = e.message.match(/Google Analytics (Data|Admin) API/)?.[0];
  if (e.status === 403 && /has not been used|disabled/i.test(e.message)) throw new AppError(409, `The ${api ?? 'Google Analytics API'} is not turned on in AFCD’s Google Cloud project. Turn it on there, wait a minute and try again.`);
  if (e.status === 403) throw new AppError(409, 'The connected Google account does not have access to this Analytics property.');
  if (e.retry) throw new AppError(503, 'Google Analytics is not answering right now. Try again in a few minutes.');
  throw new AppError(409, `Google Analytics answered: ${e.message}`);
}
async function token(db: DB, cfg: Config, http: G.Http) {
  const c = await connection(db);
  if (!c) throw new AppError(409, 'Connect Google first.');
  if (!granted(c)) throw new AppError(409, 'Google Analytics access was not given. Connect again and allow it.');
  return accessToken(db, cfg, http);
}

export async function listProperties(db: DB, cfg: Config, http: G.Http) {
  try { return (await G.gaProperties(http, await token(db, cfg, http))).sort((a, b) => a.name.localeCompare(b.name)); } catch (e) { plain(e); }
}

export async function chooseProperty(db: DB, cfg: Config, http: G.Http, actor: NonNullable<Actor>, property: string) {
  const p = (await listProperties(db, cfg, http)).find((x) => x.property === property);
  if (!p) throw new AppError(422, 'This property is not in the connected Google account.');
  let measurementIds: string[] = [];
  try { measurementIds = await G.gaMeasurementIds(http, await token(db, cfg, http), p.property); } catch (e) { plain(e); }
  const published: Choice = { property: p.property, name: p.name, measurementIds };
  await db.insert(seoSettings).values({ key: ROW, published, status: 'published', updatedBy: actor.id })
    .onConflictDoUpdate({ target: seoSettings.key, set: { published, updatedBy: actor.id, updatedAt: new Date() } });
  await audit(db, actor, 'ga4.property', { type: 'google', id: 'ga4' }, `Analytics property: ${p.name} (${p.property})`);
}

// ---------------------------------------------------------------- the report
type Nums = { visitors: number; sessions: number; views: number };
export type Report = { state: 'ok' | 'empty'; property: string; days: number; at: string; totals: Nums; previous: Nums | null; series: (Nums & { date: string })[];
  pages: { key: string; views: number; visitors: number }[]; sources: { key: string; sessions: number }[]; limited: boolean };
const cache = new WeakMap<object, Map<string, { until: number; report: Report }>>();
const TTL = 15 * 60_000;
const M = (...names: string[]) => names.map((name) => ({ name }));
const METRICS = M('activeUsers', 'sessions', 'screenPageViews');
const nums = (r: G.GaRow): Nums => { const [visitors, sessions, views] = (r.metricValues ?? []).map((v) => Number(v.value) || 0); return { visitors: visitors ?? 0, sessions: sessions ?? 0, views: views ?? 0 }; };
const next = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Visitors for the last `days` full days (Google counts days in the property's own time zone). */
export async function report(db: DB, cfg: Config, http: G.Http, days: number, now = Date.now()): Promise<Report | { state: 'off' | 'access' | 'property' }> {
  const c = await connection(db);
  if (!c) return { state: 'off' };
  if (!granted(c)) return { state: 'access' };
  const p = await choice(db);
  if (!p) return { state: 'property' };
  const store = cache.get(db) ?? new Map(); cache.set(db, store);
  const key = `${c.accountEmail}|${p.property}|${days}`; const hit = store.get(key);
  if (hit && hit.until > now && c.status === 'connected') return hit.report;
  const range = { startDate: `${days}daysAgo`, endDate: 'yesterday' };
  const top = (dimension: string, metrics: { name: string }[], limit: number) => ({ dateRanges: [range], dimensions: M(dimension), metrics, limit, orderBys: [{ metric: { metricName: metrics[0].name }, desc: true }] });
  let reports: G.GaReport[];
  try {
    reports = await G.gaReports(http, await token(db, cfg, http), p.property, [
      { dateRanges: [range], dimensions: M('date'), metrics: METRICS, limit: 100, orderBys: [{ dimension: { dimensionName: 'date' } }] },
      { dateRanges: [range, { startDate: `${days * 2}daysAgo`, endDate: `${days + 1}daysAgo` }], metrics: METRICS },
      top('pagePath', M('screenPageViews', 'activeUsers'), 10),
      top('sessionDefaultChannelGroup', M('sessions'), 10),
    ]);
  } catch (e) { plain(e); }
  const [daily, totals, pages, sources] = [0, 1, 2, 3].map((i) => reports[i]?.rows ?? []);
  const dim = (r: G.GaRow) => r.dimensionValues?.[0]?.value ?? '';
  const byDay = new Map(daily.map((r) => [dim(r).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3'), nums(r)]));
  const known = [...byDay.keys()].sort(); const series: Report['series'] = [];
  if (known.length) for (let d = known[0]; d <= known.at(-1)!; d = next(d)) series.push({ date: d, ...(byDay.get(d) ?? { visitors: 0, sessions: 0, views: 0 }) });
  const total = (name: string) => { const r = totals.find((x) => dim(x) === name); return r ? nums(r) : null; };
  const out: Report = {
    state: series.length ? 'ok' : 'empty', property: p.name, days, at: new Date(now).toISOString(),
    totals: total('date_range_0') ?? { visitors: 0, sessions: 0, views: 0 }, previous: total('date_range_1'), series,
    pages: pages.map((r) => ({ key: dim(r), views: Number(r.metricValues?.[0]?.value) || 0, visitors: Number(r.metricValues?.[1]?.value) || 0 })),
    sources: sources.map((r) => ({ key: dim(r), sessions: Number(r.metricValues?.[0]?.value) || 0 })),
    limited: reports.some((r) => !!r?.metadata?.subjectToThresholding),
  };
  // an empty answer is not remembered: the first visits should show as soon as Google has them
  if (out.state === 'ok') store.set(key, { until: now + TTL, report: out });
  return out;
}
