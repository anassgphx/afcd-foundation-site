// Communication centre: emails people send back, conversations, answers from staff, and what is never kept.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { applyMailFiles, applyMessages, applyReplies, applySubmissions, applyThreads, auditLog, users } from '../src/server/db/schema.ts';
import { processQueue } from '../src/server/modules/apply/messages.ts';
import { checkMailbox, splitQuoted } from '../src/server/modules/apply/replies.ts';
import { mailboxSettings, setFetcher } from '../src/server/modules/inbox/mailbox.ts';
import { pngBytes } from './helpers.ts';
import { DAY, HOUR, mime, setUp } from './comms-setup.ts';

let x: Awaited<ReturnType<typeof setUp>>;
beforeEach(async () => { x = await setUp(); await x.connect(); });
afterEach(async () => { await x.stop(); });
const soon = (m = 11) => new Date(Date.now() + m * 60_000);
/** Someone who already got an email from Studio. */
const written = async (name: string, status = 'submitted', o = {}) => {
  const s = await x.person(name, status, o), who = `${s.id}:`;
  await x.mgr.post(`${x.base}/send`, { audience: 'all', key: null, variants: x.text(), people: [who], confirm: 1 }); await processQueue(x.db, x.cfg, soon());
  return { s, who, id: x.sent.at(-1)!.id, email: s.applicantEmail };
};
const list = async () => (await x.mgr.get(`${x.base}/threads`)).body.threads as any[];
const open = async (who: string) => (await x.mgr.get(`${x.base}/threads/${who}`)).body as any;

