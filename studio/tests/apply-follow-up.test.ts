// AFCD Apply → participant follow-up: groups, forms, the emails that carry them, the participant's pages, answers, hidden
// names and the figures. All data is fake; no email leaves the test (the sender is replaced).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyAttendees, applyDecisions, applyFormVersions, applyMessages, applyCalls, applySubmissions, auditLog, media, projects, users } from '../src/server/db/schema.ts';
import { setSender, saveMailSettings, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { runFollowUp, dueAt, readAnswers } from '../src/server/modules/apply/pforms.ts';
import { processQueue } from '../src/server/modules/apply/messages.ts';
import { analyse, type AForm } from '../src/server/modules/apply/pf-analytics.ts';
import { utcToLocal } from '../src/server/modules/apply/time.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const DAY = 86400_000, TZ = 'Africa/Casablanca';
const ymd = (days: number) => utcToLocal(new Date(Date.now() + days * DAY), TZ).slice(0, 10);

describe('apply: participant follow-up', () => {
  let sent: SendInput[], id: string, vid: string, uid: string, mgr: Awaited<ReturnType<typeof client>>, viewer: Awaited<ReturnType<typeof client>>, stranger: Awaited<ReturnType<typeof client>>;
  const person = (i: number, name: string, status = 'selected', lang = 'en', extra: Record<string, unknown> = {}) => ({ callId: id, versionId: vid, reference: `AFCD-2099-001-${String(i).padStart(4, '0')}`, idempotencyKey: `follow-up-test-${i}-0123456789`, lang,
    answers: {}, applicantName: name, applicantEmail: `p${i}@example.org`, status: status as never, eligibilityAuto: { result: 'not_assessed' as const, reasons: [], rules: [], formVersion: 1 }, ...extra });
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'view@afcd.test', 'application_viewer'); await addUser(h.db, 'media@afcd.test', 'media_manager');
    sent = []; setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    mgr = await client(h.app, 'mgr@afcd.test'); viewer = await client(h.app, 'view@afcd.test'); stranger = await client(h.app, 'media@afcd.test');
    const [u] = await h.db.select().from(users).where(eq(users.email, 'mgr@afcd.test')); uid = u.id;
    await saveMailSettings(h.db, h.cfg, { id: u.id, email: u.email }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
    id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    const form = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: form.rev });
    vid = (await h.db.select().from(applyFormVersions).where(eq(applyFormVersions.callId, id)))[0].id;
    await h.db.insert(applySubmissions).values([person(1, 'Amina Example', 'selected', 'fr'), person(2, 'Youssef Example'), person(3, 'Sara Example', 'selected', 'ar'), person(4, 'Not Chosen', 'not_selected')]);
  });
  const live = () => ({ ...h!.cfg, origin: 'https://studio.example.org' });                       // email buttons need an https address, as on the server
  const base = () => `/apply/calls/${id}/follow-up`;
  const view = async () => (await mgr.get(base())).body as any;
  const add = async (kind: string, extra: Record<string, unknown> = {}) => (await mgr.post(`${base()}/forms`, { kind, ...extra })).body.ids as string[];
  const formOf = async (fid: string) => (await view()).forms.find((f: any) => f.id === fid);
  const save = async (fid: string, patch: Record<string, unknown>) => { const f = await formOf(fid);
    return mgr.put(`${base()}/forms/${fid}`, { title: f.title, intro: f.intro, groups: f.groups, questions: f.questions, pairId: f.pairId, timing: f.timing, auto: f.auto, hideNames: f.hideNames, qrOpen: f.qrOpen, email: f.email, rev: f.rev, ...patch }); };
  const on = (fid: string, status = 'live') => mgr.put(`${base()}/forms/${fid}/status`, { status });
  const token = async (i: number) => (await h!.db.select().from(applyAttendees).where(eq(applyAttendees.email, `p${i}@example.org`)))[0].token;
  const page = async (path: string, form?: [string, string][]) => { const r = await h!.app.request(path, form ? { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() } : {});
    return { status: r.status, text: await r.text(), csp: r.headers.get('content-security-policy'), robots: r.headers.get('x-robots-tag') }; };
  const answerAll = async (fid: string, i: number, vals: (q: any) => string) => { const f = await formOf(fid); return page(`/checkin/v1/f/${await token(i)}/${fid}`, [...f.repeated, ...f.questions].map((q: any) => [`q_${q.id}`, vals(q)] as [string, string])); };

  it('an email staff write: a button with each person’s own form link, a picture, and what is refused', async () => {
    const subs = await h!.db.select().from(applySubmissions), sub = (i: number) => subs.find((s) => s.applicantEmail === `p${i}@example.org`)!.id;
    const [fid] = await add('session'), [pic] = await h!.db.insert(media).values({ originalName: 'p.png', storageKey: 'applymailimg', mime: 'image/png', width: 1200, height: 800, bytes: 1, alt: 'The venue' }).returning();
    mkdirSync(h!.cfg.mediaDir, { recursive: true }); await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#0a785a' } }).png().toFile(join(h!.cfg.mediaDir, 'applymailimg.orig.png'));
    const body = `Dear {{applicant_name}},\n\n![The venue](img:${pic.id})\n\n[button: Fill in the form](form:${fid})`;
    const write = (is: number[], text = body) => mgr.post('/apply/messages/compose/send', { key: null, submissionIds: is.map(sub), people: is.map((i) => `${sub(i)}:`), variants: { en: { subject: 'Your form', body: text } }, confirm: is.length });
    expect((await write([1])).body.error ?? JSON.stringify((await write([1])).body)).toContain('Turn on the form');          // off
    await on(fid); await view();
    const ctx = (await mgr.post('/apply/messages/compose/context', { submissionIds: [sub(1)] })).body; expect(ctx.forms).toMatchObject([{ id: fid, on: true }]);
    const img = `/mail/v1/img/${pic.id}-1024.jpg`; expect((await h!.app.request(img)).status).toBe(404);                      // not in any email yet
    const pv = (await mgr.post('/apply/messages/compose/preview', { submissionId: sub(1), lang: 'en', subject: 'x', body })).body;
    expect(pv.html).toContain('data:image/jpeg;base64,'); expect(pv.html).toContain('their-own-link'); expect(pv.html).not.toContain(await token(1));
    expect((await write([1, 2])).body).toMatchObject({ queued: 2 });
    expect(JSON.stringify(await h!.db.select().from(applyMessages))).not.toContain(await token(1));                          // the message keeps no personal link
    await processQueue(h!.db, live()); expect(sent).toHaveLength(2);
    for (const i of [1, 2]) { const m = sent.find((x) => x.to === `p${i}@example.org`)!; expect(m.html).toContain(`/checkin/v1/f/${await token(i)}/${fid}`); expect(m.html).not.toContain(await token(3 - i)); expect(m.html).toContain(`https://studio.example.org${img}`); expect(m.text).toContain(`Fill in the form: https://studio.example.org/checkin/v1/f/${await token(i)}/${fid}`); }
    expect((await h!.app.request(img)).status).toBe(200);
    expect(await formOf(fid)).toMatchObject({ invited: 2, toInvite: 1 });                                                    // Follow-up counts them, and does not send twice
    const [msg] = await h!.db.select().from(applyMessages); expect((await mgr.get(`/apply/messages/${msg.id}`)).body.body).toContain('Fill in the form: their own form');
    // a group that is not asked, a dead link, a picture that is gone
    const g = (await mgr.post(`${base()}/groups`, {})).body; await save(fid, { groups: [g.id] }); expect((await write([3])).status).toBe(409);
    expect((await write([3], 'Hello there. [Map](http://x.org)')).status).toBe(422); expect((await write([3], `Hello there.\n\n![x](img:${fid})`)).status).toBe(409);
    expect((await mgr.put('/apply/email-templates/participant_info?call=default', { variants: { en: { subject: 'Info', body } }, rev: 0 })).status).toBe(422);
    // the form is turned off while the email waits: it is not sent with a dead button
    await save(fid, { groups: null }); await write([3]); await on(fid, 'closed'); await processQueue(h!.db, live()); expect(sent).toHaveLength(2);
    expect((await h!.db.select().from(applyMessages).where(eq(applyMessages.toEmail, 'p3@example.org')))[0].lastError).toContain('a form in this email is off');
  });

  it('says who would learn they are selected from the form itself', async () => {
    const [fid] = await add('session'); await on(fid); expect((await formOf(fid)).early).toHaveLength(3);
    const [s] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.applicantEmail, 'p2@example.org'));
    await h!.db.insert(applyDecisions).values({ submissionId: s.id, callId: id, outcome: 'selected', reason: 'Strong', status: 'approved', proposedBy: uid, decidedBy: uid, decidedAt: new Date(), notifiedAt: new Date() } as never);
    expect((await formOf(fid)).early).toHaveLength(2);
  });

  it('groups: add, rename, copy, split, move, delete and undo, and nobody is lost', async () => {
    const a = (await mgr.post(`${base()}/groups`, {})).body, b = (await mgr.post(`${base()}/groups`, {})).body;
    expect([a.name, b.name]).toEqual(['Group A', 'Group B']);
    expect((await mgr.put(`${base()}/groups/${b.id}`, { name: 'group a' })).status).toBe(409);
    expect((await mgr.put(`${base()}/groups/${b.id}`, { name: 'Afternoon' })).status).toBe(200);
    expect((await mgr.post(`${base()}/groups/split`, {})).body.moved).toBe(3);
    let v = await view(); expect(v.people).toHaveLength(3);
    expect(v.groups.map((g: any) => v.people.filter((p: any) => p.groupId === g.id).length).sort()).toEqual([1, 2]);
    const [fid] = await add('session'); await save(fid, { groups: [a.id] });
    const copy = (await mgr.post(`${base()}/groups`, { copyOf: a.id })).body;
    expect((await formOf(fid)).groups).toEqual([a.id, copy.id]);
    await mgr.post(`${base()}/groups/move`, { moves: [{ people: v.people.map((p: any) => p.id), group: a.id }] });
    expect((await formOf(fid)).asked).toBe(3);
    expect((await mgr.raw('DELETE', `${base()}/groups/${a.id}`)).status).toBe(200);
    v = await view(); expect(v.people.every((p: any) => p.groupId === null)).toBe(true); expect((await formOf(fid)).asked).toBe(0);
    await mgr.post(`${base()}/groups/${a.id}/restore`, {});
    v = await view(); expect(v.people.every((p: any) => p.groupId === a.id)).toBe(true);
  });

  it('forms: add, edit, order, duplicate, delete and undo; a session goes before the post-evaluation', async () => {
    const [pre] = await add('pre'), [post] = await add('post'), [s1, s2] = await add('session', { title: 'Leadership', both: true });
    let v = await view();
    expect(v.forms.map((f: any) => f.id)).toEqual([pre, s1, s2, post]);
    expect((await formOf(post)).pairId).toBe(pre); expect((await formOf(s2)).pairId).toBe(s1);
    expect((await formOf(post)).repeated.map((q: any) => q.id)).toEqual((await formOf(pre)).questions.filter((q: any) => q.repeat).map((q: any) => q.id));
    expect((await mgr.put(`${base()}/order`, { forms: [s1, pre, s2, post] })).status).toBe(200);
    expect((await mgr.put(`${base()}/order`, { forms: [s1, pre] })).status).toBe(409);
    const [dup] = (await mgr.post(`${base()}/forms/${s2}/duplicate`, {})).body.ids;
    v = await view(); expect(v.forms.map((f: any) => f.id)).toEqual([s1, pre, s2, dup, post]); expect((await formOf(dup)).title.en).toBe('Leadership: after (copy)');
    expect((await save(dup, { rev: 99 })).status).toBe(409);
    expect((await save(dup, { questions: [{ type: 'choice', label: { en: 'Pick' }, options: [{ label: { en: 'One' } }] }] })).status).toBe(422);
    expect((await save(dup, { title: {} })).status).toBe(422);
    expect((await save(dup, { email: { en: { subject: 'Hello {{wrong}}', body: 'A long enough message.' } } })).status).toBe(422);
    await mgr.raw('DELETE', `${base()}/forms/${dup}`); expect((await view()).forms).toHaveLength(4);
    await mgr.post(`${base()}/forms/${dup}/restore`, {}); expect((await view()).forms).toHaveLength(5);
    expect((await mgr.get(`${base()}/forms/${post}/page?lang=fr`)).body.html).toContain('Connaissez-vous bien le sujet de ce programme');
    expect((await mgr.get(`${base()}/forms/${s1}/qr`)).body.svg).toContain('<svg');
  });

  it('rights: only people who manage applications; accounts that read applications to evaluate them see nothing here', async () => {
    const [fid] = await add('session');
    for (const r of [viewer.get(base()), viewer.get(`${base()}/forms/${fid}/answers`), viewer.post(`${base()}/forms`, { kind: 'pre' }), viewer.post(`${base()}/groups`, {}), viewer.post(`${base()}/forms/${fid}/send`, {}), viewer.raw('DELETE', `${base()}/forms/${fid}`), viewer.put(`${base()}/dates`, { startDate: null, endDate: null })]) expect((await r).status).toBe(403);
    expect((await stranger.get(base())).status).toBe(403); expect((await stranger.get(`${base()}/analytics`)).status).toBe(403);
  });

  it('sends nothing until a form is on, then once per person, in their language; reminds only who has not answered', async () => {
    const [fid] = await add('session', { title: 'Climate basics' });
    expect((await mgr.post(`${base()}/forms/${fid}/send`, {})).status).toBe(409);
    await on(fid); expect(await runFollowUp(h!.db, live())).toEqual({ sent: 0, failed: 0 });
    expect((await mgr.post(`${base()}/forms/${fid}/send`, {})).body.queued).toBe(3);
    expect((await mgr.post(`${base()}/forms/${fid}/send`, {})).body.queued).toBe(0);
    await runFollowUp(h!.db, live()); expect(sent).toHaveLength(3);
    expect(sent.find((m) => m.to === 'p1@example.org')!.text).toContain('Bonjour Amina'); expect(sent.find((m) => m.to === 'p3@example.org')!.subject).toContain('رأيك');
    expect(sent.find((m) => m.to === 'p2@example.org')!.text).toContain(`/checkin/v1/f/${await token(2)}/${fid}`);
    await runFollowUp(h!.db, live()); expect(sent).toHaveLength(3);
    expect((await answerAll(fid, 2, (q) => (q.type === 'scale' ? '4' : 'More time'))).text).toContain('your answers are saved');
    expect((await mgr.post(`${base()}/forms/${fid}/remind`, {})).body.queued).toBe(0);          // too soon after the email
    const { send } = await import('../src/server/modules/apply/pforms.ts'), later = new Date(Date.now() + 2 * DAY);
    expect((await send(h!.db, live(), { id: uid, email: 'mgr@afcd.test' }, id, fid, 'reminder', {}, later)).queued).toBe(2);
    await runFollowUp(h!.db, live(), later); expect(sent).toHaveLength(5); expect(sent[4].to).not.toBe('p2@example.org');
    expect((await formOf(fid))).toMatchObject({ asked: 3, answered: 1, invited: 3, sending: 0 });
  });

  it('sends by itself only when switched on, and at the right moment', async () => {
    const [pre] = await add('pre'); await save(pre, { auto: true });
    expect((await on(pre)).status).toBe(422);                                                      // no first day yet
    await mgr.put(`${base()}/dates`, { startDate: ymd(10), endDate: ymd(12) });
    expect((await mgr.put(`${base()}/dates`, { startDate: ymd(10), endDate: ymd(2) })).status).toBe(422);
    await on(pre); await runFollowUp(h!.db, live()); expect(sent).toHaveLength(0);
    await runFollowUp(h!.db, live(), new Date(Date.now() + 4 * DAY)); expect(sent).toHaveLength(3);
    const [late] = await add('pre'); await save(late, { auto: true }); await on(late);
    await runFollowUp(h!.db, live(), new Date(Date.now() + 12 * DAY)); expect(sent).toHaveLength(3); // the programme already started
    expect(dueAt({ timing: { on: 'before', days: 7, time: '09:00' } }, { startDate: '2099-03-10', endDate: null }, TZ)!.toISOString()).toBe(dueAt({ timing: { on: 'date', date: '2099-03-03', time: '09:00' } }, { startDate: null, endDate: null }, TZ)!.toISOString());
  });

  it('puts the logistics form in the “selected” email, and tells nobody before that email', async () => {
    const [log] = await add('logistics'); await save(log, { auto: true }); await on(log);
    await runFollowUp(h!.db, live()); expect(sent).toHaveLength(0);                                // selected, but not told yet
    const [s] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.applicantEmail, 'p2@example.org'));
    const [d] = await h!.db.insert(applyDecisions).values({ submissionId: s.id, callId: id, outcome: 'selected', reason: 'Strong application', status: 'approved', proposedBy: uid, decidedBy: uid, decidedAt: new Date() } as never).returning();
    await h!.db.insert(applyMessages).values({ callId: id, submissionId: s.id, decisionId: d.id, kind: 'decision_selected', dedupeKey: 'decision:test', toEmail: 'p2@example.org', lang: 'en', subject: 'You are selected', body: 'Dear Youssef,\n\nYou are selected.', queuedBy: uid } as never);
    await runFollowUp(h!.db, live()); expect(sent).toHaveLength(0);
    await processQueue(h!.db, live()); expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('Next step: please fill in “Logistics form”'); expect(sent[0].text).toContain(`/checkin/v1/f/${await token(2)}/${log}`);
    await runFollowUp(h!.db, live()); expect(sent).toHaveLength(1);                                // not a second time
    expect((await formOf(log)).invited).toBe(1);
  });

  it('every selected person gets the form in their own “selected” email, and no second email', async () => {
    const [log] = await add('logistics'); await save(log, { auto: true }); await on(log); await view();
    const people = [1, 2, 3], url: Record<string, string> = {};
    for (const i of people) { const to = `p${i}@example.org`; url[to] = `/checkin/v1/f/${await token(i)}/${log}`;
      const [s] = await h!.db.select().from(applySubmissions).where(eq(applySubmissions.applicantEmail, to));
      const [d] = await h!.db.insert(applyDecisions).values({ submissionId: s.id, callId: id, outcome: 'selected', reason: 'Strong application', status: 'approved', proposedBy: uid, decidedBy: uid, decidedAt: new Date() } as never).returning();
      await h!.db.insert(applyMessages).values({ callId: id, submissionId: s.id, decisionId: d.id, kind: 'decision_selected', dedupeKey: `decision:${i}`, toEmail: to, lang: 'en', subject: 'You are selected', body: 'You are selected.', queuedBy: uid } as never); }
    await processQueue(h!.db, live()); await runFollowUp(h!.db, live());
    expect(sent.map((m) => m.to).sort()).toEqual(Object.keys(url).sort());
    for (const m of sent) expect(m.text).toContain(url[m.to as string]);
    expect((await formOf(log)).invited).toBe(3);
  });

  it('the participant’s page: checks answers, keeps them, can be changed, and closes', async () => {
    const [fid] = await add('session'); const t0 = (await view()) && await token(2);
    expect((await page(`/checkin/v1/f/${t0}/${fid}`)).status).toBe(404);                            // a draft
    await save(fid, { title: { en: '<b>Workshop</b>' } }); await on(fid);
    const g = await page(`/checkin/v1/f/${t0}/${fid}`); expect(g.status).toBe(200); expect(g.text).toContain('&lt;b&gt;Workshop'); expect(g.csp).toContain("default-src 'none'"); expect(g.robots).toContain('noindex');
    const f = await formOf(fid), bad = await page(`/checkin/v1/f/${t0}/${fid}`, [[`q_${f.questions[0].id}`, '9'], [`q_${f.questions[2].id}`, '"><script>x</script>']]);
    expect(bad.status).toBe(422); expect(bad.text).not.toContain('<script>x'); expect((await formOf(fid)).answered).toBe(0);
    await answerAll(fid, 2, (q) => (q.type === 'scale' ? '3' : 'ok'));
    expect((await page(`/checkin/v1/f/${t0}/${fid}`)).text).toContain('Change my answers');
    expect((await page(`/checkin/v1/f/${t0}/${fid}?change=1`)).text).toMatch(/value="3" checked/);
    expect((await page(`/checkin/v1/f/${t0}`)).text).toContain('Answered');
    await on(fid, 'closed'); expect((await answerAll(fid, 1, () => '5')).text).toContain('fermé'); expect((await formOf(fid)).answered).toBe(1);
    expect((await on(fid, 'draft')).status).toBe(409);
    expect((await page('/checkin/v1/f/not-a-real-token-000000')).status).toBe(404);
    await h!.db.update(applySubmissions).set({ status: 'not_selected' }).where(eq(applySubmissions.applicantEmail, 'p2@example.org'));
    expect((await page(`/checkin/v1/f/${t0}/${fid}`)).status).toBe(404);
  });

  it('the room’s QR code: by email, once, only for people who are asked', async () => {
    const [fid] = await add('session'); await on(fid); const f = await formOf(fid), path = new URL(f.roomUrl).pathname, qs = (v: string) => f.questions.map((q: any) => [`q_${q.id}`, q.type === 'scale' ? v : 'x'] as [string, string]);
    expect((await page(path)).text).toContain('Your email address');
    expect((await page(path, [['email', 'someone@example.org'], ...qs('4')])).status).toBe(422);
    expect((await page(path, [['email', ' P2@example.org '], ...qs('4')])).text).toContain('your answers are saved');
    const again = await page(path, [['email', 'p2@example.org'], ...qs('1')]); expect(again.text).toContain('already answered');
    expect((await mgr.get(`${base()}/forms/${fid}/answers`)).body.rows[0].values[f.questions[0].id]).toBe(4);
    await save(fid, { qrOpen: false }); expect((await page(path)).text).toContain('closed');
  });

  it('answers keep their meaning: used types and options cannot change', async () => {
    const [fid] = await add('logistics'); await on(fid); const f = await formOf(fid);
    await answerAll(fid, 2, (q) => (q.type === 'yesno' ? 'no' : q.type === 'choice' ? q.options[0].id : 'text'));
    const food = f.questions.findIndex((q: any) => q.label.en === 'Food'), qs = structuredClone(f.questions);
    qs[food].options = qs[food].options.slice(1); expect((await save(fid, { questions: qs })).status).toBe(409);
    const q2 = structuredClone(f.questions); q2[food].type = 'text'; expect((await save(fid, { questions: q2 })).status).toBe(409);
    const q3 = structuredClone(f.questions); q3[food].label.en = 'Meals'; expect((await save(fid, { questions: q3 })).status).toBe(200);
    const a = (await mgr.get(`${base()}/analytics`)).body; expect(a.people.find((p: any) => p.name === 'Youssef Example').flags).toContain('Said they will not come');
    expect(JSON.stringify(a.logistics)).not.toContain('Emergency');                                 // written logistics answers are never charted
    const p = (await view()).people.find((x: any) => x.name === 'Youssef Example'); expect((await mgr.get(`${base()}/people/${p.id}`)).body.forms[0].answers[0]).toEqual({ label: 'Will you come?', value: 'No' });
  });

  it('hidden names: nothing under five answers, then shuffled with no name, group or date; cannot be undone', async () => {
    const [fid] = await add('session'); await save(fid, { hideNames: true }); await on(fid);
    await h!.db.insert(applySubmissions).values([5, 6].map((i) => person(i, `Extra ${i}`)));
    const get = async () => (await mgr.get(`${base()}/forms/${fid}/answers`)).body;
    await view();
    for (const i of [1, 2, 3, 5]) await answerAll(fid, i, (q) => (q.type === 'scale' ? '5' : `text ${i}`));
    expect(await get()).toMatchObject({ few: true, rows: [], answered: 4 });
    let a = (await mgr.get(`${base()}/analytics`)).body; expect(a.evals[0]).toMatchObject({ hidden: true, score: null, texts: [] }); expect(JSON.stringify(a)).not.toContain('text 1');
    await answerAll(fid, 6, (q) => (q.type === 'scale' ? '1' : 'text 6'));
    const v = await get(); expect(v.rows).toHaveLength(5); expect(v.rows.every((r: any) => /^Person \d$/.test(r.name) && r.id === null && r.group === null && r.at === null)).toBe(true);
    a = (await mgr.get(`${base()}/analytics?by=lang`)).body; expect(a.evals[0].score).toBe(4.2); expect(a.evals[0].segs.every((s: any) => s.score === null)).toBe(true); expect(a.people.every((p: any) => p.sessions === null)).toBe(true);
    const p = (await view()).people[0]; expect((await mgr.get(`${base()}/people/${p.id}`)).body.forms[0]).toMatchObject({ hidden: true, answers: [] });
    expect((await save(fid, { hideNames: false })).status).toBe(409);
  });

  it('before and after: compares the same question, only for people who answered both; exports to Excel', async () => {
    const [pre] = await add('pre'), [post] = await add('post'); await on(pre); await on(post);
    for (const [i, x] of [[1, '2'], [2, '3'], [3, '1']] as const) await answerAll(pre, i, (q) => (q.type === 'scale' ? x : 'x'));
    for (const [i, x] of [[1, '4'], [2, '3']] as const) await answerAll(post, i, (q) => (q.type === 'scale' ? x : 'Mentors'));
    const a = (await mgr.get(`${base()}/analytics`)).body;
    expect(a.pairs[0]).toMatchObject({ n: 2, programme: true }); expect(a.pairs[0].questions[0].all).toMatchObject({ n: 2, before: 2.5, after: 3.5, change: 1, up: 1, same: 1, down: 0 });
    expect(a.overview).toMatchObject({ asked: 6, answered: 5, progressed: { up: 1, of: 2 }, change: 1 });
    expect(a.evals.find((e: any) => e.id === post).texts[0].items[0]).toEqual({ t: 'Mentors', n: 2 });
    expect(a.options.map((o: any) => o.key).slice(0, 2)).toEqual(['group', 'lang']);
    expect((await mgr.post(`${base()}/export`, {})).status).toBe(200); expect((await viewer.post(`${base()}/export`, {})).status).toBe(403);
    expect((await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.followup.export')))).toHaveLength(1);
  });

  it('the page and the email show the programme’s logo and poster, and no other picture can be opened', async () => {
    const put = async (key: string) => { mkdirSync(h!.cfg.mediaDir, { recursive: true });
      await sharp({ create: { width: 480, height: 120, channels: 4, background: '#0A7' } }).webp().toFile(join(h!.cfg.mediaDir, `${key}-480.webp`));
      return (await h!.db.insert(media).values({ originalName: 'x.png', storageKey: key, mime: 'image/png', width: 480, height: 120, bytes: 10 }).returning())[0].id; };
    const [logo, poster, other] = ['a', 'b', 'c'].map((x) => x.repeat(24)), logoId = await put(logo), posterId = await put(poster); await put(other);
    const [fid] = await add('session'); await on(fid); await view(); const url = `/checkin/v1/f/${await token(2)}/${fid}`;
    const plain = (await page(url)).text; expect(plain).toContain('afcd-logo.png'); expect(plain).not.toContain('/checkin/v1/img/');       // no project: AFCD's logo alone
    expect((await h!.app.request(`/checkin/v1/img/${logo}-480.webp`)).status).toBe(404);
    const [p] = await h!.db.insert(projects).values({ slug: 'p-2099', name: 'Green <Hub>', logoMediaId: logoId, posterMediaId: posterId }).returning();
    await h!.db.update(applyCalls).set({ projectId: p.id }).where(eq(applyCalls.id, id));
    const t = (await page(url)).text; expect(t).toContain(`src="/checkin/v1/img/${logo}-480.webp" alt="Green &lt;Hub&gt;"`); expect(t).toContain(`src="/checkin/v1/img/${poster}-480.webp"`);
    const img = await h!.app.request(`/checkin/v1/img/${logo}-480.webp`); expect([img.status, img.headers.get('content-type')]).toEqual([200, 'image/webp']);
    const png = await h!.app.request(`/checkin/v1/img/${logo}-480.png`); expect([png.status, png.headers.get('content-type')]).toEqual([200, 'image/png']); expect((await sharp(Buffer.from(await png.arrayBuffer())).metadata()).format).toBe('png');
    for (const x of ['page', 'email']) { const p = (await mgr.get(`${base()}/forms/${fid}/${x}`)).body.html as string; expect(p).toContain('data:image/'); expect(p).not.toContain('/checkin/v1/img/'); }   // Studio's previews
    for (const bad of [`${other}-480.webp`, `${logo}-960.webp`, `${logo}-480.jpg`, '..%2f..%2fpackage.json']) expect((await h!.app.request(`/checkin/v1/img/${bad}`)).status).toBe(404);
    await mgr.post(`${base()}/forms/${fid}/send`, {}); await runFollowUp(h!.db, live());
    expect(sent.length).toBeGreaterThan(0); expect(sent[0].html).toContain(`https://studio.example.org/checkin/v1/img/${logo}-480.png`);
  });

  it('the main menu page lists programmes with selected people or forms, for people who manage applications', async () => {
    const [fid] = await add('session'); await add('post'); await on(fid); await answerAll(fid, 1, (q) => (q.type === 'scale' ? '4' : 'x'));
    expect((await mgr.get('/apply/follow-up')).body).toMatchObject([{ id, people: 3, on: 1, drafts: 1, asked: 3, answered: 1 }]);
    expect((await viewer.get('/apply/follow-up')).status).toBe(403); expect((await stranger.get('/apply/follow-up')).status).toBe(403);
  });

  it('a programme prepared before anyone is selected stays in the list, once it has dates', async () => {
    await h!.db.update(applySubmissions).set({ status: 'submitted' }).where(eq(applySubmissions.callId, id));
    expect((await mgr.get('/apply/follow-up')).body).toEqual([]);
    expect((await mgr.put(`${base()}/dates`, { startDate: '2099-03-01', endDate: '2099-03-05' })).status).toBe(200);
    expect((await mgr.get('/apply/follow-up')).body).toMatchObject([{ id, startDate: '2099-03-01', on: 0, drafts: 0 }]);
  });

  it('reads only valid values, and the figures never divide by zero', () => {
    const qs = [{ id: 'aa', type: 'multi' as const, label: { en: 'M' }, options: [{ id: 'x', label: { en: 'X' } }, { id: 'y', label: { en: 'Y' } }] }, { id: 'bb', type: 'number' as const, label: { en: 'N' } }, { id: 'cc', type: 'date' as const, label: { en: 'D' }, required: true }];
    expect(readAnswers(qs, { q_aa: ['x', 'zz', 'x'], q_bb: '3,5', q_cc: '2026-02-30' })).toEqual({ values: { aa: ['x'], bb: 3.5 }, bad: ['cc'] });
    const f: AForm = { id: 'f', kind: 'session', title: 'S', hideNames: false, status: 'live', pairId: null, questions: [{ id: 'q', type: 'scale', label: { en: 'Q' } }] };
    const r = analyse([f], [], new Map(), [], 'Group'); expect(r.overview).toMatchObject({ asked: 0, answered: 0, change: null }); expect(JSON.stringify(r)).not.toContain('NaN');
  });
});
