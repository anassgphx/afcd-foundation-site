// AFCD Apply, applicant side: public call state, drafts (autosave with optimistic concurrency), private uploads and
// resume links. Applicants have no Studio account: a draft is opened with "<draftId>.<secret>" (only the SHA-256 of the
// secret is stored). Every rule about time uses the server clock, never what the website page says.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, count, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyDrafts, applyFiles, applyForms, applyFormVersions, applyResumeTokens, applySubmissionEvents, applySubmissions } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit } from '../../audit.ts';
import { ipSalt } from '../forms/service.ts';
import { deliver } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { teamFromAnswers } from './team.ts';
import { allFields, applicantField, choiceList, FIELD_TYPES, FILE_TYPES, LIMITS, OTHER_MAX, t, takesOther, TIME, validate, type Answers, type FileRef, type FormDef, type TeamRow } from './engine.ts';
import { detect, MAX_DRAFT_BYTES, MAX_DRAFT_FILES, removeStored, safeName, store } from './files.ts';
import { queueReceipt } from './messages.ts';
import { canRemind, clearReminder, hasReminder, setReminder } from './reminders.ts';

const DRAFT_DAYS = 30;
export const RESUME_HOURS = 72;
const LIMIT = { draftsPerIpHour: 20, linksPerDraftHour: 3, linksPerIpHour: 10, linksPerAddressDay: 5, linksPerDay: 150 };
/** Links sent to each address in the last day (hashed). A link goes to whatever address is typed, so without this anyone
 *  could fill a stranger's inbox and use up the day's email allowance. In memory: one Studio process, and a restart only forgets. */
const linksTo = new Map<string, number[]>();
/** 30 days from now, or the draft's own date when that is later (kept until the deadline for a reminder). */
const laterOf = (now: Date) => sql`greatest(${applyDrafts.expiresAt}, ${new Date(now.getTime() + DRAFT_DAYS * 864e5).toISOString()}::timestamptz)`;
export const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const hashIp = (cfg: Config, ip: string | null) => (ip ? sha(`${ipSalt(cfg)}:apply:${ip}`) : null);
export const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type PublicState = 'upcoming' | 'open' | 'paused' | 'closed';
type Call = typeof applyCalls.$inferSelect;
type Draft = typeof applyDrafts.$inferSelect;

/** The call as applicants see it right now (server time). Calls that were never released do not exist publicly. */
export function publicState(c: Call, now = new Date()): PublicState | null {
  if (c.status === 'scheduled') return 'upcoming';
  if (c.status === 'paused') return c.closesAt && c.closesAt <= now ? 'closed' : 'paused';
  if (c.status === 'open') return !c.closesAt || c.closesAt > now ? (c.opensAt && c.opensAt > now ? 'upcoming' : 'open') : 'closed';
  if (['closed', 'under_evaluation', 'completed'].includes(c.status)) return 'closed';
  return null;
}
/** Applications counted against the call's cap: every application not in the bin. */
async function received(db: DB, callId: string) {
  const [{ n }] = await db.select({ n: count() }).from(applySubmissions).where(and(eq(applySubmissions.callId, callId), isNull(applySubmissions.deletedAt)));
  return n;
}
/** "full" when the call has as many applications as its cap: the form takes no new ones (changes still work). */
export const isFull = async (db: DB, c: Call) => c.maxApplications !== null && (await received(db, c.id)) >= c.maxApplications;
async function callInfo(db: DB, c: Call, now: Date) {
  const st = publicState(c, now);
  return { slug: c.slug, reference: c.reference, title: c.title, state: st === 'open' && (await isFull(db, c)) ? 'full' as const : st, allowEdits: c.allowEdits && st === 'open',
    opensAt: c.opensAt, closesAt: c.closesAt, timeZone: c.timeZone, contactEmail: c.contactEmail, serverTime: now.toISOString() };
}
const FULL = 'This call has received as many applications as it can take. Applications are closed.';
/** Stages in which an applicant may still change a submitted application (the call must allow it, until the deadline). */
const EDITABLE = ['submitted', 'eligibility_review', 'under_evaluation'];

async function callBySlug(db: DB, slug: string) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 80) throw new AppError(404, 'This call does not exist.');
  const [c] = await db.select().from(applyCalls).where(eq(applyCalls.slug, slug));
  if (!c || !publicState(c)) throw new AppError(404, 'This call does not exist.');
  return c;
}
async function liveVersion(db: DB, callId: string) {
  const [r] = await db.select({ v: applyFormVersions }).from(applyForms).innerJoin(applyFormVersions, eq(applyFormVersions.id, applyForms.publishedVersionId)).where(eq(applyForms.callId, callId));
  return r?.v ?? null;
}

export async function publicCall(db: DB, slug: string, now = new Date()) {
  const c = await callBySlug(db, slug);
  const v = await liveVersion(db, c.id);
  return { call: await callInfo(db, c, now), version: v ? { id: v.id, number: v.number, definition: v.definition } : null };
}

// ---------------------------------------------------------------- Drafts
const startSchema = z.object({ lang: z.enum(['en', 'fr', 'ar']).default('en'), website: z.string().max(200).optional().default(''), t: z.number().int().nonnegative().optional() }).strict();

