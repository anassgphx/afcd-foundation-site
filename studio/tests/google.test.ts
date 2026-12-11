// Google in SEO: the client ID and secret saved in Studio, one sign-in for Search Console and Analytics, the Analytics
// report and the website tags. Google is always a stand-in here; no real account, key or network call is used.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';
import { makeApp, addUser, client, fakeRunner, ORIGIN } from './helpers.ts';
import { googleConnections } from '../src/server/db/schema.ts';
import { GA_SCOPE, GSC_SCOPE } from '../src/server/modules/google/client.ts';
import { DEFAULTS } from '../src/server/modules/settings/service.ts';
import { loadSiteSettings, tagMeta } from '../../lib/site-settings.mjs';
import type { BuildRunner } from '../src/server/modules/publish/service.ts';

let h: Awaited<ReturnType<typeof makeApp>>; let closed: unknown = null;
afterEach(async () => { if (h && h !== closed) { closed = h; await h.close(); } });

const ID = '123456789-testclient.apps.googleusercontent.com', SECRET = 'test-secret-not-real';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Stand-in for Google's sign-in, Search Console property list, Analytics Admin API and Analytics Data API. */
function fakeGoogle() {
  const g = { scope: `openid email ${GSC_SCOPE} ${GA_SCOPE}`, email: 'contact@afcdteam.com', revokes: 0, reports: 0, dataError: null as null | [number, unknown], empty: false, token: 0, accountPages: 1, lastReport: null as any };
  const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/token')) {
      g.token++;
      const p = new URLSearchParams(String(init!.body));
      if (p.get('client_id') !== ID || p.get('client_secret') !== SECRET) return json(401, { error: 'invalid_client', error_description: 'The OAuth client was not found.' });
      const idt = ['x', Buffer.from(JSON.stringify({ email: g.email })).toString('base64url'), 'sig'].join('.');
      return json(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: g.scope, token_type: 'Bearer', id_token: idt });
    }
    if (url.endsWith('/revoke')) { g.revokes++; return json(200, {}); }
    if (url.endsWith('/webmasters/v3/sites')) return json(200, { siteEntry: [{ siteUrl: 'sc-domain:afcdfoundation.org', permissionLevel: 'siteOwner' }] });
    if (url.includes('analyticsadmin.googleapis.com/v1beta/accountSummaries')) {
      if (g.accountPages === 2 && !url.includes('pageToken')) return json(200, { accountSummaries: [], nextPageToken: 'p2' });
      return json(200, { accountSummaries: [{ displayName: 'AFCD', propertySummaries: [{ property: 'properties/111', displayName: 'Website' }, { property: 'properties/222', displayName: 'Other' }] }] });
    }
    if (url.includes('/properties/111/dataStreams')) return json(200, { dataStreams: [{ type: 'WEB_DATA_STREAM', webStreamData: { measurementId: 'G-TEST12345', defaultUri: 'https://afcdfoundation.org' } }, { type: 'IOS_APP_DATA_STREAM' }] });
    if (url.includes('/dataStreams')) return json(200, {});
    if (url.includes('analyticsdata.googleapis.com/v1beta/properties/111:batchRunReports')) {
      g.reports++; g.lastReport = JSON.parse(String(init!.body));
      if (g.dataError) return json(...g.dataError);
      if (g.empty) return json(200, { reports: [{}, {}, {}, {}] });
      const row = (d: string[], m: number[]) => ({ dimensionValues: d.map((value) => ({ value })), metricValues: m.map((x) => ({ value: String(x) })) });
      return json(200, { reports: [
        { rows: [row(['20261201'], [5, 6, 20]), row(['20261203'], [7, 9, 30])] },
        { rows: [row(['date_range_0'], [11, 15, 50]), row(['date_range_1'], [4, 5, 9])], metadata: { subjectToThresholding: true } },
        { rows: [row(['/'], [30, 10]), row(['/about'], [20, 6])] },
        { rows: [row(['Organic Search'], [9]), row(['Direct'], [6])] },
      ] });
    }
    return json(404, { error: { message: `fake google: no route ${url}` } });
  }) as typeof fetch;
  return { g, http };
}

