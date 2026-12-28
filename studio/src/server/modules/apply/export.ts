// AFCD Apply → export the chosen applications as an Excel workbook: an "Applicants" overview (stage, eligibility and
// decision as coloured cells, score, dates) and, per call, the answers in the form's order. Answers marked sensitive
// in the form are left out. Only staff allowed to export may do it, and each export is recorded in the audit log.
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import { applyCalls, applyDecisions, applyFormVersions, applySubmissions, users, type ApplyTeamMember } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { FIELD_TYPES, evaluate, optionLabel, t, type Field, type FileRef, type FormDef } from './engine.ts';
import { S, workbook, type Cell, type Sheet, type Tone } from './xlsx.ts';
import * as R from './responses.ts';
import { DECISIONS, ELIGIBILITY_STATES, OUTCOMES, STAGES, type StageDef } from './stages.ts';

type Me = NonNullable<Actor>;
const tone = (d: StageDef): [string, Tone] => [d.label, d.tone === 'neutral' ? 'grey' : d.tone];
const pairs = (set: Record<string, StageDef>) => Object.fromEntries(Object.entries(set).map(([k, d]) => [k, tone(d)])) as Record<string, [string, Tone]>;
export const STAGE = pairs(STAGES), ELIG = pairs(ELIGIBILITY_STATES);
const OUT = pairs(OUTCOMES);
export const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
export const badge = ([v, tn]: [string, Tone]): Cell => ({ v, s: S[tn] });

/** A date shown in the call's time zone (Excel has no time zones: the cell holds the local wall-clock time). */
export function local(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second));
}
export function answer(f: Field, v: unknown): Cell {
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return '';
  if (typeof v === 'boolean') return f.type === 'consent' ? (v ? 'Agreed' : 'Not agreed') : v ? 'Yes' : 'No';
  const opt = (x: string) => optionLabel(f, x);
  if (f.type === 'file') return (v as FileRef[]).map((x) => x.name).join(', ');
  if (f.type === 'team') return (v as { name: string; email: string; phone?: string; age?: string }[]).map((r) => [r.name, r.email, r.phone, r.age].filter(Boolean).join(' · ')).join('\n');
  if (Array.isArray(v)) return (v as string[]).map(opt).join(', ');
  if (typeof v === 'number') return v;
  return typeof v === 'string' && f.config?.options ? opt(v) : String(v);
}

