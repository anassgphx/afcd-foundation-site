// AFCD Apply → Google Sheets. One Google account is connected for Studio (scope drive.file: Studio can only see and
// change the spreadsheets it created itself). A call can be linked to a new spreadsheet; Studio then rewrites its
// "Applications" tab whenever the applications changed (checked every few minutes, or "Sync now"). Sensitive answers are
// never sent. Unlinking stops the updates and leaves the spreadsheet in Drive. Tokens are encrypted at rest.
import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, isNull, lt } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyFormVersions, applySheets, applySubmissions, googleConnections, oauthStates } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { decrypt, encrypt, pkce, storedKey } from '../google/crypto.ts';
import * as G from '../google/client.ts';
import { need, setup, sharedGrant } from '../google/settings.ts';
import { PermanentError } from '../jobs/service.ts';
import type { Field, FormDef } from './engine.ts';
import { answer } from './export.ts';
import { columnsFor } from './responses.ts';
import { ELIGIBILITY_STATES, STAGES } from './stages.ts';

type Me = NonNullable<Actor>;
const P = 'sheets';
const TAB = 'Applications';
const MAX_ROWS = 20000;
const key = storedKey;

export async function connection(db: DB) { return (await db.select().from(googleConnections).where(eq(googleConnections.provider, P)))[0] ?? null; }

/** What Studio may show: whether Google is set up, the connected account, and each linked call. Never a token. */
export async function status(db: DB, cfg: Config, calls: string[] | null = null) {
  const c = await connection(db);
  const links = await db.select({ callId: applySheets.callId, url: applySheets.url, status: applySheets.status, rows: applySheets.rows, lastSyncedAt: applySheets.lastSyncedAt, lastError: applySheets.lastError }).from(applySheets);
  return { setup: setup(cfg), connection: c && { status: c.status, accountEmail: c.accountEmail, connectedAt: c.connectedAt, lastError: c.lastError },
    links: calls === null ? links : links.filter((l) => calls.includes(l.callId)) };
}

// ---------------------------------------------------------------- connecting the Google account
export async function startConnect(db: DB, cfg: Config, me: Me) {
  need(cfg);
  await db.delete(oauthStates).where(lt(oauthStates.createdAt, new Date(Date.now() - 10 * 60_000)));
  const state = randomBytes(24).toString('base64url'); const { verifier, challenge } = pkce();
  await db.insert(oauthStates).values({ state, provider: P, codeVerifierEnc: encrypt(key(cfg), verifier), userId: me.id });
  return { url: G.authUrl(cfg, state, challenge, G.SHEETS_SCOPES) };
}

/** Which flow a Google redirect belongs to (the same redirect address serves Search Console and Sheets). */
export async function flowOf(db: DB, state?: string) {
  if (!state) return null;
  return (await db.select({ provider: oauthStates.provider }).from(oauthStates).where(eq(oauthStates.state, state)))[0]?.provider ?? null;
}

export async function finishConnect(db: DB, cfg: Config, http: G.Http, me: Me, q: { state?: string; code?: string; error?: string }) {
  need(cfg);
  const [st] = q.state ? await db.delete(oauthStates).where(eq(oauthStates.state, q.state)).returning() : [];
  if (!st || st.provider !== P || st.userId !== me.id || Date.now() - st.createdAt.getTime() > 10 * 60_000) throw new AppError(400, 'This Google sign-in link is not valid any more. Start again from Studio.');
  if (q.error) throw new AppError(400, q.error === 'access_denied' ? 'Google access was not granted, so nothing was connected.' : `Google returned an error: ${q.error}`);
  if (!q.code) throw new AppError(400, 'Google did not return an authorization code.');
  const tok = await G.exchangeCode(http, cfg, q.code, decrypt(key(cfg), st.codeVerifierEnc)).catch((e: G.GoogleError) => { throw new AppError(400, `Google did not accept the sign-in: ${e.message}`); });
  if (!tok.refresh_token) throw new AppError(400, 'Google did not return offline access. Remove AFCD Studio from your Google account’s third-party access, then connect again.');
  if (!(tok.scope ?? '').split(' ').includes(G.SHEETS_SCOPE)) throw new AppError(400, 'Access to the files Studio creates was not granted. Connect again and allow it.');
  const k = key(cfg), now = new Date();
  const row = { status: 'connected', accountEmail: G.idTokenEmail(tok.id_token), scopes: tok.scope ?? '', refreshTokenEnc: encrypt(k, tok.refresh_token),
    accessTokenEnc: encrypt(k, tok.access_token), accessExpiresAt: new Date(now.getTime() + (tok.expires_in - 60) * 1000), connectedBy: me.id, connectedAt: now, lastError: null, updatedAt: now };
  const cur = await connection(db);
  if (cur) await db.update(googleConnections).set(row).where(eq(googleConnections.id, cur.id));
  else await db.insert(googleConnections).values({ provider: P, ...row });
  await audit(db, me, 'apply.sheets.connect', { type: 'google', id: P }, `Connected Google Sheets${row.accountEmail ? ` as ${row.accountEmail}` : ''}`);
}