describe('receiving', () => {
  it('keeps only email from people Studio wrote to; everything else is never opened', async () => {
    const a = await written('Amina');
    x.receive({ from: 'bank@private.example', subject: 'Statement', text: 'secret' });
    x.receive({ from: a.email, replyTo: a.id, subject: 'Re: News', text: 'Can I bring my sister?\r\n\r\nOn Mon, 4 Jan 2027 at 10:00, AFCD <team@example.org> wrote:\r\n> Dear Amina,\r\n> This is a message.' });
    x.receive({ from: 'team@example.org', replyTo: a.id, text: 'our own answer from Gmail' });
    await checkMailbox(x.db, x.cfg);
    expect(x.opened).toEqual([2]);
    const [t] = await list(); expect(await list()).toHaveLength(1);
    expect(t).toMatchObject({ name: 'Amina', state: 'open', unread: true, subject: 'Re: News', snippet: 'Can I bring my sister?' });
    const c = await open(a.who), i = c.items.find((y: any) => y.type === 'in');
    expect(i.text).toBe('Can I bring my sister?'); expect(i.quoted).toContain('This is a message.'); expect(c.items.map((y: any) => y.type)).toEqual(expect.arrayContaining(['out', 'in']));
    expect((await list())[0].unread).toBe(false);
    await checkMailbox(x.db, x.cfg); expect(await x.db.select().from(applyReplies)).toHaveLength(1);
    expect(JSON.stringify(await x.db.select().from(applyReplies))).not.toContain('secret');
  });
  it('finds the person when they answer from another address, and says so', async () => {
    const a = await written('Amina'); x.receive({ from: 'other@example.net', refs: [a.id], text: 'It is me.' }); await checkMailbox(x.db, x.cfg);
    expect((await open(a.who)).items.find((y: any) => y.type === 'in')).toMatchObject({ otherAddress: true, email: 'other@example.net' });
  });
  it('out-of-office notices ask nothing of the team; returned emails mark the address', async () => {
    const a = await written('Amina'), b = await written('Omar');
    x.receive({ from: a.email, replyTo: a.id, text: 'I am away.', headers: { 'Auto-Submitted': 'auto-replied' } });
    x.receive({ from: 'mailer-daemon@googlemail.com', refs: [b.id], text: `Status: 5.1.1\r\nuser unknown ${b.id}` });
    await checkMailbox(x.db, x.cfg);
    expect((await x.mgr.get(x.base)).body).toMatchObject({ replies: { open: 0 }, sending: { returned: 1 } });
    const [m] = await x.db.select().from(applyMessages).where(eq(applyMessages.toEmail, b.email)); expect(m.bouncedAt).not.toBeNull(); expect(m.lastError).toContain('does not exist');
    expect((await open(a.who)).items.find((y: any) => y.type === 'in').auto).toBe(true);
  });
  it('checks files on their bytes, lists what was left out, and shows html only as text', async () => {
    const a = await written('Amina'), png = (await pngBytes()).toString('base64');
    const part = (type: string, name: string, b64: string) => `--b1\r\nContent-Type: ${type}; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64}\r\n`;
    x.receive({ from: a.email, id: '<files@x.example>', raw: [`From: ${a.email}`, 'Subject: Files', 'Message-ID: <files@x.example>', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=b1', '',
      '--b1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hello <b>team</b></p><script>alert(1)</script><img src="https://track.example/p.gif">\r\n' + part('image/png', '../../me.png', png) + part('application/pdf', 'cv.pdf', Buffer.from('MZ not a pdf').toString('base64')) + '--b1--'].join('\r\n') });
    await checkMailbox(x.db, x.cfg);
    const i = (await open(a.who)).items.find((y: any) => y.type === 'in');
    expect(i.text).toContain('Hello team'); expect(i.text).not.toMatch(/script|alert|track\.example|</); expect(i.files).toHaveLength(1); expect(i.files[0].name).not.toMatch(/[/\\]/); expect(i.leftOut).toHaveLength(1);
    const f = await x.app.request(`/studio/api${x.base}/files/${i.files[0].id}`, { headers: { Cookie: x.mgr.cookie } });
    expect(f.status).toBe(200); expect(f.headers.get('content-disposition')).toContain('attachment'); expect(f.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await x.app.request(`/studio/api${x.base}/files/${i.files[0].id}`)).status).toBe(401);
  });
  it('a broken email does not hold up the others for ever, and a failing mailbox is reported', async () => {
    const a = await written('Amina'); x.receive({ from: a.email, text: 'ok' });
    const good = { probe: false }; void good;
    let tries = 0;
    setFetcher(async (_a, job) => { if (job.probe) return { uidValidity: '7', lastUid: 0 }; const h = (uid: number) => ({ uid, messageId: `<u${uid}@x.example>`, fromName: '', from: a.email, subject: 's', date: new Date(), inReplyTo: '', references: [], size: 10, headers: {} });
      if (job.lastUid < 1) { if (await job.want(h(1))) { tries++; throw new Error('cannot parse'); } job.done(1); }
      if (await job.want(h(2))) await job.take(h(2), Buffer.from(mime({ from: a.email, text: 'second' }, '<u2@x.example>'))); job.done(2); return { uidValidity: '7', lastUid: 2 }; });
    const f = join(x.cfg.dataDir, 'mailbox-settings.json');
    for (let i = 0; i < 4; i++) await checkMailbox(x.db, x.cfg);
    expect(tries).toBe(4);                                        // a short problem of the server loses nothing
    const s = JSON.parse(readFileSync(f, 'utf8')); writeFileSync(f, JSON.stringify({ ...s, stuck: { ...s.stuck, since: new Date(Date.now() - 2 * 3600_000).toISOString() } }));
    await checkMailbox(x.db, x.cfg);
    expect(tries).toBe(4); expect(mailboxSettings(x.cfg).missed).toBe(1); expect((await x.db.select().from(applyReplies)).map((r) => r.body)).toEqual(['second']);
    setFetcher(async () => { throw Object.assign(new Error('x'), { authenticationFailed: true }); });
    await checkMailbox(x.db, x.cfg); expect(mailboxSettings(x.cfg).lastError).toContain('refused');
  });
  it('someone who withdrew can still be read, answered and closed, but is in no group', async () => {
    const a = await written('Amina'); await x.db.update(applySubmissions).set({ status: 'withdrawn' }).where(eq(applySubmissions.id, a.s.id));
    x.receive({ from: a.email, text: 'I withdraw, please confirm' }); await checkMailbox(x.db, x.cfg);
    const u = `${x.base}/threads/${a.who}`, r = await x.mgr.get(u); expect(r.status).toBe(200); expect(JSON.stringify(r.body.items)).toContain('please confirm');
    expect((await x.mgr.post(`${u}/reply`, { subject: 'Re: hello', body: 'Confirmed.', then: 'done' })).status).toBe(201);
    await processQueue(x.db, x.cfg, new Date(Date.now() + 60_000)); expect(x.sent.at(-1)!.text).toContain('Confirmed.');
    expect((await x.mgr.get(`${x.base}/people`)).body.people).toEqual([]);
  });
  it('keeps the mailbox password encrypted and never returns it', async () => {
    const f = join(x.cfg.dataDir, 'mailbox-settings.json');
    expect(readFileSync(f, 'utf8')).not.toContain('made-up-for-tests'); expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(mailboxSettings(x.cfg))).not.toMatch(/made-up|passwordBox/);
  });
});