export async function exportApplicants(db: DB, me: Me, raw: unknown) {
  const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(5000) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose the applications to export.');
  const ids = [...new Set(b.data.ids)];
  const subs = await db.select().from(applySubmissions).where(inArray(applySubmissions.id, ids)).orderBy(desc(applySubmissions.submittedAt));
  if (subs.length !== ids.length) throw new AppError(404, 'Some applications no longer exist. Reload and try again.');
  const calls = await db.select().from(applyCalls).where(inArray(applyCalls.id, [...new Set(subs.map((s) => s.callId))]));
  const versions = await db.select({ id: applyFormVersions.id, number: applyFormVersions.number, definition: applyFormVersions.definition }).from(applyFormVersions).where(inArray(applyFormVersions.id, [...new Set(subs.map((s) => s.versionId))]));
  const proposed = new Set((await db.select({ s: applyDecisions.submissionId }).from(applyDecisions).where(and(inArray(applyDecisions.submissionId, ids), eq(applyDecisions.status, 'proposed')))).map((x) => x.s));
  const [who] = await db.select({ name: users.name }).from(users).where(eq(users.id, me.id));
  const callOf = new Map(calls.map((c) => [c.id, c])), verOf = new Map(versions.map((v) => [v.id, v]));
  const zone = calls[0]?.timeZone ?? 'Africa/Casablanca';
  const when = new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
  const note = `Exported ${when} by ${who?.name ?? me.email} · ${subs.length} application${subs.length === 1 ? '' : 's'} · personal data: keep it private and delete it when no longer needed. Times in ${zone}.`;

  const overview: Sheet = {
    name: 'Applicants', title: calls.length === 1 ? `Applicants · ${calls[0].title}` : 'Applicants', note,
    columns: [{ header: 'Reference', width: 22 }, { header: 'Applicant', width: 26 }, { header: 'Email', width: 30 }, ...(calls.length > 1 ? [{ header: 'Call', width: 30 }] : []),
      { header: 'Type', width: 14 }, { header: 'Stage', width: 20 }, { header: 'Eligibility', width: 16 }, { header: 'Decision', width: 20 }, { header: 'Score / 100', width: 12 }, { header: 'Final reviews', width: 12 },
      { header: 'Submitted', width: 20 }, { header: 'Language', width: 11 }, { header: 'Eligibility note', width: 40 }],
    rows: subs.map((s) => {
      const c = callOf.get(s.callId)!;
      const decision: Cell = OUT[s.status] ? badge(OUT[s.status]) : proposed.has(s.id) ? badge(tone(DECISIONS.proposed)) : badge(['None yet', 'grey']);
      return [{ v: s.reference, s: S.ref }, { v: s.applicantName, s: S.bold }, s.applicantEmail, ...(calls.length > 1 ? [c.title] : []),
        (s.team ?? []).length ? `Team of ${(s.team ?? []).length + 1}` : 'Individual', badge(STAGE[s.status] ?? [s.status, 'grey']), badge(ELIG[s.eligibility] ?? [s.eligibility, 'grey']), decision,
        s.scoreBp === null ? '' : { v: s.scoreBp / 100, s: S.num1 }, s.scoreReviews, local(s.submittedAt, c.timeZone), LANG[s.lang] ?? s.lang,
        s.eligibilityOverride ? { v: `${s.eligibilityOverride.reason} (${s.eligibilityOverride.byName})`, s: S.wrap } : ''];
    }),
  };

  // one answers sheet per call: the questions of the newest form version used, in the form's order (sensitive ones left out)
  const sheets: Sheet[] = [overview];
  // every person of a team application on its own row, the lead first: for lists, emails and badges
  const teams = subs.filter((s) => (s.team ?? []).length);
  if (teams.length) {
    const people = teams.reduce((n, s) => n + (s.team ?? []).length + 1, 0);
    sheets.push({
      name: 'Team members', title: 'Team members', note: `${teams.length} team application${teams.length === 1 ? '' : 's'} · ${people} people · the lead is the applicant`,
      columns: [{ header: 'Reference', width: 22 }, { header: 'Role', width: 10 }, { header: 'Name', width: 26 }, { header: 'Email', width: 30 }, { header: 'Phone', width: 18 }, { header: 'Age', width: 10 }],
      rows: teams.flatMap((s) => [[{ v: s.reference, s: S.ref }, 'Lead', { v: s.applicantName, s: S.bold }, s.applicantEmail, '', ''] as Cell[],
        ...(s.team ?? []).map((m) => [{ v: s.reference, s: S.ref }, 'Member', m.name, m.email || 'No email', m.phone, m.age] as Cell[])]),
    });
  }
  let leftOut = 0;
  for (const c of calls) {
    const own = subs.filter((s) => s.callId === c.id);
    const vs = [...new Set(own.map((s) => s.versionId))].map((id) => verOf.get(id)!).sort((a, b) => b.number - a.number);
    const fields: Field[] = []; const seen = new Set<string>();
    for (const v of vs) for (const p of (v.definition as FormDef).pages) for (const f of p.fields) {
      if (seen.has(f.id) || !(FIELD_TYPES[f.type].input || f.type === 'calculated')) continue;
      seen.add(f.id); if (f.private) { leftOut++; continue; } fields.push(f);
    }
    sheets.push({
      name: `Answers ${c.reference}`, title: `Answers · ${c.title}`, note: `${own.length} application${own.length === 1 ? '' : 's'} · form version${vs.length > 1 ? 's' : ''} ${vs.map((v) => v.number).join(', ')}${fields.length < seen.size ? ' · answers marked sensitive are not exported' : ''}. Empty: not answered, or not asked because of the form’s logic.`,
      columns: [{ header: 'Reference', width: 22 }, { header: 'Applicant', width: 24 }, ...fields.map((f) => ({ header: t(f.label) || f.id, width: f.type === 'long_text' ? 48 : f.type === 'multi_choice' || f.type === 'file' ? 32 : 22 }))],
      rows: own.map((s) => {
        const def = verOf.get(s.versionId)!.definition as FormDef;
        const ev = evaluate(def, s.answers as never);
        return [{ v: s.reference, s: S.ref }, { v: s.applicantName, s: S.bold }, ...fields.map((f) => {
          const v = answer(f, f.type === 'calculated' ? ev.values[f.id] : (s.answers as Record<string, unknown>)[f.id]);
          return typeof v === 'string' && v.length > 40 ? { v, s: S.wrap } : v;
        })];
      }),
    });
  }
  const bytes = workbook(sheets, { title: overview.title, author: who?.name ?? me.email });
  await audit(db, me, 'apply.submission.export', { type: 'apply_submission' }, `Exported ${subs.length} application(s) to Excel`, { ids, calls: calls.map((c) => c.reference), sensitiveLeftOut: leftOut > 0 });
  const stamp = new Date().toISOString().slice(0, 10);
  const base = calls.length === 1 ? calls[0].reference : 'applicants';
  return { bytes, filename: `${base}-applicants-${stamp}.xlsx` };
}