export async function disconnect(db: DB, cfg: Config, http: G.Http, me: Me) {
  const c = await connection(db);
  if (!c) return { ok: true };
  // SEO may use the same Google account: revoking at Google would cut that connection too
  if (!(await sharedGrant(db, c))) try { await G.revoke(http, decrypt(key(cfg), c.refreshTokenEnc)); } catch { /* already revoked on Google's side */ }
  await db.delete(googleConnections).where(eq(googleConnections.id, c.id));
  await audit(db, me, 'apply.sheets.disconnect', { type: 'google', id: P }, 'Disconnected Google Sheets (linked spreadsheets stay in Drive and stop updating)');
  return { ok: true };
}

async function accessToken(db: DB, cfg: Config, http: G.Http) {
  need(cfg); const c = await connection(db);
  if (!c) throw new PermanentError('Google Sheets is not connected.');
  if (c.status !== 'connected') throw new PermanentError('Google Sheets access stopped working. Connect it again.');
  const k = key(cfg);
  if (c.accessTokenEnc && c.accessExpiresAt && c.accessExpiresAt.getTime() > Date.now()) return decrypt(k, c.accessTokenEnc);
  try {
    const t = await G.refreshAccess(http, cfg, decrypt(k, c.refreshTokenEnc));
    await db.update(googleConnections).set({ accessTokenEnc: encrypt(k, t.access_token), accessExpiresAt: new Date(Date.now() + (t.expires_in - 60) * 1000), updatedAt: new Date() }).where(eq(googleConnections.id, c.id));
    return t.access_token;
  } catch (e) {
    const g = e as G.GoogleError;
    // the client ID or secret is wrong: the sign-in itself is fine, so it is kept for when they are corrected
    if (!g.reauth && (g.status === 400 || g.status === 401)) throw new PermanentError('Google did not accept the client ID or client secret. An administrator checks them in SEO → Integrations.');
    if (g.reauth) {
      await db.update(googleConnections).set({ status: 'error', lastError: 'Google refused the stored access (revoked or expired). Connect Google Sheets again.', accessTokenEnc: null, updatedAt: new Date() }).where(eq(googleConnections.id, c.id));
      throw new PermanentError('Google refused the stored access. Connect Google Sheets again.');
    }
    throw e;
  }
}