let fake: ReturnType<typeof fakeGoogle>;
type C = Awaited<ReturnType<typeof client>>;
async function authorize(c: C, start = '/seo/google/connect') {
  const { body, status } = await c.post(start); if (status !== 200) throw new Error(`connect: ${status} ${body?.error}`);
  const u = new URL(body.url);
  const res = await h.app.request(`/studio/api/seo/google/callback?state=${encodeURIComponent(u.searchParams.get('state')!)}&code=c`, { headers: { Cookie: c.cookie } });
  return { u, location: res.headers.get('location') ?? '' };
}
async function setup(opts: Parameters<typeof makeApp>[0] = {}) {
  fake = fakeGoogle(); h = await makeApp({ googleHttp: fake.http, ...opts });
  await addUser(h.db, 'admin@afcd.test', 'website_admin'); await addUser(h.db, 'seo@afcd.test', 'seo_manager');
  return { admin: await client(h.app, 'admin@afcd.test'), seo: await client(h.app, 'seo@afcd.test') };
}

describe('the Google client saved in Studio', () => {
  it('is saved by administrators only, with format checks, encrypted, and the secret is never shown', async () => {
    const { admin, seo } = await setup();
    expect((await admin.get('/seo/google/status')).body.setup).toMatchObject({ configured: false, source: null, clientId: '', missing: ['Client ID', 'Client secret'] });
    expect((await seo.put('/seo/google/client', { clientId: ID, clientSecret: SECRET })).status).toBe(403);
    for (const bad of [{ clientId: 'me@gmail.test', clientSecret: SECRET }, { clientId: ID, clientSecret: 'x y' }, { clientId: ID }, {}]) expect((await admin.put('/seo/google/client', bad)).status).toBe(422);
    const ok = await admin.put('/seo/google/client', { clientId: `  ${ID} `, clientSecret: SECRET });
    expect(ok.status).toBe(200); expect(ok.body.setup).toMatchObject({ configured: true, source: 'studio', clientId: ID, missing: [] });

    const file = join(h.cfg.dataDir, 'google-settings.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).not.toContain(SECRET);
    const audit = await admin.get('/audit');
    for (const b of [ok.body, (await seo.get('/seo/google/status')).body, audit.body]) expect(JSON.stringify(b)).not.toContain(SECRET);

    // the saved client is the one used with Google
    const { u, location } = await authorize(admin);
    expect(u.searchParams.get('client_id')).toBe(ID); expect(location).toBe('/studio/seo/integrations?gsc=connected');
  });

  it('keeps the secret when only the ID is sent again, asks for a new one with a new ID, and a change needs a new sign-in', async () => {
    const { admin } = await setup();
    await admin.put('/seo/google/client', { clientId: ID, clientSecret: SECRET }); await authorize(admin);
    expect((await admin.put('/seo/google/client', { clientId: ID })).status).toBe(200);
    expect((await admin.get('/seo/google/status')).body.connection.status).toBe('connected');
    const other = '999-other.apps.googleusercontent.com';
    expect((await admin.put('/seo/google/client', { clientId: other })).status).toBe(422);
    expect((await admin.put('/seo/google/client', { clientId: other, clientSecret: SECRET })).status).toBe(200);
    expect((await admin.get('/seo/google/status')).body.connection).toMatchObject({ status: 'error', lastError: expect.stringMatching(/connect again/i) });
  });

  it('can be removed only while nothing is connected, and lets the server’s own values win', async () => {
    const { admin } = await setup();
    await admin.put('/seo/google/client', { clientId: ID, clientSecret: SECRET }); await authorize(admin);
    expect((await admin.raw('DELETE', '/seo/google/client')).status).toBe(409);
    await admin.post('/seo/google/disconnect');
    expect((await admin.raw('DELETE', '/seo/google/client')).body.setup).toMatchObject({ configured: false });
    expect(existsSync(join(h.cfg.dataDir, 'google-settings.json'))).toBe(false);
    await h.close();
    const s2 = await setup({ cfg: { googleClientId: ID, googleClientSecret: SECRET, encryptionKey: randomBytes(32).toString('base64') } });
    expect((await s2.admin.get('/seo/google/status')).body.setup).toMatchObject({ configured: true, source: 'server' });
    expect((await s2.admin.put('/seo/google/client', { clientId: ID, clientSecret: SECRET })).status).toBe(409);
  });

  it('says so when the saved secret can no longer be read', async () => {
    const { admin } = await setup();
    await admin.put('/seo/google/client', { clientId: ID, clientSecret: SECRET });
    h.cfg.encryptionKey = randomBytes(32).toString('base64');
    expect((await admin.get('/seo/google/status')).body.setup).toMatchObject({ configured: false, keyError: expect.stringMatching(/paste it again/i) });
    expect((await admin.post('/seo/google/connect')).status).toBe(409);
  });
});

describe('one sign-in for Search Console and Analytics', () => {
  let admin: C, seo: C;
  beforeEach(async () => { ({ admin, seo } = await setup()); await admin.put('/seo/google/client', { clientId: ID, clientSecret: SECRET }); });

  it('asks for read access to both and accepts either one', async () => {
    const { u } = await authorize(admin);
    expect(u.searchParams.get('scope')).toBe(`openid email ${GSC_SCOPE} ${GA_SCOPE}`);
    expect((await admin.get('/seo/google/status')).body.services).toEqual({ searchConsole: true, analytics: true });
    fake.g.scope = `openid email ${GA_SCOPE}`; await authorize(admin);
    expect((await admin.get('/seo/google/status')).body.services).toEqual({ searchConsole: false, analytics: true });
    expect((await admin.get('/seo/google/properties')).status).toBe(409);
    fake.g.scope = 'openid email';
    expect((await authorize(admin)).location).toMatch(/gsc_error=.*access/);
  });

  it('keeps the chosen properties when the same account signs in again, and clears them for another', async () => {
    await authorize(admin);
    await admin.put('/seo/google/property', { siteUrl: 'sc-domain:afcdfoundation.org' }); await admin.put('/seo/ga/property', { property: 'properties/111' });
    await authorize(admin);
    let s = (await admin.get('/seo/google/status')).body;
    expect([s.connection.property, s.analytics?.property]).toEqual(['sc-domain:afcdfoundation.org', 'properties/111']);
    fake.g.email = 'someone@afcdteam.com'; await authorize(admin);
    s = (await admin.get('/seo/google/status')).body;
    expect([s.connection.property, s.analytics]).toEqual([null, null]);
  });

  it('does not revoke at Google when Google Sheets uses the same account (revoking would cut both)', async () => {
    await authorize(admin);
    const [row] = await h.db.select().from(googleConnections);
    const { id, ...copy } = row; void id;
    await h.db.insert(googleConnections).values({ ...copy, provider: 'sheets' });
    expect((await admin.post('/seo/google/disconnect')).body).toEqual({ revoked: false, shared: true });
    expect(fake.g.revokes).toBe(0);
    // and the other way round: Search Console stays when Sheets is disconnected
    await authorize(admin); await admin.post('/apply/sheets/disconnect');
    expect(fake.g.revokes).toBe(0);
    expect((await admin.post('/seo/google/disconnect')).body).toEqual({ revoked: true });
  });

  it('survives a mistyped secret: the connection stays, and the right secret is enough to repair it', async () => {
    await authorize(admin); await admin.put('/seo/ga/property', { property: 'properties/111' });
    await admin.put('/seo/google/client', { clientId: ID, clientSecret: 'a-wrong-secret' });
    await h.db.update(googleConnections).set({ accessExpiresAt: new Date(0) });
    expect((await seo.get('/seo/ga/report?days=7'))).toMatchObject({ status: 409, body: { error: expect.stringMatching(/client secret/) } });
    expect((await admin.get('/seo/google/status')).body.connection.status).toBe('connected');
    await admin.put('/seo/google/client', { clientId: ID, clientSecret: SECRET });
    expect((await seo.get('/seo/ga/report?days=7')).body.state).toBe('ok');
    await admin.post('/seo/google/disconnect');
    expect((await admin.get('/seo/google/status')).body.analytics).toBeNull();     // nothing left over from the old account
  });

  it('lists Analytics properties, saves one with its measurement ID and refuses others', async () => {
    expect((await admin.get('/seo/ga/properties')).status).toBe(409);               // not connected yet
    await authorize(admin); fake.g.accountPages = 2;
    expect((await seo.get('/seo/ga/properties')).status).toBe(403);
    expect((await admin.get('/seo/ga/properties')).body).toEqual([{ property: 'properties/222', name: 'Other', account: 'AFCD' }, { property: 'properties/111', name: 'Website', account: 'AFCD' }]);
    expect((await seo.put('/seo/ga/property', { property: 'properties/111' })).status).toBe(403);
    expect((await admin.put('/seo/ga/property', { property: 'properties/999' })).status).toBe(422);
    const r = await admin.put('/seo/ga/property', { property: 'properties/111' });
    expect(r.body.analytics).toEqual({ property: 'properties/111', name: 'Website', measurementIds: ['G-TEST12345'] });
  });

  it('reports only what Google returned, marks days before the first visit as unknown, and remembers the answer briefly', async () => {
    expect((await seo.get('/seo/ga/report?days=28')).body).toEqual({ state: 'off' });
    await authorize(admin);
    expect((await seo.get('/seo/ga/report?days=28')).body).toEqual({ state: 'property' });
    await admin.put('/seo/ga/property', { property: 'properties/111' });
    expect((await seo.get('/seo/ga/report?days=30')).status).toBe(422);
    const r = (await seo.get('/seo/ga/report?days=28')).body;
    expect(r).toMatchObject({ state: 'ok', days: 28, totals: { visitors: 11, sessions: 15, views: 50 }, previous: { visitors: 4, sessions: 5, views: 9 }, limited: true,
      pages: [{ key: '/', views: 30, visitors: 10 }, { key: '/about', views: 20, visitors: 6 }], sources: [{ key: 'Organic Search', sessions: 9 }, { key: 'Direct', sessions: 6 }] });
    expect(r.series).toEqual([{ date: '2026-12-01', visitors: 5, sessions: 6, views: 20 }, { date: '2026-12-02', visitors: 0, sessions: 0, views: 0 }, { date: '2026-12-03', visitors: 7, sessions: 9, views: 30 }]);
    expect(fake.g.lastReport.requests[0].dateRanges).toEqual([{ startDate: '28daysAgo', endDate: 'yesterday' }]);
    expect(fake.g.lastReport.requests[1].dateRanges[1]).toEqual({ startDate: '56daysAgo', endDate: '29daysAgo' });
    await seo.get('/seo/ga/report?days=28'); expect(fake.g.reports).toBe(1);
    await seo.get('/seo/ga/report?days=7'); expect(fake.g.reports).toBe(2);
  });

  it('shows an empty report as empty, and Google’s refusals in plain words', async () => {
    await authorize(admin); await admin.put('/seo/ga/property', { property: 'properties/111' });
    fake.g.empty = true;
    expect((await seo.get('/seo/ga/report?days=28')).body).toMatchObject({ state: 'empty' });
    fake.g.empty = false;
    fake.g.dataError = [403, { error: { status: 'PERMISSION_DENIED', message: 'Google Analytics Data API has not been used in project 1 before or it is disabled.' } }];
    expect(await seo.get('/seo/ga/report?days=7')).toMatchObject({ status: 409, body: { error: expect.stringMatching(/Google Analytics Data API.*turned on/) } });
    fake.g.dataError = [403, { error: { status: 'PERMISSION_DENIED', message: 'User does not have sufficient permissions for this property.' } }];
    expect((await seo.get('/seo/ga/report?days=7')).body.error).toMatch(/does not have access/);
    fake.g.dataError = null;
    expect((await seo.get('/seo/ga/report?days=7')).body.state).toBe('ok');           // a failure is never remembered
  });
});

// ---------------------------------------------------------------- website tags
/** Fake build plus the settings marker build.mjs writes on every page. */
const runner: BuildRunner = async (cfg, mode) => {
  const log = await fakeRunner()(cfg, mode);
  const f = join(cfg.siteRoot, 'src/data/site-settings.json');
  if (mode.kind === 'live' && existsSync(f)) {
    const { readdirSync, writeFileSync } = await import('node:fs');
    const rev = JSON.parse(readFileSync(f, 'utf8')).revision;
    for (const p of [...new Set([...readdirSync(cfg.siteRoot).filter((x) => x.endsWith('.html')), 'index.html', '404.html'])])
      writeFileSync(join(cfg.siteRoot, p), `<meta name="studio-settings-rev" content="${rev}">`);
  }
  return log;
};

describe('website tags', () => {
  it('are saved by administrators, checked, and only one of the two is ever written to the website', async () => {
    const { admin, seo } = await setup({ runner });
    expect((await seo.get('/seo/tags')).body).toMatchObject({ saved: { mode: 'analytics', analyticsId: '', gtmId: '' }, live: { mode: 'analytics', analyticsId: '', gtmId: '' }, pending: [] });
    expect((await seo.put('/seo/tags', { mode: 'analytics', analyticsId: 'G-AB12CD34EF', gtmId: '' })).status).toBe(403);
    expect((await admin.put('/seo/tags', { mode: 'analytics', analyticsId: 'UA-1', gtmId: '' })).status).toBe(422);
    expect((await admin.put('/seo/tags', { mode: 'gtm', analyticsId: '', gtmId: 'GTM-"><b>' })).status).toBe(422);
    const r = await admin.put('/seo/tags', { mode: 'gtm', analyticsId: 'g-ab12cd34ef', gtmId: 'gtm-abc1234' });
    expect(r.body).toMatchObject({ saved: { mode: 'gtm', analyticsId: 'G-AB12CD34EF', gtmId: 'GTM-ABC1234' }, live: { analyticsId: '', gtmId: '' } });
    expect(r.body.pending.map((p: any) => p.key).sort()).toEqual(['general.analyticsId', 'general.gtmId', 'general.tagMode']);

    expect((await admin.post('/settings/publish')).status).toBe(200);
    const f = join(h.siteRoot, 'src/data/site-settings.json');
    expect(JSON.parse(readFileSync(f, 'utf8')).site).toMatchObject({ analyticsId: '', gtmId: 'GTM-ABC1234' });
    expect(tagMeta(loadSiteSettings(f))).toEqual(['<meta name="afcd-gtm" content="GTM-ABC1234">']);
    await admin.put('/seo/tags', { mode: 'analytics', analyticsId: 'G-AB12CD34EF', gtmId: 'GTM-ABC1234' }); await admin.post('/settings/publish');
    expect(tagMeta(loadSiteSettings(f))).toEqual(['<meta name="afcd-ga" content="G-AB12CD34EF">']);
    expect((await admin.get('/seo/tags')).body.pending).toEqual([]);
  });

  it('lists every other unpublished setting that would go live with them, and leaves those settings as they are', async () => {
    const { admin } = await setup();
    await admin.put('/settings/general', { ...DEFAULTS.general, siteName: 'Test name' });
    const r = await admin.put('/seo/tags', { mode: 'analytics', analyticsId: 'G-AB12CD34EF', gtmId: '' });
    expect(r.body.pending.map((p: any) => p.key).sort()).toEqual(['general.analyticsId', 'general.siteName']);
    expect((await admin.get('/settings')).body.site.categories.general.draft.siteName).toBe('Test name');
    // the preview build hides the whole site from search engines: the screen must be able to refuse to publish it
    expect(r.body.hidesSite).toBe(true);
    await admin.put('/settings/general', { ...DEFAULTS.general, environment: 'production' });
    expect((await admin.get('/seo/tags')).body.hidesSite).toBe(false);
  });

  it('are published only with exactly the changes that were shown, and never when that would hide the site', async () => {
    const { admin, seo } = await setup({ runner });
    const keys = async () => (await admin.get('/seo/tags')).body.pending.map((p: any) => p.key);
    await admin.put('/seo/tags', { mode: 'analytics', analyticsId: 'G-AB12CD34EF', gtmId: '' });
    expect(await admin.post('/seo/tags/publish', { changes: await keys() })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/hide/) } });
    const g = (await admin.get('/settings')).body.site.categories.general.draft;
    await admin.put('/settings/general', { ...g, environment: 'production' });
    const shown = await keys();
    await admin.put('/settings/general', { ...g, environment: 'production', siteName: 'Changed meanwhile' });
    expect(await admin.post('/seo/tags/publish', { changes: shown })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/changed/) } });
    expect((await seo.post('/seo/tags/publish', { changes: await keys() })).status).toBe(403);
    expect((await admin.post('/seo/tags/publish', { changes: await keys() })).status).toBe(200);
    expect((await admin.get('/seo/tags')).body).toMatchObject({ live: { analyticsId: 'G-AB12CD34EF' }, pending: [] });
  });

  it('never writes both tags, even from an odd settings file', () => {
    const S = { ...loadSiteSettings(null), analyticsId: 'G-AB12CD34EF', gtmId: 'GTM-ABC1234' } as never;
    expect(tagMeta(S)).toHaveLength(1);
    expect(tagMeta(null)).toEqual([]);
  });
});