// ---------------------------------------------------------------- the responses table's export (CSV or Excel)
/** A text cell that a spreadsheet could read as a formula is written with a leading apostrophe. */
const SAFE = /^[=+\-@\t\r]/;
const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  let s = v instanceof Date ? v.toISOString().replace('T', ' ').slice(0, 16) : String(v);
  if (SAFE.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Exactly what the responses table shows: the filtered applications (or the chosen ones), its visible columns in its
 *  order, as CSV (UTF-8, for any spreadsheet) or Excel. Sensitive questions are never exported; each export is audited. */
export async function exportResponses(db: DB, me: Me, callId: string, raw: unknown) {
  const b = z.object({ format: z.enum(['csv', 'xlsx']), keys: z.array(z.string().max(60)).min(1).max(250), kind: z.enum(['applications', 'participants']).default('applications'),
    people: z.array(z.string().max(80)).min(1).max(5000).optional() }).passthrough().safeParse(raw ?? {});
  if (!b.success) throw new AppError(422, 'Choose the format and the columns to export.');
  const { format, kind, people: only, ...rest } = b.data as { format: 'csv' | 'xlsx'; kind: 'applications' | 'participants'; people?: string[] } & Record<string, unknown>;
  // some people of a participant list (its filter), each as "<application>:<team member key>", the applicant's key being empty
  if (only && kind !== 'participants') throw new AppError(422, 'People can be chosen in a participant list only.');
  const what = kind === 'participants' ? 'Participants' : 'Applications';
  const { call: c0, cols, rows, filter, q } = await R.selectForExport(db, callId, rest);
  const [call] = await db.select().from(applyCalls).where(eq(applyCalls.id, c0.id));
  const by = new Map(cols.map((c) => [c.key, c]));
  const keys = b.data.keys.filter((k) => by.has(k));
  const leftOut = keys.filter((k) => by.get(k)!.sensitive);
  const take = keys.filter((k) => !by.get(k)!.sensitive);
  if (!take.length) throw new AppError(422, 'Choose at least one column that can be exported.');
  if (!rows.length) throw new AppError(422, 'No application matches: nothing to export.');
  // questions by version, so each answer is written with the labels of the form it was given in
  const versions = await db.select({ id: applyFormVersions.id, definition: applyFormVersions.definition }).from(applyFormVersions).where(inArray(applyFormVersions.id, [...new Set(rows.map((r) => r.versionId))]));
  const fieldOf = new Map(versions.map((v) => [v.id, new Map((v.definition as FormDef).pages.flatMap((p) => p.fields).map((f) => [f.id, f]))]));
  const STAGE_NAME: Record<string, string> = Object.fromEntries(Object.entries(STAGE).map(([k, [l]]) => [k, l]));
  const ELIG_NAME: Record<string, string> = Object.fromEntries(Object.entries(ELIG).map(([k, [l]]) => [k, l]));
  // a participant list has one line per person: the applicant, then each team member (name, email and phone are theirs;
  // the application's other answers are left empty on a member's line)
  type Line = { s: (typeof rows)[number]; m?: ApplyTeamMember };
  const everyone: Line[] = kind === 'participants' ? rows.flatMap((s) => [{ s }, ...(s.team ?? []).map((m) => ({ s, m }))]) : rows.map((s) => ({ s }));
  const want = only && new Set(only), persons = want ? everyone.filter((l) => want.has(`${l.s.id}:${l.m?.key ?? ''}`)) : everyone;
  if (want && persons.length !== want.size) throw new AppError(409, 'The list has changed. Reload the page and try again.');
  const count = new Set(persons.map((l) => l.s.id)).size;
  const roles = kind === 'participants' && persons.some((l) => l.m);
  const value = (k: string, s: (typeof rows)[number], m?: ApplyTeamMember): Cell => {
    if (k === '$role') return m ? 'Member' : (s.team ?? []).length ? 'Lead' : 'Individual';
    if (m) {
      if (k === '$name') return m.name;
      if (k === '$email') return m.email || 'No email';
      if (k.startsWith('$')) { if (k !== '$reference' && k !== '$status' && k !== '$lang') return ''; }
      else return (fieldOf.get(s.versionId)?.get(k)?.type ?? by.get(k)!.type) === 'phone' ? m.phone : '';
    }
    switch (k) {
      case '$reference': return s.reference;
      case '$name': return s.applicantName;
      case '$email': return s.applicantEmail;
      case '$status': return format === 'xlsx' ? badge(STAGE[s.status] ?? [s.status, 'grey']) : STAGE_NAME[s.status] ?? s.status;
      case '$eligibility': return format === 'xlsx' ? badge(ELIG[s.eligibility] ?? [s.eligibility, 'grey']) : ELIG_NAME[s.eligibility] ?? s.eligibility;
      case '$score': return s.scoreBp === null ? '' : s.scoreBp / 100;
      case '$submitted': return local(s.submittedAt, call.timeZone);
      case '$lang': return LANG[s.lang] ?? s.lang;
    }
    const f = fieldOf.get(s.versionId)?.get(k) ?? { id: k, type: by.get(k)!.type ?? 'short_text', label: { en: k } } as Field;
    return answer(f, (s.answers as Record<string, unknown>)[k]);
  };
  const [who] = await db.select({ name: users.name }).from(users).where(eq(users.id, me.id));
  const said = filter ? R.describeFilter(filter, cols) : '';
  if (roles) take.splice(Math.max(1, take.indexOf('$name') + 1), 0, '$role');
  const people = persons.length;
  const scope = want ? `${people} of ${everyone.length} people, chosen with the list’s filter` : !filter ? `${rows.length} chosen application${rows.length === 1 ? '' : 's'}` : `${rows.length} application${rows.length === 1 ? '' : 's'}${said ? ` where ${said}` : ''}${q ? ` matching “${q}”` : ''}`;
  const stamp = new Date().toISOString().slice(0, 10);
  let bytes: Uint8Array, filename: string, type: string;
  if (format === 'csv') {
    const lines = [take.map((k) => csvCell(k === '$role' ? 'Role' : by.get(k)!.label)).join(','), ...persons.map(({ s, m }) => take.map((k) => { const v = value(k, s, m); return csvCell(v && typeof v === 'object' && !(v instanceof Date) ? v.v : v); }).join(','))];
    bytes = new TextEncoder().encode(`﻿${lines.join('\r\n')}\r\n`);
    filename = `${call.reference}-${what.toLowerCase()}-${stamp}.csv`; type = 'text/csv; charset=utf-8';
  } else {
    const when = new Intl.DateTimeFormat('en-GB', { timeZone: call.timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
    bytes = workbook([{ name: what, title: `${what} · ${call.title}`,
      note: `${scope}${roles && !want ? ` · ${people} people with team members` : ''} · exported ${when} by ${who?.name ?? me.email} · personal data: keep it private and delete it when no longer needed. Times in ${call.timeZone}.${leftOut.length ? ' Sensitive answers left out.' : ''}`,
      columns: take.map((k) => { if (k === '$role') return { header: 'Role', width: 12 }; const c = by.get(k)!; return { header: c.label, width: c.key === '$email' ? 30 : c.key === '$name' ? 26 : c.type === 'long_text' ? 48 : c.kind === 'multi' ? 32 : c.kind === 'number' || c.key === '$score' ? 12 : 22 }; }),
      rows: persons.map(({ s, m }) => take.map((k) => { const v = value(k, s, m); return typeof v === 'string' && v.length > 40 ? { v, s: S.wrap } : k === '$reference' ? { v: v as string, s: S.ref } : k === '$name' ? { v: v as string, s: S.bold } : v; })),
    }], { title: `${what} · ${call.title}`, author: who?.name ?? me.email });
    filename = `${call.reference}-${what.toLowerCase()}-${stamp}.xlsx`; type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  await audit(db, me, 'apply.submission.export', { type: 'apply_call', id: call.id }, `Exported ${kind === 'participants' ? `the participant list (${scope})` : scope} to ${format === 'csv' ? 'CSV' : 'Excel'}`,
    { format, count, people, columns: take, filter: said || null, search: q || null, chosen: !filter, sensitiveLeftOut: leftOut });
  return { bytes, filename, type };
}
