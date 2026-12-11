// The Google sign-in client (OAuth client ID and secret) Studio uses. Two possible sources:
// - the server: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in the environment (both set) always win;
// - Studio: saved by an administrator in SEO → Integrations, in <dataDir>/google-settings.json (mode 600) with the secret
//   encrypted. The secret is never sent back to the browser, logged or written to the audit trail.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { googleConnections } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { decrypt, encrypt, keyFrom, storedKey } from './crypto.ts';

type Stored = { clientId: string; secretBox: string; updatedAt: string; updatedBy: string };
export type GoogleClient = { clientId: string; clientSecret: string };

const file = (cfg: Config) => resolve(cfg.dataDir, 'google-settings.json');
const fromServer = (cfg: Config) => !!(cfg.googleClientId && cfg.googleClientSecret);
function read(cfg: Config): Stored | null {
  if (!existsSync(file(cfg))) return null;
  try { return JSON.parse(readFileSync(file(cfg), 'utf8')) as Stored; } catch { return null; }
}

/** Where the client comes from and what is missing. Safe to show: never contains the secret. */
export function setup(cfg: Config) {
  const base = { redirectUri: cfg.googleRedirectUri };
  let keyError: string | null = null;
  if (cfg.encryptionKey) try { keyFrom(cfg.encryptionKey); } catch (e) { keyError = (e as Error).message; }
  if (fromServer(cfg)) return { ...base, source: 'server' as const, configured: !keyError, clientId: cfg.googleClientId, missing: [] as string[], keyError };
  const s = read(cfg);
  if (!s) return { ...base, source: null, configured: false, clientId: '', missing: ['Client ID', 'Client secret'], keyError };
  if (!keyError) try { decrypt(storedKey(cfg), s.secretBox); } catch { keyError = 'The saved Google client secret can’t be read any more. Paste it again.'; }
  return { ...base, source: 'studio' as const, configured: !keyError, clientId: s.clientId, missing: keyError ? ['Client secret'] : [] as string[], keyError };
}

/** The client to use with Google. Call only when setup() says configured. */
export function googleClient(cfg: Config): GoogleClient {
  if (fromServer(cfg)) return { clientId: cfg.googleClientId, clientSecret: cfg.googleClientSecret };
  const s = read(cfg);
  if (!s) throw new AppError(409, NOT_SET_UP);
  return { clientId: s.clientId, clientSecret: decrypt(storedKey(cfg), s.secretBox) };
}

export const NOT_SET_UP = 'Google is not set up yet. An administrator adds the Google client ID and secret in SEO → Integrations.';
export function need(cfg: Config) { const s = setup(cfg); if (!s.configured) throw new AppError(409, s.keyError ?? NOT_SET_UP); }

const schema = z.object({
  clientId: z.string().trim().max(200).regex(/^[\w-]+\.apps\.googleusercontent\.com$/, 'The client ID ends with .apps.googleusercontent.com. Copy it from Google Cloud.'),
  clientSecret: z.string().trim().regex(/^[\x21-\x7e]{10,200}$/, 'That doesn’t look like a client secret. Copy it from Google Cloud, without spaces.').optional(),
}).strict();

export async function save(db: DB, cfg: Config, me: NonNullable<Actor>, raw: unknown) {
  if (fromServer(cfg)) throw new AppError(409, 'The Google client is set on the server, so it can’t be changed here.');
  const r = schema.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the Google client.', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const before = setup(cfg), cur = read(cfg), { clientId, clientSecret } = r.data;
  // an earlier secret belongs to an earlier ID: a new ID needs its own
  if (!clientSecret && !(before.configured && cur?.clientId === clientId)) throw new AppError(422, 'Paste the client secret too.', [{ path: 'clientSecret', message: 'Paste the client secret too.' }]);
  const next: Stored = { clientId, secretBox: clientSecret ? encrypt(storedKey(cfg), clientSecret) : cur!.secretBox, updatedAt: new Date().toISOString(), updatedBy: me.email };
  mkdirSync(cfg.dataDir, { recursive: true });
  const tmp = `${file(cfg)}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 }); renameSync(tmp, file(cfg));
  // Google ties each sign-in to the client that asked for it, so stored sign-ins stop working with another client
  if (cur && cur.clientId !== clientId) await db.update(googleConnections).set({ status: 'error', lastError: 'The Google client was changed. Connect again.', accessTokenEnc: null, updatedAt: new Date() });
  await audit(db, me, 'google.client', { type: 'google', id: 'client' }, `Saved the Google client ${clientId}${clientSecret ? ' with a new secret' : ''}`);
}

export async function remove(db: DB, cfg: Config, me: NonNullable<Actor>) {
  if (fromServer(cfg)) throw new AppError(409, 'The Google client is set on the server, so it can’t be removed here.');
  if ((await db.select({ id: googleConnections.id }).from(googleConnections).limit(1)).length) throw new AppError(409, 'Disconnect Google first (here, and Google Sheets in Applications if it is connected).');
  rmSync(file(cfg), { force: true });
  await audit(db, me, 'google.client_removed', { type: 'google', id: 'client' }, 'Removed the Google client');
}

/** True when another connection uses the same Google account. Revoking one sign-in at Google cuts every permission the
 *  account gave this client, so a shared one is only deleted here. */
export async function sharedGrant(db: DB, conn: { id: string; accountEmail: string | null }) {
  if (!conn.accountEmail) return false;
  const rows = await db.select({ id: googleConnections.id }).from(googleConnections).where(eq(googleConnections.accountEmail, conn.accountEmail));
  return rows.some((r) => r.id !== conn.id);
}
