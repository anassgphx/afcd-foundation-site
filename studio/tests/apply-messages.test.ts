// AFCD Apply communications: templates with escaped variables, receipts, decision notices only after approval, bulk
// messages one per applicant, a queue with retries, delivery status and no duplicates. No real email is ever sent.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { eq, inArray, sql } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import { applyCalls, applyDecisions, applyMessages, applySubmissions, auditLog, users } from '../src/server/db/schema.ts';
import { saveMailSettings, setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { processQueue, render } from '../src/server/modules/apply/messages.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
let sent: SendInput[] = [];
let failNext = 0;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';

describe('apply communications', () => {
  let mgr: Awaited<ReturnType<typeof client>>, callId: string;
  async function apply(i: number, over: Record<string, unknown> = {}, lang = 'en') {
    const req = async (method: string, path: string, body: unknown, token = '') => (await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json() as Promise<any>;
    const tok = (await req('POST', '/calls/youth-2099/drafts', { lang })).token;
    await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: `Applicant ${i}`, email: `a${i}@example.org`, city: 'Ait Ourir', age: 22, motivation: 'Test motivation text. '.repeat(6), volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true, ...over } }, tok);
    return (await req('POST', '/drafts/me/submit', { idempotencyKey: `msg-key-${i}-1234567890` }, tok)).reference as string;
  }
  const subOf = async (ref: string) => (await h!.db.select().from(applySubmissions).where(eq(applySubmissions.reference, ref)))[0];

  beforeEach(async () => {
    sent = []; failNext = 0;
    setSender(async (_s, m) => { if (failNext > 0) { failNext--; throw new Error('421 try again later'); } sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    h = await makeApp();
    for (const [e, r] of [['mgr@afcd.test', 'application_manager'], ['mgr2@afcd.test', 'application_manager'], ['rev@afcd.test', 'content_reviewer'], ['ar@afcd.test', 'application_reviewer']] as const) await addUser(h.db, e, r);
    mgr = await client(h.app, 'mgr@afcd.test');
    const rv = await client(h.app, 'rev@afcd.test');
    callId = (await mgr.post('/apply/calls', { title: 'Youth 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    const f = (await mgr.post(`/apply/calls/${callId}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${callId}/form/publish`, { rev: f.rev });
    await mgr.post(`/apply/calls/${callId}/transition`, { action: 'submit' });
    await rv.post(`/apply/calls/${callId}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${callId}/transition`, { action: 'schedule' });
    await mgr.put(`/apply/calls/${callId}/receipts`, { enabled: false });   // each test switches receipts on when it needs them
  });
  const smtpOn = async () => {
    const [u] = await h!.db.select().from(users).where(eq(users.email, 'mgr@afcd.test'));
    await saveMailSettings(h!.db, h!.cfg, { id: u.id, email: u.email }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
  };

  it('fills variables as text, never as code', () => {
    expect(render('Hi {{applicant_name}}, {{unknown}}!', { applicant_name: '<b>Bo</b>' })).toBe('Hi <b>Bo</b>, !');
    expect(render('Line {{applicant_name}}\nbreak', { applicant_name: 'A\r\nBcc: x@y' }, true)).toBe('Line A Bcc: x@y break');
  });

  it('sends a receipt only when the call asks for one, in the applicant’s language, once', async () => {
    await smtpOn();
    await apply(1);
    expect(await h!.db.select().from(applyMessages)).toEqual([]);
    expect((await (await client(h!.app, 'ar@afcd.test')).raw('PUT', `/apply/calls/${callId}/receipts`, { enabled: true })).status).toBe(403);
    expect((await mgr.put(`/apply/calls/${callId}/receipts`, { enabled: true })).body.enabled).toBe(true);
    const ref = await apply(2, { full_name: '<b>Bold</b> & Co' }, 'fr');
    const [m] = await h!.db.select().from(applyMessages);
    expect(m).toMatchObject({ kind: 'receipt', toEmail: 'a2@example.org', lang: 'fr', status: 'queued' });
    expect(m.subject).toBe('Nous avons reçu votre candidature : Youth 2099');
    expect(m.body).toContain(ref);
    expect((await processQueue(h!.db, h!.cfg)).sent).toBe(1);
    expect((await processQueue(h!.db, h!.cfg)).sent).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('a2@example.org');
    expect(sent[0].html).not.toContain('<b>Bold</b>');
    expect(sent[0].html).toContain('&lt;b&gt;Bold&lt;/b&gt; &amp; Co');
    expect(sent[0].html).toContain('<html lang="fr"');                       // the layout follows the applicant's language
    expect((await h!.db.select().from(applyMessages))[0]).toMatchObject({ status: 'sent', attempts: 1 });
  });

  it('the confirmation email is on for new and copied calls, switchable, and never sent for applications already in', async () => {
    // a new call and a copy of one with receipts off both start with the confirmation email on
    const fresh = (await mgr.post('/apply/calls', { title: 'Youth 2100', slug: 'youth-2100', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    expect((await mgr.get(`/apply/calls/${fresh}`)).body.receiptEnabled).toBe(true);
    expect((await mgr.get(`/apply/calls/${callId}`)).body.receiptEnabled).toBe(false);
    const copy = (await mgr.post(`/apply/calls/${callId}/duplicate`)).body.id;
    expect((await mgr.get(`/apply/calls/${copy}`)).body.receiptEnabled).toBe(true);
    // switching it on later sends nothing for applications already in; only new ones get it
    const before = await apply(30);
    expect(await h!.db.select().from(applyMessages)).toEqual([]);
    expect((await mgr.put(`/apply/calls/${callId}/receipts`, { enabled: true })).body.enabled).toBe(true);
    expect(await h!.db.select().from(applyMessages)).toEqual([]);
    const after = await apply(31);
    const ms = await h!.db.select().from(applyMessages);
    expect(ms.map((m) => [m.kind, m.toEmail])).toEqual([['receipt', 'a31@example.org']]);
    expect(ms[0].body).toContain(after);
    expect(ms[0].body).not.toContain(before);
  });

  it('migration 0039: switches receipts on for calls not closed yet unless someone chose, and its rollback undoes exactly that', async () => {
    const mk = async (slug: string, status: string, receipt = false) => {
      const [c] = await h!.db.insert(applyCalls).values({ reference: `AFCD-T-${slug}`, slug, title: slug, summary: 's', description: DESC, contactEmail: 'apply@afcd.test', privacyNotice: 'p', status: status as never, receiptEnabled: receipt }).returning();
      return c.id;
    };
    const ids = { draft: await mk('m-draft', 'draft'), open: await mk('m-open', 'open'), paused: await mk('m-paused', 'paused'), scheduled: await mk('m-sched', 'scheduled'),
      chose: await mk('m-chose', 'open'), closed: await mk('m-closed', 'closed'), evaluating: await mk('m-eval', 'under_evaluation'), completed: await mk('m-done', 'completed'), archived: await mk('m-arch', 'archived') };
    // someone switched receipts off on purpose for "chose" (the toggle records apply.receipts in the audit log)
    await mgr.put(`/apply/calls/${ids.chose}/receipts`, { enabled: false });
    const [, update] = readFileSync(new URL('../drizzle/0039_apply_receipts_default_on.sql', import.meta.url), 'utf8').split('--> statement-breakpoint');
    await h!.db.execute(sql.raw(update));
    const state = async () => Object.fromEntries((await h!.db.select({ id: applyCalls.id, on: applyCalls.receiptEnabled }).from(applyCalls).where(inArray(applyCalls.id, Object.values(ids))))
      .map((r) => [Object.entries(ids).find(([, v]) => v === r.id)![0], r.on]));
    expect(await state()).toEqual({ draft: true, open: true, paused: true, scheduled: true, chose: false, closed: false, evaluating: false, completed: false, archived: false });
    const [log] = await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.receipts.default_on'));
    expect(((log.meta as { calls: string[] }).calls).sort()).toEqual([ids.draft, ids.open, ids.paused, ids.scheduled].sort());
    expect(await h!.db.select().from(applyMessages)).toEqual([]);                                   // nothing is sent by the migration
    // after the migration someone switches "open" off and on again: the rollback leaves that choice alone
    await mgr.put(`/apply/calls/${ids.open}/receipts`, { enabled: false });
    await mgr.put(`/apply/calls/${ids.open}/receipts`, { enabled: true });
    const down = readFileSync(new URL('../drizzle/recovery/0039_apply_receipts_default_on_down.sql', import.meta.url), 'utf8');
    await (h!.db as unknown as { $client: { exec: (q: string) => Promise<unknown> } }).$client.exec(down.replace(/^DELETE FROM "drizzle".*$/m, ''));
    expect(await state()).toMatchObject({ draft: false, paused: false, scheduled: false, open: true, chose: false, closed: false });
  });

  it('waits while email is not set up, retries with backoff, then marks failures', async () => {
    await mgr.put(`/apply/calls/${callId}/receipts`, { enabled: true });
    await apply(3);
    expect((await processQueue(h!.db, h!.cfg)).waiting).toBe(true);
    expect((await h!.db.select().from(applyMessages))[0].status).toBe('queued');
    await smtpOn();
    failNext = 1;
    await processQueue(h!.db, h!.cfg);
    let [m] = await h!.db.select().from(applyMessages);
    expect(m).toMatchObject({ status: 'queued', attempts: 1, lastError: expect.stringContaining('421') });
    expect(m.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30_000);
    failNext = 10;
    for (let i = 0; i < 5; i++) await processQueue(h!.db, h!.cfg, new Date(Date.now() + (i + 1) * 4 * 3600_000));
    [m] = await h!.db.select().from(applyMessages);
    expect(m).toMatchObject({ status: 'failed', attempts: 5 });
    expect((await mgr.get('/apply/overview')).body.outbox).toMatchObject({ failed: 1, ready: true });
    failNext = 0;
    expect((await mgr.post(`/apply/messages/${m.id}/retry`)).status).toBe(200);
    await processQueue(h!.db, h!.cfg);
    expect((await h!.db.select().from(applyMessages))[0].status).toBe('sent');
  });

  it('sends decision emails only for approved decisions, once each, and records that the applicant was told', async () => {
    await smtpOn();
    const refs = [await apply(4), await apply(5)];
    const ids = await Promise.all(refs.map(async (r) => (await subOf(r)).id));
    for (const id of ids) await mgr.post(`/apply/submissions/${id}/status`, { to: 'under_evaluation' });
    await mgr.post('/apply/decisions', { ids, outcome: 'not_selected', reason: 'Places filled', confirm: 2 });
    const ds = (await mgr.get(`/apply/decisions?call=${callId}`)).body as { id: string }[];
    expect((await mgr.post('/apply/messages/decisions', { callId, decisionIds: ds.map((d) => d.id), confirm: 2 })).status).toBe(409);   // not approved yet
    await (await client(h!.app, 'mgr2@afcd.test')).post('/apply/decisions/decide', { ids: ds.map((d) => d.id), approve: true, confirm: 2 });
    expect((await mgr.post('/apply/messages/decisions', { callId, decisionIds: ds.map((d) => d.id), confirm: 1 })).status).toBe(422);
    expect((await mgr.post('/apply/messages/decisions', { callId, decisionIds: ds.map((d) => d.id), confirm: 2 })).body.queued).toBe(2);
    expect((await mgr.post('/apply/messages/decisions', { callId, decisionIds: ds.map((d) => d.id), confirm: 2 })).status).toBe(409);   // already in the outbox
    await processQueue(h!.db, h!.cfg);
    expect(sent.map((m) => m.to).sort()).toEqual(['a4@example.org', 'a5@example.org']);
    expect(sent.every((m) => !m.to.includes(','))).toBe(true);                                // one recipient per email
    expect(sent[0].subject).toBe('Your application to Youth 2099');
    expect((await h!.db.select().from(applyDecisions)).every((d) => d.notifiedAt !== null)).toBe(true);
  });

  it('sends stage emails (in review, shortlisted…) only to applications at that stage, in their language, once each', async () => {
    await smtpOn();
    const sids = await Promise.all([await apply(8), await apply(9, {}, 'fr'), await apply(10)].map(async (r) => (await subOf(r)).id));
    const tpl = (await mgr.get('/apply/email-templates?call=' + callId)).body.templates as { key: string; group: string; stage: string | null }[];
    expect(tpl.map((t) => t.key)).toEqual(['unfinished', 'receipt', 'stage_eligibility_review', 'missing_documents', 'stage_under_evaluation', 'stage_shortlisted', 'stage_interview', 'reminder', 'stage_withdrawn', 'decision_selected', 'decision_waitlisted', 'decision_not_selected', 'participant_info', 'participant_change', 'participant_reminder', 'participant_thanks', 'checkin_invite', 'checkin_reminder', 'team_emails']);
    expect(tpl.find((t) => t.key === 'stage_interview')).toMatchObject({ group: 'review', stage: 'interview' });
    for (const id of sids.slice(0, 2)) await mgr.post(`/apply/submissions/${id}/status`, { to: 'under_evaluation' });
    const send = (ids: string[], confirm = ids.length, key = 'stage_under_evaluation') => mgr.post('/apply/messages/stage', { callId, key, submissionIds: ids, confirm });
    expect((await send(sids)).status).toBe(409);                                          // the third one is still New
    expect((await send(sids.slice(0, 2), 1)).status).toBe(422);                           // count must be confirmed
    expect((await send(sids.slice(0, 2), 2, 'receipt')).status).toBe(422);                // not a stage email
    expect((await send(sids.slice(0, 2))).body).toEqual({ queued: 2, skippedAlreadySent: 0, skippedNoEmail: 0 });
    expect((await send(sids.slice(0, 2))).body).toEqual({ queued: 0, skippedAlreadySent: 2, skippedNoEmail: 0 });   // never twice
    await processQueue(h!.db, h!.cfg);
    expect(sent.map((m) => m.subject).sort()).toEqual(['Votre candidature à Youth 2099 est en cours d’examen', 'Your application to Youth 2099 is in review']);
    expect(sent.find((m) => m.to === 'a8@example.org')!.text).toContain('Dear Applicant 8');
    const list = (await mgr.get(`/apply/messages?call=${callId}`)).body as { kind: string }[];
    expect(list.every((m) => m.kind === 'stage')).toBe(true);
    expect((await (await client(h!.app, 'ar@afcd.test')).post('/apply/messages/stage', { callId, key: 'stage_under_evaluation', submissionIds: sids.slice(0, 2), confirm: 2 })).status).toBe(403);
  });

  it('composer: every template for any stage, the real branded preview, one email each, warns on repeats, gates decisions', async () => {
    await smtpOn();
    const ids = await Promise.all([await apply(20), await apply(21, {}, 'ar'), await apply(22, {}, 'fr')].map(async (r) => (await subOf(r)).id));
    await mgr.post(`/apply/submissions/${ids[0]}/status`, { to: 'under_evaluation' });
    // the picker: every template whatever the stage, each applicant's stage, language, decision and history
    const ctx = (await mgr.post('/apply/messages/compose/context', { submissionIds: ids })).body;
    expect(ctx.templates.map((t: { key: string }) => t.key)).toContain('missing_documents');
    expect(ctx.templates).toHaveLength(15);
    expect(ctx.sharedTemplates).toBe(false);
    expect(ctx.recipients.map((r: { lang: string }) => r.lang).sort()).toEqual(['ar', 'en', 'fr']);
    expect(ctx.recipients.find((r: { id: string }) => r.id === ids[0])).toMatchObject({ status: 'under_evaluation', decision: null, sent: {} });
    // the live preview is the real branded email, filled in, right to left in Arabic
    const pv = (await mgr.post('/apply/messages/compose/preview', { submissionId: ids[1], subject: 'Bonjour {{applicant_name}}', body: 'Votre référence : {{reference}} {{nope}}' })).body;
    expect(pv.subject).toBe('Bonjour Applicant 21');
    expect(pv.html).toContain('<html lang="ar"');
    expect(pv.html).toContain('dir="rtl"');
    expect(pv.unknown).toEqual(['nope']);
    const send = (body: Record<string, unknown>) => mgr.post('/apply/messages/compose/send', { key: null, submissionIds: ids, confirm: ids.length, ...body });
    const mt = ctx.templates.find((t: { key: string }) => t.key === 'missing_documents').variants;
    expect((await send({ key: 'missing_documents', variants: { en: mt.en } })).status).toBe(422);            // the [placeholder] is still there
    expect((await send({ variants: { en: { subject: 'Hello {{applicant_name}}', body: 'Some news {{nope}} about it.' } } })).status).toBe(422);
    expect((await send({ variants: { en: { subject: 'Hello', body: 'Some news about it.' } }, confirm: 2 })).status).toBe(422);
    const fill = (v: { subject: string; body: string }) => ({ subject: v.subject, body: v.body.replace(/\[[^\]]+\]/, '- a copy of your ID card') });
    // one email per applicant, each in their own language when that version was written (French falls back to English)
    expect((await send({ key: 'missing_documents', variants: { en: fill(mt.en), ar: fill(mt.ar) } })).body).toEqual({ queued: 3, skippedNoEmail: 0, sentBefore: 0, batches: [expect.any(String)] });
    // sending the same template again is allowed, and counted
    expect((await mgr.post('/apply/messages/compose/send', { key: 'missing_documents', submissionIds: [ids[0]], variants: { en: fill(mt.en) }, confirm: 1 })).body.sentBefore).toBe(1);
    await processQueue(h!.db, h!.cfg);
    expect(sent).toHaveLength(4);
    expect(sent.every((m) => !m.to.includes(','))).toBe(true);
    expect(sent.find((m) => m.to === 'a21@example.org')!.subject).toBe('معلومات مطلوبة لطلبك في Youth 2099');
    expect(sent.find((m) => m.to === 'a22@example.org')!.subject).toBe('Information needed for your application to Youth 2099');
    expect(sent.find((m) => m.to === 'a20@example.org')!.text).toContain('a copy of your ID card');
    const again = (await mgr.post('/apply/messages/compose/context', { submissionIds: [ids[0]] })).body.recipients[0];
    expect(Object.keys(again.sent)).toEqual(['missing_documents']);
    // a stage email from the composer counts for the Stage emails tool: it is not queued a second time there
    expect((await mgr.post('/apply/messages/compose/send', { key: 'stage_under_evaluation', submissionIds: [ids[0]], variants: { en: { subject: 'In review', body: 'Your application is in review.' } }, confirm: 1 })).body.queued).toBe(1);
    expect((await mgr.post('/apply/messages/stage', { callId, key: 'stage_under_evaluation', submissionIds: [ids[0]], confirm: 1 })).body).toMatchObject({ queued: 0, skippedAlreadySent: 1 });
    // a decision email only goes with that approved decision, and is linked to it
    const sel = { key: 'decision_selected', submissionIds: [ids[0]], variants: { en: { subject: 'Selected', body: 'You are selected for the programme.' } }, confirm: 1 };
    expect((await mgr.post('/apply/messages/compose/send', sel)).status).toBe(409);
    await mgr.post('/apply/decisions', { ids: [ids[0]], outcome: 'selected', reason: 'Strong application', confirm: 1 });
    const [d] = (await mgr.get(`/apply/decisions?call=${callId}`)).body as { id: string }[];
    expect((await mgr.post('/apply/messages/compose/send', sel)).status).toBe(409);                           // proposed, not approved
    await (await client(h!.app, 'mgr2@afcd.test')).post('/apply/decisions/decide', { ids: [d.id], approve: true, confirm: 1 });
    expect((await mgr.post('/apply/messages/compose/send', sel)).body.queued).toBe(1);
    expect((await mgr.post('/apply/messages/decisions', { callId, decisionIds: [d.id], confirm: 1 })).status).toBe(409);   // already in the outbox
    await processQueue(h!.db, h!.cfg);
    expect((await h!.db.select().from(applyDecisions))[0].notifiedAt).not.toBeNull();
    // the Activity tab records each email once it is sent
    const det = (await mgr.get(`/apply/submissions/${ids[0]}`)).body as { events: { kind: string }[] };
    expect(det.events.filter((e) => e.kind === 'email')).toHaveLength(4);
    // permissions: reviewers cannot use the composer
    const rv = await client(h!.app, 'ar@afcd.test');
    expect((await rv.post('/apply/messages/compose/context', { submissionIds: ids })).status).toBe(403);
    expect((await rv.post('/apply/messages/compose/send', { key: null, submissionIds: ids, variants: { en: { subject: 'Hello', body: 'Some news about it.' } }, confirm: 3 })).status).toBe(403);
  });

  it('lets staff write to chosen applicants with checked templates, and keeps roles apart', async () => {
    await smtpOn();
    const ids = [await apply(6), await apply(7)].map(async (r) => (await subOf(r)).id);
    const sids = await Promise.all(ids);
    expect((await mgr.put('/apply/email-templates/receipt?call=' + callId, { variants: { en: { subject: 'Hi {{nickname}}', body: 'Body text that is long enough.' } }, rev: 0 })).status).toBe(422);
    expect((await mgr.put('/apply/email-templates/receipt?call=' + callId, { variants: { en: { subject: 'Thanks {{applicant_name}}', body: 'We got {{reference}} for {{call_title}}.' } }, rev: 0 })).status).toBe(200);
    expect((await mgr.put('/apply/email-templates/receipt?call=' + callId, { variants: { en: { subject: 'Again', body: 'Stale save attempt here.' } }, rev: 0 })).status).toBe(409);
    const t = (await mgr.get('/apply/email-templates?call=' + callId)).body.templates.find((x: { key: string }) => x.key === 'receipt');
    expect(t).toMatchObject({ source: 'call', rev: 1 });
    const pv = (await mgr.post('/apply/messages/preview', { submissionId: sids[0], key: 'receipt' })).body;
    expect(pv.subject).toBe('Thanks Applicant 6');
    expect((await mgr.post('/apply/messages/custom', { callId, submissionIds: sids, subject: 'Workshop on {{call_title}}', body: 'Dear {{applicant_name}}, the info session is on Saturday.', confirm: 1 })).status).toBe(422);
    const q = await mgr.post('/apply/messages/custom', { callId, submissionIds: sids, subject: 'Workshop on {{call_title}}', body: 'Dear {{applicant_name}}, the info session is on Saturday.', confirm: 2 });
    expect(q.body.queued).toBe(2);
    await processQueue(h!.db, h!.cfg);
    expect(sent.map((m) => m.text.includes('Dear Applicant 6') || m.text.includes('Dear Applicant 7'))).toEqual([true, true]);
    expect(sent.every((m) => m.subject === 'Workshop on Youth 2099')).toBe(true);
    const list = (await mgr.get(`/apply/messages?call=${callId}`)).body;
    expect(list).toHaveLength(2);
    expect(list.every((x: { status: string }) => x.status === 'sent')).toBe(true);
    for (const e of ['ar@afcd.test', 'rev@afcd.test']) expect((await (await client(h!.app, e)).get('/apply/messages')).status, e).toBe(403);
  });
});
