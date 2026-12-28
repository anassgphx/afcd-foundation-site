// AFCD Apply → team applications: a "Team members" question, or older questions marked as a team member's name / email /
// phone; the team is kept on the application, counted in people, emailed member by member, checked in person by person,
// corrected by staff and completed by the lead through a private link. All data is fake; no email leaves the test.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyAttendees, applySubmissions, auditLog, users } from '../src/server/db/schema.ts';
import { saveMailSettings, setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { processQueue } from '../src/server/modules/apply/messages.ts';
import { splitContact, teamFromAnswers, teamUrl } from '../src/server/modules/apply/team.ts';
import { checkAnswer, type FormDef } from '../src/server/modules/apply/engine.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const SITE = 'http://localhost:4321';
type Member = { key: string; name: string; email: string; phone: string; age: string; source: string };

describe('apply: teams', () => {
  let sent: SendInput[], mgr: Awaited<ReturnType<typeof client>>, callId: string;
  const req = async (method: string, path: string, body: unknown, token = '') => (await h!.app.request(`/apply/v1${path}`, { method,
    headers: { Origin: SITE, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json();
  async function apply(i: number, extra: Record<string, unknown> = {}) {
    const tok = (await req('POST', '/calls/youth-2099/drafts', { lang: 'en' })).token;
    await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: `Applicant ${i}`, email: `a${i}@example.org`, city: 'Ait Ourir', age: 22, motivation: 'Test motivation text. '.repeat(6),
      volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true, ...extra } }, tok);
    return (await req('POST', '/drafts/me/submit', { idempotencyKey: `team-key-${i}-1234567890` }, tok)) as { reference?: string };
  }
  const subOf = async (ref: string) => (await h!.db.select().from(applySubmissions).where(eq(applySubmissions.reference, ref)))[0];
  /** Changes the draft form and publishes it. */
  async function edit(fn: (d: FormDef) => void, expectStatus = 200) {
    const f = (await mgr.get(`/apply/calls/${callId}/form`)).body.form;
    const def = f.definition as FormDef; fn(def);
    const s = await mgr.put(`/apply/calls/${callId}/form`, { definition: def, rev: f.rev });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const p = await mgr.post(`/apply/calls/${callId}/form/publish`, { rev: s.body.form?.rev ?? s.body.rev });
    expect(p.status, JSON.stringify(p.body)).toBe(expectStatus);
  }
  const addTeamQuestion = (d: FormDef) => { d.pages[0].fields.push({ id: 'team', type: 'team', label: { en: 'Your team members' }, config: { minMembers: 0, maxMembers: 3, askPhone: 'optional', askAge: true } }); };
  /** An older form's way: separate questions for the second participant, marked as team member 2 (phone or email in one box). */
  const addMarked = (d: FormDef) => { d.pages[0].fields.push({ id: 'second_name', type: 'short_text', label: { en: 'Second participant' }, member: { n: 2, role: 'name' } },
    { id: 'second_contact', type: 'short_text', label: { en: 'Their phone or email' }, member: { n: 2, role: 'contact' } }); };
  const noEmail = { second_name: 'No Email', second_contact: '0600000009' };
  const smtpOn = async () => {
    const [u] = await h!.db.select().from(users).where(eq(users.email, 'mgr@afcd.test'));
    await saveMailSettings(h!.db, h!.cfg, { id: u.id, email: u.email }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
  };
  const page = async (path: string, form?: Record<string, string>) => {
    const r = await h!.app.request(path, form ? { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() } : {});
    return { status: r.status, text: await r.text(), robots: r.headers.get('x-robots-tag') ?? '', csp: r.headers.get('content-security-policy') ?? '' };
  };

  beforeEach(async () => {
    sent = []; setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    h = await makeApp();
    for (const [e, r] of [['mgr@afcd.test', 'application_manager'], ['rev@afcd.test', 'content_reviewer'], ['view@afcd.test', 'application_viewer']] as const) await addUser(h.db, e, r);
    mgr = await client(h.app, 'mgr@afcd.test');
    const rv = await client(h.app, 'rev@afcd.test');
    callId = (await mgr.post('/apply/calls', { title: 'Youth 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    const f = (await mgr.post(`/apply/calls/${callId}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${callId}/form/publish`, { rev: f.rev });
    await mgr.post(`/apply/calls/${callId}/transition`, { action: 'submit' });
    await rv.post(`/apply/calls/${callId}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${callId}/transition`, { action: 'schedule' });
    await mgr.put(`/apply/calls/${callId}/receipts`, { enabled: false });
  });

  it('splits an "email or phone" answer and reads marked questions and Team members rows into one team', () => {
    expect(splitContact(' Sara@Example.org ')).toEqual({ email: 'sara@example.org', phone: '' });
    expect(splitContact('+212 600-000000')).toEqual({ email: '', phone: '+212 600-000000' });
    expect(splitContact('call me')).toEqual({ email: '', phone: '' });
    const def = { version: 1, settings: {}, rules: [], pages: [{ id: 'p', title: { en: 'P' }, fields: [
      { id: 'n2', type: 'short_text', label: { en: 'Second name' }, member: { n: 2, role: 'name' } },
      { id: 'c2', type: 'short_text', label: { en: 'Second contact' }, member: { n: 2, role: 'contact' } },
      { id: 'n3', type: 'short_text', label: { en: 'Third name' }, member: { n: 3, role: 'name' } },
      { id: 'team', type: 'team', label: { en: 'Others' }, config: { maxMembers: 4 } },
    ] }] } as unknown as FormDef;
    const team = teamFromAnswers(def, { n2: 'Second Person', c2: '0600000000', n3: '', team: [{ name: 'Row Person', email: 'row@example.org' }] });
    expect(team.map((m) => [m.key, m.name, m.email, m.phone, m.source])).toEqual([['m2', 'Second Person', '', '0600000000', 'form'], ['t1', 'Row Person', 'row@example.org', '', 'form']]);
  });

  it('checks Team members answers: how many, a name each, valid and different emails, phone when required', () => {
    const f = { id: 'team', type: 'team', required: true, label: { en: 'Team' }, config: { minMembers: 1, maxMembers: 2, askPhone: 'required' } } as never;
    const ok = (v: unknown) => checkAnswer(f, v as never, true);
    expect(ok([{ name: 'A Person', email: 'a@example.org', phone: '+212600000000' }])).toBeNull();
    expect(ok([])).not.toBeNull();
    expect(ok([{ name: 'A', email: 'a@example.org', phone: '0600000000' }, { name: 'B', email: 'b@example.org', phone: '0600000001' }, { name: 'C', email: 'c@example.org', phone: '0600000002' }])).not.toBeNull();
    expect(ok([{ name: '', email: 'a@example.org', phone: '0600000000' }])).not.toBeNull();
    expect(ok([{ name: 'A', email: 'not-an-email', phone: '0600000000' }])).not.toBeNull();
    expect(ok([{ name: 'A', email: 'a@example.org' }])).not.toBeNull();
    expect(ok([{ name: 'A', email: 'same@example.org', phone: '0600000000' }, { name: 'B', email: 'SAME@example.org', phone: '0600000001' }])).not.toBeNull();
  });

  it('keeps the team of a submitted application, shows Individual / Team of N, filters and counts people', async () => {
    await edit(addTeamQuestion);
    const r1 = await apply(1, { team: [{ name: 'Member One', email: 'One@Example.org', phone: '0600000001', age: '24' }, { name: 'Member Two', email: 'two@example.org', age: '' }] });
    expect(r1.reference, JSON.stringify(r1)).toBeTruthy();
    await apply(2);
    const s1 = await subOf(r1.reference!);
    expect((s1.team as Member[]).map((m) => [m.name, m.email, m.phone, m.age])).toEqual([['Member One', 'one@example.org', '0600000001', '24'], ['Member Two', 'two@example.org', '', '']]);
    const all = (await mgr.get(`/apply/submissions?call=${callId}`)).body as { items: { reference: string; teamSize: number }[]; total: number; people: number };
    expect(all.total).toBe(2); expect(all.people).toBe(4);
    expect(all.items.find((x) => x.reference === r1.reference)!.teamSize).toBe(3);
    expect((await mgr.get(`/apply/submissions?call=${callId}&team=team`)).body.items.map((x: { reference: string }) => x.reference)).toEqual([r1.reference]);
    expect((await mgr.get(`/apply/submissions?call=${callId}&team=individual`)).body.total).toBe(1);
    expect((await mgr.get(`/apply/submissions?call=${callId}&q=Member%20Two`)).body.total).toBe(1);    // a teammate's name finds it
    const r3 = await apply(3, { team: [1, 2, 3, 4].map((n) => ({ name: `P ${n}`, email: `p${n}@example.org` })) });
    expect(r3.reference).toBeUndefined();                                                              // more than allowed
  });

  it('turns older answers into a team when their questions are marked, without changing the answers', async () => {
    await edit((d) => { d.pages[0].fields.push({ id: 'second_name', type: 'short_text', label: { en: 'Second participant' } }, { id: 'second_contact', type: 'short_text', label: { en: 'Their phone or email' } }); });
    const ref = (await apply(1, { second_name: 'Older Teammate', second_contact: 'older@example.org' })).reference!;
    expect((await subOf(ref)).team).toEqual([]);
    const before = (await subOf(ref)).answers;
    await edit((d) => { for (const f of d.pages[0].fields) { if (f.id === 'second_name') f.member = { n: 2, role: 'name' }; if (f.id === 'second_contact') f.member = { n: 2, role: 'contact' }; } });
    const s = await subOf(ref);
    expect((s.team as Member[]).map((m) => [m.key, m.name, m.email])).toEqual([['m2', 'Older Teammate', 'older@example.org']]);
    expect(s.answers).toEqual(before);
    // two questions for the same member and role cannot be published
    await edit((d) => { for (const x of d.pages[0].fields) if (x.id === 'city') x.member = { n: 2, role: 'name' }; }, 422);
  });

  it('lets staff correct the team, keeps it through new versions, and can read it from the answers again', async () => {
    await edit(addMarked);
    const ref = (await apply(1, { second_name: 'Member One', second_contact: '0600000001' })).reference!;
    const s = await subOf(ref); const key = (s.team as Member[])[0].key;
    const viewer = await client(h!.app, 'view@afcd.test');
    expect((await viewer.raw('PUT', `/apply/submissions/${s.id}/team`, { members: [] })).status).toBe(403);
    expect((await mgr.put(`/apply/submissions/${s.id}/team`, { members: [{ key, name: 'Member One', email: 'a1@example.org' }], reason: 'x' })).status).toBe(422);   // the applicant's own email
    expect((await mgr.put(`/apply/submissions/${s.id}/team`, { members: [{ key, name: 'Member One', email: 'bad' }] })).status).toBe(422);
    const ok = await mgr.put(`/apply/submissions/${s.id}/team`, { members: [{ key, name: 'Member One', email: 'one@example.org' }, { name: 'Added Later', email: 'later@example.org' }], reason: 'The lead wrote to us' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const after = await subOf(ref);
    expect(after.teamEdited).toBe(true);
    expect((after.team as Member[]).map((m) => [m.name, m.email, m.source])).toEqual([['Member One', 'one@example.org', 'staff'], ['Added Later', 'later@example.org', 'staff']]);
    expect((await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.team.correct'))).length).toBe(1);
    await edit((d) => { d.settings.reviewStep = !d.settings.reviewStep; });
    expect(((await subOf(ref)).team as Member[]).length).toBe(2);                                    // a new version keeps the correction
    expect((await mgr.put(`/apply/submissions/${s.id}/team`, { reset: true })).status).toBe(200);
    const reset = await subOf(ref);
    expect(reset.teamEdited).toBe(false);
    expect((reset.team as Member[]).map((m) => [m.name, m.email, m.phone])).toEqual([['Member One', '', '0600000001']]);
  });

  it('emails every team member who has an email, each greeted by name, once; receipts go to the applicant only', async () => {
    await smtpOn();
    await mgr.put(`/apply/calls/${callId}/receipts`, { enabled: true });
    await edit((d) => { addMarked(d); addTeamQuestion(d); });
    const ref = (await apply(1, { ...noEmail, team: [{ name: 'Member One', email: 'one@example.org' }] })).reference!;
    await processQueue(h!.db, h!.cfg);
    expect(sent.map((m) => m.to)).toEqual(['a1@example.org']);
    sent.length = 0;
    const s = await subOf(ref);
    await mgr.post(`/apply/submissions/${s.id}/status`, { to: 'under_evaluation' });
    const send = () => mgr.post('/apply/messages/stage', { callId, key: 'stage_under_evaluation', submissionIds: [s.id], confirm: 1 });
    expect((await send()).body).toMatchObject({ queued: 1 });
    expect((await send()).body).toMatchObject({ queued: 0, skippedAlreadySent: 1 });
    await processQueue(h!.db, h!.cfg);
    expect(sent.map((m) => m.to).sort()).toEqual(['a1@example.org', 'one@example.org']);
    expect(sent.find((m) => m.to === 'one@example.org')!.text).toContain('Dear Member One');
    expect(sent.find((m) => m.to === 'a1@example.org')!.text).toContain('Dear Applicant 1');
  });

  it('lists every selected person at check-in, lead and members, with or without an email, teams together', async () => {
    await smtpOn();
    await edit((d) => { addMarked(d); addTeamQuestion(d); });
    const ref = (await apply(1, { ...noEmail, team: [{ name: 'Member One', email: 'one@example.org', phone: '0600000001' }] })).reference!;
    await h!.db.update(applySubmissions).set({ status: 'selected' }).where(eq(applySubmissions.reference, ref));
    const day = new Date(Date.now() + 10 * 86400_000).toISOString().slice(0, 10);
    const ev = await mgr.put(`/apply/calls/${callId}/checkin/event`, { date: day, time: '10:00', venue: 'Hotel Example', address: '1 Example Avenue' });
    expect(ev.status, JSON.stringify(ev.body)).toBe(200);
    type P = { name: string; email: string; teamMember?: boolean; lead: string | null; teamSize: number; status: string };
    const view = async () => (await mgr.get(`/apply/calls/${callId}/checkin`)).body as { people: P[]; counts: Record<string, number> };
    let v = await view();
    expect(v.people.map((p) => [p.name, p.email, !!p.teamMember]).sort()).toEqual([['Applicant 1', 'a1@example.org', false], ['Member One', 'one@example.org', true], ['No Email', '', true]]);
    expect(v.counts).toMatchObject({ expected: 3, notSent: 2, noEmail: 1 });
    expect(v.people.find((p) => p.name === 'No Email')).toMatchObject({ status: 'no_email', lead: 'Applicant 1', teamSize: 3 });
    const rows = await h!.db.select().from(applyAttendees);
    expect(new Set(rows.map((r) => r.token)).size).toBe(3);
    expect(rows.find((r) => r.email === 'one@example.org')!.phone).toBe('0600000001');
    // sending skips the person without an email; staff can still check them in
    expect((await mgr.post(`/apply/calls/${callId}/checkin/send`, { all: true })).body.queued).toBe(2);
    const ne = rows.find((r) => r.email === '')!;
    expect((await mgr.put(`/apply/calls/${callId}/checkin/people/${ne.id}`, { arrived: true })).status).toBe(200);
    // an email added later (staff or the lead's link) reaches the check-in row, which can then be emailed
    const s = await subOf(ref);
    await h!.db.update(applySubmissions).set({ team: s.team.map((m) => (m.name === 'No Email' ? { ...m, email: 'late@example.org' } : m)) }).where(eq(applySubmissions.id, s.id));
    v = await view();
    expect(v.people.find((p) => p.name === 'No Email')!.email).toBe('late@example.org');
    expect((await h!.db.select().from(applyAttendees)).length).toBe(3);
  });

  it('moves a check-in entry left by a deleted duplicate to the application that is selected now', async () => {
    const day = new Date(Date.now() + 10 * 86400_000).toISOString().slice(0, 10);
    await mgr.put(`/apply/calls/${callId}/checkin/event`, { date: day, time: '10:00', venue: 'Hotel Example', address: '1 Example Avenue' });
    const r1 = (await apply(1)).reference!;
    await h!.db.update(applySubmissions).set({ status: 'selected' }).where(eq(applySubmissions.reference, r1));
    await mgr.get(`/apply/calls/${callId}/checkin`);
    // the same person applied again; the first application is deleted and the second selected, with a teammate
    const second = await subOf(r1);
    await h!.db.update(applySubmissions).set({ deletedAt: new Date() }).where(eq(applySubmissions.id, second.id));
    const [dup] = await h!.db.insert(applySubmissions).values({ ...second, id: undefined as never, reference: `${r1}-B`, idempotencyKey: 'dup-key-0123456789abcdef', draftId: null, deletedAt: null,
      team: [{ key: 't1', name: 'Member Two', email: 'two@example.org', phone: '', age: '', source: 'staff' }] }).returning();
    const v = (await mgr.get(`/apply/calls/${callId}/checkin`)).body as { people: { name: string; reference: string; status: string; teamMember?: boolean }[] };
    expect(v.people.filter((p) => p.status !== 'not_selected').map((p) => [p.name, p.reference, !!p.teamMember]).sort())
      .toEqual([['Applicant 1', dup.reference, false], ['Member Two', dup.reference, true]]);
    expect((await h!.db.select().from(applyAttendees)).length).toBe(2);   // the old row moved, nothing duplicated
    // the overview: one selected application, two people; the deleted one is in neither number
    const { applications: o } = (await mgr.get('/apply/overview')).body as { applications: { status: Record<string, number>; selectedPeople: number } };
    expect([o.status.selected, o.selectedPeople]).toEqual([1, 2]);
  });

  it('lets the lead add only the missing emails through a private link', async () => {
    await smtpOn();
    await edit((d) => { addMarked(d); addTeamQuestion(d); });
    const ref = (await apply(1, { second_name: 'Member Two', second_contact: '0600000002', team: [{ name: 'Member One', email: 'one@example.org' }] })).reference!;
    const s = await subOf(ref);
    const ask = await mgr.post(`/apply/submissions/${s.id}/team/ask`, {});
    expect(ask.status, JSON.stringify(ask.body)).toBe(200);
    expect(sent.map((m) => m.to)).toEqual(['a1@example.org']);
    expect((await mgr.post(`/apply/submissions/${s.id}/team/ask`, {})).status).toBe(429);           // not twice within the hour
    const path = new URL(teamUrl(h!.cfg, s.id)).pathname;
    expect(sent[0].text).toContain(path);
    const g = await page(path);
    expect(g.status).toBe(200); expect(g.robots).toContain('noindex'); expect(g.csp).toContain("default-src 'none'");
    expect(g.text).toContain('Member Two'); expect(g.text).not.toContain('a1@example.org');
    const one = (s.team as Member[]).find((m) => m.name === 'Member One')!, two = (s.team as Member[]).find((m) => m.name === 'Member Two')!;
    // a filled email cannot be changed from the link; a bad one is not saved
    await page(path, { lang: 'en', [`email_${one.key}`]: 'changed@example.org', [`email_${two.key}`]: 'not-an-email' });
    expect(((await subOf(ref)).team as Member[]).map((m) => m.email)).toEqual(['', 'one@example.org']);
    const p = await page(path, { lang: 'en', [`email_${two.key}`]: 'Two@Example.org' });
    expect(p.text).toContain('saved');
    const after = await subOf(ref);
    expect((after.team as Member[]).map((m) => [m.email, m.source])).toEqual([['two@example.org', 'lead'], ['one@example.org', 'form']]);
    expect(after.teamEdited).toBe(true);
    // a wrong or withdrawn link shows nothing
    expect((await page(path.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')))).status).toBe(404);
    await h!.db.update(applySubmissions).set({ status: 'withdrawn' }).where(eq(applySubmissions.id, s.id));
    expect((await page(path)).status).toBe(404);
  });
});
