// Google APIs used by SEO Pro, called with the official REST endpoints (no SDK needed for these few calls).
// `http` is injectable so tests can stand in for Google; production uses the global fetch.
// Docs: OAuth 2.0 for web server apps (PKCE), Search Console API v1/v3 (sites, searchAnalytics.query, urlInspection).
import type { Config } from '../../config.ts';
import { googleClient } from './settings.ts';

export type Http = typeof fetch;
export const GSC_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
export const GA_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
// read-only Search Console and Analytics access, plus the account email shown on the connection card
export const GSC_SCOPES = ['openid', 'email', GSC_SCOPE, GA_SCOPE];
// Google Sheets for AFCD Apply: only the files Studio itself creates (drive.file), never the rest of the Drive
export const SHEETS_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const SHEETS_SCOPES = ['openid', 'email', SHEETS_SCOPE];

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const WM = 'https://www.googleapis.com/webmasters/v3';
const INSPECT = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';

/** A failed Google call. `retry` marks rate limits and server errors (worth retrying later); `reauth` means the grant is gone. */
export class GoogleError extends Error {
  constructor(public status: number, public reason: string, message: string, public retry = status === 429 || status >= 500, public reauth = false) { super(message); }
}

async function call<T>(http: Http, url: string, init: RequestInit): Promise<T> {
  let res: Response;
  try { res = await http(url, { ...init, signal: AbortSignal.timeout(30_000) }); }
  catch (e) { throw new GoogleError(0, 'network', `Could not reach Google: ${(e as Error).message}`, true); }
  const text = await res.text();
  let body: any = null; try { body = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const reason = body?.error?.status ?? body?.error ?? `http_${res.status}`;
    const msg = body?.error_description ?? body?.error?.message ?? `Google answered ${res.status}.`;
    throw new GoogleError(res.status, String(reason), String(msg), undefined, reason === 'invalid_grant' || res.status === 401 && /invalid_grant|revoked/i.test(msg));
  }
  return body as T;
}

export function authUrl(cfg: Config, state: string, challenge: string, scopes: string[] = GSC_SCOPES) {
  const q = new URLSearchParams({
    client_id: googleClient(cfg).clientId, redirect_uri: cfg.googleRedirectUri, response_type: 'code', scope: scopes.join(' '),
    state, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true',
  });
  return `${AUTH}?${q}`;
}

export type TokenSet = { access_token: string; expires_in: number; refresh_token?: string; scope?: string; id_token?: string; token_type: string };
const form = (o: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });

const clientFields = (cfg: Config) => { const c = googleClient(cfg); return { client_id: c.clientId, client_secret: c.clientSecret }; };
export const exchangeCode = (http: Http, cfg: Config, code: string, verifier: string) =>
  call<TokenSet>(http, TOKEN, form({ code, code_verifier: verifier, ...clientFields(cfg), redirect_uri: cfg.googleRedirectUri, grant_type: 'authorization_code' }));
export const refreshAccess = (http: Http, cfg: Config, refreshToken: string) =>
  call<TokenSet>(http, TOKEN, form({ refresh_token: refreshToken, ...clientFields(cfg), grant_type: 'refresh_token' }));
export const revoke = (http: Http, token: string) => call<unknown>(http, REVOKE, form({ token }));