export async function createDraft(db: DB, cfg: Config, slug: string, raw: unknown, ip: string | null, now = new Date()) {
  const b = startSchema.safeParse(raw ?? {});
  if (!b.success) throw new AppError(422, 'Could not start the application.');
  const c = await callBySlug(db, slug);
  const st = publicState(c, now);
  if (st !== 'open') throw new AppError(409, st === 'upcoming' ? 'Applications are not open yet.' : st === 'paused' ? 'Applications are paused for a moment. Please try again later.' : 'Applications for this call are closed.');
  if (await isFull(db, c)) throw new AppError(409, FULL, [{ path: 'state', message: 'full' }]);
  const v = await liveVersion(db, c.id);
  if (!v) throw new AppError(409, 'The application form is not available yet.');
  if (b.data.website) throw new AppError(422, 'Could not start the application.');             // honeypot
  const ipHash = hashIp(cfg, ip);
  if (ipHash) {
    const [{ n }] = await db.select({ n: count() }).from(applyDrafts).where(and(eq(applyDrafts.ipHash, ipHash), gte(applyDrafts.createdAt, new Date(now.getTime() - 3600_000))));
    if (n >= LIMIT.draftsPerIpHour) throw new AppError(429, 'Too many applications were started from this connection. Please wait an hour and try again.');
  }
  const secret = randomBytes(32).toString('base64url');
  const [d] = await db.insert(applyDrafts).values({ callId: c.id, versionId: v.id, secretHash: sha(secret), lang: b.data.lang, ipHash, expiresAt: new Date(now.getTime() + DRAFT_DAYS * 864e5) }).returning();
  return { token: `${d.id}.${secret}`, draft: await draftView(db, d, now) };
}

/** The draft a bearer token opens, or 401. Constant-time comparison of the secret's hash. */
export async function draftFromToken(db: DB, header: string | undefined, now = new Date(), opts: { allowSubmitted?: boolean } = {}) {
  const m = /^Bearer ([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(header ?? '');
  const fail = () => new AppError(404, 'This application draft cannot be opened. It may have expired or been submitted.');
  if (!m) throw fail();
  const [d] = await db.select().from(applyDrafts).where(eq(applyDrafts.id, m[1]));
  if (!d) throw fail();
  const a = Buffer.from(d.secretHash, 'hex'), b = Buffer.from(sha(m[2]), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b) || (d.status !== 'active' && d.status !== 'editing' && !(opts.allowSubmitted && d.status === 'submitted')) || (d.status !== 'submitted' && d.expiresAt <= now)) throw fail();
  return d;
}

async function versionOf(db: DB, d: Draft) {
  const [v] = await db.select().from(applyFormVersions).where(eq(applyFormVersions.id, d.versionId));
  return v;
}
const fileRef = (f: typeof applyFiles.$inferSelect): FileRef & { field: string } => ({ id: f.id, name: f.originalName, bytes: f.bytes, mime: f.mime, field: f.fieldId });

export async function draftView(db: DB, d: Draft, now = new Date()) {
  const [c] = await db.select().from(applyCalls).where(eq(applyCalls.id, d.callId));
  const v = await versionOf(db, d);
  const files = await db.select().from(applyFiles).where(eq(applyFiles.draftId, d.id));
  return { id: d.id, rev: d.rev, page: d.page, lang: d.lang, answers: d.answers, updatedAt: d.updatedAt, expiresAt: d.expiresAt,
    call: await callInfo(db, c, now), version: { id: v.id, number: v.number, definition: v.definition }, files: files.map(fileRef), reminder: await hasReminder(db, d.id),
    editing: d.status === 'editing' ? { reference: (await db.select({ r: applySubmissions.reference }).from(applySubmissions).where(eq(applySubmissions.draftId, d.id)))[0]?.r ?? '' } : null };
}

const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
/** An applicant's own answer for "Other": one line, trimmed, OTHER_MAX characters at most; null when there is none. */
const ownWords = (v: unknown) => { if (typeof v !== 'string') return null; const x = clean(v).replace(/[\r\n]+/g, ' ').trim().slice(0, OTHER_MAX).trim(); return x || null; };
/** Keeps only answers that fit the form version's questions (shape and type, not yet completeness: a draft may be partial). */
export function sanitizeAnswers(def: FormDef, raw: Record<string, unknown>, files: Map<string, FileRef & { field: string }>): Answers {
  const out: Answers = {};
  for (const f of allFields(def)) {
    if (!FIELD_TYPES[f.type]?.input || !(f.id in raw)) continue;
    const v = raw[f.id];
    if (v === null || v === undefined || v === '') continue;
    const opts = new Set((f.config?.options ?? []).map((o) => o.value));
    switch (f.type) {
      case 'short_text': case 'long_text': case 'email': case 'phone': case 'url':
        if (typeof v === 'string') out[f.id] = clean(v).slice(0, 20000); break;
      case 'number':
        if (typeof v === 'number' && Number.isFinite(v)) out[f.id] = v; else if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) && v.length < 30) out[f.id] = Number(v); break;
      case 'date': if (typeof v === 'string' && DATE.test(v)) out[f.id] = v; break;
      case 'time': if (typeof v === 'string' && TIME.test(v)) out[f.id] = v; break;
      case 'linear_scale': case 'rating': { const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,2}$/.test(v) ? Number(v) : NaN; if (Number.isInteger(n)) out[f.id] = n; break; }
      // with "Other" (built in, or an option labelled Other), the applicant's own words are kept: one line, OTHER_MAX at most
      case 'single_choice': { const own = takesOther(f) ? ownWords(v) : null; if (typeof v === 'string' && opts.has(v)) out[f.id] = v; else if (own) out[f.id] = own; break; }
      // a question changed from one answer (multiple choice) to checkboxes: a single answer saved before becomes a one-item list
      case 'multi_choice': if (Array.isArray(v) || typeof v === 'string') {
        const list = typeof v === 'string' ? [v] : v, other = takesOther(f);
        const xs = [...new Set(list.filter((x): x is string => typeof x === 'string' && opts.has(x)))];
        const own = other ? list.map(ownWords).find((x, i) => x && !opts.has(list[i] as string)) : null;
        if (own) xs.push(own);
        if (xs.length) out[f.id] = xs;
      } break;
      case 'grid': if (Array.isArray(v)) {
        // one pair per row: a later choice for the same row replaces the earlier one; rows kept in the form's order
        const ok = new Set(choiceList(f).map((o) => o.value)), byRow = new Map<string, string>();
        for (const x of v) if (typeof x === 'string' && ok.has(x)) byRow.set(x.slice(0, x.indexOf(':')), x);
        const xs = (f.config?.rows ?? []).map((r) => byRow.get(r.value)).filter((x): x is string => !!x);
        if (xs.length) out[f.id] = xs;
      } break;
      case 'yes_no': case 'consent': if (typeof v === 'boolean') out[f.id] = v; break;
      // team members: up to the limit, each a name, email and optional phone and age (a draft may hold half-filled rows)
      case 'team': if (Array.isArray(v)) {
        const str = (x: unknown, n: number) => typeof x === 'string' ? clean(x).replace(/[\r\n]+/g, ' ').trim().slice(0, n) : '';
        const rows = v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)).slice(0, LIMITS.teamMax).map((x) => {
          const r = x as Record<string, unknown>, row: TeamRow = { name: str(r.name, 200), email: str(r.email, 200).toLowerCase() };
          if (f.config?.askPhone !== 'off' && str(r.phone, 40)) row.phone = str(r.phone, 40);
          if (f.config?.askAge && str(r.age, 40)) row.age = str(r.age, 40);
          return row;
        }).filter((r) => r.name || r.email || r.phone || r.age);
        if (rows.length) out[f.id] = rows;
      } break;
      case 'file': if (Array.isArray(v)) {
        const refs = v.map((x) => (x && typeof x === 'object' ? files.get(String((x as { id?: unknown }).id)) : undefined)).filter((x): x is FileRef & { field: string } => !!x && x.field === f.id);
        if (refs.length) out[f.id] = refs.map(({ field: _f, ...r }) => r);
      } break;
    }
  }
  return out;
}

