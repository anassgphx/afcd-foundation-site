// AFCD Apply → participant follow-up (Applications → Follow-up): the forms selected people answer, from the selection email
// to the end of the programme, their groups, the emails that carry the forms and the table of answers.
// docs/adr/0005-participant-follow-up.md. People are the check-in list's participants (checkin.ts): one row each, team
// members too, with the private token that opens their pages.
//   - a form is a draft until staff turn it on; its email goes out by itself only when automatic sending is on as well;
//   - forms "on selection" wait until the person's application got its decision email, so no form gives the result away;
//   - with names hidden, answers come shuffled, without name or group, and only from MIN answers up.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { and, asc, eq, inArray, isNotNull, isNull, lt, notExists, or, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyAttendees, applyCalls, applyDecisions, applyFormVersions, applyGroups, applyJourneys, applyMessages, applyParticipantAnswers, applyParticipantForms, applySubmissions, media, projects, type L10n, type PFQuestion, type PFTiming } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { derivativeWidths } from '../media/service.ts';
import { deliver, mailSettings, mailPaused, MailServerDown } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';
import { EMAIL } from './applicant.ts';
import { listCalls } from './calls.ts';
import { lng, qrSvg, rows as attendeeRows, safeName, syncParticipants, type Full } from './checkin.ts';
import type { Field, FormDef } from './engine.ts';
import { answer } from './export.ts';
import { render, unknownVariables } from './messages.ts';
import { analyse, MIN, text, type AAnswers } from './pf-analytics.ts';
import { BUTTON, DEFAULTS, EMAILS, EMAIL_VARS, IN_DECISION, KINDS, LANGS, SESSION_BEFORE, type Kind, type Lng } from './pf-defaults.ts';
import { zonedToUtc } from './time.ts';
import { workbook, S as XS, type Cell, type Sheet } from './xlsx.ts';

const HOUR = 3600_000, DAY = 24 * HOUR;
const RETRY = 30 * 60_000, TRIES = 3, PER_TICK = 30;
const GRACE = 14 * DAY;                 // an automatic email this late is no longer sent (Studio was off, or turned on late)
const REMIND_GAP = 20 * HOUR;           // one reminder a day at most

type Me = NonNullable<Actor>;
type Call = typeof applyCalls.$inferSelect;
type Form = typeof applyParticipantForms.$inferSelect;
type Ans = typeof applyParticipantAnswers.$inferSelect;
type Values = Record<string, string | number | string[]>;
const F = applyParticipantForms, R = applyParticipantAnswers, G = applyGroups, A = applyAttendees;
const uuid = z.string().uuid();
const nid = () => randomBytes(6).toString('hex');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const inLang = (l: L10n | undefined, lang: Lng) => l?.[lang] || l?.en || l?.fr || l?.ar || '';

// ---------------------------------------------------------------- loading
async function loadCall(db: DB, id: string) {
  const [c] = uuid.safeParse(id).success ? await db.select().from(applyCalls).where(eq(applyCalls.id, id)) : [];
  if (!c) throw new AppError(404, 'Call not found.');
  return c;
}
const loadForms = (db: DB, callId: string) => db.select().from(F).where(and(eq(F.callId, callId), isNull(F.deletedAt))).orderBy(asc(F.position), asc(F.createdAt));
const loadGroups = (db: DB, callId: string) => db.select().from(G).where(and(eq(G.callId, callId), isNull(G.deletedAt))).orderBy(asc(G.position), asc(G.createdAt));
async function loadForm(db: DB, callId: string, id: string, deleted = false) {
  const [f] = uuid.safeParse(id).success ? await db.select().from(F).where(and(eq(F.id, id), eq(F.callId, callId), deleted ? sql`true` : isNull(F.deletedAt))) : [];
  if (!f) throw new AppError(404, 'Form not found.');
  return f;
}
const journeyOf = async (db: DB, callId: string) => (await db.select().from(applyJourneys).where(eq(applyJourneys.callId, callId)))[0] ?? { callId, startDate: null, endDate: null };
/** The selected people of a call, with the group they are in (null when it was deleted). */
async function peopleOf(db: DB, callId: string, groups: { id: string }[]) {
  const live = new Set(groups.map((g) => g.id));
  return (await attendeeRows(db, callId)).filter((p) => p.stillSelected).map((p) => ({ ...p, groupId: p.groupId && live.has(p.groupId) ? p.groupId : null }));
}
type Person = Full & { groupId: string | null };
const asks = (f: Pick<Form, 'groups'>, p: { groupId: string | null }) => !f.groups || (!!p.groupId && f.groups.includes(p.groupId));
const answersOf = (db: DB, forms: Form[]) => (forms.length ? db.select().from(R).where(inArray(R.formId, forms.map((f) => f.id))) : Promise.resolve([] as Ans[]));

/** What people see: the questions repeated from the "before" form first, then the form's own. */
export function questionsOf(f: Form, all: Form[]): (PFQuestion & { from?: string })[] {
  const pre = f.pairId ? all.find((x) => x.id === f.pairId) : undefined;
  return [...(pre?.questions ?? []).filter((q) => q.repeat).map((q) => ({ ...q, from: pre!.id })), ...f.questions];
}

// ---------------------------------------------------------------- moments
/** When a form is due, or null when it never goes out by the clock (by hand, on selection, or a missing date). */
export function dueAt(f: Pick<Form, 'timing'>, j: { startDate: string | null; endDate: string | null }, tz: string): Date | null {
  const t = f.timing, time = t.time || '09:00';
  if (t.on === 'date') return t.date ? zonedToUtc(`${t.date}T${time}`, tz) : null;
  const day = t.on === 'before' ? j.startDate : t.on === 'after' ? j.endDate : null;
  const base = day ? zonedToUtc(`${day}T${time}`, tz) : null;
  return base ? new Date(base.getTime() + (t.on === 'before' ? -1 : 1) * (t.days ?? 0) * DAY) : null;
}
const missingDate = (f: Form, j: { startDate: string | null; endDate: string | null }) => (f.timing.on === 'before' && !j.startDate ? 'Set the programme’s first day.' : f.timing.on === 'after' && !j.endDate ? 'Set the programme’s last day.' : f.timing.on === 'date' && !f.timing.date ? 'Choose the date.' : null);

// ---------------------------------------------------------------- the plan (what the tab shows)
const formUrl = (cfg: Config, token: string, form?: string) => `${cfg.origin}/checkin/v1/f/${token}${form ? `/${form}` : ''}`;
export const roomUrl = (cfg: Config, k: string) => `${cfg.origin}/checkin/v1/s/${k}`;

