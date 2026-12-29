// AFCD Apply → communication centre: the emails people send back, one conversation per person of an application.
// Emails are matched to the email they answer (its Message-ID) or, failing that, to the last person Studio wrote to at
// that address. Only plain text is kept, never the HTML; files are checked on their bytes like applicants' uploads.
// Answers leave through the same queue as every other email (messages.ts), quoted and threaded like any mail program's.
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { simpleParser } from 'mailparser';
import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyAttendees, applyMailFiles, applyMessages, applyReplies, applySavedReplies, applySubmissionEvents, applySubmissions, applyThreads, users } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { can, type Role } from '../../rbac.ts';
import { mailSettings } from '../inbox/mail.ts';
import { htmlText } from '../inbox/html-text.ts';
import { mailboxState, readMailbox, type Head } from '../inbox/mailbox.ts';
import { plain } from '../settings/email-markup.ts';
import { programsOf } from './access.ts';
import { detect, filePath, removeStored, safeName, store } from './files.ts';
import { fileOut } from './comms-files.ts';
import { EMAIL, loadCall, loadPeople, WHO, type Person } from './comms.ts';
import type { Lang } from './comms-shared.ts';
import * as M from './messages.ts';
import { onReceived } from './rules.ts';

type Me = NonNullable<Actor>;
const T = applyThreads, R = applyReplies, F = applyMailFiles;
const uuid = z.string().uuid();
export const MAX_FILES = 10, MAX_OUT_BYTES = 15 * 1024 * 1024, MAX_BODY = 100_000;
/** After an answer is sent it waits this long, so "Undo" can still take it back. */
export const UNDO_SECONDS = 15;

// ---------------------------------------------------------------- incoming
type Match = { callId: string; submissionId: string; memberKey: string };
const BOUNCE_FROM = /^(mailer-daemon|postmaster)@/i;
const isBounce = (h: Head) => BOUNCE_FROM.test(h.from) || /multipart\/report/i.test(h.headers['content-type'] ?? '') || !!h.headers['x-failed-recipients'];
const isAuto = (h: Head) => (!!h.headers['auto-submitted'] && !/^no\b/i.test(h.headers['auto-submitted'])) || !!h.headers['x-autoreply'] || !!h.headers['x-autorespond'] || /^(auto_reply|bulk|junk|list)$/i.test(h.headers.precedence ?? '');
const idsOf = (h: Head) => [...new Set([h.inReplyTo, ...h.references].flatMap((x) => x.match(/<[^<>\s]+>/g) ?? []))].slice(-50);

/** Who this email is from, going by the email it answers, else by the sender's address. */
export async function match(db: DB, h: Head): Promise<Match | null> {
  const ids = idsOf(h), cols = { callId: applyMessages.callId, submissionId: applyMessages.submissionId, memberKey: applyMessages.memberKey };
  if (ids.length) {
    const [m] = await db.select(cols).from(applyMessages).innerJoin(applySubmissions, eq(applySubmissions.id, applyMessages.submissionId)).where(and(inArray(applyMessages.providerMessageId, ids), isNull(applySubmissions.deletedAt))).orderBy(desc(applyMessages.sentAt)).limit(1);
    if (m) return m;
  }
  if (!EMAIL.test(h.from)) return null;
  const [m] = await db.select(cols).from(applyMessages).innerJoin(applySubmissions, eq(applySubmissions.id, applyMessages.submissionId))
    .where(and(eq(sql`lower(${applyMessages.toEmail})`, h.from), eq(applyMessages.status, 'sent'), isNull(applySubmissions.deletedAt))).orderBy(desc(applyMessages.sentAt)).limit(1);
  if (m) return m;
  // someone who only ever got a check-in email (checkin.ts sends those itself)
  const [a] = await db.select({ callId: applyAttendees.callId, submissionId: applyAttendees.submissionId, memberKey: applyAttendees.memberKey }).from(applyAttendees).innerJoin(applySubmissions, eq(applySubmissions.id, applyAttendees.submissionId))
    .where(and(eq(applyAttendees.email, h.from), isNotNull(applyAttendees.invitedAt), isNull(applySubmissions.deletedAt))).orderBy(desc(applyAttendees.invitedAt)).limit(1);
  return a?.submissionId ? { ...a, submissionId: a.submissionId } : null;
}