const saveSchema = z.object({ answers: z.record(z.string().max(40), z.unknown()), page: z.string().max(40).nullable().optional(), rev: z.number().int().min(1), lang: z.enum(['en', 'fr', 'ar']).optional() }).strict();

async function assertOpen(db: DB, d: Draft, now: Date) {
  const [c] = await db.select().from(applyCalls).where(eq(applyCalls.id, d.callId));
  const st = publicState(c, now);
  if (st !== 'open') throw new AppError(409, st === 'paused' ? 'Applications are paused for a moment. Your answers are kept; try again later.' : 'Applications for this call are closed. Changes can no longer be saved.', [{ path: 'state', message: st ?? 'closed' }]);
  if (d.status === 'editing' && !c.allowEdits) throw new AppError(409, 'This call no longer accepts changes to submitted applications.', [{ path: 'state', message: 'closed' }]);
  return c;
}

export async function saveDraft(db: DB, d: Draft, raw: unknown, now = new Date()) {
  const b = saveSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, 'The answers could not be read.');
  await assertOpen(db, d, now);
  const v = await versionOf(db, d);
  const def = v.definition as unknown as FormDef;
  const files = new Map((await db.select().from(applyFiles).where(eq(applyFiles.draftId, d.id))).map((f) => [f.id, fileRef(f)]));
  const answers = sanitizeAnswers(def, b.data.answers, files);
  const page = b.data.page && (b.data.page === 'review' || def.pages.some((p) => p.id === b.data.page)) ? b.data.page : null;
  const [u] = await db.update(applyDrafts).set({ answers: answers as Record<string, unknown>, page, lang: b.data.lang ?? d.lang, rev: sql`${applyDrafts.rev} + 1`, updatedAt: now, ...(d.status === 'active' ? { expiresAt: laterOf(now) } : {}) })
    .where(and(eq(applyDrafts.id, d.id), eq(applyDrafts.rev, b.data.rev), inArray(applyDrafts.status, ['active', 'editing']))).returning({ rev: applyDrafts.rev, updatedAt: applyDrafts.updatedAt });
  if (!u) throw new AppError(409, 'This application was changed in another window or device. Reload to continue with the latest answers.', [{ path: 'rev', message: 'stale' }]);
  return { rev: u.rev, savedAt: u.updatedAt, answers };
}

// ---------------------------------------------------------------- Files
export async function uploadFile(db: DB, cfg: Config, d: Draft, fieldId: string, file: { name: string; bytes: Uint8Array }, now = new Date()) {
  await assertOpen(db, d, now);
  const def = (await versionOf(db, d)).definition as unknown as FormDef;
  const f = allFields(def).find((x) => x.id === fieldId);
  if (!f || f.type !== 'file') throw new AppError(422, 'This question does not take files.');
  const c = f.config ?? {};
  const maxBytes = Math.min(c.maxMb ?? 10, 25) * 1048576;
  if (file.bytes.byteLength > maxBytes) throw new AppError(422, `The file is larger than ${c.maxMb ?? 10} MB.`);
  const found = await detect(file.bytes);
  if ('problem' in found) throw new AppError(422, found.problem);
  const accepted = c.accept?.length ? c.accept : ['pdf'];
  if (!accepted.includes(found.kind)) throw new AppError(422, `This question accepts ${accepted.map((k) => FILE_TYPES[k]?.label ?? k).join(', ')}.`);
  const mine = await db.select().from(applyFiles).where(eq(applyFiles.draftId, d.id));
  if (mine.filter((x) => x.fieldId === fieldId).length >= (c.maxFiles ?? 1)) throw new AppError(422, `This question takes at most ${c.maxFiles ?? 1} file${(c.maxFiles ?? 1) === 1 ? '' : 's'}. Remove one first.`);
  if (mine.length >= MAX_DRAFT_FILES || mine.reduce((s, x) => s + x.bytes, 0) + file.bytes.byteLength > MAX_DRAFT_BYTES) throw new AppError(422, 'This application already has as many files as it can hold.');
  const s = store(cfg, file.bytes);
  try {
    const [row] = await db.insert(applyFiles).values({ draftId: d.id, callId: d.callId, fieldId, originalName: safeName(file.name, found.ext), storageKey: s.key, kind: found.kind, mime: found.mime, bytes: file.bytes.byteLength, sha256: s.sha256 }).returning();
    return fileRef(row);
  } catch (e) { removeStored(cfg, s.key); throw e; }
}