/** Applications → Follow-up in the main menu: the programmes that have selected people or forms. `calls` limits it to what the user may see. */
export async function followUpList(db: DB, cfg: Config, calls: string[] | null) {
  const rows = (await listCalls(db, calls)).filter((c) => c.status !== 'archived'), ids = rows.map((c) => c.id);
  if (!ids.length) return [];
  const [sel, has, grp, dated] = await Promise.all([
    db.selectDistinct({ id: applySubmissions.callId }).from(applySubmissions).where(and(inArray(applySubmissions.callId, ids), eq(applySubmissions.status, 'selected'))),
    db.selectDistinct({ id: F.callId }).from(F).where(and(inArray(F.callId, ids), isNull(F.deletedAt))),
    db.selectDistinct({ id: G.callId }).from(G).where(and(inArray(G.callId, ids), isNull(G.deletedAt))),
    db.select({ id: applyJourneys.callId }).from(applyJourneys).where(and(inArray(applyJourneys.callId, ids), or(isNotNull(applyJourneys.startDate), isNotNull(applyJourneys.endDate)))),
  ]);
  const want = new Set([...sel, ...has, ...grp, ...dated].map((x) => x.id)), out = [];
  for (const c of rows.filter((x) => want.has(x.id))) {
    const v = await followUpView(db, cfg, c.id), on = v.forms.filter((f) => f.status !== 'draft'), n = (k: 'asked' | 'answered') => on.reduce((a, f) => a + f[k], 0);
    out.push({ id: c.id, reference: c.reference, title: c.title, projectName: c.projectName, thumb: c.thumb, ...v.dates, people: v.people.length, groups: v.groups.length, on: on.length, drafts: v.forms.length - on.length, asked: n('asked'), answered: n('answered') });
  }
  return out;
}
async function thumbOf(db: DB, c: Call) {
  const [p] = c.projectId ? await db.select({ logo: projects.logoMediaId }).from(projects).where(eq(projects.id, c.projectId)) : [], id = p?.logo ?? c.heroMediaId;
  const [m] = id ? await db.select({ key: media.storageKey }).from(media).where(eq(media.id, id)) : [];
  return m ? { url: `/studio/media-file/${m.key}-480.webp`, kind: p?.logo ? 'logo' as const : 'image' as const } : null;
}
export async function followUpView(db: DB, cfg: Config, callId: string) {
  const c = await loadCall(db, callId);
  await syncParticipants(db, c.id);
  const [forms, groups, j] = await Promise.all([loadForms(db, c.id), loadGroups(db, c.id), journeyOf(db, c.id)]);
  const people = await peopleOf(db, c.id, groups), ans = await answersOf(db, forms);
  const by = new Map(ans.map((a) => [`${a.formId}|${a.attendeeId}`, a])), knows = await told(db, [...new Set(people.map((p) => p.submissionId!))]);
  return {
    call: { id: c.id, reference: c.reference, title: c.title, timeZone: c.timeZone, thumb: await thumbOf(db, c) }, dates: { startDate: j.startDate, endDate: j.endDate }, mailReady: mailSettings(cfg).ready,
    groups: groups.map((g) => ({ id: g.id, name: g.name })),
    people: people.map((p) => ({ id: p.id, name: p.name, email: p.email, groupId: p.groupId, teamMember: !!p.memberKey, reference: p.reference })),
    forms: forms.map((f) => {
      const who = people.filter((p) => asks(f, p)), at = (p: Person) => by.get(`${f.id}|${p.id}`);
      const part = (ps: Person[]) => ({ asked: ps.length, answered: ps.filter((p) => at(p)?.answeredAt).length });
      const n = (fn: (a: Ans | undefined, p: Person) => boolean) => who.filter((p) => fn(at(p), p)).length;
      return { id: f.id, kind: f.kind as Kind, title: f.title, intro: f.intro, groups: f.groups, questions: f.questions, repeated: questionsOf(f, forms).filter((q) => q.from), pairId: f.pairId && forms.some((x) => x.id === f.pairId) ? f.pairId : null,
        timing: f.timing, due: dueAt(f, j, c.timeZone), dateMissing: missingDate(f, j), auto: f.auto, status: f.status, hideNames: f.hideNames, qrOpen: f.qrOpen, roomUrl: roomUrl(cfg, f.openKey), email: f.email, rev: f.rev,
        ...part(who), invited: n((a) => !!a?.invitedAt), sending: n((a) => !!a?.mail), failed: n((a) => !!a?.mailFailed && !a.mail), noEmail: n((a, p) => !p.email && !a?.answeredAt),
        // selected, but their "you are selected" email has not gone out: the form would be how they find out
        early: who.filter((p) => canInvite(at(p), p) && !knows.has(p.submissionId!)).map((p) => p.id),
        toInvite: n((a, p) => canInvite(a, p)), toRemind: n((a, p) => canRemind(a, p, new Date())),
        byGroup: [...groups.map((g) => ({ id: g.id as string | null, ...part(who.filter((p) => p.groupId === g.id)), on: !f.groups || f.groups.includes(g.id) })),
          { id: null, ...part(who.filter((p) => !p.groupId)), on: !f.groups }] };
    }),
  };
}
const canInvite = (a: Ans | undefined, p: Person) => !!p.email && !a?.invitedAt && !a?.mail && !a?.answeredAt;
const canRemind = (a: Ans | undefined, p: Person, now: Date) => !!p.email && !!a?.invitedAt && !a.mail && !a.answeredAt && (!a.remindedAt || now.getTime() - a.remindedAt.getTime() > REMIND_GAP) && now.getTime() - a.invitedAt.getTime() > HOUR;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => { const x = new Date(`${d}T12:00:00Z`); return !Number.isNaN(x.getTime()) && x.toISOString().startsWith(d); }, 'This date does not exist.');
export async function saveDates(db: DB, me: Me, callId: string, raw: unknown) {
  const c = await loadCall(db, callId);
  const b = z.object({ startDate: day.nullable(), endDate: day.nullable() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Check the dates.');
  if (b.data.startDate && b.data.endDate && b.data.endDate < b.data.startDate) throw new AppError(422, 'The last day is before the first day.');
  await db.insert(applyJourneys).values({ callId: c.id, ...b.data }).onConflictDoUpdate({ target: applyJourneys.callId, set: { ...b.data, updatedAt: new Date() } });
  await audit(db, me, 'apply.followup.dates', { type: 'apply_call', id: c.id }, `Programme dates of ${c.reference}: ${b.data.startDate ?? 'no first day'} to ${b.data.endDate ?? 'no last day'}`);
  return { ok: true };
}

// ---------------------------------------------------------------- groups
const nameSchema = z.string().trim().min(1, 'Give the group a name.').max(60);
async function loadGroup(db: DB, callId: string, id: string) {
  const [g] = uuid.safeParse(id).success ? await db.select().from(G).where(and(eq(G.id, id), eq(G.callId, callId))) : [];
  if (!g) throw new AppError(404, 'Group not found.');
  return g;
}
/** A new group; `copyOf` also gives it the same forms as another group (its people stay where they are). */
export async function addGroup(db: DB, me: Me, callId: string, raw: unknown) {
  const c = await loadCall(db, callId);
  const b = z.object({ name: nameSchema.optional(), copyOf: uuid.optional() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Give the group a name.');
  const have = await loadGroups(db, c.id), src = b.data.copyOf ? await loadGroup(db, c.id, b.data.copyOf) : null;
  if (have.length >= 40) throw new AppError(409, 'A programme can have 40 groups at most.');
  const used = new Set(have.map((g) => g.name.toLowerCase()));
  let name = b.data.name ?? (src ? `${src.name} (copy)` : '');
  for (let i = 0; !name; i++) { const x = i < 26 ? `Group ${String.fromCharCode(65 + i)}` : `Group ${i + 1}`; if (!used.has(x.toLowerCase())) name = x; }
  if (b.data.name && used.has(name.toLowerCase())) throw new AppError(409, 'Another group has this name.');
  const g = await db.transaction(async (tx) => {
    const [g] = await tx.insert(G).values({ callId: c.id, name: name.slice(0, 60), position: Math.max(0, ...have.map((x) => x.position)) + 1 }).returning();
    if (src) for (const f of await loadForms(tx as unknown as DB, c.id)) if (f.groups?.includes(src.id)) await tx.update(F).set({ groups: [...f.groups, g.id] }).where(eq(F.id, f.id));
    return g;
  });
  await audit(db, me, 'apply.followup.group', { type: 'apply_call', id: c.id }, `Added the group “${g.name}” to ${c.reference}`);
  return { id: g.id, name: g.name };
}
export async function renameGroup(db: DB, me: Me, callId: string, id: string, raw: unknown) {
  const c = await loadCall(db, callId), g = await loadGroup(db, c.id, id), b = z.object({ name: nameSchema }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Give the group a name.');
  if ((await loadGroups(db, c.id)).some((x) => x.id !== g.id && x.name.toLowerCase() === b.data.name.toLowerCase())) throw new AppError(409, 'Another group has this name.');
  await db.update(G).set({ name: b.data.name }).where(eq(G.id, g.id));
  await audit(db, me, 'apply.followup.group', { type: 'apply_call', id: c.id }, `Renamed the group “${g.name}” to “${b.data.name}” (${c.reference})`);
  return { ok: true };
}
export async function deleteGroup(db: DB, me: Me, callId: string, id: string, restore = false) {
  const c = await loadCall(db, callId), g = await loadGroup(db, c.id, id);
  await db.update(G).set({ deletedAt: restore ? null : new Date() }).where(eq(G.id, g.id));
  await audit(db, me, 'apply.followup.group', { type: 'apply_call', id: c.id }, `${restore ? 'Restored' : 'Deleted'} the group “${g.name}” of ${c.reference}${restore ? '' : ' (its people and their answers stay)'}`);
  return { ok: true };
}
/** Moves people between groups. Several moves at once, so "Undo" can put everyone back where they were. */
export async function movePeople(db: DB, me: Me, callId: string, raw: unknown) {
  const c = await loadCall(db, callId);
  const b = z.object({ moves: z.array(z.object({ people: z.array(uuid).min(1).max(5000), group: uuid.nullable() }).strict()).min(1).max(60) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose the people and their group.');
  const ok = new Set((await loadGroups(db, c.id)).map((g) => g.id));
  if (b.data.moves.some((m) => m.group && !ok.has(m.group))) throw new AppError(409, 'That group no longer exists. Reload the page.');
  let n = 0;
  await db.transaction(async (tx) => { for (const m of b.data.moves) n += (await tx.update(A).set({ groupId: m.group }).where(and(eq(A.callId, c.id), eq(A.kind, 'participant'), inArray(A.id, m.people))).returning({ id: A.id })).length; });
  await audit(db, me, 'apply.followup.members', { type: 'apply_call', id: c.id }, `Moved ${plural(n, 'person', 'people')} between the groups of ${c.reference}`, { count: n });
  return { moved: n };
}
/** Everyone shared out equally between the groups; a team stays together. */
export async function splitPeople(db: DB, me: Me, callId: string) {
  const c = await loadCall(db, callId), groups = await loadGroups(db, c.id);
  if (!groups.length) throw new AppError(409, 'Add a group first.');
  await syncParticipants(db, c.id);
  const people = await peopleOf(db, c.id, groups), teams = new Map<string, string[]>();
  for (const p of people) teams.set(p.submissionId ?? p.id, [...(teams.get(p.submissionId ?? p.id) ?? []), p.id]);
  const to = groups.map((g) => ({ group: g.id, people: [] as string[] }));
  for (const t of [...teams.values()].sort((a, b) => b.length - a.length)) to.reduce((a, b) => (b.people.length < a.people.length ? b : a)).people.push(...t);
  return movePeople(db, me, c.id, { moves: to.filter((m) => m.people.length) });
}

// ---------------------------------------------------------------- forms
const l10n = (max: number) => z.object({ en: z.string().trim().max(max).optional(), fr: z.string().trim().max(max).optional(), ar: z.string().trim().max(max).optional() }).strict();
const filled = (max: number, msg: string) => l10n(max).refine((v) => !!(v.en || v.fr || v.ar), msg);
const TYPES = ['scale', 'choice', 'multi', 'yesno', 'text', 'long', 'number', 'date'] as const;
const qSchema = z.object({ id: z.string().regex(/^[a-z0-9_]{2,40}$/).optional(), type: z.enum(TYPES), label: filled(400, 'Write the question.'), required: z.boolean().optional(), repeat: z.boolean().optional(),
  options: z.array(z.object({ id: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(), label: filled(160, 'Write each option.') }).strict()).max(40).optional() }).strict();
const timingSchema = z.object({ on: z.enum(['selected', 'before', 'after', 'date', 'manual']), days: z.number().int().min(0).max(365).optional(), date: day.optional(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional() }).strict();
const mailText = z.object({ subject: z.string().trim().min(3, 'Write the subject.').max(200).refine((v) => !/[\r\n]/.test(v), 'The subject is one line.'), body: z.string().trim().min(10, 'Write the message.').max(5000) }).strict();
const formSchema = z.object({ title: filled(160, 'Give the form a name.'), intro: l10n(1500), groups: z.array(uuid).max(40).nullable(), questions: z.array(qSchema).max(60), pairId: uuid.nullable(), timing: timingSchema, auto: z.boolean(),
  hideNames: z.boolean(), qrOpen: z.boolean(), email: z.object({ en: mailText.optional(), fr: mailText.optional(), ar: mailText.optional() }).strict(), rev: z.number().int().min(1) }).strict();

function cleanQuestions(qs: z.infer<typeof qSchema>[]): PFQuestion[] {
  const seen = new Set<string>();
  return qs.map((q) => {
    const id = q.id && !seen.has(q.id) ? q.id : nid(); seen.add(id);
    const choice = q.type === 'choice' || q.type === 'multi';
    if (choice && (q.options?.length ?? 0) < 2) throw new AppError(422, `“${text(q.label)}” needs at least two options.`);
    const os = new Set<string>();
    return { id, type: q.type, label: q.label, ...(q.required ? { required: true } : {}), ...(q.repeat ? { repeat: true } : {}),
      ...(choice ? { options: q.options!.map((x) => { const oid = x.id && !os.has(x.id) ? x.id : nid(); os.add(oid); return { id: oid, label: x.label }; }) } : {}) };
  });
}
const start = (qs: typeof SESSION_BEFORE) => qs.map((q) => ({ ...q, id: q.id ?? nid() })) as PFQuestion[];
const newKey = () => randomBytes(18).toString('base64url');

/** Adds a form with starter questions. A session can come as one form, or as two: before and after, compared. */
export async function addForm(db: DB, me: Me, callId: string, raw: unknown) {
  const c = await loadCall(db, callId);
  const b = z.object({ kind: z.enum(KINDS), title: z.string().trim().max(160).optional(), both: z.boolean().optional(), date: day.optional(), groups: z.array(uuid).max(40).nullable().optional() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose what to add.');
  const forms = await loadForms(db, c.id), { kind } = b.data, d = DEFAULTS[kind];
  if (forms.length >= 80) throw new AppError(409, 'A programme can have 80 forms at most.');
  const title: L10n = b.data.title ? { en: b.data.title } : d.title;
  // a session goes before the first programme post-evaluation, everything else at the end
  const cut = kind === 'session' ? forms.findIndex((f) => f.kind === 'post') : -1, at = cut < 0 ? forms.length : cut;
  const base = { callId: c.id, groups: b.data.groups ?? null, openKey: '', createdBy: me.id };
  const ids = await db.transaction(async (tx) => {
    const add = async (v: Omit<typeof F.$inferInsert, 'callId' | 'openKey'>) => (await tx.insert(F).values({ ...base, ...v, openKey: newKey() }).returning({ id: F.id }))[0].id;
    const when: PFTiming = kind === 'session' && b.data.date ? { on: 'date', date: b.data.date, time: '17:00' } : d.timing;
    const made: string[] = [];
    if (kind === 'session' && b.data.both) {
      const label = (en: string, fr: string, ar: string): L10n => (b.data.title ? { en: `${b.data.title}: ${en}`, fr: `${b.data.title} : ${fr}`, ar: `${b.data.title}: ${ar}` } : { en: `${d.title.en}: ${en}`, fr: `${d.title.fr} : ${fr}`, ar: `${d.title.ar}: ${ar}` });
      made.push(await add({ kind, title: label('before', 'avant', 'قبل'), questions: start(SESSION_BEFORE), timing: b.data.date ? { on: 'date', date: b.data.date, time: '08:00' } : { on: 'manual' }, qrOpen: true }));
      made.push(await add({ kind, title: label('after', 'après', 'بعد'), questions: start(d.questions), timing: when, qrOpen: true, pairId: made[0] }));
    } else made.push(await add({ kind, title, questions: start(d.questions), timing: when, qrOpen: kind === 'session', pairId: kind === 'post' ? forms.find((f) => f.kind === 'pre')?.id ?? null : null }));
    // a post-evaluation made before its pre-evaluation is compared with it as soon as that one exists
    if (kind === 'pre') { const lone = forms.find((f) => f.kind === 'post' && !f.pairId && f.status === 'draft'); if (lone) await tx.update(F).set({ pairId: made[0] }).where(eq(F.id, lone.id)); }
    await reorder(tx as unknown as DB, [...forms.slice(0, at).map((f) => f.id), ...made, ...forms.slice(at).map((f) => f.id)]);
    return made;
  });
  await audit(db, me, 'apply.followup.form', { type: 'apply_call', id: c.id }, `Added ${ids.length === 2 ? 'a before and an after form' : 'a form'} (${kind}) to the follow-up of ${c.reference}`);
  return { ids };
}
const reorder = async (db: DB, ids: string[]) => { for (const [i, id] of ids.entries()) await db.update(F).set({ position: i }).where(eq(F.id, id)); };

export async function orderForms(db: DB, callId: string, raw: unknown) {
  const c = await loadCall(db, callId), b = z.object({ forms: z.array(uuid).max(80) }).strict().safeParse(raw);
  const have = (await loadForms(db, c.id)).map((f) => f.id);
  if (!b.success || new Set(b.data.forms).size !== have.length || !b.data.forms.every((x) => have.includes(x))) throw new AppError(409, 'The list changed. Reload the page.');
  await reorder(db, b.data.forms);
  return { ok: true };
}

export async function saveForm(db: DB, me: Me, callId: string, id: string, raw: unknown) {
  const c = await loadCall(db, callId), f = await loadForm(db, c.id, id), b = formSchema.safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the form.', b.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const d = b.data, forms = await loadForms(db, c.id), groups = await loadGroups(db, c.id);
  if (d.rev !== f.rev) throw new AppError(409, 'Someone else changed this form after you opened it. Reload and try again.');
  if (d.groups?.length === 0) throw new AppError(422, 'Choose at least one group, or everyone.');
  if (d.groups?.some((g) => !groups.some((x) => x.id === g))) throw new AppError(422, 'One of the groups was deleted. Choose the groups again.');
  const pair = d.pairId ? forms.find((x) => x.id === d.pairId) : null;
  if (d.pairId && (!pair || pair.id === f.id || pair.pairId === f.id)) throw new AppError(422, 'Choose another form to compare with.');
  if (d.timing.on === 'date' && !d.timing.date) throw new AppError(422, 'Choose the date.');
  const bad = Object.values(d.email).flatMap((v) => (v ? [...unknownVariables(v.subject, EMAIL_VARS), ...unknownVariables(v.body, EMAIL_VARS)] : []));
  if (bad.length) throw new AppError(422, `Unknown variable: {{${bad[0]}}}.`);
  const questions = cleanQuestions(d.questions);
  const rep = new Set((pair?.questions ?? []).filter((q) => q.repeat).map((q) => q.id));
  for (const q of questions) if (rep.has(q.id)) q.id = nid();
  if (f.status === 'live' && !questions.length && !rep.size) throw new AppError(422, 'People are answering this form: keep at least one question.');
  // what people already answered keeps its meaning
  const own = (await answersOf(db, [f])).filter((a) => a.answers);
  // forms that repeat this one's questions hold answers to them too
  const linked = forms.filter((x) => x.pairId === f.id), all = [...own, ...(await answersOf(db, linked)).filter((a) => a.answers)];
  for (const was of f.questions) {
    const now = questions.find((q) => q.id === was.id), vals = all.map((a) => a.answers![was.id]).filter((v) => v !== undefined);
    if (!now || !vals.length) continue;
    if (now.type !== was.type) throw new AppError(409, `People already answered “${text(was.label)}”, so its answer type can’t change. Add a new question instead.`);
    const gone = (was.options ?? []).find((o) => !now.options?.some((x) => x.id === o.id) && vals.some((v) => (Array.isArray(v) ? v.includes(o.id) : v === o.id)));
    if (gone) throw new AppError(409, `Someone already chose “${text(gone.label)}”, so this option can’t be removed. You can rename it.`);
  }
  if (own.length && f.hideNames && !d.hideNames) throw new AppError(409, 'People answered this form with their names hidden. It can’t be switched off now.');
  const { rev: _r, ...set } = d;
  const [u] = await db.update(F).set({ ...set, questions, rev: f.rev + 1, updatedAt: new Date() }).where(and(eq(F.id, f.id), eq(F.rev, f.rev))).returning({ rev: F.rev });
  if (!u) throw new AppError(409, 'Someone else changed this form after you opened it. Reload and try again.');
  await audit(db, me, 'apply.followup.form', { type: 'apply_call', id: c.id }, `Changed the form “${text(d.title)}” of ${c.reference}`);
  return { ok: true, rev: u.rev };
}

export async function duplicateForm(db: DB, me: Me, callId: string, id: string) {
  const c = await loadCall(db, callId), f = await loadForm(db, c.id, id), forms = await loadForms(db, c.id);
  const add = { en: ' (copy)', fr: ' (copie)', ar: ' (نسخة)' };
  const title = Object.fromEntries(LANGS.filter((l) => f.title[l]).map((l) => [l, `${f.title[l]}`.slice(0, 150) + add[l]]));
  const [n] = await db.insert(F).values({ callId: c.id, kind: f.kind, title, intro: f.intro, groups: f.groups, questions: f.questions.map((q) => ({ ...q, id: q.id === 'coming' ? q.id : nid() })), pairId: f.pairId, timing: f.timing, hideNames: f.hideNames, qrOpen: f.qrOpen,
    email: f.email, openKey: newKey(), createdBy: me.id }).returning({ id: F.id });
  const at = forms.findIndex((x) => x.id === f.id) + 1;
  await reorder(db, [...forms.slice(0, at).map((x) => x.id), n.id, ...forms.slice(at).map((x) => x.id)]);
  await audit(db, me, 'apply.followup.form', { type: 'apply_call', id: c.id }, `Duplicated the form “${text(f.title)}” of ${c.reference}`);
  return { ids: [n.id] };
}
export async function deleteForm(db: DB, me: Me, callId: string, id: string, restore = false) {
  const c = await loadCall(db, callId), f = await loadForm(db, c.id, id, true);
  await db.update(F).set({ deletedAt: restore ? null : new Date() }).where(eq(F.id, f.id));
  if (!restore) await db.update(R).set({ mail: null }).where(eq(R.formId, f.id));                  // emails still waiting are not sent
  await audit(db, me, 'apply.followup.form', { type: 'apply_call', id: c.id }, `${restore ? 'Restored' : 'Deleted'} the form “${text(f.title)}” of ${c.reference}`);
  return { ok: true };
}
/** Draft → live (people can answer) → closed (no more answers), and back. */
export async function setStatus(db: DB, me: Me, callId: string, id: string, raw: unknown) {
  const c = await loadCall(db, callId), f = await loadForm(db, c.id, id), b = z.object({ status: z.enum(['draft', 'live', 'closed']) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose the form’s state.');
  const to = b.data.status;
  if (to === 'draft' && (await answersOf(db, [f])).some((a) => a.answeredAt || a.invitedAt)) throw new AppError(409, 'People already received this form. Stop answers instead.');
  if (to === 'live') {
    if (!questionsOf(f, await loadForms(db, c.id)).length) throw new AppError(422, 'Add a question first.');
    const why = f.auto ? missingDate(f, await journeyOf(db, c.id)) : null;
    if (why) throw new AppError(422, `${why} The email goes out by itself, so Studio needs it.`);
  }
  await db.update(F).set({ status: to, updatedAt: new Date() }).where(eq(F.id, f.id));
  if (to !== 'live') await db.update(R).set({ mail: null }).where(eq(R.formId, f.id));
  await audit(db, me, 'apply.followup.status', { type: 'apply_call', id: c.id }, `${to === 'live' ? 'Turned on' : to === 'closed' ? 'Stopped answers to' : 'Turned off'} the form “${text(f.title)}” of ${c.reference}`);
  return { ok: true };
}

// ---------------------------------------------------------------- emails
async function email(db: DB, cfg: Config, c: Call, f: Form, kind: 'invite' | 'reminder', l: Lng, token: string, name: string) {
  const own = kind === 'invite' ? f.email[l] : undefined, t = own ?? EMAILS[kind === 'reminder' ? 'reminder' : (f.kind as Kind)][l];
  const vars = { name, programme: c.title, form: inLang(f.title, l), contact_email: c.contactEmail };
  const subject = render(t.subject, vars, true);
  const { logo } = await programmeArt(db, cfg, c);
  return { subject, ...(await compose(db, { lang: l, programmeLogo: logo && { url: `${cfg.origin}/checkin/v1/img/${logo.key}-480.png`, alt: logo.alt, ratio: logo.ratio }, subject, preheader: subject.slice(0, 140), body: render(t.body, vars), button: { label: BUTTON[l], url: formUrl(cfg, token, f.id) } })) };
}
export async function previewEmail(db: DB, cfg: Config, callId: string, id: string, lang?: string, kind?: string) {
  const c = await loadCall(db, callId), f = await loadForm(db, c.id, id), l = lng(lang);
  return email(db, cfg, c, f, kind === 'reminder' ? 'reminder' : 'invite', l, 'personal-link-example-000000', { en: '[name]', fr: '[nom]', ar: '[الاسم]' }[l]);
}
export const builtInEmail = (kind: string) => EMAILS[(KINDS as readonly string[]).includes(kind) ? (kind as Kind) : 'session'];

const chosen = z.object({ people: z.array(uuid).min(1).max(5000).optional() }).strict();
async function queue(db: DB, f: Form, people: Person[], mail: 'invite' | 'reminder') {
  if (!people.length) return 0;
  // the row may already exist (reminded, failed before): only one that is not waiting and not answered is queued
  return (await db.insert(R).values(people.map((p) => ({ formId: f.id, attendeeId: p.id, mail }))).onConflictDoUpdate({ target: [R.formId, R.attendeeId], set: { mail, mailAttempts: 0, mailTriedAt: null, mailFailed: false },
    setWhere: and(isNull(R.mail), isNull(R.answeredAt), mail === 'invite' ? isNull(R.invitedAt) : isNotNull(R.invitedAt)) }).returning({ id: R.attendeeId })).length;
}
export async function send(db: DB, cfg: Config, me: Me, callId: string, id: string, mail: 'invite' | 'reminder', raw: unknown, now = new Date()) {
  const c = await loadCall(db, callId), f = await loadForm(db, c.id, id), b = chosen.safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose who gets the email.');
  if (f.status !== 'live') throw new AppError(409, 'Turn the form on first.');
  if (!mailSettings(cfg).ready) throw new AppError(409, 'Email sending isn’t set up. An administrator can set it up in Inbox → Settings.');
  await syncParticipants(db, c.id);
  const want = b.data.people ? new Set(b.data.people) : null, by = new Map((await answersOf(db, [f])).map((a) => [a.attendeeId, a]));
  const go = (await peopleOf(db, c.id, await loadGroups(db, c.id))).filter((p) => asks(f, p) && (!want || want.has(p.id)) && (mail === 'invite' ? canInvite(by.get(p.id), p) : canRemind(by.get(p.id), p, now)));
  const queued = await queue(db, f, go, mail);
  if (queued) await audit(db, me, `apply.followup.${mail === 'invite' ? 'send' : 'remind'}`, { type: 'apply_call', id: c.id }, `${mail === 'invite' ? 'Form' : 'Reminder'} “${text(f.title)}” to ${plural(queued, 'person', 'people')} of ${c.reference}`, { count: queued });
  return { queued };
}

/** Applications whose "selected" decision email went out, with none of the team's still waiting (it carries the button). */
async function told(db: DB, subs: string[]) {
  if (!subs.length) return new Set<string>();
  const waiting = db.select({ x: applyMessages.id }).from(applyMessages).where(and(eq(applyMessages.decisionId, applyDecisions.id), inArray(applyMessages.status, ['queued', 'sending'])));
  return new Set((await db.select({ s: applyDecisions.submissionId }).from(applyDecisions).where(and(inArray(applyDecisions.submissionId, subs), eq(applyDecisions.status, 'approved'), eq(applyDecisions.outcome, 'selected'), isNotNull(applyDecisions.notifiedAt), notExists(waiting)))).map((r) => r.s));
}

/** The minute tick: queues the emails that are due (automatic sending on, form on), then sends what waits, a few at a time. */
export async function runFollowUp(db: DB, cfg: Config, now = new Date()) {
  let sent = 0, failed = 0;
  const auto = await db.select().from(F).where(and(eq(F.auto, true), eq(F.status, 'live'), isNull(F.deletedAt)));
  for (const callId of new Set(auto.map((f) => f.callId))) {
    const c = await loadCall(db, callId), j = await journeyOf(db, callId), groups = await loadGroups(db, callId);
    const ready = auto.filter((f) => f.callId === callId).filter((f) => {
      if (f.timing.on === 'selected') return true;
      const at = dueAt(f, j, c.timeZone);
      if (!at || at > now || now.getTime() - at.getTime() > GRACE) return false;
      if (f.timing.on !== 'before') return true;
      const first = zonedToUtc(`${j.startDate}T23:59`, c.timeZone);          // a "before" form makes no sense once the first day is over
      return !!first && now <= first;
    });
    if (!ready.length) continue;
    await syncParticipants(db, callId);
    const people = await peopleOf(db, callId, groups), ans = new Map((await answersOf(db, ready)).map((a) => [`${a.formId}|${a.attendeeId}`, a]));
    const knows = ready.some((f) => f.timing.on === 'selected') ? await told(db, [...new Set(people.map((p) => p.submissionId!))]) : new Set<string>();
    for (const f of ready) {
      const go = people.filter((p) => { const a = ans.get(`${f.id}|${p.id}`); return asks(f, p) && canInvite(a, p) && !a?.mailFailed && (f.timing.on !== 'selected' || knows.has(p.submissionId!)); });
      const n = await queue(db, f, go, 'invite');
      if (n) await audit(db, null, 'apply.followup.send', { type: 'apply_call', id: c.id }, `Form “${text(f.title)}” to ${plural(n, 'person', 'people')} of ${c.reference} (automatic)`, { count: n });
    }
  }
  if (!mailSettings(cfg).ready || mailPaused()) return { sent, failed };
  const due = and(isNotNull(R.mail), lt(R.mailAttempts, TRIES), or(isNull(R.mailTriedAt), lt(R.mailTriedAt, new Date(now.getTime() - RETRY))));
  const waiting = await db.select({ r: R, f: F }).from(R).innerJoin(F, eq(F.id, R.formId)).where(due).orderBy(asc(F.position)).limit(PER_TICK);
  const cache = new Map<string, { c: Call; people: Map<string, Person> }>();
  for (const { r, f } of waiting) {
    if (!cache.has(f.callId)) cache.set(f.callId, { c: await loadCall(db, f.callId), people: new Map((await peopleOf(db, f.callId, await loadGroups(db, f.callId))).map((p) => [p.id, p])) });
    const { c, people } = cache.get(f.callId)!, p = people.get(r.attendeeId), one = and(eq(R.formId, r.formId), eq(R.attendeeId, r.attendeeId));
    // no longer selected, moved to a group that is not asked, form off, or already answered: nothing is sent
    if (!p?.email || f.deletedAt || f.status !== 'live' || !asks(f, p) || r.answeredAt) { await db.update(R).set({ mail: null }).where(one); continue; }
    const claim = await db.update(R).set({ mailTriedAt: now, mailAttempts: r.mailAttempts + 1 }).where(and(one, eq(R.mailAttempts, r.mailAttempts), due)).returning({ id: R.attendeeId });
    if (!claim.length) continue;
    const kind = r.mail === 'reminder' ? 'reminder' : 'invite', l = lng(p.lang);
    try {
      const { subject, ...msg } = await email(db, cfg, c, f, kind, l, p.token, safeName(p.name, l));
      await deliver(cfg, { to: p.email, subject, ...msg });
    } catch (e) {
      if (e instanceof MailServerDown) { await db.update(R).set({ mailTriedAt: r.mailTriedAt, mailAttempts: r.mailAttempts }).where(one); break; }
      if (r.mailAttempts + 1 >= TRIES) await db.update(R).set({ mail: null, mailFailed: true }).where(one);
      console.error(`[apply] follow-up email for ${c.reference} not sent: ${(e as Error).message.replace(/\S+@\S+/g, '(address)')}`);
      failed++; continue;
    }
    await db.update(R).set({ mail: null, mailFailed: false, ...(kind === 'invite' ? { invitedAt: now } : { remindedAt: now }) }).where(one);
    sent++;
  }
  return { sent, failed };
}

/** The "you are selected" email carries the button of the forms sent at that moment (messages.ts calls this for each
 *  person it writes to). Returns null when there is none; `sent()` marks them as received so they are not emailed a second time. */
export async function inDecisionEmail(db: DB, cfg: Config, submissionId: string, memberKey: string, l: Lng, already: string[] = []) {
  const [d] = await db.select({ id: applyDecisions.id }).from(applyDecisions).where(and(eq(applyDecisions.submissionId, submissionId), eq(applyDecisions.status, 'approved'), eq(applyDecisions.outcome, 'selected')));
  if (!d) return null;
  const [s] = await db.select({ callId: applySubmissions.callId }).from(applySubmissions).where(eq(applySubmissions.id, submissionId));
  if (!s) return null;
  const forms = (await loadForms(db, s.callId)).filter((f) => f.status === 'live' && f.auto && f.timing.on === 'selected' && !already.includes(f.id));
  if (!forms.length) return null;
  await syncParticipants(db, s.callId);
  const me = (await peopleOf(db, s.callId, await loadGroups(db, s.callId))).find((p) => p.submissionId === submissionId && p.memberKey === memberKey);
  const mine = me ? forms.filter((f) => asks(f, me)) : [], ans = new Map((await answersOf(db, mine)).filter((a) => a.attendeeId === me!.id).map((a) => [a.formId, a]));   // this person's only
  const go = mine.filter((f) => !ans.get(f.id)?.invitedAt && !ans.get(f.id)?.answeredAt);
  if (!me || !go.length) return null;
  return { text: render(IN_DECISION[l], { form: go.map((f) => inLang(f.title, l)).join(l === 'ar' ? '، ' : ', ') }), button: { label: BUTTON[l], url: formUrl(cfg, me.token, go.length === 1 ? go[0].id : undefined) },
    sent: async (at: Date) => { for (const f of go) await db.insert(R).values({ formId: f.id, attendeeId: me.id, invitedAt: at }).onConflictDoUpdate({ target: [R.formId, R.attendeeId], set: { invitedAt: at, mail: null } }); } };
}

// ---------------------------------------------------------------- a form's button in an email staff write (the composer)
/** The call's forms, for the composer's "Form button". Only one that is on can be sent. */
export const formChoices = async (db: DB, callId: string) => (await loadForms(db, callId)).map((f) => ({ id: f.id, title: text(f.title), on: f.status === 'live' }));

/** Before queueing: every form in the text is on, and every person written to is asked to fill it in. */
export async function checkFormButtons(db: DB, callId: string, formIds: string[], who: string[]) {
  if (!formIds.length) return;
  const forms = await loadForms(db, callId);
  await syncParticipants(db, callId);
  const people = new Map((await peopleOf(db, callId, await loadGroups(db, callId))).map((p) => [`${p.submissionId}:${p.memberKey}`, p]));
  for (const id of formIds) {
    const f = forms.find((x) => x.id === id);
    if (!f) throw new AppError(409, 'A form button opens a form that is not in this call. Remove the button or choose another form.');
    if (f.status !== 'live') throw new AppError(409, `Turn on the form “${text(f.title)}” in Follow-up first.`);
    const out = who.filter((k) => { const p = people.get(k); return !p || !asks(f, p); }).length;
    if (out) throw new AppError(409, `The form “${text(f.title)}” is not for ${out === who.length ? 'the people you chose' : `${plural(out, 'person', 'people')} of the ${who.length} you chose`}. Leave them out, or change who answers it in Follow-up.`);
  }
}

/** This person's own links to those forms, made at the moment of sending (they are never kept with the message).
 *  `sent()` marks the forms as received, so Follow-up does not send them a second time. */
export async function ownFormLinks(db: DB, cfg: Config, callId: string, submissionId: string, memberKey: string, formIds: string[]) {
  const forms = (await loadForms(db, callId)).filter((f) => formIds.includes(f.id));
  await syncParticipants(db, callId);
  const me = (await peopleOf(db, callId, await loadGroups(db, callId))).find((p) => p.submissionId === submissionId && p.memberKey === memberKey);
  if (!me) throw new Error('Not sent: this person is no longer selected.');
  if (forms.length !== formIds.length || forms.some((f) => f.status !== 'live' || !asks(f, me))) throw new Error('Not sent: a form in this email is off, or no longer for this person.');
  return { url: (id: string) => formUrl(cfg, me.token, id),
    sent: async (at: Date) => { for (const f of forms) await db.insert(R).values({ formId: f.id, attendeeId: me.id, invitedAt: at }).onConflictDoUpdate({ target: [R.formId, R.attendeeId], set: { invitedAt: sql`coalesce(${R.invitedAt}, excluded.invited_at)`, mail: sql`case when ${R.mail} = 'invite' then null else ${R.mail} end`, mailFailed: false } }); } };
}

// ---------------------------------------------------------------- answers (staff)
export function show(q: PFQuestion, v: unknown, l: Lng = 'en'): string {
  if (v === undefined || v === null || v === '') return '';
  if (q.type === 'yesno') return v === 'yes' ? 'Yes' : 'No';
  const opt = (x: unknown) => { const o = q.options?.find((y) => y.id === x); return o ? inLang(o.label, l) : ''; };
  if (Array.isArray(v)) return v.map(opt).filter(Boolean).join(', ');
  return q.type === 'choice' ? opt(v) : String(v);
}
/** The same shuffled order every time, unrelated to names or to when people answered. */
const shuffle = <T extends { attendeeId: string; formId: string }>(xs: T[]) => { const k = (x: T) => createHash('sha256').update(`${x.formId}:${x.attendeeId}:order`).digest('hex'); return [...xs].sort((a, b) => k(a).localeCompare(k(b))); };

async function table(db: DB, c: Call, f: Form, forms: Form[]) {
  const groups = await loadGroups(db, c.id), people = (await peopleOf(db, c.id, groups)).filter((p) => asks(f, p)), ans = (await answersOf(db, [f]));
  const by = new Map(ans.map((a) => [a.attendeeId, a])), qs = questionsOf(f, forms), gname = new Map(groups.map((g) => [g.id, g.name]));
  const done = people.filter((p) => by.get(p.id)?.answeredAt);
  const cells = (a: Values) => Object.fromEntries(qs.map((q) => [q.id, q.type === 'scale' || q.type === 'number' ? a[q.id] ?? '' : show(q, a[q.id])]));
  const waiting = people.filter((p) => !by.get(p.id)?.answeredAt).map((p) => ({ id: p.id, name: p.name, group: p.groupId ? gname.get(p.groupId)! : null, groupId: p.groupId, noEmail: !p.email, invitedAt: by.get(p.id)?.invitedAt ?? null, remindedAt: by.get(p.id)?.remindedAt ?? null }));
  const few = f.hideNames && done.length < MIN;
  const rows = f.hideNames ? (few ? [] : shuffle(done.map((p) => by.get(p.id)!)).map((a, i) => ({ id: null as string | null, name: `Person ${i + 1}`, group: null as string | null, groupId: null as string | null, at: null as Date | null, values: cells(a.answers ?? {}) })))
    : done.map((p) => ({ id: p.id as string | null, name: p.name, group: p.groupId ? gname.get(p.groupId)! : null, groupId: p.groupId, at: by.get(p.id)!.answeredAt, values: cells(by.get(p.id)!.answers ?? {}) }));
  return { qs, rows, waiting, few, answered: done.length, asked: people.length };
}
export async function answersView(db: DB, callId: string, id: string) {
  const c = await loadCall(db, callId), f = await loadForm(db, c.id, id), t = await table(db, c, f, await loadForms(db, c.id));
  return { form: { id: f.id, title: text(f.title), hideNames: f.hideNames }, few: t.few, min: MIN, answered: t.answered, asked: t.asked, rows: t.rows, waiting: t.waiting,
    columns: t.qs.map((q) => ({ id: q.id, label: text(q.label), type: q.type, repeated: !!q.from })) };
}
/** Everything one person answered, except forms that hide names. */
export async function personView(db: DB, callId: string, pid: string) {
  const c = await loadCall(db, callId), forms = await loadForms(db, c.id), groups = await loadGroups(db, c.id);
  const p = (await peopleOf(db, c.id, groups)).find((x) => x.id === pid);
  if (!p) throw new AppError(404, 'Person not found.');
  const by = new Map((await db.select().from(R).where(eq(R.attendeeId, p.id))).map((a) => [a.formId, a]));
  return { id: p.id, name: p.name, email: p.email, phone: p.phone, submissionId: p.submissionId, reference: p.reference, group: groups.find((g) => g.id === p.groupId)?.name ?? null,
    forms: forms.filter((f) => asks(f, p) && f.status !== 'draft').map((f) => { const a = by.get(f.id);
      return { id: f.id, title: text(f.title), answeredAt: a?.answeredAt ?? null, invitedAt: a?.invitedAt ?? null, hidden: f.hideNames,
        answers: f.hideNames || !a?.answers ? [] : questionsOf(f, forms).map((q) => ({ label: text(q.label), value: q.type === 'scale' && a.answers![q.id] ? `${a.answers![q.id]} / 5` : show(q, a.answers![q.id]) })) }; }) };
}

// ---------------------------------------------------------------- analytics
/** What results can be compared by: the group, the language, and the single-choice questions of the application form. */
async function compareBy(db: DB, c: Call) {
  const vs = await db.select({ id: applyFormVersions.id, number: applyFormVersions.number, definition: applyFormVersions.definition }).from(applyFormVersions).where(eq(applyFormVersions.callId, c.id)).orderBy(asc(applyFormVersions.number));
  const latest = vs.at(-1)?.definition as FormDef | undefined;
  const fields = (latest?.pages ?? []).flatMap((p) => p.fields).filter((f) => ['single_choice', 'dropdown', 'yes_no'].includes(f.type) && !f.private);
  return { fields, options: [{ key: 'group', label: 'Group' }, { key: 'lang', label: 'Language' }, ...fields.slice(0, 30).map((f) => ({ key: `q:${f.id}`, label: (f.label.en || f.label.fr || f.label.ar || f.id).slice(0, 80) }))] };
}
export async function followUpAnalytics(db: DB, callId: string, byKey = 'group') {
  const c = await loadCall(db, callId);
  await syncParticipants(db, c.id);
  const forms = await loadForms(db, c.id), groups = await loadGroups(db, c.id), people = await peopleOf(db, c.id, groups), ans = await answersOf(db, forms);
  const { fields, options } = await compareBy(db, c), by = options.find((o) => o.key === byKey) ?? options[0];
  const field = fields.find((f) => `q:${f.id}` === by.key) as Field | undefined;
  const subs = field ? new Map((await db.select({ id: applySubmissions.id, answers: applySubmissions.answers }).from(applySubmissions).where(eq(applySubmissions.callId, c.id))).map((s) => [s.id, s.answers as Record<string, unknown>])) : null;
  const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
  const segOf = (p: Person) => {
    if (by.key === 'group') return groups.find((g) => g.id === p.groupId)?.name ?? 'Without a group';
    if (by.key === 'lang') return LANG[p.lang] ?? 'English';
    if (p.memberKey) return 'Not known (team members)';               // only the lead answered the application form
    const v = answer(field!, subs!.get(p.submissionId ?? '')?.[field!.id]); return String((v && typeof v === 'object' && 'v' in v ? v.v : v) ?? '') || 'No answer';
  };
  const segged = people.map((p) => ({ p, seg: segOf(p) })), n = new Map<string, number>();
  for (const x of segged) n.set(x.seg, (n.get(x.seg) ?? 0) + 1);
  const order = by.key === 'group' ? [...groups.map((g) => g.name), 'Without a group'].filter((x) => n.has(x)) : [...n.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const top = new Set(order.length > 8 ? order.slice(0, 7) : order), keep = (s: string) => (top.has(s) ? s : 'Others');
  const segs = [...order.filter((s) => top.has(s)), ...(order.length > 8 ? ['Others'] : [])].map((s) => ({ key: s, label: s, n: segged.filter((x) => keep(x.seg) === s).length }));
  const map: AAnswers = new Map(ans.filter((a) => a.answeredAt && a.answers).map((a) => [`${a.formId}|${a.attendeeId}`, a.answers!]));
  const res = analyse(forms.filter((f) => f.status !== 'draft').map((f) => ({ id: f.id, kind: f.kind as Kind, title: text(f.title), hideNames: f.hideNames, status: f.status, pairId: f.pairId, questions: questionsOf(f, forms) })),
    segged.map(({ p, seg }) => ({ id: p.id, name: p.name, seg: keep(seg), forms: forms.filter((f) => asks(f, p)).map((f) => f.id) })), map, segs, by.label);
  return { by: by.key, byLabel: by.label, options, segs, min: MIN, total: people.length, ...res };
}

/** Every form's answers as a spreadsheet, one sheet per form, and before/after. Recorded like any export. */
export async function exportFollowUp(db: DB, me: Me, callId: string) {
  const c = await loadCall(db, callId), forms = await loadForms(db, c.id), a = await followUpAnalytics(db, c.id);
  const stamp = new Intl.DateTimeFormat('en-GB', { timeZone: c.timeZone, dateStyle: 'medium', timeStyle: 'short' }), sheets: Sheet[] = [], head = `${c.reference} · ${c.title}`;
  const ch = a.pairs.flatMap((p) => p.questions.map((q) => ({ p, q })));
  if (ch.length) sheets.push({ name: 'Before and after', title: head, note: 'Average on a scale of 1 to 5, for people who answered both forms', columns: [['Compared with', 30], ['Question', 50], ['People', 10], ['Before', 10], ['After', 10], ['Change', 10], ['Went up', 10], ['Same', 10], ['Went down', 12]].map(([header, width]) => ({ header: header as string, width: width as number })),
    rows: ch.map(({ p, q }) => [p.after, { v: q.label, s: XS.wrap }, ...(q.all ? [q.all.n, { v: q.all.before, s: XS.num1 }, { v: q.all.after, s: XS.num1 }, { v: q.all.change, s: XS.num1 }, q.all.up, q.all.same, q.all.down] : ['Too few answers'])] as Cell[]) });
  let count = 0;
  for (const f of forms) {
    const t = await table(db, c, f, forms); count += t.rows.length;
    const named = !f.hideNames;
    sheets.push({ name: text(f.title), title: `${text(f.title)} · ${c.reference}`, note: `${t.answered} of ${t.asked} answered${named ? '' : ` · names are hidden${t.few ? `, shown from ${MIN} answers` : ''}`} · exported ${stamp.format(new Date())}`,
      columns: [{ header: 'Person', width: 28 }, ...(named ? [{ header: 'Group', width: 18 }, { header: 'Answered', width: 18 }] : []), ...t.qs.map((q) => ({ header: text(q.label), width: q.type === 'long' || q.type === 'text' ? 40 : 20 }))],
      rows: [...t.rows.map((r) => [r.name, ...(named ? [r.group ?? '', r.at ? stamp.format(r.at) : ''] : []), ...t.qs.map((q) => { const v = r.values[q.id]; return typeof v === 'number' ? v : { v: String(v ?? ''), s: XS.wrap }; })] as Cell[]),
        ...(named ? t.waiting.map((w) => [w.name, w.group ?? '', 'Not answered'] as Cell[]) : [])] });
  }
  if (!sheets.length) throw new AppError(409, 'There is no form to export yet.');
  await audit(db, me, 'apply.followup.export', { type: 'apply_call', id: c.id }, `Downloaded the follow-up answers of ${c.reference} (${plural(count, 'answer')})`, { count });
  return { bytes: workbook(sheets, { title: `${c.reference} follow-up`, author: 'AFCD Studio' }), name: `${c.reference}-follow-up.xlsx` };
}

/** Printing puts answers on paper: recorded like a download. */
export async function printed(db: DB, me: Me, callId: string, raw: unknown) {
  const c = await loadCall(db, callId), b = z.object({ form: uuid }).strict().safeParse(raw), f = await loadForm(db, c.id, b.success ? b.data.form : '');
  await audit(db, me, 'apply.followup.print', { type: 'apply_call', id: c.id }, `Printed the answers to “${text(f.title)}” of ${c.reference}`);
  return { ok: true };
}

// ---------------------------------------------------------------- the participant's side
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
async function byToken(db: DB, t: string) {
  if (!TOKEN.test(t)) return null;
  const [a] = await db.select({ id: A.id, callId: A.callId }).from(A).where(eq(A.token, t));
  if (!a) return null;
  const forms = await loadForms(db, a.callId), p = (await peopleOf(db, a.callId, await loadGroups(db, a.callId))).find((x) => x.id === a.id);
  if (!p) return null;                                               // no longer selected, or a guest
  return { c: await loadCall(db, a.callId), p, forms };
}
/** The person's own list: forms they were sent, or answered. */
export async function myForms(db: DB, t: string) {
  const r = await byToken(db, t);
  if (!r) return null;
  const by = new Map((await db.select().from(R).where(eq(R.attendeeId, r.p.id))).map((a) => [a.formId, a]));
  return { c: r.c, p: r.p, forms: r.forms.filter((f) => f.status !== 'draft' && asks(f, r.p) && (by.get(f.id)?.invitedAt || by.get(f.id)?.answeredAt)).map((f) => ({ f, done: !!by.get(f.id)?.answeredAt })) };
}
// The programme's pictures come from the call's project (Studio → Projects): its logo, and its poster, else the call's
// image, else the project's main photo. Participants have no Studio session, so /checkin/v1/img/ serves these and only these.
export type ArtOf = { title: string; projectId: string | null; heroMediaId: string | null };
const artRef = (cfg: Config, m: typeof media.$inferSelect, name: string) => {
  const ws = derivativeWidths(m).filter((w) => w <= 960 && existsSync(resolve(cfg.mediaDir, `${m.storageKey}-${w}.webp`))), url = (w: number) => `/checkin/v1/img/${m.storageKey}-${w}.webp`;
  return ws.length ? { src: url(ws[0]), srcset: ws.map((w) => `${url(w)} ${w}w`).join(', '), alt: name, key: m.storageKey, ratio: m.height / m.width } : null;
};
export async function programmeArt(db: DB, cfg: Config, c: ArtOf) {
  const [p] = c.projectId ? await db.select({ name: projects.name, logo: projects.logoMediaId, poster: projects.posterMediaId, hero: projects.heroMediaId }).from(projects).where(eq(projects.id, c.projectId)) : [];
  const ids = [p?.logo, p?.poster, c.heroMediaId, p?.hero].filter((x): x is string => !!x);
  const rows = ids.length ? await db.select().from(media).where(inArray(media.id, ids)) : [], name = p?.name ?? c.title;
  const pick = (id: string | null | undefined, alt: string) => { const m = id && rows.find((x) => x.id === id); return m ? artRef(cfg, m, alt) : null; };
  return { logo: pick(p?.logo, name), poster: pick(p?.poster, name) ?? pick(c.heroMediaId, '') ?? pick(p?.hero, '') };
}
/** One of those pictures, for a programme that has participant forms. `.png` is for emails (Outlook does not draw WebP), on white. */
export async function artFile(db: DB, cfg: Config, name: string) {
  const x = /^([0-9a-f]{24})-(480|960)\.(webp|png)$/.exec(name), file = x && resolve(cfg.mediaDir, `${x[1]}-${x[2]}.webp`);
  if (!x || !file || !existsSync(file)) return null;
  const [ok] = await db.select({ id: media.id }).from(media).innerJoin(applyCalls, sql`exists (select 1 from ${F} where ${F.callId} = ${applyCalls.id} and ${F.deletedAt} is null)`).leftJoin(projects, eq(projects.id, applyCalls.projectId))
    .where(and(eq(media.storageKey, x[1]), or(eq(media.id, applyCalls.heroMediaId), eq(media.id, projects.logoMediaId), eq(media.id, projects.posterMediaId), eq(media.id, projects.heroMediaId)))).limit(1);
  if (!ok) return null;
  return x[3] === 'webp' ? { type: 'image/webp', body: readFileSync(file) } : { type: 'image/png', body: await sharp(file).flatten({ background: '#ffffff' }).png({ palette: true }).toBuffer() };
}
/** Studio's previews are drawn in a sandboxed frame that may not load any address, so their pictures are put inside the page. */
export async function withPictures(db: DB, cfg: Config, html: string) {
  const uri = (type: string, body: Uint8Array) => `data:${type};base64,${Buffer.from(body).toString('base64')}`, brand = resolve(cfg.siteRoot, 'assets/brand/afcd-logo.png');
  let out = html.replace(/ srcset="[^"]*" sizes="[^"]*"/g, '');
  if (existsSync(brand)) out = out.replaceAll('src="/studio/brand/afcd-logo.png"', `src="${uri('image/png', readFileSync(brand))}"`);
  for (const [src, name] of [...out.matchAll(/src="[^"]*\/checkin\/v1\/img\/([^"\/]+)"/g)]) {
    const f = await artFile(db, cfg, name); if (f) out = out.replaceAll(src, `src="${uri(f.type, f.body)}"`);
  }
  return out;
}
/** A form as people see it, for Studio's preview. */
export async function formForPreview(db: DB, callId: string, id: string) {
  const c = await loadCall(db, callId), f = await loadForm(db, c.id, id);
  return { c, f, questions: questionsOf(f, await loadForms(db, c.id)) };
}
/** One form for one person, by their private link; or for the room (QR code), where the person says who they are. */
export async function myForm(db: DB, t: string, id: string) {
  const r = await byToken(db, t), f = r?.forms.find((x) => x.id === id && x.status !== 'draft');
  if (!r || !f || !asks(f, r.p)) return null;
  const [a] = await db.select().from(R).where(and(eq(R.formId, f.id), eq(R.attendeeId, r.p.id)));
  return { c: r.c, p: r.p, f, questions: questionsOf(f, r.forms), answers: (a?.answers ?? {}) as Values, done: !!a?.answeredAt };
}
export async function room(db: DB, k: string, mail?: string) {
  if (!TOKEN.test(k)) return null;
  const [f] = await db.select().from(F).where(and(eq(F.openKey, k), isNull(F.deletedAt)));
  if (!f) return null;
  const c = await loadCall(db, f.callId), forms = await loadForms(db, c.id), open = f.status === 'live' && f.qrOpen, base = { c, f, open, questions: questionsOf(f, forms) };
  if (!open || mail === undefined) return { ...base, person: null, who: null };
  const e = mail.trim().toLowerCase();
  if (!EMAIL.test(e)) return { ...base, person: null, who: 'invalid' as const };
  await syncParticipants(db, c.id);
  const p = (await peopleOf(db, c.id, await loadGroups(db, c.id))).find((x) => x.email === e);
  if (!p || !asks(f, p)) return { ...base, person: null, who: 'unknown' as const };
  const [a] = await db.select({ at: R.answeredAt }).from(R).where(and(eq(R.formId, f.id), eq(R.attendeeId, p.id)));
  return { ...base, person: p, who: a?.at ? ('done' as const) : ('ok' as const) };
}

/** Reads a page's answers. Returns the values, and the questions left empty or wrong. */
export function readAnswers(qs: PFQuestion[], raw: Record<string, string | string[]>) {
  const values: Values = {}, bad: string[] = [];
  for (const q of qs) {
    const list = ([] as string[]).concat(raw[`q_${q.id}`] ?? []).map((x) => x.trim()).filter(Boolean), v = list[0] ?? '';
    if (!v) { if (q.required) bad.push(q.id); continue; }
    if (q.type === 'scale') { if (/^[1-5]$/.test(v)) values[q.id] = Number(v); else bad.push(q.id); }
    else if (q.type === 'yesno') { if (v === 'yes' || v === 'no') values[q.id] = v; else bad.push(q.id); }
    else if (q.type === 'choice') { if (q.options?.some((o) => o.id === v)) values[q.id] = v; else bad.push(q.id); }
    else if (q.type === 'multi') { const ok = [...new Set(list)].filter((x) => q.options?.some((o) => o.id === x)); if (ok.length) values[q.id] = ok; else bad.push(q.id); }
    else if (q.type === 'number') { const n = Number(v.replace(',', '.')); if (/^-?\d{1,12}([.,]\d{1,4})?$/.test(v) && Number.isFinite(n)) values[q.id] = n; else bad.push(q.id); }
    else if (q.type === 'date') { if (day.safeParse(v).success) values[q.id] = v; else bad.push(q.id); }
    else values[q.id] = v.slice(0, q.type === 'long' ? 3000 : 300);
  }
  return { values, bad };
}
export async function saveAnswers(db: DB, f: Form, p: { id: string }, values: Values, via: 'link' | 'qr', now = new Date()) {
  // from the room's QR code an answer already given is never replaced: the email address alone does not prove who it is
  const [u] = await db.insert(R).values({ formId: f.id, attendeeId: p.id, answers: values, answeredAt: now, via }).onConflictDoUpdate({ target: [R.formId, R.attendeeId], set: { answers: values, answeredAt: now, via, mail: null }, ...(via === 'qr' ? { setWhere: isNull(R.answeredAt) } : {}) }).returning({ id: R.attendeeId });
  return !!u;
}
/** The QR code to show in the room. */
export async function roomQr(db: DB, cfg: Config, callId: string, id: string) {
  const f = await loadForm(db, (await loadCall(db, callId)).id, id);
  return { title: text(f.title), url: roomUrl(cfg, f.openKey), svg: qrSvg(roomUrl(cfg, f.openKey), 8), open: f.status === 'live' && f.qrOpen };
}