describe('answering', () => {
  it('sends a real, threaded email signed by the colleague, after a moment in which it can be taken back', async () => {
    const a = await written('Amina'), id = x.receive({ from: a.email, replyTo: a.id, subject: 'Re: News', text: 'A question?' }); await checkMailbox(x.db, x.cfg);
    const r = await x.mgr.post(`${x.base}/threads/${a.who}/reply`, { subject: 'Re: News', body: 'Yes, {{applicant_name}}.', then: 'waiting' });
    expect(r.status).toBe(201); expect((await processQueue(x.db, x.cfg)).sent).toBe(0);
    expect((await x.mgr.post(`${x.base}/threads/${a.who}/undo/${r.body.id}`)).body.body).toBe('Yes, Amina.');
    expect((await list())[0].state).toBe('open');
    await x.mgr.post(`${x.base}/threads/${a.who}/reply`, { subject: 'Re: News', body: 'Yes, {{applicant_name}}.', then: 'waiting' }); await processQueue(x.db, x.cfg, soon(1));
    const m = x.sent.at(-1)!; expect(m).toMatchObject({ to: a.email, subject: 'Re: News', inReplyTo: id }); expect(m.references).toEqual([a.id, id]);
    expect(m.text).toContain('Yes, Amina.'); expect(m.text).toContain('A question?'); expect(m.text).toContain('mgr');
    expect((await list())[0]).toMatchObject({ state: 'waiting', mine: true });
    x.receive({ from: a.email, replyTo: m.id, text: 'Thanks!' }); await checkMailbox(x.db, x.cfg); expect((await list())[0]).toMatchObject({ state: 'open', count: 2 });
  });
  it('attaches checked files, and forgets them with the application', async () => {
    const a = await written('Amina'), up = async (b: Uint8Array, type = 'application/octet-stream') => x.app.request(`/studio/api${x.base}/threads/${a.who}/files?name=plan.png`, { method: 'POST', headers: { Cookie: x.mgr.cookie, Origin: 'http://localhost:4400', 'X-CSRF-Token': x.mgr.csrf, 'Content-Type': type }, body: b as never });
    expect((await up(new TextEncoder().encode('#!/bin/sh'))).status).toBe(422);
    const f = await (await up(new Uint8Array(await pngBytes()))).json() as any;
    expect((await x.mgr.post(`${x.base}/threads/${a.who}/reply`, { subject: 'Plan', body: 'Here it is.', files: [f.id] })).status).toBe(201); await processQueue(x.db, x.cfg, soon(1));
    expect(x.sent.at(-1)!.attachments).toMatchObject([{ filename: 'plan.png' }]);
    const [row] = await x.db.select().from(applyMailFiles); expect(row.messageId).not.toBeNull();
    const b = await written('Omar'); expect((await x.mgr.post(`${x.base}/threads/${b.who}/reply`, { subject: 'Plan', body: 'Here it is.', files: [f.id] })).status).toBe(409);
  });
  it('refuses unfilled places, unknown variables, extra headers and people without an address', async () => {
    const a = await written('Amina'), n = await x.person('Nobody', 'submitted', { email: '' }), go = (who: string, o: object) => x.mgr.post(`${x.base}/threads/${who}/reply`, { subject: 'S', body: 'Text here', ...o }).then((r) => r.status);
    expect(await go(a.who, { body: 'By [date]' })).toBe(422); expect(await go(a.who, { body: '{{nope}}' })).toBe(422); expect(await go(a.who, { subject: 'x\r\nBcc: y@z.example' })).toBe(422); expect(await go(`${n.id}:`, {})).toBe(409);
  });
  it('assign, put aside, close, note, ready replies; the log holds no words', async () => {
    const a = await written('Amina'); x.receive({ from: a.email, replyTo: a.id, text: 'PrivateWords' }); await checkMailbox(x.db, x.cfg);
    const [u] = await x.db.select().from(users).where(eq(users.email, 'mgr2@afcd.test')), [rv] = await x.db.select().from(users).where(eq(users.email, 'ar@afcd.test')), put = (b: object) => x.mgr.put(`${x.base}/threads/${a.who}`, b).then((r) => r.status);
    expect(await put({ ownerId: u.id })).toBe(200); expect(await put({ ownerId: rv.id })).toBe(422); expect(await put({ snoozeHours: 24 })).toBe(200); expect((await list())[0]).toMatchObject({ snoozed: true, owner: { id: u.id } });
    expect((await x.mgr.get(x.base)).body.replies.open).toBe(0);
    expect(await put({ state: 'done' })).toBe(200); expect((await x.mgr.post(`${x.base}/threads/${a.who}/note`, { body: 'NoteWords' })).status).toBe(201);
    expect((await open(a.who)).items.some((y: any) => y.type === 'note' && y.text === 'NoteWords')).toBe(true);
    const s = await x.mgr.post(`${x.base}/saved`, { title: 'Mine', texts: { en: 'Hello {{applicant_name}}' } }); expect(s.status).toBe(201);
    expect((await x.mgr.get(`${x.base}/saved`)).body.replies[0]).toMatchObject({ title: 'Mine', own: true }); expect((await x.mgr.raw('DELETE', `${x.base}/saved/${s.body.id}`)).status).toBe(200);
    expect(JSON.stringify(await x.db.select().from(auditLog))).not.toMatch(/PrivateWords|NoteWords|amina@/i);
    expect(await x.db.select().from(applyThreads)).toHaveLength(1); void existsSync; void readdirSync; void DAY; void HOUR;
  });
});

describe('older email under an answer', () => {
  it.each([
    ['Oui, merci\n\nLe lun. 4 janv. 2027 à 10:00, AFCD <t@e.org> a écrit :\n> Bonjour', 'Oui, merci'],
    ['نعم شكرا\n\nفي الاثنين، ٤ يناير 2027 في 10:00 كتب AFCD <t@e.org>:\n> مرحبا', 'نعم شكرا'],
    ['Yes\n\nOn Mon, Jan 4, 2027 at 10:00 AM AFCD\n<t@e.org> wrote:\n> Hi', 'Yes'],
    ['Yes\n\nFrom: AFCD <t@e.org>\nSent: Monday\nTo: me\nSubject: Hi\n\nHi', 'Yes'],
    ['On Monday I can come. The bus wrote: late', 'On Monday I can come. The bus wrote: late'],
    ['Le 7 janvier je serai là', 'Le 7 janvier je serai là'],
  ])('%#', (t, body) => { expect(splitQuoted(t).body).toBe(body); });
});