/** Email from the ID token Google returned directly to us over TLS (not used for any authorization decision). */
export function idTokenEmail(idToken?: string) {
  if (!idToken) return null;
  try { const p = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8')); return typeof p.email === 'string' ? p.email : null; } catch { return null; }
}

const auth = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
export type Site = { siteUrl: string; permissionLevel: string };
export const listSites = async (http: Http, token: string) => (await call<{ siteEntry?: Site[] }>(http, `${WM}/sites`, { headers: auth(token) })).siteEntry ?? [];

export type SaRow = { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number };
export type SaRequest = { startDate: string; endDate: string; dimensions: string[]; type?: string; rowLimit?: number; startRow?: number; dataState?: 'final' | 'all'; aggregationType?: string };
export const searchAnalytics = async (http: Http, token: string, site: string, body: SaRequest) =>
  (await call<{ rows?: SaRow[]; responseAggregationType?: string }>(http, `${WM}/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers: auth(token), body: JSON.stringify(body) })).rows ?? [];

export type InspectResult = { inspectionResult?: { inspectionResultLink?: string; indexStatusResult?: Record<string, any> } };
export const inspectUrl = (http: Http, token: string, site: string, url: string) =>
  call<InspectResult>(http, INSPECT, { method: 'POST', headers: auth(token), body: JSON.stringify({ inspectionUrl: url, siteUrl: site, languageCode: 'en' }) });

// ---------------------------------------------------------------- Google Analytics 4 (Admin API: which properties; Data API: numbers)
const GA_ADMIN = 'https://analyticsadmin.googleapis.com/v1beta';
const GA_DATA = 'https://analyticsdata.googleapis.com/v1beta';
async function pages<T extends { nextPageToken?: string }>(http: Http, token: string, url: string) {
  const out: T[] = [];
  for (let pageToken = ''; out.length < 20;) {
    const r = await call<T>(http, `${url}?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { headers: auth(token) });
    out.push(r); pageToken = r?.nextPageToken ?? ''; if (!pageToken) break;
  }
  return out;
}
type GaAccounts = { accountSummaries?: { displayName?: string; propertySummaries?: { property: string; displayName?: string }[] }[]; nextPageToken?: string };
export const gaProperties = async (http: Http, token: string) => (await pages<GaAccounts>(http, token, `${GA_ADMIN}/accountSummaries`))
  .flatMap((p) => p.accountSummaries ?? []).flatMap((a) => (a.propertySummaries ?? []).map((p) => ({ property: p.property, name: p.displayName ?? p.property, account: a.displayName ?? '' })));
type GaStreams = { dataStreams?: { webStreamData?: { measurementId?: string } }[]; nextPageToken?: string };
/** The G-… IDs of a property's website streams. */
export const gaMeasurementIds = async (http: Http, token: string, property: string) => (await pages<GaStreams>(http, token, `${GA_ADMIN}/${property}/dataStreams`))
  .flatMap((p) => p.dataStreams ?? []).flatMap((s) => s.webStreamData?.measurementId ?? []);
export type GaRow = { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] };
export type GaReport = { rows?: GaRow[]; metadata?: { subjectToThresholding?: boolean } };
export const gaReports = async (http: Http, token: string, property: string, requests: unknown[]) =>
  (await call<{ reports?: GaReport[] }>(http, `${GA_DATA}/${property}:batchRunReports`, { method: 'POST', headers: auth(token), body: JSON.stringify({ requests }) })).reports ?? [];

// ---------------------------------------------------------------- Google Sheets (AFCD Apply)
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
export const createSpreadsheet = (http: Http, token: string, title: string, tab: string) =>
  call<{ spreadsheetId: string; spreadsheetUrl: string; sheets?: { properties: { sheetId: number; title: string } }[] }>(http, SHEETS, { method: 'POST', headers: auth(token),
    body: JSON.stringify({ properties: { title }, sheets: [{ properties: { title: tab, gridProperties: { frozenRowCount: 1 } } }] }) });
export const clearValues = (http: Http, token: string, id: string, range: string) =>
  call<unknown>(http, `${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}:clear`, { method: 'POST', headers: auth(token), body: '{}' });
/** RAW input: Google stores the values as typed, so nothing an applicant wrote is ever run as a formula. */
export const updateValues = (http: Http, token: string, id: string, range: string, values: (string | number)[][]) =>
  call<{ updatedRows?: number }>(http, `${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { method: 'PUT', headers: auth(token), body: JSON.stringify({ range, majorDimension: 'ROWS', values }) });