export async function deleteFile(db: DB, cfg: Config, d: Draft, fileId: string, now = new Date()) {
  await assertOpen(db, d, now);
  if (!z.string().uuid().safeParse(fileId).success) throw new AppError(404, 'File not found.');
  const [kept] = await db.select({ s: applyFiles.submissionId }).from(applyFiles).where(and(eq(applyFiles.id, fileId), eq(applyFiles.draftId, d.id)));
  if (kept?.s) return { ok: true };   // still in the submitted application until the changes are submitted
  const [f] = await db.delete(applyFiles).where(and(eq(applyFiles.id, fileId), eq(applyFiles.draftId, d.id))).returning();
  if (!f) throw new AppError(404, 'File not found.');
  removeStored(cfg, f.storageKey);
  return { ok: true };
}

// ---------------------------------------------------------------- Resume links
type LinkText = { subject: string; heading: string; preheader: string; body: string; button: string };
/** {t} the call, {r} the reference, {h} the hours it works, {u} the address. */
const LINK_TEXT: Record<'resume' | 'edit', Record<'en' | 'fr' | 'ar', LinkText>> = {
  resume: {
    en: { subject: 'Continue your application: {t}', heading: 'Continue your application', preheader: 'A link to continue your application for {t}', button: 'Continue my application',
      body: 'You asked for a link to continue your application for “{t}”, on this or another device.\n\nThe link works once, for {h} hours. Your answers are not in this email: they stay in your saved application.\n\nIf the button does not work, copy this address into your browser:\n{u}\n\nIf you did not ask for this, you can ignore this email.' },
    fr: { subject: 'Continuez votre candidature : {t}', heading: 'Continuez votre candidature', preheader: 'Un lien pour continuer votre candidature à {t}', button: 'Continuer ma candidature',
      body: 'Vous avez demandé un lien pour continuer votre candidature à « {t} », sur cet appareil ou un autre.\n\nLe lien est valable une fois, pendant {h} heures. Vos réponses ne figurent pas dans cet e-mail : elles restent dans votre candidature enregistrée.\n\nSi le bouton ne fonctionne pas, copiez cette adresse dans votre navigateur :\n{u}\n\nSi vous n’avez rien demandé, vous pouvez ignorer cet e-mail.' },
    ar: { subject: 'تابع طلبك: {t}', heading: 'تابع طلبك', preheader: 'رابط لمتابعة طلبك إلى {t}', button: 'متابعة طلبي',
      body: 'طلبت رابطًا لمتابعة طلبك إلى «{t}» من هذا الجهاز أو من جهاز آخر.\n\nالرابط صالح مرة واحدة لمدة {h} ساعة. إجاباتك غير موجودة في هذه الرسالة، فهي محفوظة في طلبك.\n\nإذا لم يعمل الزر، انسخ هذا العنوان في متصفحك:\n{u}\n\nإذا لم تطلب ذلك، يمكنك تجاهل هذه الرسالة.' },
  },
  edit: {
    en: { subject: 'Change your application: {t}', heading: 'Change your application', preheader: 'A link to change your application {r}', button: 'Change my application',
      body: 'You asked to change your application {r} for “{t}”.\n\nThe link works once, for {h} hours, and only until the deadline. Your application stays as it is until you submit your changes.\n\nIf the button does not work, copy this address into your browser:\n{u}\n\nIf you did not ask for this, you can ignore this email: nothing changes.' },
    fr: { subject: 'Modifiez votre candidature : {t}', heading: 'Modifiez votre candidature', preheader: 'Un lien pour modifier votre candidature {r}', button: 'Modifier ma candidature',
      body: 'Vous avez demandé à modifier votre candidature {r} à « {t} ».\n\nLe lien est valable une fois, pendant {h} heures, et seulement jusqu’à la date limite. Votre candidature reste telle quelle tant que vous n’avez pas envoyé vos modifications.\n\nSi le bouton ne fonctionne pas, copiez cette adresse dans votre navigateur :\n{u}\n\nSi vous n’avez rien demandé, vous pouvez ignorer cet e-mail : rien ne change.' },
    ar: { subject: 'عدّل طلبك: {t}', heading: 'عدّل طلبك', preheader: 'رابط لتعديل طلبك {r}', button: 'تعديل طلبي',
      body: 'طلبت تعديل طلبك {r} إلى «{t}».\n\nالرابط صالح مرة واحدة لمدة {h} ساعة، وحتى آخر أجل فقط. يبقى طلبك كما هو إلى أن ترسل التعديلات.\n\nإذا لم يعمل الزر، انسخ هذا العنوان في متصفحك:\n{u}\n\nإذا لم تطلب ذلك، يمكنك تجاهل هذه الرسالة: لن يتغير شيء.' },
  },
};
/** A link email in the applicant's language. */
function linkEmail(kind: 'resume' | 'edit', lang: string, title: string, url: string, reference = '') {
  const l = lang === 'fr' || lang === 'ar' ? lang : 'en', x = LINK_TEXT[kind][l];
  const vars: Record<string, string> = { t: title, r: reference, h: String(RESUME_HOURS), u: url };
  const fill = (v: string) => v.replace(/\{([trhu])\}/g, (_, k: string) => vars[k]);
  const line = (v: string, max: number) => fill(v).replace(/[\r\n]+/g, ' ').slice(0, max);
  return { lang: l as 'en' | 'fr' | 'ar', subject: line(x.subject, 180), heading: x.heading, preheader: line(x.preheader, 140), body: fill(x.body), button: { label: x.button, url } };
}

