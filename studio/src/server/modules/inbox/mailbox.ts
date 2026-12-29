// Reading the team's mailbox (IMAP over TLS), so that answers to the emails Studio sends appear in Studio.
// Read only: the mailbox is opened with EXAMINE, so nothing in it is ever changed, marked as read, moved or deleted.
// Private: for every new email only the sender, subject, date and technical headers are looked at first. An email is
// opened only when it answers an email Studio sent, or comes from someone Studio wrote to; everything else is skipped
// and nothing about it is kept. Settings live in <dataDir>/mailbox-settings.json (mode 600), the password encrypted like
// the sending password (mail.ts); it is never sent back to the browser.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ImapFlow } from 'imapflow';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { decrypt, encrypt, storedKey } from '../google/crypto.ts';
import { mailSettings } from './mail.ts';

type Me = NonNullable<Actor>;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;
/** An email larger than this is not opened (Gmail's own limit is 25 MB before encoding). */
export const MAX_MAIL_BYTES = 40 * 1024 * 1024;
const PER_RUN = 200;
const STUCK_MS = 3600_000;

type Stored = { enabled: boolean; host: string; port: number; user: string; passwordBox: string | null; folder: string; updatedAt: string | null; updatedBy: string | null;
  // where reading has got to
  uidValidity: string; lastUid: number; since: string | null; lastCheckedAt: string | null; lastOkAt: string | null; lastError: string | null; stuck: { uid: number; tries: number; since?: string } | null; kept: number; skipped: number; missed: number };
const EMPTY: Stored = { enabled: false, host: 'imap.gmail.com', port: 993, user: '', passwordBox: null, folder: 'INBOX', updatedAt: null, updatedBy: null,
  uidValidity: '', lastUid: 0, since: null, lastCheckedAt: null, lastOkAt: null, lastError: null, stuck: null, kept: 0, skipped: 0, missed: 0 };
