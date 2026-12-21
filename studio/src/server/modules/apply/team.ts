// AFCD Apply → team applications. An application can name other people besides the applicant (the lead): through a
// "Team members" question (rows of name, email, phone, age) or, on older forms, through questions marked "team member 2's
// name / email / phone / email or phone / age". Studio reads the list from the answers into apply_submissions.team, so
// lists, counts, emails and check-in see every person. Staff can correct the list, and the lead can add missing emails
// through a private link; once changed by hand the list is kept as it is (Reset reads it from the answers again).
// (Not the website's own team pages: those are modules/team.)
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyFormVersions, applyForms, applySubmissionEvents, applySubmissions, type ApplyTeamMember } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { ipSalt } from '../forms/service.ts';
import { allFields, EMAIL, optionLabel, PHONE, LIMITS, type Field, type FormDef, type TeamRow } from './engine.ts';
import { BUILT_IN, TEAM_EMAILS, effective, render } from './messages.ts';
import { deliver, mailSettings } from '../inbox/mail.ts';
import { compose } from '../settings/email-layout.ts';

type Member = ApplyTeamMember;
const EMAIL_IN = /[^\s@<>"',;:()]+@[^\s@<>"',;:()]+\.[a-z]{2,}/i;
/** One answer that holds "a phone number or an email": the email when there is one, else the phone number (8+ digits). */
export function splitContact(v: string): { email: string; phone: string } {
  const e = v.match(EMAIL_IN)?.[0];
  if (e) return { email: e.toLowerCase(), phone: '' };
  const x = v.trim();
  return x.replace(/\D/g, '').length >= 8 && x.length <= 40 ? { email: '', phone: x } : { email: '', phone: '' };
}
const words = (f: Field, v: unknown) => typeof v === 'string' ? (f.type === 'single_choice' ? optionLabel(f, v) : v).trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';

/** The other people of an application, read from its answers (the applicant themself is never in the list). */
export function teamFromAnswers(def: FormDef, answers: Record<string, unknown>): Member[] {
  const marked = new Map<number, Member>(), rows: Member[] = [];
  for (const f of allFields(def)) {
    if (f.member) {
      const s = words(f, answers[f.id]);
      if (!s) continue;
      const m = marked.get(f.member.n) ?? { key: `m${f.member.n}`, name: '', email: '', phone: '', age: '', source: 'form' as const };
      marked.set(f.member.n, m);
      if (f.member.role === 'name') m.name = s.slice(0, 200);
      else if (f.member.role === 'email') m.email = (s.match(EMAIL_IN)?.[0] ?? '').toLowerCase();
      else if (f.member.role === 'phone') m.phone = s.slice(0, 40);
      else if (f.member.role === 'age') m.age = s.slice(0, 40);
      else { const c = splitContact(s); m.email ||= c.email; m.phone ||= c.phone; }
    }
    if (f.type === 'team' && Array.isArray(answers[f.id])) {
      (answers[f.id] as TeamRow[]).slice(0, LIMITS.teamMax).forEach((r, i) => {
        const name = String(r?.name ?? '').trim().slice(0, 200), email = String(r?.email ?? '').trim().toLowerCase().slice(0, 200);
        if (name || email) rows.push({ key: `t${i + 1}`, name, email: EMAIL.test(email) ? email : '', phone: String(r?.phone ?? '').trim().slice(0, 40), age: String(r?.age ?? '').trim().slice(0, 40), source: 'form' });
      });
    }
  }
  return [...[...marked.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => m).filter((m) => m.name || m.email), ...rows];
}

/** The form whose markings say which questions are team members: the call's latest published version (markings added
 *  later still apply to applications given before, as question IDs do not change), else the application's own version. */
async function latestDef(db: DB, callId: string): Promise<FormDef | null> {
  const [f] = await db.select({ v: applyForms.publishedVersionId }).from(applyForms).where(eq(applyForms.callId, callId));
  if (!f?.v) return null;
  const [v] = await db.select({ d: applyFormVersions.definition }).from(applyFormVersions).where(eq(applyFormVersions.id, f.v));
  return (v?.d as unknown as FormDef) ?? null;
}
const same = (a: Member[], b: Member[]) => JSON.stringify(a) === JSON.stringify(b);

/** Reads the team of applications from their answers again (all of a call, or some), leaving hand-edited lists alone. */
export async function refreshTeams(db: DB, callId: string, ids?: string[]) {
  if (ids && !ids.length) return { changed: 0 };
  const def = await latestDef(db, callId);
  const rows = await db.select({ id: applySubmissions.id, answers: applySubmissions.answers, team: applySubmissions.team, versionId: applySubmissions.versionId }).from(applySubmissions)
    .where(and(eq(applySubmissions.callId, callId), eq(applySubmissions.teamEdited, false), ids ? inArray(applySubmissions.id, ids) : undefined));
  const own = new Map<string, FormDef>();
  let changed = 0;
  for (const r of rows) {
    let d = def;
    if (!d) {
      if (!own.has(r.versionId)) { const [v] = await db.select({ d: applyFormVersions.definition }).from(applyFormVersions).where(eq(applyFormVersions.id, r.versionId)); own.set(r.versionId, v.d as unknown as FormDef); }
      d = own.get(r.versionId)!;
    }
    const team = teamFromAnswers(d, r.answers);
    if (!same(team, r.team ?? [])) { await db.update(applySubmissions).set({ team }).where(eq(applySubmissions.id, r.id)); changed++; }
  }
  return { changed };
}

/** How a team is described in lists: "Individual", "Team of 3". */
export const teamLabel = (team: Member[] | null | undefined) => (team?.length ? `Team of ${team.length + 1}` : 'Individual');
/** People in a set of applications: each applicant plus their team members. */
export const peopleIn = (rows: { team: Member[] | null }[]) => rows.reduce((n, r) => n + 1 + (r.team?.length ?? 0), 0);
/** SQL: the people in the matching applications (the lead plus each team member): a team takes one place per person. */
export const PEOPLE_SQL = sql<number>`coalesce(sum(1 + jsonb_array_length(coalesce(${applySubmissions.team}, '[]'::jsonb))), 0)::int`;

const memberIn = z.object({
  key: z.string().regex(/^[a-z0-9]{1,12}$/).optional(),
  name: z.string().trim().min(1, 'Write the name.').max(200),
  email: z.string().trim().max(200).refine((x) => !x || EMAIL.test(x), 'Enter a valid email or leave it empty.').default(''),
  phone: z.string().trim().max(40).refine((x) => !x || PHONE.test(x), 'Enter a valid phone number or leave it empty.').default(''),
  age: z.string().trim().max(40).default(''),
}).strict();

/** Staff correct a team: the whole list (add, change, remove people), or reset it to what the answers say. */
export async function setTeam(db: DB, me: Actor, id: string, raw: unknown) {
  const b = z.union([z.object({ reset: z.literal(true) }).strict(), z.object({ members: z.array(memberIn).max(LIMITS.teamMax), reason: z.string().trim().max(500).default('') }).strict()]).safeParse(raw);
  if (!b.success) throw new AppError(422, 'Check the team members.', b.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const [s] = await db.select().from(applySubmissions).where(and(eq(applySubmissions.id, id), isNull(applySubmissions.deletedAt)));
  if (!s) throw new AppError(404, 'Application not found.');
  if ('reset' in b.data) {
    await db.update(applySubmissions).set({ teamEdited: false }).where(eq(applySubmissions.id, id));
    await refreshTeams(db, s.callId, [id]);
    await db.insert(applySubmissionEvents).values({ submissionId: id, actorId: me?.id, kind: 'team', body: '', meta: { reset: true } });
    await audit(db, me, 'apply.team.reset', { type: 'apply_submission', id }, `Read the team of ${s.reference} from its answers again`);
  } else {
    const emails = b.data.members.map((m) => m.email.toLowerCase()).filter(Boolean);
    if (new Set(emails).size !== emails.length) throw new AppError(422, 'Two team members have the same email.', [{ path: 'members', message: 'Same email twice' }]);
    if (s.applicantEmail && emails.includes(s.applicantEmail.toLowerCase())) throw new AppError(422, 'A team member has the applicant’s own email.', [{ path: 'members', message: 'Applicant’s email' }]);
    const old = new Map((s.team ?? []).map((m) => [m.key, m]));
    const used = new Set(old.keys());
    let next = 1;
    const fresh = () => { while (used.has(`s${next}`)) next++; used.add(`s${next}`); return `s${next}`; };
    const team: Member[] = b.data.members.map((m) => {
      const prev = m.key ? old.get(m.key) : undefined;
      const changed = !prev || prev.name !== m.name || prev.email !== m.email.toLowerCase() || prev.phone !== m.phone || prev.age !== m.age;
      return { key: prev?.key ?? fresh(), name: m.name, email: m.email.toLowerCase(), phone: m.phone, age: m.age, source: changed || !prev ? 'staff' : prev.source };
    });
    await db.update(applySubmissions).set({ team, teamEdited: true, updatedAt: new Date() }).where(eq(applySubmissions.id, id));
    await db.insert(applySubmissionEvents).values({ submissionId: id, actorId: me?.id, kind: 'team', body: b.data.reason, meta: { before: (s.team ?? []).length, after: team.length } });
    await audit(db, me, 'apply.team.correct', { type: 'apply_submission', id }, `Corrected the team of ${s.reference} (${team.length} member${team.length === 1 ? '' : 's'})`);   // never the details
  }
  const [after] = await db.select({ team: applySubmissions.team, teamEdited: applySubmissions.teamEdited }).from(applySubmissions).where(eq(applySubmissions.id, id));
  return after;
}

// ---------------------------------------------------------------- the lead's private link to add missing emails
const key = (cfg: Config) => createHash('sha256').update(`apply-team:${ipSalt(cfg)}`).digest();
const sign = (cfg: Config, id: string) => createHmac('sha256', key(cfg)).update(id).digest('base64url').slice(0, 32);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const teamToken = (cfg: Config, id: string) => `${id}.${sign(cfg, id)}`;
export const teamUrl = (cfg: Config, id: string) => `${cfg.origin}/checkin/v1/t/${teamToken(cfg, id)}`;
/** The application behind a lead's link, or null for a wrong, tampered, withdrawn or deleted one. */
export async function byTeamToken(db: DB, cfg: Config, token: string) {
  const [id, mac] = token.split('.');
  if (!id || !mac || !UUID.test(id)) return null;
  const want = Buffer.from(sign(cfg, id)), got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const [s] = await db.select({ id: applySubmissions.id, reference: applySubmissions.reference, callId: applySubmissions.callId, name: applySubmissions.applicantName, email: applySubmissions.applicantEmail,
    lang: applySubmissions.lang, team: applySubmissions.team, status: applySubmissions.status, title: applyCalls.title })
    .from(applySubmissions).innerJoin(applyCalls, eq(applyCalls.id, applySubmissions.callId)).where(and(eq(applySubmissions.id, id), isNull(applySubmissions.deletedAt)));
  return s && s.status !== 'withdrawn' ? s : null;
}
/** The lead fills in emails (and phones) that are missing. They can only fill gaps: what is there stays, and no one is
 *  added or removed. */
export async function leadFills(db: DB, cfg: Config, token: string, raw: Record<string, string>) {
  const s = await byTeamToken(db, cfg, token);
  if (!s) throw new AppError(404, 'This link no longer works.');
  const taken = new Set([s.email.toLowerCase(), ...s.team.map((m) => m.email).filter(Boolean)]);
  let added = 0, bad = 0;
  const team = s.team.map((m) => {
    const e = (raw[`email_${m.key}`] ?? '').trim().toLowerCase().slice(0, 200), p = (raw[`phone_${m.key}`] ?? '').trim().slice(0, 40);
    const n = { ...m };
    if (!m.email && e) { if (EMAIL.test(e) && !taken.has(e)) { n.email = e; taken.add(e); n.source = 'lead'; added++; } else bad++; }
    if (!m.phone && p) { if (PHONE.test(p)) { n.phone = p; n.source = 'lead'; } else bad++; }
    return n;
  });
  if (!same(team, s.team)) {
    await db.update(applySubmissions).set({ team, teamEdited: true, updatedAt: new Date() }).where(eq(applySubmissions.id, s.id));
    await db.insert(applySubmissionEvents).values({ submissionId: s.id, kind: 'team', body: '', meta: { byLead: true, emailsAdded: added } });
  }
  return { added, bad, missing: team.filter((m) => !m.email).length };
}

type L = 'en' | 'fr' | 'ar';
const lng = (x: string): L => (x === 'fr' || x === 'ar' ? x : 'en');
/** The email to the lead, in their language, from the call's own text or the built-in one. */
async function leadEmail(db: DB, cfg: Config, s: { id: string; callId: string; name: string; reference: string; lang: string; title: string; contact: string }, missing: number) {
  const l = lng(s.lang), url = teamUrl(cfg, s.id);
  const vars = { applicant_name: s.name || { en: 'applicant', fr: 'Madame, Monsieur', ar: 'السيدة، السيد' }[l], call_title: s.title, reference: s.reference, missing: String(missing), contact_email: s.contact, team_link: url };
  const own = (await effective(db, s.callId, TEAM_EMAILS)).variants[l], x = { ...BUILT_IN[TEAM_EMAILS][l], ...own };
  const subject = render(x.subject, vars, true);
  return { subject, ...(await compose(db, { lang: l, subject, heading: render(x.heading!, vars, true), preheader: subject.slice(0, 140), body: render(x.body, vars), button: { label: x.button!, url } })) };
}
export async function previewLeadEmail(db: DB, cfg: Config, callId: string, lang?: string) {
  const [c] = await db.select({ title: applyCalls.title, contact: applyCalls.contactEmail }).from(applyCalls).where(eq(applyCalls.id, callId));
  if (!c) throw new AppError(404, 'Call not found.');
  const l = lng(lang ?? 'en');
  return leadEmail(db, cfg, { id: '00000000-0000-4000-8000-000000000000', callId, name: { en: '[name]', fr: '[nom]', ar: '[الاسم]' }[l], reference: 'AFCD-0000-000-0000', lang: l, title: c.title, contact: c.contact }, 1);
}
/** Staff ask the lead to add the emails that are missing: one email now, at most once an hour per application. */
export async function askLead(db: DB, cfg: Config, me: Actor, id: string) {
  if (!mailSettings(cfg).ready) throw new AppError(409, 'Email sending isn’t set up. An administrator can set it up in Inbox → Settings.');
  const [s] = await db.select({ id: applySubmissions.id, callId: applySubmissions.callId, name: applySubmissions.applicantName, email: applySubmissions.applicantEmail, reference: applySubmissions.reference,
    lang: applySubmissions.lang, team: applySubmissions.team, status: applySubmissions.status, title: applyCalls.title, contact: applyCalls.contactEmail })
    .from(applySubmissions).innerJoin(applyCalls, eq(applyCalls.id, applySubmissions.callId)).where(and(eq(applySubmissions.id, id), isNull(applySubmissions.deletedAt)));
  if (!s) throw new AppError(404, 'Application not found.');
  if (s.status === 'withdrawn') throw new AppError(409, 'This application was withdrawn.');
  if (!EMAIL.test(s.email)) throw new AppError(409, 'The applicant has no valid email to write to.');
  const missing = (s.team ?? []).filter((m) => !m.email).length;
  if (!missing) throw new AppError(409, 'Every team member already has an email.');
  const [last] = await db.select({ at: applySubmissionEvents.createdAt }).from(applySubmissionEvents)
    .where(and(eq(applySubmissionEvents.submissionId, id), eq(applySubmissionEvents.kind, 'team_ask'), gt(applySubmissionEvents.createdAt, new Date(Date.now() - 3600_000)))).orderBy(desc(applySubmissionEvents.createdAt)).limit(1);
  if (last) throw new AppError(429, 'The lead was asked less than an hour ago. Give them a little time.');
  const { subject, ...msg } = await leadEmail(db, cfg, s, missing);
  try { await deliver(cfg, { to: s.email, subject, ...msg }); }
  catch (e) { console.error(`[apply] team email for ${s.reference} not sent: ${(e as Error).message.replace(/\S+@\S+/g, '(address)')}`); throw new AppError(503, 'The email could not be sent. Try again in a moment.'); }
  await db.insert(applySubmissionEvents).values({ submissionId: id, actorId: me?.id, kind: 'team_ask', body: '', meta: { missing } });
  await audit(db, me, 'apply.team.ask', { type: 'apply_submission', id }, `Asked the lead of ${s.reference} for ${missing} missing team email${missing === 1 ? '' : 's'}`);
  return { sent: true, missing };
}