/** Emails a single-use link (72 h) that reopens this draft on another device. The email never contains answers. */
export async function sendResumeLink(db: DB, cfg: Config, d: Draft, raw: unknown, ip: string | null, now = new Date()) {
  const b = z.object({ email: z.string().trim().max(160), remind: z.boolean().optional() }).strict().safeParse(raw);
  if (!b.success || !EMAIL.test(b.data.email)) throw new AppError(422, 'Enter a valid email address.');
  const ipHash = hashIp(cfg, ip);
  const hour = new Date(now.getTime() - 3600_000);
  const [{ n }] = await db.select({ n: count() }).from(applyResumeTokens).where(and(eq(applyResumeTokens.draftId, d.id), gte(applyResumeTokens.createdAt, hour)));
  const [{ m }] = ipHash ? await db.select({ m: count() }).from(applyResumeTokens).where(and(eq(applyResumeTokens.ipHash, ipHash), gte(applyResumeTokens.createdAt, hour))) : [{ m: 0 }];
  if (n >= LIMIT.linksPerDraftHour || m >= LIMIT.linksPerIpHour) throw new AppError(429, 'Too many links were requested. Please wait an hour.');
  const dayAgo = now.getTime() - 864e5, to = sha(`${ipSalt(cfg)}:link:${b.data.email.toLowerCase()}`);
  for (const [k, v] of linksTo) if (!v.some((x) => x > dayAgo)) linksTo.delete(k);
  const sentTo = (linksTo.get(to) ?? []).filter((x) => x > dayAgo);
  const [{ all }] = await db.select({ all: count() }).from(applyResumeTokens).where(and(isNotNull(applyResumeTokens.ipHash), gte(applyResumeTokens.createdAt, new Date(dayAgo))));   // asked for by visitors, not the reminders staff send
  if (sentTo.length >= LIMIT.linksPerAddressDay || all >= LIMIT.linksPerDay) throw new AppError(429, 'Too many links were sent today. Your answers are saved on this device: continue here, or try again tomorrow.');
  linksTo.set(to, [...sentTo, now.getTime()]);
  const [c] = await db.select().from(applyCalls).where(eq(applyCalls.id, d.callId));
  const raw32 = randomBytes(32).toString('base64url');
  const [tok] = await db.insert(applyResumeTokens).values({ draftId: d.id, tokenHash: sha(raw32), ipHash, expiresAt: new Date(now.getTime() + RESUME_HOURS * 3600_000) }).returning();
  const url = `${cfg.publicSiteUrl.replace(/\/?$/, '/')}apply-${c.slug}.html#resume=${raw32}`;
  const { subject, ...content } = linkEmail('resume', d.lang, c.title, url);
  const msg = await compose(db, { subject, ...content });
  try { await deliver(cfg, { to: b.data.email, subject, ...msg }); }
  catch (e) { linksTo.set(to, sentTo); await db.delete(applyResumeTokens).where(eq(applyResumeTokens.id, tok.id)); throw e; }
  // the optional deadline reminder: kept only once this email was accepted; unticking the box takes it back
  if (b.data.remind === true && d.status === 'active' && publicState(c, now) === 'open' && canRemind(c, now)) await setReminder(db, d.id, b.data.email, now, c.closesAt!);
  else if (b.data.remind === false) await clearReminder(db, d.id);
  await audit(db, null, 'apply.resume_link', { type: 'apply_draft', id: d.id }, `Resume link sent for ${c.reference}`);   // never the address
  return { ok: true, expiresInHours: RESUME_HOURS };
}

/** Exchanges a resume link for a fresh draft token (the old secret stops working). Single use. */
export async function resumeDraft(db: DB, raw: unknown, now = new Date()) {
  const b = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict().safeParse(raw);
  const fail = new AppError(404, 'This link has expired or was already used. Ask for a new one from the application page.');
  if (!b.success) throw fail;
  const [t] = await db.update(applyResumeTokens).set({ usedAt: now }).where(and(eq(applyResumeTokens.tokenHash, sha(b.data.token)), isNull(applyResumeTokens.usedAt), gte(applyResumeTokens.expiresAt, now))).returning();
  if (!t) throw fail;
  const secret = randomBytes(32).toString('base64url');
  const [cur] = await db.select().from(applyDrafts).where(eq(applyDrafts.id, t.draftId));
  let d: Draft | undefined;
  if (cur && (cur.status === 'submitted' || cur.status === 'editing') && t.purpose === 'edit') {
    // a change link: the submitted application's answers become the working copy, until the deadline
    const [c] = await db.select().from(applyCalls).where(eq(applyCalls.id, cur.callId));
    const [s] = await db.select().from(applySubmissions).where(and(eq(applySubmissions.draftId, cur.id), isNull(applySubmissions.deletedAt)));
    if (!s || !c.allowEdits || publicState(c, now) !== 'open' || !EDITABLE.includes(s.status)) throw new AppError(409, 'This application can no longer be changed.');
    const until = c.closesAt && c.closesAt.getTime() < now.getTime() + DRAFT_DAYS * 864e5 ? c.closesAt : new Date(now.getTime() + DRAFT_DAYS * 864e5);
    [d] = await db.update(applyDrafts).set({ secretHash: sha(secret), status: 'editing', answers: cur.status === 'editing' ? cur.answers : s.answers, page: null, rev: sql`${applyDrafts.rev} + 1`, updatedAt: now, expiresAt: until })
      .where(eq(applyDrafts.id, cur.id)).returning();
  } else if (t.purpose !== 'edit') {
    [d] = await db.update(applyDrafts).set({ secretHash: sha(secret), updatedAt: now, expiresAt: laterOf(now) }).where(and(eq(applyDrafts.id, t.draftId), eq(applyDrafts.status, 'active'), gte(applyDrafts.expiresAt, now))).returning();
  }
  if (!d) throw fail;
  // every other link for this draft stops working too
  await db.update(applyResumeTokens).set({ usedAt: now }).where(and(eq(applyResumeTokens.draftId, d.id), isNull(applyResumeTokens.usedAt)));
  return { token: `${d.id}.${secret}`, draft: await draftView(db, d, now) };
}

