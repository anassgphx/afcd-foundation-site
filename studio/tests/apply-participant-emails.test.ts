// AFCD Apply → Participants tab: writing to chosen people (a lead, a team member, a group), the ready-made texts, who was
// told, the history, and what is refused. All data is fake; nothing leaves the test.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyAccess, applyAttendees, applyCalls, applyDecisions, applyFormVersions, applyGroups, applyMessages, applySubmissions, projects, users } from '../src/server/db/schema.ts';
import { BUILT_IN, KEYS, KEY_GROUP, unknownVariables } from '../src/server/modules/apply/messages.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const TEXT = { en: { subject: 'Where we meet', body: 'Dear {{applicant_name}},\n\nWe meet at the centre at nine.' } };

describe('apply: writing to participants', () => {
  let id: string, uid: string, mgr: Awaited<ReturnType<typeof client>>, sid: Record<string, string>;
  const queued = async () => (await h!.db.select().from(applyMessages)).map((m) => [m.toEmail, m.memberKey, m.body.split(',')[0]]).sort();
  const send = (people: string[], extra: Record<string, unknown> = {}) => mgr.post('/apply/messages/compose/send', { key: null, submissionIds: [...new Set(people.map((p) => p.split(':')[0]))], people, variants: TEXT, confirm: people.length, ...extra });
  const emails = async () => (await mgr.get(`/apply/calls/${id}/participants/emails`)).body as any;

  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'viewer@afcd.test', 'application_viewer'); mgr = await client(h.app, 'mgr@afcd.test');
    [{ id: uid }] = await h.db.select({ id: users.id }).from(users).where(eq(users.email, 'mgr@afcd.test'));
    id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00', closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form; await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
    const [v] = await h.db.select().from(applyFormVersions).where(eq(applyFormVersions.callId, id));
    const one = (i: number, name: string, email: string, status = 'selected', team: unknown[] = []) => ({ callId: id, versionId: v.id, reference: `AFCD-2099-001-${String(i).padStart(4, '0')}`, idempotencyKey: `participant-mail-${i}-0123456789`, lang: 'en', answers: {}, applicantName: name, applicantEmail: email, status, team, eligibilityAuto: { result: 'not_assessed', reasons: [], rules: [], formVersion: 1 } });
    const m = (key: string, name: string, email: string) => ({ key, name, email, phone: '', age: '', source: 'form' });
    const rows = await h.db.insert(applySubmissions).values([one(1, 'Amina Example', 'amina@example.org', 'selected', [m('t1', 'Bilal Example', 'bilal@example.org'), m('t2', 'Chaima Example', '')]), one(2, 'Driss Example', 'driss@example.org'), one(3, 'Not Chosen', 'no@example.org', 'not_selected')] as never).returning();
    sid = { amina: rows[0].id, driss: rows[1].id, no: rows[2].id };
  });

  it('writes to exactly the people chosen, each by their own name, and says who has no email', async () => {
    const people = [`${sid.amina}:t1`, `${sid.driss}:`, `${sid.amina}:t2`];
    expect((await send(people)).body).toEqual({ queued: 2, skippedNoEmail: 1, sentBefore: 0, batches: [expect.any(String)] });
    expect(await queued()).toEqual([['bilal@example.org', 't1', 'Dear Bilal Example'], ['driss@example.org', '', 'Dear Driss Example']]);   // not Amina, the lead
    mkdirSync(join(h!.siteRoot, 'assets/brand'), { recursive: true }); for (const f of ['afcd-logo.png', 'afcd-logo-white.png']) writeFileSync(join(h!.siteRoot, 'assets/brand', f), 'logo');
    const pv = (await mgr.post('/apply/messages/compose/preview', { submissionId: sid.amina, member: 't1', lang: 'en', ...TEXT.en })).body;
    expect(pv.to).toBe('bilal@example.org'); expect(pv.text).toContain('Dear Bilal Example'); expect(pv.html).toContain('data:image/png;base64,'); expect(pv.html).not.toMatch(/src="https?:[^"]*afcd-logo/);   // Studio's pages load no pictures from other addresses
    const ctx = (await mgr.post('/apply/messages/compose/context', { submissionIds: [sid.amina], people: [`${sid.amina}:t1`] })).body;
    expect(ctx.recipients.map((r: any) => [r.id, r.name, r.validEmail])).toEqual([[`${sid.amina}:t1`, 'Bilal Example', true]]);
  });

  it('refuses people who are not selected, a wrong count, someone who left the team, and people outside the applications named', async () => {
    expect((await send([`${sid.no}:`])).status).toBe(409);
    expect((await send([`${sid.driss}:`], { confirm: 2 })).status).toBe(422);
    expect((await send([`${sid.amina}:gone`])).status).toBe(409);
    expect((await send([`${sid.driss}:`], { submissionIds: [sid.amina] })).status).toBe(422);
    expect((await send([`${sid.driss}:`, `${sid.no}:`], { submissionIds: [sid.driss] })).status).toBe(422);
    expect(await queued()).toEqual([]);
  });

  it('the history: told, last email per person, and each sending with what failed', async () => {
    await h!.db.insert(applyDecisions).values({ submissionId: sid.driss, callId: id, outcome: 'selected', reason: 'Strong', status: 'approved', proposedBy: uid, decidedBy: uid, decidedAt: new Date() } as never);
    expect((await emails()).batches).toEqual([]);
    expect((await send([`${sid.driss}:`], { key: 'decision_selected' })).status).toBe(200);
    expect((await send([`${sid.amina}:`], { key: 'decision_selected' })).status).toBe(409);           // no approved decision
    await send([`${sid.amina}:`, `${sid.amina}:t1`]);
    await h!.db.update(applyMessages).set({ status: 'failed', lastError: 'No such mailbox' }).where(eq(applyMessages.toEmail, 'bilal@example.org'));
    const e = await emails();
    expect(e.told).toEqual([`${sid.driss}:`]);
    expect([e.informed, e.sent]).toEqual([[], 0]);                                                    // on its way is not yet sent
    expect(e.batches.map((b: any) => b.about).sort()).toEqual([null, 'selected'].sort());
    await h!.db.update(applyMessages).set({ status: 'sent', sentAt: new Date() }).where(eq(applyMessages.toEmail, 'driss@example.org'));
    expect(await emails()).toMatchObject({ informed: [`${sid.driss}:`], sent: 1 });
    expect(e.last[`${sid.amina}:t1`]).toMatchObject({ subject: 'Where we meet', status: 'failed' });
    expect(e.batches).toHaveLength(2);
    for (const b of e.batches) { expect(b.people).toHaveLength(b.total); expect(b.people.every((p: any) => /^[0-9a-f-]{36}:/.test(p.who) && p.to)).toBe(true); }   // who got it, one line per person
    expect(e.batches.find((b: any) => b.subject === 'Where we meet').people.filter((p: any) => p.status === 'failed')).toEqual([expect.objectContaining({ error: expect.any(String), decision: false, at: null })]);
    expect(e.batches.find((b: any) => b.subject === 'Where we meet')).toMatchObject({ total: 2, waiting: 1, failed: 1, problems: [{ to: 'bilal@example.org', error: 'No such mailbox' }] });
    expect((await (await client(h!.app, 'viewer@afcd.test')).get(`/apply/calls/${id}/participants/emails`)).status).toBe(403);
  });

  it('gives the Follow-up group of each person, and keeps staff limited to other programs out', async () => {
    const [g] = await h!.db.insert(applyGroups).values({ callId: id, name: 'Group A' }).returning();
    await h!.db.insert(applyAttendees).values({ callId: id, kind: 'participant', submissionId: sid.amina, memberKey: 't1', name: 'Bilal Example', email: 'bilal@example.org', token: 'token-for-the-group-test', groupId: g.id });
    const p = (await mgr.get(`/apply/calls/${id}/participants`)).body;
    expect(p.groups).toEqual([{ id: g.id, name: 'Group A' }]); expect(p.groupOf).toEqual({ [`${sid.amina}:t1`]: g.id });
    const [other] = await h!.db.select().from(projects).limit(1);
    expect((await h!.db.select().from(applyCalls).where(eq(applyCalls.id, id)))[0].projectId).not.toBe(other.id);
    await h!.db.insert(applyAccess).values({ userId: uid, projectId: other.id });
    expect((await send([`${sid.driss}:`])).status).toBe(404);
    expect((await mgr.get(`/apply/calls/${id}/participants/emails`)).status).toBe(404);
  });

  it('the ready-made texts exist in three languages and use known variables only', () => {
    const mine = KEYS.filter((k) => KEY_GROUP[k] === 'participants'); expect(mine).toHaveLength(4);
    for (const k of mine) for (const l of ['en', 'fr', 'ar'] as const) { const t = BUILT_IN[k][l]; expect(unknownVariables(`${t.subject} ${t.body}`)).toEqual([]); expect(t.body).toContain('{{applicant_name}}'); }
  });
});