/** Runs the consent part of assets/main.js in a tiny stand-in for a browser page. */
function page(meta: Record<string, string>, stored: string | null = null) {
  const src = readFileSync(new URL('../../assets/main.js', import.meta.url), 'utf8');
  const from = src.indexOf('/* ---------- Google Analytics'); const code = src.slice(from, src.indexOf('})();', from) + 5);
  const scripts: string[] = []; let click: ((e: unknown) => void) | null = null; const store: Record<string, string> = stored ? { 'afcd.consent': stored } : {};
  const el = (tag: string) => ({ tag, src: '', setAttribute() {}, remove() {}, addEventListener: (_: string, f: any) => { if (tag === 'div') click = f; } });
  let bars = 0, reloaded = false;
  const ctx: any = { location: { hostname: 'afcdfoundation.org', reload: () => { reloaded = true; } }, encodeURIComponent, Date,
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
    document: { cookie: '', querySelector: (s: string) => { const n = s.match(/meta\[name="([^"]+)"\]/)?.[1]; return n && meta[n] ? { content: meta[n] } : null; },
      createElement: el, head: { appendChild: (s: any) => scripts.push(s.src) }, body: { appendChild: () => { bars++; } } } };
  ctx.window = ctx; runInContext(code, createContext(ctx));
  return { scripts, get bars() { return bars; }, get reloaded() { return reloaded; }, store, data: () => JSON.parse(JSON.stringify((ctx.dataLayer ?? []).map((a: any) => a.length === undefined ? a : Array.from(a)))),
    choose: (v: string) => click!({ target: { closest: () => ({ getAttribute: () => v }) } }) };
}

describe('the website asks before any tag loads', () => {
  for (const [name, id, src] of [['afcd-ga', 'G-AB12CD34EF', 'gtag/js?id=G-AB12CD34EF'], ['afcd-gtm', 'GTM-ABC1234', 'gtm.js?id=GTM-ABC1234']]) {
    it(`${name}: nothing before Accept, then one script with advertising kept off`, () => {
      const p = page({ [name]: id });
      expect(p.scripts).toEqual([]); expect(p.bars).toBe(1);
      p.choose('granted');
      expect(p.scripts).toEqual([`https://www.googletagmanager.com/${src}`]);
      expect(p.data()[0]).toEqual(['consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'granted' }]);
      const no = page({ [name]: id }); no.choose('denied'); expect(no.scripts).toEqual([]);
      expect(page({ [name]: id }, 'denied').scripts).toEqual([]);
      expect(page({ [name]: id }, 'granted').scripts).toHaveLength(1);
    });
  }
  it('loads nothing and asks nothing when no tag is set or the ID is malformed, and only one when both are', () => {
    for (const m of <Record<string, string>[]>[{}, { 'afcd-gtm': 'GTM-"x' }, { 'afcd-ga': 'UA-1' }]) { const p = page(m, 'granted'); expect(p.scripts).toEqual([]); expect(p.bars).toBe(0); }
    expect(page({ 'afcd-ga': 'G-AB12CD34EF', 'afcd-gtm': 'GTM-ABC1234' }, 'granted').scripts).toHaveLength(1);
  });
});