/** "Change my application": the applicant gives the email address and reference of a submitted application. If they
 *  match, the call allows changes and the deadline has not passed, a single-use link (72 h) goes to the address the
 *  application was made with. The answer is the same either way, so nobody can test which addresses applied. */
export async function sendEditLink(db: DB, cfg: Config, slug: string, raw: unknown, ip: string | null, now = new Date()) {
  const b = z.object({ email: z.string().trim().max(160), reference: z.string().trim().max(40), website: z.string().max(200).optional().default('') }).strict().safeParse(raw);
  if (!b.success || !EMAIL.test(b.data.email)) throw new AppError(422, 'Enter the email address and the reference of your application.');
  const c = await callBySlug(db, slug);
  if (!c.allowEdits || publicState(c, now) !== 'open') throw new AppError(409, 'Applications to this call can no longer be changed.');
  const ok = { ok: true, expiresInHours: RESUME_HOURS };
  if (b.data.website) return ok;   // honeypot
  const ipHash = hashIp(cfg, ip);
  if (ipHash) {
    const [{ m }] = await db.select({ m: count() }).from(applyResumeTokens).where(and(eq(applyResumeTokens.ipHash, ipHash), gte(applyResumeTokens.createdAt, new Date(now.getTime() - 3600_000))));
    if (m >= LIMIT.linksPerIpHour) throw new AppError(429, 'Too many links were requested. Please wait an hour.');
  }
  const [s] = await db.select().from(applySubmissions).where(and(eq(applySubmissions.callId, c.id), eq(applySubmissions.reference, b.data.reference.toUpperCase()), isNull(applySubmissions.deletedAt)));
  // the link only ever goes to the address the application was made with, so a wrong guess learns nothing and changes nothing
  if (!s || !s.draftId || s.applicantEmail !== b.data.email.toLowerCase() || !EDITABLE.includes(s.status)) return ok;
  const [{ n }] = await db.select({ n: count() }).from(applyResumeTokens).where(and(eq(applyResumeTokens.draftId, s.draftId), gte(applyResumeTokens.createdAt, new Date(now.getTime() - 3600_000))));
  if (n >= LIMIT.linksPerDraftHour) return ok;
  const raw32 = randomBytes(32).toString('base64url');
  const [tok] = await db.insert(applyResumeTokens).values({ draftId: s.draftId, tokenHash: sha(raw32), purpose: 'edit', ipHash, expiresAt: new Date(now.getTime() + RESUME_HOURS * 3600_000) }).returning();
  const url = `${cfg.publicSiteUrl.replace(/\/?$/, '/')}apply-${c.slug}.html#resume=${raw32}`;
  const { subject, ...content } = linkEmail('edit', s.lang, c.title, url, s.reference);
  const msg = await compose(db, { subject, ...content });
  try { await deliver(cfg, { to: s.applicantEmail, subject, ...msg }); }
  catch (e) { await db.delete(applyResumeTokens).where(eq(applyResumeTokens.id, tok.id)); throw e; }
  await audit(db, null, 'apply.edit_link', { type: 'apply_submission', id: s.id }, `Change link sent for ${s.reference}`);   // never the address
  return ok;
}

/** Deletes expired drafts with their files (disk first, then rows). Called from the server's minute tick. */
export async function purgeExpiredDrafts(db: DB, cfg: Config, now = new Date()) {
  const stale = await db.select({ id: applyDrafts.id }).from(applyDrafts).where(and(eq(applyDrafts.status, 'editing'), lt(applyDrafts.expiresAt, now))).limit(500);
  if (stale.length) {
    const ids = stale.map((x) => x.id);
    const extra = await db.select().from(applyFiles).where(and(inArray(applyFiles.draftId, ids), isNull(applyFiles.submissionId)));
    for (const f of extra) removeStored(cfg, f.storageKey);
    if (extra.length) await db.delete(applyFiles).where(inArray(applyFiles.id, extra.map((f) => f.id)));
    await db.update(applyDrafts).set({ status: 'submitted', updatedAt: now }).where(inArray(applyDrafts.id, ids));
  }
  const old = await db.select({ id: applyDrafts.id }).from(applyDrafts).where(and(eq(applyDrafts.status, 'active'), lt(applyDrafts.expiresAt, now))).limit(500);
  if (!old.length) return stale.length;
  const ids = old.map((x) => x.id);
  const files = await db.select().from(applyFiles).where(inArray(applyFiles.draftId, ids));
  for (const f of files) removeStored(cfg, f.storageKey);
  await db.delete(applyFiles).where(inArray(applyFiles.draftId, ids));
  await db.delete(applyDrafts).where(inArray(applyDrafts.id, ids));
  return ids.length;
}

