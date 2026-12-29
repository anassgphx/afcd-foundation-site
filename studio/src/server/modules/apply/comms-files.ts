// AFCD Apply → communication centre: files of a conversation (those people sent, those staff attach), and what an answer
// carries besides its text. Files are checked on their bytes and stored privately exactly like applicants' uploads
// (files.ts); staff open them through a signed-in route only.
import { and, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import { existsSync } from 'node:fs';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyMailFiles, applyMessages, applyReplies } from '../../db/schema.ts';
import { quoteOf, type SendInput } from '../inbox/mail.ts';
import { filePath, removeStored } from './files.ts';
import type { Lang } from './comms-shared.ts';

const F = applyMailFiles;
export const fileOut = (f: typeof F.$inferSelect) => ({ id: f.id, name: f.name, kind: f.kind, mime: f.mime, bytes: f.bytes });

/** The quoted email, the thread headers and the attachments of one outgoing message. */
export async function mailExtras(db: DB, cfg: Config, m: typeof applyMessages.$inferSelect, lang: Lang): Promise<{ quote: string; send: Partial<SendInput> }> {
  const auto = m.kind === 'rule' ? { headers: { 'Auto-Submitted': 'auto-generated' } } : {};   // other mail programs never auto-reply to it
  const files = await db.select().from(F).where(eq(F.messageId, m.id));
  const attachments = files.filter((f) => existsSync(filePath(cfg, f.storageKey))).map((f) => ({ filename: f.name, path: filePath(cfg, f.storageKey), contentType: f.mime }));
  if (attachments.length !== files.length) throw new Error('An attached file is missing on the server. Attach it again.');
  const [r] = m.replyToId ? await db.select().from(applyReplies).where(eq(applyReplies.id, m.replyToId)) : [];
  if (!r) return { quote: '', send: { ...auto, ...(attachments.length ? { attachments } : {}) } };
  const real = /^<[^<>\s]+@[^<>\s]+>$/;                          // an email without a Message-ID got one of ours: it is not quoted in headers
  const refs = [...(r.refs.match(/<[^<>\s]+>/g) ?? []), r.mailId].filter((x) => real.test(x) && !x.endsWith('@studio.none>')).slice(-12);
  return { quote: m.kind === 'reply' && r.body ? quoteOf({ createdAt: r.receivedAt, name: r.fromName, email: r.fromEmail, message: r.body }, lang) : '',
    send: { ...auto, ...(attachments.length ? { attachments } : {}), ...(refs.length ? { inReplyTo: refs.at(-1), references: refs } : {}) } };
}

/** The stored files of these applications, for the code that erases them (the rows go with the application). */
export const mailFileKeys = async (db: DB, submissionIds: string[]) => (submissionIds.length ? (await db.select({ k: F.storageKey }).from(F).where(inArray(F.submissionId, submissionIds))).map((r) => r.k) : []);
export const callMailFileKeys = async (db: DB, callId: string) => (await db.select({ k: F.storageKey }).from(F).where(eq(F.callId, callId))).map((r) => r.k);

/** Files attached to an answer nobody sent: removed after a day. */
export async function sweepUnsent(db: DB, cfg: Config, now = new Date()) {
  const old = await db.select({ id: F.id, k: F.storageKey }).from(F).where(and(isNull(F.replyId), isNull(F.messageId), lt(F.createdAt, new Date(now.getTime() - 24 * 3600_000)))).orderBy(desc(F.createdAt)).limit(200);
  for (const f of old) { await db.delete(F).where(eq(F.id, f.id)); removeStored(cfg, f.k); }
  return old.length;
}