const file = (cfg: Config) => resolve(cfg.dataDir, 'mailbox-settings.json');
function read(cfg: Config): Stored {
  if (!existsSync(file(cfg))) return { ...EMPTY };
  try { return { ...EMPTY, ...JSON.parse(readFileSync(file(cfg), 'utf8')) }; } catch { return { ...EMPTY }; }
}
function write(cfg: Config, s: Stored) {
  mkdirSync(cfg.dataDir, { recursive: true });
  const tmp = `${file(cfg)}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  renameSync(tmp, file(cfg));
}

/** For staff who read replies: whether they arrive, and since when. */
export function mailboxState(cfg: Config) {
  const s = read(cfg);
  return { on: s.enabled, user: s.enabled ? s.user : '', lastOkAt: s.lastOkAt, error: s.enabled ? s.lastError : null };
}
/** For administrators: everything except the password. `answersGoTo` is where people's answers really arrive. */
export function mailboxSettings(cfg: Config) {
  const { passwordBox, uidValidity: _v, lastUid: _u, stuck: _s, ...s } = read(cfg), m = mailSettings(cfg);
  return { ...s, hasPassword: !!passwordBox, answersGoTo: m.replyTo || m.fromEmail, suggestedUser: s.user || m.user || m.fromEmail };
}

const schema = z.object({ enabled: z.boolean(), host: z.string().trim().max(253).regex(/^[a-z0-9.-]+$/i, 'Enter a server name such as imap.gmail.com.'), port: z.number().int().min(1).max(65535),
  user: z.string().trim().max(200).regex(EMAIL, 'Enter the mailbox’s email address.').or(z.literal('')), password: z.string().max(500).optional(), folder: z.string().trim().min(1).max(200).regex(/^[^\r\n]*$/).default('INBOX'),
  days: z.union([z.literal(0), z.literal(7), z.literal(30)]).default(0) }).strict();

export async function saveMailbox(db: DB, cfg: Config, me: Me, raw: unknown) {
  const r = schema.safeParse(raw);
  if (!r.success) throw new AppError(422, r.error.issues[0]?.message ?? 'Check the mailbox settings.');
  const cur = read(cfg), { password, days, ...rest } = r.data;
  // app passwords are shown by Google in four groups; the spaces are not part of it
  const typed = password === undefined ? undefined : /^([a-z]{4} ){3}[a-z]{4}$/i.test(password.trim()) ? password.replace(/ /g, '') : password;
  const next: Stored = { ...cur, ...rest, passwordBox: typed === undefined ? cur.passwordBox : typed === '' ? null : encrypt(storedKey(cfg), typed), updatedAt: new Date().toISOString(), updatedBy: me.email };
  if (next.enabled) {
    if (!next.user || !next.passwordBox) throw new AppError(422, 'Fill in the mailbox’s address and its app password.');
    const box = await fetcher(open(cfg, next), { probe: true }).catch((e) => { throw new AppError(422, explain(e)); });
    const same = cur.enabled && cur.user === next.user && cur.host === next.host && cur.folder === next.folder && cur.uidValidity === box.uidValidity;
    // a mailbox connected for the first time: from now on, or going back the chosen days (never twice: Message-IDs are unique)
    if (!same || days) Object.assign(next, { uidValidity: box.uidValidity, lastUid: days ? 0 : box.lastUid, since: days ? new Date(Date.now() - days * 864e5).toISOString() : null, stuck: null });
    Object.assign(next, { lastError: null, lastOkAt: new Date().toISOString() });
  }
  write(cfg, next);
  await audit(db, me, 'inbox.mailbox_settings', { type: 'mail' }, `Reading replies ${next.enabled ? 'on' : 'off'} · ${next.host}:${next.port}${password !== undefined ? ' · password changed' : ''}`);
  return mailboxSettings(cfg);
}

function open(cfg: Config, s: Stored) {
  let password = '';
  try { password = s.passwordBox ? decrypt(storedKey(cfg), s.passwordBox) : ''; } catch { throw new AppError(409, 'The saved mailbox password can’t be read (the encryption key changed). Enter it again.'); }
  return { host: s.host, port: s.port, user: s.user, password, folder: s.folder };
}
/** What went wrong, in words the person setting it up can act on. Never contains the password. */
export function explain(e: unknown) {
  if (e instanceof AppError) return e.message;
  const x = e as { responseText?: string; message?: string; code?: string; authenticationFailed?: boolean; response?: string }, t = `${x?.responseText ?? ''} ${x?.message ?? ''} ${x?.code ?? ''}`;
  if (/application-specific password/i.test(t)) return 'Google wants an app password here, not the normal password. Create one in the Google account (Security → App passwords).';
  if (x?.authenticationFailed || /AUTHENTICATIONFAILED|invalid credentials|LOGIN failed/i.test(t)) return 'The mailbox refused this address or app password. Check both and try again.';
  if (/IMAP access is disabled|not enabled for IMAP/i.test(t)) return 'IMAP is switched off for this mailbox. Switch it on in Gmail → Settings → Forwarding and POP/IMAP.';
  if (/ENOTFOUND|EAI_AGAIN/i.test(t)) return 'This mail server was not found. Check its name.';
  if (/ECONNREFUSED|ETIMEDOUT|ETIMEOUT|CONNECT_TIMEOUT|ConnectionTimeout|GREETING/i.test(t)) return 'The mail server did not answer. It will be tried again.';
  if (/certificate|self.signed|TLS|SSL/i.test(t)) return 'The connection to the mail server is not secure (its certificate was refused).';
  if (/NONEXISTENT|Unknown Mailbox|doesn't exist|does not exist/i.test(t)) return 'This folder does not exist in the mailbox.';
  return `The mailbox could not be read: ${String(x?.message ?? e).split('\n')[0].slice(0, 160)}`;
}

// ---------------------------------------------------------------- reading
export type Head = { uid: number; messageId: string; fromName: string; from: string; subject: string; date: Date; inReplyTo: string; references: string[]; size: number; headers: Record<string, string> };
type Access = { host: string; port: number; user: string; password: string; folder: string };
type Job = { probe: true } | { probe?: false; lastUid: number; uidValidity: string; since: string | null; limit: number; want: (h: Head) => Promise<boolean>; take: (h: Head, raw: Buffer | null) => Promise<void>; done: (uid: number) => void };
type Result = { uidValidity: string; lastUid: number };
export type Fetcher = (a: Access, job: Job) => Promise<Result>;

const HEADERS = ['references', 'in-reply-to', 'auto-submitted', 'x-autoreply', 'x-autorespond', 'precedence', 'authentication-results', 'x-failed-recipients', 'content-type', 'list-id', 'return-path'];
/** Header lines as an object; folded lines are joined, the first of several with the same name wins. */
export function headerMap(raw: Buffer | string | undefined) {
  const out: Record<string, string> = {};
  for (const l of String(raw ?? '').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) { const i = l.indexOf(':'); if (i > 0) out[l.slice(0, i).trim().toLowerCase()] ??= l.slice(i + 1).trim(); }
  return out;
}
const imap: Fetcher = async (a, job) => {
  const c = new ImapFlow({ host: a.host, port: a.port, secure: true, auth: { user: a.user, pass: a.password }, logger: false, connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 60_000, clientInfo: { name: 'AFCD Studio' } });
  c.on('error', () => { /* a connection that drops also rejects the command in progress */ });
  await c.connect();
  try {
    const box = await c.mailboxOpen(a.folder, { readOnly: true }), uidValidity = String(box.uidValidity), newest = Number(box.uidNext ?? 1) - 1;
    if (job.probe) return { uidValidity, lastUid: newest };
    // a rebuilt mailbox numbers its emails anew: start over from the last days (nothing is kept twice)
    const moved = job.uidValidity !== '' && job.uidValidity !== uidValidity;
    const from = moved ? 1 : job.lastUid + 1, since = moved ? new Date(Date.now() - 7 * 864e5) : job.since && job.lastUid === 0 ? new Date(job.since) : undefined;
    if (newest < from) return { uidValidity, lastUid: moved ? newest : job.lastUid };
    const found = await c.search({ uid: `${from}:${newest}`, ...(since ? { since } : {}) }, { uid: true });
    const uids = (found || []).filter((u) => u >= from).sort((x, y) => x - y), now = uids.slice(0, job.limit);
    const heads: Head[] = [];
    if (now.length) for await (const m of c.fetch(now, { uid: true, envelope: true, size: true, internalDate: true, headers: HEADERS }, { uid: true })) {
      const e = m.envelope, h = headerMap(m.headers), f = e?.from?.[0];
      heads.push({ uid: m.uid, messageId: e?.messageId ?? '', fromName: f?.name ?? '', from: (f?.address ?? '').toLowerCase(), subject: e?.subject ?? '', date: new Date(m.internalDate ?? e?.date ?? Date.now()), inReplyTo: e?.inReplyTo ?? h['in-reply-to'] ?? '',
        references: h.references?.match(/<[^<>\s]+>/g) ?? [], size: m.size ?? 0, headers: h });
    }
    for (const h of heads.sort((x, y) => x.uid - y.uid)) {
      if (await job.want(h)) {
        const m = h.size <= MAX_MAIL_BYTES ? await c.fetchOne(String(h.uid), { source: true }, { uid: true }) : null;
        await job.take(h, m ? m.source ?? null : null);
      }
      job.done(h.uid);
    }
    return { uidValidity, lastUid: uids.length > now.length ? now.at(-1)! : newest };
  } finally { await Promise.race([c.logout().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]); c.close(); }
};
let fetcher: Fetcher = imap;
/** Tests replace the mailbox with a list of emails. */
export const setFetcher = (f: Fetcher | null) => { fetcher = f ?? imap; };

/** Reads what is new. `want` decides on the headers alone; only then is an email opened and given to `take`. */
export async function readMailbox(cfg: Config, want: (h: Head) => Promise<boolean>, take: (h: Head, raw: Buffer | null) => Promise<void>) {
  const s = read(cfg);
  if (!s.enabled) return { on: false as const, kept: 0, skipped: 0 };
  let kept = 0, skipped = 0, missed = 0, reached = s.lastUid, stuck = s.stuck, error: string | null = null, uidValidity = s.uidValidity, at = 0;
  try {
    const r = await fetcher(open(cfg, s), { lastUid: s.lastUid, uidValidity: s.uidValidity, since: s.since, limit: PER_RUN,
      want: async (h) => { at = h.uid; if (stuck?.uid === h.uid && stuck.tries >= 3 && Date.now() - Date.parse(stuck.since ?? '') > STUCK_MS) { missed++; return false; } const w = await want(h); if (!w) skipped++; return w; },
      take: async (h, raw) => { await take(h, raw); kept++; }, done: (uid) => { reached = uid; at = 0; if (stuck?.uid === uid) stuck = null; } });
    reached = r.lastUid; uidValidity = r.uidValidity;
  } catch (e) {
    error = explain(e);
    // one email that cannot be kept must not hold up the others for ever: after an hour of tries it is passed over, and
    // the team is told to look in the mailbox. A short problem of the server itself loses nothing.
    if (at) stuck = stuck?.uid === at ? { ...stuck, tries: stuck.tries + 1 } : { uid: at, tries: 1, since: new Date().toISOString() };
  }
  const cur = read(cfg);                                         // settings may have been changed meanwhile: then this run does not count
  if (cur.updatedAt === s.updatedAt) { const now = new Date().toISOString(); write(cfg, { ...cur, uidValidity, lastUid: reached, stuck, lastCheckedAt: now, lastOkAt: error ? cur.lastOkAt : now, lastError: error, kept: cur.kept + kept, skipped: cur.skipped + skipped, missed: cur.missed + missed }); }
  return { on: true as const, kept, skipped, error };
}