// ---------------------------------------------------------------- Submit
/** Who the application is from, for staff lists and search: the questions marked as the applicant's name and email
 *  (applicantField), or for older forms the usual guess. */
export function applicantOf(def: FormDef, answers: Answers) {
  const has = (f: { id: string } | undefined) => (f && typeof answers[f.id] === 'string' ? f : undefined);
  const email = has(applicantField(def, 'email')), name = has(applicantField(def, 'name'));
  return { name: name ? String(answers[name.id]).slice(0, 200) : '', email: email ? String(answers[email.id]).trim().toLowerCase().slice(0, 200) : '' };
}

const submitSchema = z.object({ idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,80}$/) }).strict();

/** Final submission: ONE transaction. The server re-validates every answer against the draft's form version (hidden
 *  answers dropped, required-ness and calculations recomputed), checks the deadline on its own clock, stores the
 *  application with its consent and automatic eligibility, attaches the files and closes the draft. Sending the same
 *  idempotency key again, or submitting an already-submitted draft, returns the same reference: never a second
 *  application. The reference is only returned once the transaction has committed. */
export async function submitDraft(db: DB, cfg: Config, d0: Draft, raw: unknown, ip: string | null, now = new Date()) {
  const b = submitSchema.safeParse(raw ?? {});
  if (!b.success) throw new AppError(422, 'The request is missing its submission key. Reload the page and try again.');
  const key = b.data.idempotencyKey;
  const result = await db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const [d] = await t2.select().from(applyDrafts).where(eq(applyDrafts.id, d0.id)).for('update');
    if (d.status === 'editing') return resubmit(t2, d, now);
    const [done] = await t2.select().from(applySubmissions).where(sql`${applySubmissions.draftId} = ${d.id} or (${applySubmissions.callId} = ${d.callId} and ${applySubmissions.idempotencyKey} = ${key})`);
    if (done) return { reference: done.reference, submittedAt: done.submittedAt, already: true };
    if (d.status !== 'active') throw new AppError(409, 'This application was already submitted.');
    const [c] = await t2.select().from(applyCalls).where(eq(applyCalls.id, d.callId)).for('update');   // serializes references per call
    const st = publicState(c, now);
    if (st !== 'open') throw new AppError(409, st === 'paused' ? 'Applications are paused for a moment. Your answers are kept; please try again later.' : 'The deadline has passed: applications for this call are closed.');
    if (await isFull(t2, c)) throw new AppError(409, FULL, [{ path: 'state', message: 'full' }]);
    const [v] = await t2.select().from(applyFormVersions).where(eq(applyFormVersions.id, d.versionId));
    const def = v.definition as unknown as FormDef;
    const files = await t2.select().from(applyFiles).where(eq(applyFiles.draftId, d.id));
    const fileMap = new Map(files.map((f) => [f.id, fileRef(f)]));
    const answers = sanitizeAnswers(def, d.answers, fileMap);
    const checked = validate(def, answers);
    if (!checked.ok) throw new AppError(422, 'Some answers need attention before you can submit.', checked.errors.map((e) => ({ path: `${e.page}.${e.field}`, message: e.message.en, messages: e.message })));
    const ev = checked.evaluation;
    const kept = checked.answers;
    const consent = allFields(def).filter((f) => f.type === 'consent' && kept[f.id] === true)
      .map((f) => ({ field: f.id, label: t(f.label), text: t(f.config?.text), at: now.toISOString() }));
    const who = applicantOf(def, kept);
    await assertNewEmail(t2, c, who.email);
    // the next number after the highest one given, not a count: an erased application must not make two share a number
    const [{ n }] = await t2.select({ n: sql<number>`coalesce(max(substring(${applySubmissions.reference} from '[0-9]+$')::int), 0)::int` }).from(applySubmissions).where(eq(applySubmissions.callId, c.id));
    const reference = `${c.reference}-${String(n + 1).padStart(4, '0')}`;
    const [s] = await t2.insert(applySubmissions).values({
      callId: c.id, versionId: v.id, draftId: d.id, reference, idempotencyKey: key, answers: kept as Record<string, unknown>,
      applicantName: who.name, applicantEmail: who.email, lang: d.lang, eligibility: ev.eligibility.result,
      eligibilityAuto: { result: ev.eligibility.result, reasons: ev.eligibility.reasons, rules: ev.eligibility.rules, formVersion: v.number },
      consent, ipHash: hashIp(cfg, ip), submittedAt: now, updatedAt: now, team: teamFromAnswers(def, kept as Record<string, unknown>),
    }).returning();
    // files the applicant uploaded but no longer uses stay with the draft and are deleted with it
    const used = new Set(Object.values(kept).flatMap((x): unknown[] => (Array.isArray(x) ? x : [])).map((x) => (x && typeof x === 'object' ? (x as FileRef).id : '')));
    const keep = files.filter((f) => used.has(f.id)).map((f) => f.id);
    if (keep.length) await t2.update(applyFiles).set({ submissionId: s.id }).where(inArray(applyFiles.id, keep));
    await t2.update(applyDrafts).set({ status: 'submitted', answers: kept as Record<string, unknown>, updatedAt: now }).where(eq(applyDrafts.id, d.id));
    await t2.insert(applySubmissionEvents).values({ submissionId: s.id, kind: 'submitted', toValue: 'submitted', meta: { formVersion: v.number, eligibility: ev.eligibility.result } });
    await clearReminder(t2, d.id);   // they applied: no reminder needed, so its address goes
    await queueReceipt(t2, c, s);   // only when the call sends receipts; sent by the queue after this transaction commits
    await audit(tx, null, 'apply.submission.received', { type: 'apply_submission', id: s.id }, `Application ${reference} received for ${c.reference}`);   // no personal data
    return { reference, submittedAt: s.submittedAt, already: false };
  });
  // files the applicant replaced while changing the application: from disk only once the change has committed
  if ('removedFiles' in result) { for (const k of result.removedFiles) removeStored(cfg, k); const { removedFiles: _r, ...out } = result; return out; }
  return result;
}