// ---------------------------------------------------------------- the rows
const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
function local(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
/** Header and rows as the sheet shows them: the application's own columns, then every question that is not sensitive
 *  (answers as labels, in each applicant's form version), newest first. */
export async function sheetValues(db: DB, callId: string) {
  const [call] = await db.select().from(applyCalls).where(eq(applyCalls.id, callId));
  if (!call) throw new AppError(404, 'Call not found.');
  const cols = (await columnsFor(db, callId)).filter((c) => !c.system && !c.sensitive);
  const subs = await db.select().from(applySubmissions).where(and(eq(applySubmissions.callId, callId), isNull(applySubmissions.deletedAt))).orderBy(asc(applySubmissions.submittedAt)).limit(MAX_ROWS + 1);
  if (subs.length > MAX_ROWS) throw new PermanentError(`More than ${MAX_ROWS} applications: too many for one sheet.`);
  const versions = subs.length ? await db.select({ id: applyFormVersions.id, definition: applyFormVersions.definition }).from(applyFormVersions).where(eq(applyFormVersions.callId, callId)) : [];
  const fieldOf = new Map(versions.map((v) => [v.id, new Map((v.definition as FormDef).pages.flatMap((p) => p.fields).map((f) => [f.id, f]))]));
  const head = ['Reference', 'Name', 'Email', 'Stage', 'Eligibility', `Submitted (${call.timeZone})`, 'Language', 'Score', ...cols.map((c) => c.label)];
  const rows = subs.reverse().map((s) => [s.reference, s.applicantName, s.applicantEmail, (STAGES as Record<string, { label: string }>)[s.status]?.label ?? s.status,
    (ELIGIBILITY_STATES as Record<string, { label: string }>)[s.eligibility]?.label ?? s.eligibility, local(s.submittedAt, call.timeZone), LANG[s.lang] ?? s.lang,
    s.scoreBp === null ? '' : s.scoreBp / 100,
    ...cols.map((c) => {
      const f = fieldOf.get(s.versionId)?.get(c.key) ?? ({ id: c.key, type: c.type ?? 'short_text', label: { en: c.label } } as Field);
      const v = answer(f, (s.answers as Record<string, unknown>)[c.key]);
      return v instanceof Date ? v.toISOString().slice(0, 10) : v && typeof v === 'object' ? String(v.v ?? '') : (v ?? '') as string | number;
    })]);
  return { call, values: [head, ...rows] as (string | number)[][] };
}

// ---------------------------------------------------------------- linking a call, and syncing
export async function link(db: DB, cfg: Config, http: G.Http, me: Me, callId: string) {
  const [cur] = await db.select().from(applySheets).where(eq(applySheets.callId, callId));
  if (cur) throw new AppError(409, 'This call already has a linked sheet. Unlink it first to create a new one.');
  const { call } = await sheetValues(db, callId);
  const token = await accessToken(db, cfg, http).catch((e) => { throw new AppError(409, (e as Error).message); });
  const s = await G.createSpreadsheet(http, token, `${call.reference} · ${call.title} · applications`, TAB).catch((e: G.GoogleError) => { throw new AppError(503, `Google did not create the sheet: ${e.message}`); });
  await db.insert(applySheets).values({ callId, spreadsheetId: s.spreadsheetId, url: s.spreadsheetUrl, linkedBy: me.id });
  await audit(db, me, 'apply.sheets.link', { type: 'apply_call', id: callId }, `Linked ${call.reference} to a new Google Sheet`, { spreadsheetId: s.spreadsheetId });
  return sync(db, cfg, http, callId, true);
}

export async function unlink(db: DB, me: Me, callId: string) {
  const [s] = await db.delete(applySheets).where(eq(applySheets.callId, callId)).returning();
  if (!s) throw new AppError(404, 'This call has no linked sheet.');
  await audit(db, me, 'apply.sheets.unlink', { type: 'apply_call', id: callId }, 'Stopped updating the Google Sheet (it stays in Drive)', { spreadsheetId: s.spreadsheetId });
  return { ok: true };
}

/** Rewrites the sheet when the data changed since the last write (or always, when forced). */
export async function sync(db: DB, cfg: Config, http: G.Http, callId: string, force = false) {
  const [link] = await db.select().from(applySheets).where(eq(applySheets.callId, callId));
  if (!link) throw new AppError(404, 'This call has no linked sheet.');
  const { values } = await sheetValues(db, callId);
  const hash = createHash('sha256').update(JSON.stringify(values)).digest('hex');
  if (!force && link.dataHash === hash && link.status === 'linked') return { changed: false, rows: values.length - 1, url: link.url };
  try {
    const token = await accessToken(db, cfg, http);
    await G.clearValues(http, token, link.spreadsheetId, TAB);
    await G.updateValues(http, token, link.spreadsheetId, `${TAB}!A1`, values);
    await db.update(applySheets).set({ status: 'linked', rows: values.length - 1, dataHash: hash, lastSyncedAt: new Date(), lastError: null }).where(eq(applySheets.callId, callId));
    return { changed: true, rows: values.length - 1, url: link.url };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 400);
    await db.update(applySheets).set({ status: 'error', lastError: msg }).where(eq(applySheets.callId, callId));
    throw e;
  }
}

/** Every linked call whose applications changed: the scheduler runs this every few minutes. */
export async function syncAll(db: DB, cfg: Config, http: G.Http) {
  const c = await connection(db);
  if (!c || c.status !== 'connected') return { synced: 0 };
  let synced = 0;
  for (const l of await db.select({ callId: applySheets.callId }).from(applySheets)) {
    try { if ((await sync(db, cfg, http, l.callId)).changed) synced++; } catch { /* recorded on the link; the next round tries again */ }
  }
  return { synced };
}
