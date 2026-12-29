// Fixes from the deep audit of 28 December 2026, before the January event: the camera on Studio's screens, emails that wait
// when the email server refuses everyone, one daily count for all emails, request sizes, parallel password guesses, and
// continue-later links sent to strangers. All data is fake; no email leaves the test.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client, ORIGIN, PW } from './helpers.ts';
import { applyAttendees, applyCalls, applyDrafts, applyFormVersions, applyResumeTokens, loginAttempts, users } from '../src/server/db/schema.ts';
import { mailPause, mailPaused, saveMailSettings, serverDown, setSender } from '../src/server/modules/inbox/mail.ts';
import { runCheckins } from '../src/server/modules/apply/checkin.ts';
import { sentSince } from '../src/server/modules/mailing/queue.ts';
import { sendResumeLink } from '../src/server/modules/apply/applicant.ts';
import { details, resetLoops, working } from '../src/server/modules/health/service.ts';

let h: Awaited<ReturnType<typeof makeApp>>;
beforeEach(async () => { h = await makeApp(); });
afterEach(async () => { setSender(null); resetLoops(); await h.close(); });

const mailOn = async () => {
  await addUser(h.db, 'boss@afcd.test', 'super_admin');
  const [u] = await h.db.select().from(users).where(eq(users.email, 'boss@afcd.test'));
  await saveMailSettings(h.db, h.cfg, { id: u.id, email: u.email }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
};
const quota = () => Object.assign(new Error('Data command failed: 550-5.4.5 Daily user sending limit exceeded.'), { code: 'EENVELOPE', responseCode: 550 });
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const makeCall = async () => {
  const c = await client(h.app, 'boss@afcd.test');
  const id = (await c.post('/apply/calls', { title: 'Fake Event 2099', slug: 'fake-event', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
  return { c, id };
};

describe('camera', () => {
  it('is allowed on Studio’s own screens and nowhere else', async () => {
    const pp = async (p: string) => (await h.app.request(p)).headers.get('permissions-policy');
    for (const p of ['/studio', '/studio/apply/1/checkin']) expect(await pp(p)).toBe('camera=(self), microphone=(), geolocation=()');
    for (const p of ['/studio/api/health', '/studio/preview/x', '/studio/site/index.html', '/checkin/v1/p/none', '/studiox']) expect(await pp(p)).toContain('camera=()');
  });
});

describe('the email server refuses everyone', () => {
  it('tells a server problem from a problem with one address', () => {
    expect(serverDown(quota())).toBe(true);
    expect(serverDown(Object.assign(new Error('Invalid login: 535-5.7.8 Username and Password not accepted'), { code: 'EAUTH', responseCode: 535 }))).toBe(true);
    expect(serverDown(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ESOCKET' }))).toBe(true);
    expect(serverDown(new Error('454 4.7.0 Too many login attempts, please try again later.'))).toBe(true);
    expect(serverDown(Object.assign(new Error('550 5.1.1 The email account that you tried to reach does not exist'), { code: 'EENVELOPE', responseCode: 550 }))).toBe(false);
    expect(serverDown(Object.assign(new Error('552 5.2.2 The recipient’s inbox is full'), { code: 'EENVELOPE', responseCode: 552 }))).toBe(false);
  });

  it('keeps check-in emails waiting through a day of refusals, says so, then sends them all', async () => {
    await mailOn(); const { id } = await makeCall();
    const event = new Date(Date.now() + 30 * 3600_000).toISOString();
    const c = await client(h.app, 'boss@afcd.test');
    expect((await c.put(`/apply/calls/${id}/checkin/event`, { date: event.slice(0, 10), time: '10:00', venue: 'Hotel Example' })).status).toBe(200);
    await h.db.insert(applyAttendees).values([1, 2, 3].map((i) => ({ callId: id, kind: 'guest', name: `Guest ${i}`, email: `g${i}@example.org`, token: `fake-token-${i}`, mail: 'invite' })));
    let tries = 0; setSender(async () => { tries++; throw quota(); });
    // setSender also ends the pause, so each round stands for "five minutes later, one more try"
    for (let i = 0; i < 6; i++) { setSender(async () => { tries++; throw quota(); }); await runCheckins(h.db, h.cfg, new Date(Date.now() + i * 40 * 60_000)); }
    expect(tries).toBe(6);                                  // one try per round, not one per person
    const rows = await h.db.select().from(applyAttendees);
    expect(rows.every((r) => r.mail === 'invite' && !r.mailFailed && r.mailAttempts === 0)).toBe(true);
    expect(mailPaused()).toBe(true);
    await runCheckins(h.db, h.cfg); expect(tries).toBe(6);  // paused: nothing is even tried
    expect((await details(h.db, h.cfg)).problems[0]).toContain('Emails are waiting');
    expect(await working(h.db)).toBe(true);                 // a short interruption is not an alarm
    expect(await working(h.db, Date.now() + 11 * 60_000)).toBe(false);
    expect(await working(h.db, Date.now() + 25 * 60_000)).toBe(true);   // nothing refused for 20 minutes: over
    setSender(async () => ({ messageId: '<ok@example.org>' }));
    expect(await runCheckins(h.db, h.cfg)).toEqual({ sent: 3, failed: 0 });
    expect(mailPause()).toBeNull(); expect(await working(h.db, Date.now() + 11 * 60_000)).toBe(true);
    expect(await sentSince(h.db, new Date(Date.now() - 864e5))).toBe(3);   // and they count in the daily budget
  });

  it('still gives up on one bad address after three tries, and keeps that visible', async () => {
    await mailOn(); const { id, c } = await makeCall();
    await c.put(`/apply/calls/${id}/checkin/event`, { date: new Date(Date.now() + 30 * 3600_000).toISOString().slice(0, 10), time: '10:00', venue: 'Hotel Example' });
    await h.db.insert(applyAttendees).values({ callId: id, kind: 'guest', name: 'Guest', email: 'bad@example.org', token: 'fake-token-bad', mail: 'invite' });
    setSender(async () => { throw Object.assign(new Error('550 5.1.1 does not exist'), { responseCode: 550 }); });
    for (let i = 0; i < 4; i++) await runCheckins(h.db, h.cfg, new Date(Date.now() + i * 40 * 60_000));
    expect((await h.db.select().from(applyAttendees))[0]).toMatchObject({ mail: null, mailFailed: true });
    expect((await details(h.db, h.cfg)).problems.join()).toContain('1 check-in or follow-up form email could not be sent');
  });
});

describe('request size', () => {
  const post = (path: string, body: string, headers: Record<string, string> = {}) => h.app.request(`/studio/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers }, body });
  it('refuses a huge sign-in, forgotten-password or staff request before reading it', async () => {
    const big = JSON.stringify({ email: 'a@example.org', password: 'x'.repeat(20_000) });
    for (const p of ['/auth/login', '/auth/forgot', '/auth/reset']) expect((await post(p, big)).status).toBe(413);
    expect((await post('/auth/login', JSON.stringify({ email: 'a@example.org', password: 'nope' }))).status).toBe(401);
    await addUser(h.db, 'ed@afcd.test', 'super_admin'); const c = await client(h.app, 'ed@afcd.test');
    expect((await c.post('/apply/calls', { title: 'x'.repeat(5_300_000) })).status).toBe(413);
  });
});

describe('password guesses sent at the same moment', () => {
  it('lets five through, not all of them; a right password does not use one up', async () => {
    await addUser(h.db, 'staff@afcd.test', 'content_editor');
    const login = async (password: string) => (await h.app.request('/studio/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email: 'staff@afcd.test', password }) })).status;
    for (let i = 0; i < 6; i++) expect(await login(PW)).toBe(200);
    const st = await Promise.all(Array.from({ length: 20 }, (_, i) => login(`wrong password ${i}`)));
    expect(st.filter((s) => s === 401)).toHaveLength(5); expect(st.filter((s) => s === 429)).toHaveLength(15);
    expect((await h.db.select().from(loginAttempts).where(eq(loginAttempts.success, true)))).toHaveLength(6);
  });
});

describe('continue-later links', () => {
  it('sends at most five a day to one address, whoever asks', async () => {
    await mailOn(); const { id, c } = await makeCall();
    const form = (await c.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await c.post(`/apply/calls/${id}/form/publish`, { rev: form.rev });
    const [v] = await h.db.select().from(applyFormVersions).where(eq(applyFormVersions.callId, id));
    expect(await h.db.select().from(applyCalls)).toHaveLength(1);
    const to: string[] = []; setSender(async (_s, m) => { to.push(m.to); return { messageId: '<x@example.org>' }; });
    const ask = async (i: number, email: string) => {
      const [d] = await h.db.insert(applyDrafts).values({ callId: id, versionId: v.id, secretHash: `fake-hash-${i}`, expiresAt: new Date(Date.now() + 864e5) } as never).returning();
      return sendResumeLink(h.db, h.cfg, d, { email }, `198.51.100.${i}`).then(() => 200, (e) => e.status as number);
    };
    const st: number[] = []; for (let i = 0; i < 8; i++) st.push(await ask(i, i % 2 ? 'stranger@example.org' : 'Stranger@Example.org'));
    expect(st).toEqual([200, 200, 200, 200, 200, 429, 429, 429]); expect(to).toHaveLength(5);
    expect(await ask(50, 'someone.else@example.org')).toBe(200);
    expect(await h.db.select().from(applyResumeTokens)).toHaveLength(6);
  });
});