/** Splits what someone wrote from the older email under it. */
export function splitQuoted(text: string): { body: string; quoted: string } {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').split('\n');
  const starts = (i: number) => {
    const l = lines[i].trim(), two = `${l} ${(lines[i + 1] ?? '').trim()}`.trim(), three = `${two} ${(lines[i + 2] ?? '').trim()}`.trim();
    if (/^-{2,}\s*(original message|message d['’]origine|forwarded message|message transf[ée]r[ée]|الرسالة الأصلية)/i.test(l)) return true;
    // "On 3 Jan 2027, AFCD wrote:" and its French and Arabic versions, sometimes broken over two or three lines
    if (/^(on\s|le\s|في|بتاريخ)/iu.test(l) && [l, two, three].some((x) => x.length < 400 && /\d/.test(x) && /(wrote|a [ée]crit|كتب|كتبت|يكتب)[^\n]{0,120}:?\s*$/iu.test(x) && /[:：]\s*$/.test(x.replace(/[\u200e\u200f\u202a-\u202e]/g, '')))) return true;
    if (/^(from|de|من)\s*:/i.test(l) && [1, 2, 3, 4].some((k) => /^(sent|date|envoy[ée]|to|[àa]|objet|subject|تاريخ|إلى|الموضوع)\s*:/i.test((lines[i + k] ?? '').trim()))) return true;
    return /^_{10,}$/.test(l);
  };
  let cut = lines.findIndex((_, i) => starts(i));
  if (cut < 0) { let i = lines.length; while (i > 0 && (/^\s*>/.test(lines[i - 1]) || !lines[i - 1].trim())) i--; cut = lines.slice(i).some((l) => /^\s*>/.test(l)) ? i : -1; }
  if (cut < 0) return { body: lines.join('\n').trim(), quoted: '' };
  const body = lines.slice(0, cut).join('\n').trim(), rest = lines.slice(cut).join('\n').trim();
  // answers written between or under the quoted lines: the whole email is shown rather than losing words
  const after = lines.slice(cut + 1).filter((l) => l.trim() && !/^\s*>/.test(l)), marked = lines.slice(cut).some((l) => /^\s*>/.test(l));
  if (!body || (marked && after.length > 3)) return { body: lines.join('\n').trim(), quoted: '' };
  return { body, quoted: rest };
}

/** Sending came back: the address does not work. The email it is about is marked, so the team can call instead. */
async function bounced(db: DB, h: Head, raw: Buffer | null) {
  const text = raw ? raw.toString('latin1') : '', ids = [...new Set([...idsOf(h), ...(text.match(/<[^<>\s]{5,250}@[^<>\s]+>/g) ?? [])])].slice(0, 200);
  const temporary = /^action:\s*delayed/im.test(text) || (/^status:\s*4\./im.test(text) && !/^status:\s*5\./im.test(text));
  if (temporary) return false;
  const [m] = ids.length ? await db.select().from(applyMessages).where(and(inArray(applyMessages.providerMessageId, ids), eq(applyMessages.status, 'sent'))).orderBy(desc(applyMessages.sentAt)).limit(1) : [];
  if (!m || m.bouncedAt) return false;
  const why = /^status:\s*5\.1\.[0-9]/im.test(text) || /user unknown|does not exist|no such user|address not found|NoSuchUser/i.test(text) ? 'This address does not exist.' : /5\.2\.2|quota|mailbox (is )?full|over ?quota/i.test(text) ? 'This mailbox is full.' : 'The person’s mail service refused it.';
  await db.update(applyMessages).set({ bouncedAt: h.date, lastError: `Came back: ${why}`, updatedAt: new Date() }).where(eq(applyMessages.id, m.id));
  await db.insert(applySubmissionEvents).values({ submissionId: m.submissionId, actorId: null, kind: 'email_returned', body: m.subject, meta: { message: m.id } });
  return true;
}

export async function ingest(db: DB, cfg: Config, h: Head, raw: Buffer | null) {
  if (isBounce(h)) { await bounced(db, h, raw); return null; }
  const who = await match(db, h);
  if (!who) return null;
  const mailId = /^<[^<>\s]{3,900}>$/.test(h.messageId.trim()) ? h.messageId.trim() : `<${h.uid}-${h.date.getTime()}@studio.none>`;
  if ((await db.select({ id: R.id }).from(R).where(eq(R.mailId, mailId))).length) return null;
  // an email too broken to read is still shown (who, when, subject), never lost
  const p = raw ? await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true, maxHtmlLengthToParse: 2_000_000 }).catch(() => null) : null;
  const { body, quoted } = splitQuoted((p?.text?.trim() ? p.text : p?.html ? htmlText(p.html) : '').replace(/\u0000/g, '').slice(0, MAX_BODY));
  // files: small pictures that are part of the text (logos in signatures) are not attachments
  const kept: { name: string; key: string; kind: string; mime: string; bytes: number }[] = [], leftOut: { name: string; why: string }[] = [];
  if (!p) leftOut.push({ name: 'The email itself', why: `It ${raw ? 'could not be read' : 'is too large to open'} here. Read it in the mailbox.` });
  for (const a of p?.attachments ?? []) {
    if (a.related && (a.contentType ?? '').startsWith('image/')) continue;
    const name = (a.filename || 'file').replace(/[\u0000-\u001f<>]/g, '').slice(0, 120);
    if (kept.length >= MAX_FILES) { leftOut.push({ name, why: `Only the first ${MAX_FILES} files are kept.` }); continue; }
    const d = await detect(a.content);
    if ('problem' in d) { leftOut.push({ name, why: d.problem }); continue; }
    kept.push({ name: safeName(name, d.ext), key: store(cfg, a.content).key, kind: d.kind, mime: d.mime, bytes: a.content.byteLength });
  }
  const auto = isAuto(h), now = new Date();
  try {
    const got = await db.transaction(async (tx) => {
      const t = tx as unknown as DB;
      const [old] = await t.select().from(T).where(and(eq(T.submissionId, who.submissionId), eq(T.memberKey, who.memberKey)));
      const opened = { state: 'open', lastInAt: h.date, waitingSince: old?.state === 'open' && old.waitingSince ? old.waitingSince : h.date, unread: true, snoozeUntil: null, ...(old?.state === 'open' ? {} : { alertedAt: null }), updatedAt: now };
      const th = old ?? (await t.insert(T).values({ ...who, state: auto ? 'done' : 'open', unread: !auto, ...(auto ? {} : opened) }).onConflictDoUpdate({ target: [T.submissionId, T.memberKey], set: { updatedAt: now } }).returning())[0];
      const [r] = await t.insert(R).values({ threadId: th.id, ...who, mailId, refs: idsOf(h).join(' ').slice(0, 4000), fromName: (p?.from?.value[0]?.name || h.fromName).replace(/[\r\n]/g, ' ').slice(0, 200), fromEmail: h.from.slice(0, 200), subject: (p?.subject ?? h.subject).replace(/[\r\n]+/g, ' ').slice(0, 300),
        body, quoted: quoted.slice(0, 20_000), auto, unverified: /\bdmarc=fail\b/i.test(h.headers['authentication-results'] ?? ''), leftOut, receivedAt: h.date }).onConflictDoNothing().returning();
      if (!r) return null;
      // an out-of-office notice is kept in the conversation but asks nothing of the team
      if (!auto && old) await t.update(T).set(opened).where(eq(T.id, th.id));
      if (kept.length) await t.insert(F).values(kept.map((f) => ({ callId: who.callId, submissionId: who.submissionId, replyId: r.id, name: f.name, storageKey: f.key, kind: f.kind, mime: f.mime, bytes: f.bytes })));
      await t.insert(applySubmissionEvents).values({ submissionId: who.submissionId, actorId: null, kind: 'email_in', body: r.subject, meta: { reply: r.id, member: who.memberKey } });
      return r;
    });
    if (!got) { for (const f of kept) removeStored(cfg, f.key); return null; }
    if (!auto) await onReceived(db, got, now).catch((e) => console.error('[apply] automatic confirmation not queued', (e as Error).message));
    return got;
  } catch (e) { for (const f of kept) removeStored(cfg, f.key); throw e; }
}

/** The scheduler's step: reads what is new in the mailbox (nothing when it is not connected). */
export async function checkMailbox(db: DB, cfg: Config) {
  const ours = new Set([mailSettings(cfg).fromEmail, mailSettings(cfg).replyTo, mailboxState(cfg).user].filter(Boolean).map((x) => x.toLowerCase()));
  return readMailbox(cfg, async (h) => !ours.has(h.from) && (isBounce(h) ? true : !!(await match(db, h))), async (h, raw) => { await ingest(db, cfg, h, raw); });
}

// ---------------------------------------------------------------- the list
const split = (who: string) => { if (!WHO.test(who)) throw new AppError(404, 'Person not found.'); const [submissionId, memberKey] = who.split(':'); return { submissionId, memberKey }; };
const start = (s: string, n = 160) => s.replace(/\s+/g, ' ').trim().slice(0, n);

export async function threads(db: DB, cfg: Config, me: Me, callId: string, now = new Date()) {
  const c = await loadCall(db, callId);
  const rows = await db.select({ t: T, name: applySubmissions.applicantName, team: applySubmissions.team, email: applySubmissions.applicantEmail, status: applySubmissions.status, reference: applySubmissions.reference, owner: users.name,
    last: sql<{ subject: string; body: string; auto: boolean } | null>`(select json_build_object('subject', r.subject, 'body', left(r.body, 400), 'auto', r.auto) from apply_replies r where r.thread_id = ${T.id} order by r.received_at desc limit 1)`,
    files: sql<number>`(select count(*)::int from apply_mail_files f join apply_replies r on r.id = f.reply_id where r.thread_id = ${T.id})`, n: sql<number>`(select count(*)::int from apply_replies r where r.thread_id = ${T.id})`,
    out: sql<string | null>`(select max(coalesce(m.sent_at, m.created_at)) from apply_messages m where m.submission_id = ${T.submissionId} and m.member_key = ${T.memberKey} and m.kind = 'reply' and m.status <> 'cancelled')`,
    words: sql<string>`coalesce((select string_agg(r.subject || ' ' || r.body, ' ') from apply_replies r where r.thread_id = ${T.id}), '')` })
    .from(T).innerJoin(applySubmissions, eq(applySubmissions.id, T.submissionId)).leftJoin(users, eq(users.id, T.ownerId)).where(and(eq(T.callId, c.id), isNull(applySubmissions.deletedAt))).limit(2000);
  const list = rows.map((r) => {
    const m = r.t.memberKey ? r.team?.find((x) => x.key === r.t.memberKey) : null, snoozed = !!r.t.snoozeUntil && r.t.snoozeUntil > now, out = r.out ? new Date(r.out) : null;
    return { who: `${r.t.submissionId}:${r.t.memberKey}`, name: (m ? m.name : r.name) || (m ? m.email : r.email) || 'No name', email: m ? m.email : r.email, reference: r.reference, status: r.status, state: r.t.state, snoozed, snoozeUntil: r.t.snoozeUntil, unread: r.t.unread && r.t.state === 'open', owner: r.t.ownerId ? { id: r.t.ownerId, name: r.owner ?? '' } : null, mine: r.t.ownerId === me.id,
      waitingSince: r.t.waitingSince, lastInAt: r.t.lastInAt, lastAt: [r.t.lastInAt, out].filter((x): x is Date => !!x).sort((a, b) => b.getTime() - a.getTime())[0] ?? r.t.createdAt, subject: r.last?.subject ?? '', snippet: start(r.last?.body ?? ''), files: r.files, count: r.n,
      search: `${r.reference} ${r.words}`.slice(0, 4000).toLowerCase() };
  });
  // people who wait come first, the longest wait at the top; the rest by date
  const rank = (x: (typeof list)[number]) => (x.state === 'open' && !x.snoozed ? 0 : 1);
  list.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? (a.waitingSince?.getTime() ?? 0) - (b.waitingSince?.getTime() ?? 0) : b.lastAt.getTime() - a.lastAt.getTime()));
  return { threads: list, mailbox: mailboxState(cfg), team: await colleagues(db, c), mailReady: mailSettings(cfg).ready };
}
/** Colleagues who can answer this call's emails. */
export async function colleagues(db: DB, call: { projectId: string | null }) {
  const rows = await db.select({ id: users.id, name: users.name, email: users.email, role: users.role }).from(users).where(eq(users.active, true)), out: { id: string; name: string; email: string }[] = [];
  for (const u of rows) {
    if (!can(u.role as Role, 'apply.message') || !can(u.role as Role, 'apply.submission.read')) continue;
    const progs = await programsOf(db, u);
    if (!progs || (call.projectId && progs.includes(call.projectId))) out.push({ id: u.id, name: u.name || u.email, email: u.email });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- one conversation
async function person(db: DB, callId: string, who: string): Promise<{ call: Awaited<ReturnType<typeof loadCall>>; p: Person }> {
  const c = await loadCall(db, callId); split(who);
  const p = (await loadPeople(db, c.id, { withdrawn: true })).find((x) => x.who === who);
  if (!p) throw new AppError(404, 'This application was deleted.');
  return { call: c, p };
}
const LABEL: Record<string, string> = { receipt: 'Automatic', stage: 'Application update', decision: 'Decision', custom: 'Email to a group', rule: 'Automatic', reply: '' };

export async function thread(db: DB, cfg: Config, me: Me, callId: string, who: string) {
  const { call, p } = await person(db, callId, who), w = { submissionId: p.submissionId, memberKey: p.memberKey };
  const [[t], ins, outs, notes, files] = await Promise.all([
    db.select().from(T).where(and(eq(T.submissionId, w.submissionId), eq(T.memberKey, w.memberKey))),
    db.select().from(R).where(and(eq(R.submissionId, w.submissionId), eq(R.memberKey, w.memberKey))).orderBy(asc(R.receivedAt)),
    db.select({ m: applyMessages, by: users.name }).from(applyMessages).leftJoin(users, eq(users.id, applyMessages.queuedBy)).where(and(eq(applyMessages.submissionId, w.submissionId), eq(applyMessages.memberKey, w.memberKey), ne(applyMessages.status, 'cancelled'))).orderBy(asc(applyMessages.createdAt)),
    db.select({ e: applySubmissionEvents, by: users.name }).from(applySubmissionEvents).leftJoin(users, eq(users.id, applySubmissionEvents.actorId)).where(and(eq(applySubmissionEvents.submissionId, w.submissionId), inArray(applySubmissionEvents.kind, ['note', 'answer']))),
    db.select().from(F).where(eq(F.submissionId, w.submissionId)),
  ]);
  const items = [
    ...ins.map((r) => ({ type: 'in' as const, id: r.id, at: r.receivedAt, name: r.fromName || r.fromEmail, email: r.fromEmail, subject: r.subject, text: r.body, quoted: r.quoted, auto: r.auto, unverified: r.unverified, otherAddress: r.fromEmail !== p.email.toLowerCase(), leftOut: r.leftOut, files: files.filter((f) => f.replyId === r.id).map(fileOut) })),
    ...outs.map(({ m, by }) => ({ type: 'out' as const, id: m.id, at: m.sentAt ?? (m.status === 'queued' ? m.nextAttemptAt : m.createdAt), by: m.kind === 'receipt' || m.kind === 'rule' ? null : by, label: LABEL[m.kind] ?? '', kind: m.kind, subject: m.subject, email: m.toEmail, text: plain(m.body), status: m.status, error: m.lastError, returned: !!m.bouncedAt,
      question: m.question, answer: m.answer, files: files.filter((f) => f.messageId === m.id).map(fileOut) })),
    ...notes.filter(({ e }) => e.kind === 'note' || (e.meta?.member ?? '') === w.memberKey).map(({ e, by }) => (e.kind === 'note' ? { type: 'note' as const, id: e.id, at: e.createdAt, by, text: e.body } : { type: 'answer' as const, id: e.id, at: e.createdAt, by, text: e.body, answer: e.toValue })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  if (t?.unread) await db.update(T).set({ unread: false }).where(eq(T.id, t.id));
  const lastIn = ins.filter((r) => !r.auto).at(-1) ?? ins.at(-1);
  return { person: p, call: { id: call.id, title: call.title, reference: call.reference }, state: t?.state ?? 'none', ownerId: t?.ownerId ?? null, snoozeUntil: t?.snoozeUntil ?? null, waitingSince: t?.waitingSince ?? null, items,
    subject: lastIn ? re(lastIn.subject || call.title) : outs.length ? re(outs.at(-1)!.m.subject) : call.title, others: (await team(db, p)).filter((x) => x.who !== p.who), from: mailSettings(cfg).fromEmail, me: me.id };
}
const re = (s: string) => (/^\s*(re|رد|réf?|sv|aw)\s*:/i.test(s) ? s.trim() : `Re: ${s.trim()}`).slice(0, 200);
async function team(db: DB, p: Person) {
  const [s] = await db.select({ name: applySubmissions.applicantName, team: applySubmissions.team }).from(applySubmissions).where(eq(applySubmissions.id, p.submissionId));
  return s?.team?.length ? [{ who: `${p.submissionId}:`, name: s.name, lead: true }, ...s.team.map((m) => ({ who: `${p.submissionId}:${m.key}`, name: m.name || m.email, lead: false }))] : [];
}

const updateSchema = z.object({ state: z.enum(['open', 'waiting', 'done']).optional(), ownerId: z.string().uuid().nullable().optional(), unread: z.literal(true).optional(), snoozeHours: z.number().int().min(1).max(24 * 30).nullable().optional() }).strict();
export async function update(db: DB, me: Me, callId: string, who: string, raw: unknown, now = new Date()) {
  const b = updateSchema.safeParse(raw);
  if (!b.success || !Object.keys(b.data).length) throw new AppError(422, 'Nothing to change.');
  const { call, p } = await person(db, callId, who), d = b.data;
  if (d.ownerId && !(await colleagues(db, call)).some((u) => u.id === d.ownerId)) throw new AppError(422, 'This colleague can’t answer emails for this call.');
  const set: Partial<typeof T.$inferInsert> = { updatedAt: now };
  if (d.state) Object.assign(set, d.state === 'open' ? { state: 'open', waitingSince: now, snoozeUntil: null, alertedAt: null } : { state: d.state, waitingSince: null, snoozeUntil: null, alertedAt: null, unread: false });
  if (d.ownerId !== undefined) set.ownerId = d.ownerId;
  if (d.unread) set.unread = true;
  if (d.snoozeHours !== undefined) set.snoozeUntil = d.snoozeHours ? new Date(now.getTime() + d.snoozeHours * 3600_000) : null;
  await db.insert(T).values({ callId: call.id, submissionId: p.submissionId, memberKey: p.memberKey, unread: false, ...set, state: set.state ?? 'waiting' }).onConflictDoUpdate({ target: [T.submissionId, T.memberKey], set });
  await audit(db, me, 'apply.conversation', { type: 'apply_submission', id: p.submissionId }, `${p.reference}: conversation ${d.state ? { open: 'opened again', waiting: 'waiting for the person', done: 'marked as done' }[d.state] : d.ownerId !== undefined ? (d.ownerId ? 'given to a colleague' : 'given to nobody') : d.snoozeHours !== undefined ? 'put aside for later' : 'marked as unread'}`);
  return { ok: true };
}

export async function note(db: DB, me: Me, callId: string, who: string, raw: unknown) {
  const b = z.object({ body: z.string().trim().min(1, 'Write the note.').max(5000) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Write the note.');
  const { p } = await person(db, callId, who);
  await db.insert(applySubmissionEvents).values({ submissionId: p.submissionId, actorId: me.id, kind: 'note', body: b.data.body, meta: { member: p.memberKey } });
  await audit(db, me, 'apply.submission.note', { type: 'apply_submission', id: p.submissionId }, `Note on ${p.reference}`);   // never the note text
  return { ok: true };
}

const answerSchema = z.object({ subject: z.string().trim().min(1, 'Add a subject.').max(200).refine((v) => !/[\r\n]/.test(v), 'The subject is one line.'), body: z.string().trim().min(1, 'Write your answer.').max(20_000), files: z.array(z.string().uuid()).max(MAX_FILES).default([]), then: z.enum(['waiting', 'done']).default('done') }).strict();
/** Sends an answer to one person: quoted, threaded, signed by the colleague who writes it. */
export async function reply(db: DB, cfg: Config, me: Me, callId: string, who: string, raw: unknown, now = new Date()) {
  const b = answerSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the answer.');
  if (!mailSettings(cfg).ready) throw new AppError(409, 'Email sending isn’t set up. An administrator can set it up in Inbox → Settings.');
  const { call, p } = await person(db, callId, who), d = b.data;
  if (!p.canEmail) throw new AppError(409, `${p.name} has no email address. Call them instead.`);
  const bad = [...M.unknownVariables(d.subject), ...M.unknownVariables(d.body)];
  if (bad.length) throw new AppError(422, `Unknown variable: ${[...new Set(bad)].map((x) => `{{${x}}}`).join(', ')}.`);
  const hole = [d.subject, d.body].map((x) => x.match(M.PLACEHOLDER)?.[0]).find(Boolean);
  if (hole) throw new AppError(422, `Fill in or remove ${hole} before sending.`);
  if ((await M.checkParts(db, [d.body])).length) throw new AppError(422, 'Write to selected people from “New email” to add a form button.');
  const id = randomUUID(), [s] = await db.select().from(applySubmissions).where(eq(applySubmissions.id, p.submissionId));
  const [last] = await db.select({ id: R.id }).from(R).where(and(eq(R.submissionId, p.submissionId), eq(R.memberKey, p.memberKey), eq(R.auto, false))).orderBy(desc(R.receivedAt)).limit(1);
  const m = await db.transaction(async (tx) => {
    const t = tx as unknown as DB;
    const files = d.files.length ? await t.select().from(F).where(and(inArray(F.id, d.files), eq(F.submissionId, p.submissionId), isNull(F.replyId), isNull(F.messageId))) : [];
    if (files.length !== new Set(d.files).size) throw new AppError(409, 'An attached file is no longer there. Attach it again.');
    if (files.reduce((n, f) => n + f.bytes, 0) > MAX_OUT_BYTES) throw new AppError(422, 'The files are too large together. Send at most 15 MB.');
    const row = await M.enqueue(t, { call, sub: s, kind: 'reply', dedupeKey: `reply:${id}`, subject: d.subject, body: d.body, queuedBy: me.id, only: new Set([p.memberKey]), extra: { nextAttemptAt: new Date(now.getTime() + UNDO_SECONDS * 1000), replyToId: last?.id ?? null } });
    if (!row) throw new AppError(409, 'This email could not be prepared. Try again.');
    if (files.length) await t.update(F).set({ messageId: row.id }).where(inArray(F.id, files.map((f) => f.id)));
    const set = { state: d.then, waitingSince: null, snoozeUntil: null, alertedAt: null, unread: false, updatedAt: now };
    await t.insert(T).values({ callId: call.id, submissionId: p.submissionId, memberKey: p.memberKey, ownerId: me.id, ...set }).onConflictDoUpdate({ target: [T.submissionId, T.memberKey], set: { ...set, ownerId: sql`coalesce(${T.ownerId}, ${me.id}::uuid)` } });
    await audit(tx, me, 'apply.reply', { type: 'apply_submission', id: p.submissionId }, `Answered an email about ${p.reference}`);   // never the text or address
    return row;
  });
  return { id: m.id, undoSeconds: UNDO_SECONDS };
}
/** Takes an answer back before it leaves. Its text goes back to the editor. */
export async function undo(db: DB, me: Me, callId: string, who: string, id: string, now = new Date()) {
  const { p } = await person(db, callId, who);
  const [m] = uuid.safeParse(id).success ? await db.update(applyMessages).set({ status: 'cancelled', lastError: 'Taken back before it was sent.', updatedAt: now })
    .where(and(eq(applyMessages.id, id), eq(applyMessages.submissionId, p.submissionId), eq(applyMessages.memberKey, p.memberKey), eq(applyMessages.kind, 'reply'), eq(applyMessages.status, 'queued'), eq(applyMessages.attempts, 0))).returning() : [];
  if (!m) throw new AppError(409, 'Too late: this email has already been sent.');
  await db.update(F).set({ messageId: null }).where(eq(F.messageId, m.id));
  const [r] = await db.select({ at: R.receivedAt }).from(R).where(and(eq(R.submissionId, p.submissionId), eq(R.memberKey, p.memberKey), eq(R.auto, false))).orderBy(desc(R.receivedAt)).limit(1);
  await db.update(T).set({ state: r ? 'open' : 'waiting', waitingSince: r?.at ?? null, updatedAt: now }).where(and(eq(T.submissionId, p.submissionId), eq(T.memberKey, p.memberKey)));
  await audit(db, me, 'apply.reply.undo', { type: 'apply_submission', id: p.submissionId }, `Took back an answer about ${p.reference} before it was sent`);
  return { subject: m.subject, body: m.body, files: (await db.select().from(F).where(and(eq(F.submissionId, p.submissionId), isNull(F.messageId), isNull(F.replyId), eq(F.uploadedBy, me.id), gt(F.createdAt, new Date(now.getTime() - 24 * 3600_000))))).map(fileOut) };
}

// ---------------------------------------------------------------- files
export async function attach(db: DB, cfg: Config, me: Me, callId: string, who: string, name: string, bytes: Uint8Array) {
  const { call, p } = await person(db, callId, who);
  if (bytes.byteLength > MAX_OUT_BYTES) throw new AppError(422, 'This file is too large. Send at most 15 MB.');
  const d = await detect(bytes);
  if ('problem' in d) throw new AppError(422, d.problem);
  const st = store(cfg, bytes);
  const [f] = await db.insert(F).values({ callId: call.id, submissionId: p.submissionId, name: safeName(name || 'file', d.ext), storageKey: st.key, kind: d.kind, mime: d.mime, bytes: bytes.byteLength, uploadedBy: me.id }).returning();
  return fileOut(f);
}
export async function detach(db: DB, cfg: Config, callId: string, id: string) {
  const c = await loadCall(db, callId);
  const [f] = uuid.safeParse(id).success ? await db.delete(F).where(and(eq(F.id, id), eq(F.callId, c.id), isNull(F.replyId), isNull(F.messageId))).returning() : [];
  if (!f) throw new AppError(404, 'File not found.');
  removeStored(cfg, f.storageKey);
  return { ok: true };
}
export async function openFile(db: DB, cfg: Config, me: Me, callId: string, id: string) {
  const c = await loadCall(db, callId);
  const [f] = uuid.safeParse(id).success ? await db.select().from(F).where(and(eq(F.id, id), eq(F.callId, c.id))) : [];
  if (!f || !existsSync(filePath(cfg, f.storageKey))) throw new AppError(404, 'File not found.');
  await audit(db, me, 'apply.mail_file.open', { type: 'apply_submission', id: f.submissionId }, 'Opened a file from an email');
  return { name: f.name, mime: f.mime, bytes: new Uint8Array(readFileSync(filePath(cfg, f.storageKey))) };
}

// ---------------------------------------------------------------- ready replies
type Texts = Partial<Record<Lang, string>>;
/** Ready to use from the first day; the team changes them or adds its own (those of a call, or for every call). */
export const READY: { title: string; texts: Record<Lang, string> }[] = [
  { title: 'We are looking into it', texts: { en: 'Dear {{applicant_name}},\n\nThank you for your message. We are looking into it and will write to you again soon.', fr: 'Bonjour {{applicant_name}},\n\nMerci pour votre message. Nous regardons cela et revenons vers vous rapidement.', ar: 'مرحبًا {{applicant_name}}،\n\nشكرًا على رسالتك. نحن ننظر في الأمر وسنراسلك قريبًا.' } },
  { title: 'File received', texts: { en: 'Dear {{applicant_name}},\n\nThank you, we have received your file and added it to your application {{reference}}.', fr: 'Bonjour {{applicant_name}},\n\nMerci, nous avons bien reçu votre fichier et l’avons ajouté à votre candidature {{reference}}.', ar: 'مرحبًا {{applicant_name}}،\n\nشكرًا، توصلنا بملفك وأضفناه إلى طلبك {{reference}}.' } },
  { title: 'When you will get the result', texts: { en: 'Dear {{applicant_name}},\n\nThank you for your question. The team is still reviewing the applications. You will get the result by email by [date].', fr: 'Bonjour {{applicant_name}},\n\nMerci pour votre question. L’équipe étudie encore les candidatures. Vous recevrez le résultat par email avant le [date].', ar: 'مرحبًا {{applicant_name}}،\n\nشكرًا على سؤالك. ما زال الفريق يدرس الطلبات. ستتوصل بالنتيجة عبر البريد الإلكتروني قبل [التاريخ].' } },
  { title: 'Travel and accommodation', texts: { en: 'Dear {{applicant_name}},\n\nAbout travel and accommodation:\n\n[What is covered and what people arrange themselves]\n\nIf anything is unclear, answer this email.', fr: 'Bonjour {{applicant_name}},\n\nConcernant le transport et l’hébergement :\n\n[Ce qui est pris en charge et ce que chacun organise]\n\nSi quelque chose n’est pas clair, répondez à cet email.', ar: 'مرحبًا {{applicant_name}}،\n\nبخصوص التنقل والإقامة:\n\n[ما الذي نتكفل به وما الذي ينظمه كل مشارك]\n\nإذا كان هناك شيء غير واضح، أجب على هذه الرسالة.' } },
  { title: 'Sorry you can’t come', texts: { en: 'Dear {{applicant_name}},\n\nThank you for telling us. We are sorry you can’t join us this time, and we hope to see you at another activity.', fr: 'Bonjour {{applicant_name}},\n\nMerci de nous avoir prévenus. Nous regrettons que vous ne puissiez pas venir cette fois et espérons vous voir lors d’une autre activité.', ar: 'مرحبًا {{applicant_name}}،\n\nشكرًا على إخبارنا. نأسف لعدم تمكنك من الحضور هذه المرة، ونتمنى أن نراك في نشاط آخر.' } },
];
export async function saved(db: DB, callId: string) {
  const c = await loadCall(db, callId);
  const rows = await db.select().from(applySavedReplies).where(or(eq(applySavedReplies.callId, c.id), isNull(applySavedReplies.callId))).orderBy(asc(applySavedReplies.title));
  return { replies: [...rows.map((r) => ({ id: r.id, title: r.title, texts: r.texts, everyCall: !r.callId, own: true })), ...READY.map((r, i) => ({ id: `ready-${i}`, ...r, everyCall: true, own: false }))] };
}
const savedSchema = z.object({ title: z.string().trim().min(2, 'Give it a name.').max(80), texts: z.object({ en: z.string().trim().max(5000).optional(), fr: z.string().trim().max(5000).optional(), ar: z.string().trim().max(5000).optional() }).strict() }).strict();
export async function saveSaved(db: DB, me: Me, callId: string, id: string | null, raw: unknown) {
  const b = savedSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the text.');
  const c = await loadCall(db, callId), texts: Texts = Object.fromEntries(Object.entries(b.data.texts).filter(([, v]) => v));
  if (!Object.keys(texts).length) throw new AppError(422, 'Write the text in at least one language.');
  const bad = Object.values(texts).flatMap((t) => M.unknownVariables(t!));
  if (bad.length) throw new AppError(422, `Unknown variable: ${[...new Set(bad)].map((x) => `{{${x}}}`).join(', ')}.`);
  const v = { title: b.data.title, texts, updatedBy: me.id, updatedAt: new Date() };
  const [r] = id ? (uuid.safeParse(id).success ? await db.update(applySavedReplies).set(v).where(and(eq(applySavedReplies.id, id), eq(applySavedReplies.callId, c.id))).returning() : []) : await db.insert(applySavedReplies).values({ ...v, callId: c.id }).returning();
  if (!r) throw new AppError(404, 'This text no longer exists.');
  await audit(db, me, 'apply.saved_reply', { type: 'apply_call', id: c.id }, `Saved the ready reply “${r.title}”`);
  return { id: r.id };
}
export async function deleteSaved(db: DB, me: Me, callId: string, id: string) {
  const c = await loadCall(db, callId);
  const [r] = uuid.safeParse(id).success ? await db.delete(applySavedReplies).where(and(eq(applySavedReplies.id, id), eq(applySavedReplies.callId, c.id))).returning() : [];
  if (!r) throw new AppError(404, 'This text no longer exists.');
  await audit(db, me, 'apply.saved_reply.delete', { type: 'apply_call', id: c.id }, `Deleted the ready reply “${r.title}”`);
  return { ok: true };
}