const DUPLICATE = { en: 'An application from this email address was already received for this call. Only one application per person is accepted.',
  fr: 'Une candidature avec cette adresse e-mail a déjà été reçue pour cet appel. Une seule candidature par personne est acceptée.',
  ar: 'تم استلام طلب بهذا البريد الإلكتروني لهذه الدعوة من قبل. يُقبل طلب واحد فقط لكل شخص.' };
/** One application per email address, when the call asks for it (withdrawn applications and the bin do not count). */
async function assertNewEmail(db: DB, c: Call, email: string, except?: string) {
  if (!c.onePerEmail || !email) return;
  const [x] = await db.select({ id: applySubmissions.id }).from(applySubmissions).where(and(eq(applySubmissions.callId, c.id), eq(applySubmissions.applicantEmail, email),
    isNull(applySubmissions.deletedAt), sql`${applySubmissions.status} <> 'withdrawn'`, except ? sql`${applySubmissions.id} <> ${except}` : undefined)).limit(1);
  if (x) throw new AppError(409, DUPLICATE.en, [{ path: 'duplicate', message: DUPLICATE.en, messages: DUPLICATE }]);
}

/** Submitting the changes to an application (a draft in "editing"): the same checks as a first submission, then the
 *  application keeps its reference and stage and takes the new answers. Eligibility is worked out again unless staff
 *  corrected it. The previous answers stay in the activity history for staff; files no longer used are deleted. */
async function resubmit(db: DB, d: Draft, now: Date) {
  const [s] = await db.select().from(applySubmissions).where(and(eq(applySubmissions.draftId, d.id), isNull(applySubmissions.deletedAt))).for('update');
  const [c] = await db.select().from(applyCalls).where(eq(applyCalls.id, d.callId)).for('update');
  if (!s) throw new AppError(409, 'This application can no longer be changed.');
  if (publicState(c, now) !== 'open') throw new AppError(409, 'The deadline has passed: changes can no longer be submitted. Your application stays as it was.');
  if (!c.allowEdits || !EDITABLE.includes(s.status)) throw new AppError(409, 'This application can no longer be changed. It stays as it was.');
  const [v] = await db.select().from(applyFormVersions).where(eq(applyFormVersions.id, d.versionId));
  const def = v.definition as unknown as FormDef;
  const files = await db.select().from(applyFiles).where(eq(applyFiles.draftId, d.id));
  const answers = sanitizeAnswers(def, d.answers, new Map(files.map((f) => [f.id, fileRef(f)])));
  const checked = validate(def, answers);
  if (!checked.ok) throw new AppError(422, 'Some answers need attention before you can submit.', checked.errors.map((e) => ({ path: `${e.page}.${e.field}`, message: e.message.en, messages: e.message })));
  const kept = checked.answers, ev = checked.evaluation;
  const who = applicantOf(def, kept);
  await assertNewEmail(db, c, who.email, s.id);
  const before = s.answers as Answers;
  const changed = [...new Set([...Object.keys(before), ...Object.keys(kept)])].filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(kept[k] ?? null));
  const consent = allFields(def).filter((f) => f.type === 'consent' && kept[f.id] === true)
    .map((f) => ({ field: f.id, label: t(f.label), text: t(f.config?.text), at: now.toISOString() }));
  const auto = { result: ev.eligibility.result, reasons: ev.eligibility.reasons, rules: ev.eligibility.rules, formVersion: v.number };
  await db.update(applySubmissions).set({ answers: kept as Record<string, unknown>, applicantName: who.name, applicantEmail: who.email || s.applicantEmail, lang: d.lang, consent,
    ...(s.teamEdited ? {} : { team: teamFromAnswers(def, kept as Record<string, unknown>) }),
    eligibilityAuto: auto, ...(s.eligibilityOverride ? {} : { eligibility: ev.eligibility.result }), updatedAt: now }).where(eq(applySubmissions.id, s.id));
  const used = new Set(Object.values(kept).flatMap((x): unknown[] => (Array.isArray(x) ? x : [])).map((x) => (x && typeof x === 'object' ? (x as FileRef).id : '')));
  const add = files.filter((f) => used.has(f.id) && f.submissionId !== s.id).map((f) => f.id);
  if (add.length) await db.update(applyFiles).set({ submissionId: s.id }).where(inArray(applyFiles.id, add));
  const drop = files.filter((f) => !used.has(f.id));
  if (drop.length) await db.delete(applyFiles).where(inArray(applyFiles.id, drop.map((f) => f.id)));
  await db.update(applyDrafts).set({ status: 'submitted', answers: kept as Record<string, unknown>, updatedAt: now }).where(eq(applyDrafts.id, d.id));
  await db.insert(applySubmissionEvents).values({ submissionId: s.id, kind: 'edited', body: '', meta: { fields: changed, previous: Object.fromEntries(changed.map((k) => [k, before[k] ?? null])),
    eligibility: s.eligibilityOverride ? undefined : (s.eligibility !== ev.eligibility.result ? { from: s.eligibility, to: ev.eligibility.result } : undefined) } });
  await audit(db, null, 'apply.submission.edited', { type: 'apply_submission', id: s.id }, `Application ${s.reference} changed by the applicant (${changed.length} answer${changed.length === 1 ? '' : 's'})`);
  return { reference: s.reference, submittedAt: s.submittedAt, already: false, edited: true, removedFiles: drop.map((f) => f.storageKey) };
}
