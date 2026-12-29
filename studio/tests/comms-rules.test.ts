// Communication centre: automatic emails. Everything is off at first, nobody gets the same one twice, and the brakes hold.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { applyEvents, applyMailRules, applyMessages, applySubmissionEvents, applySubmissions, applyThreads, users } from '../src/server/db/schema.ts';
import { processQueue } from '../src/server/modules/apply/messages.ts';
import { checkMailbox } from '../src/server/modules/apply/replies.ts';
import { inHours, nextAllowed, RECIPES, runRules } from '../src/server/modules/apply/rules.ts';
import { lastAllowed } from '../src/server/modules/apply/brakes.ts';
import { DAY, HOUR, setUp } from './comms-setup.ts';

let x: Awaited<ReturnType<typeof setUp>>;
beforeEach(async () => { x = await setUp(); await brakes({}); });
afterEach(async () => { await x.stop(); });
const brakes = (o: object) => x.mgr.put(`${x.base}/rules/settings`, { paused: false, fromHour: 0, toHour: 24, weekends: true, dailyMax: 100, ...o });
const add = (trigger: string, settings: object, o: object = {}) => x.mgr.post(`${x.base}/rules`, { trigger, name: `Rule ${trigger}`, settings, variants: x.text({ subject: `Auto ${trigger}` }), enabled: true, ...o });
const run = async (ms = 0) => { const at = new Date(Date.now() + ms); const r = await runRules(x.db, x.cfg, at); await processQueue(x.db, x.cfg, at, 500); return r.queued; };
const soon = () => new Date(Date.now() + 11 * 60_000);
const ask = async (p: { id: string }) => { const r = await x.mgr.post(`${x.base}/send`, { audience: 'selected', key: null, variants: x.text(), people: [`${p.id}:`], question: 'coming', confirm: 1 }); expect(r.status).toBe(200); await processQueue(x.db, x.cfg, soon()); return x.sent.at(-1)!; };

it('starts with ready rules, none of them on', async () => {
  const r = (await x.mgr.get(`${x.base}/rules`)).body;
  expect(r.rules).toEqual([]); expect(r.recipes).toHaveLength(RECIPES.length);
  for (const y of r.recipes) if (y.trigger !== 'unanswered') expect(Object.keys(y.variants).sort(), y.id).toEqual(['ar', 'en', 'fr']);
  await x.person('Amina', 'submitted'); expect(await run(60 * DAY)).toBe(0);
});

describe('joining a group', () => {
  it('writes to newcomers only, after the wait, once, even when switched off and on again', async () => {
    const old = await x.person('Old', 'shortlisted'); await x.db.insert(applySubmissionEvents).values({ submissionId: old.id, kind: 'status', toValue: 'shortlisted', body: '', createdAt: new Date(Date.now() - 5 * DAY) });
    const r = await add('enters', { audience: 'shortlisted', amount: 2, unit: 'hours' }); expect(r.status).toBe(201);
    const n = await x.person('New', 'shortlisted'); await x.db.insert(applySubmissionEvents).values({ submissionId: n.id, kind: 'status', toValue: 'shortlisted', body: '', createdAt: new Date(Date.now() + 60_000) });
    expect(await run(HOUR)).toBe(0); expect(await run(3 * HOUR)).toBe(1); expect(await run(4 * HOUR)).toBe(0); expect(x.sent.map((m) => m.to)).toEqual(['new@example.org']);
    expect(x.sent[0].headers).toMatchObject({ 'Auto-Submitted': 'auto-generated' });
    const [w] = await x.db.select().from(applyMailRules), body = { trigger: 'enters', name: w.name, settings: w.settings, variants: w.variants };
    const off = await x.mgr.put(`${x.base}/rules/${w.id}`, { ...body, enabled: false, rev: w.rev }); await x.mgr.put(`${x.base}/rules/${w.id}`, { ...body, enabled: true, rev: off.body.rev });
    expect(await run(9 * HOUR)).toBe(0);
  });
  it('waits until selected people were told, and asks to confirm the number of people already there', async () => {
    await x.person('Told', 'selected', { told: 5 * DAY }); await x.person('Untold', 'selected', { told: 'approved' });
    const s = { audience: 'selected', amount: 1, unit: 'hours', existing: true };
    const r = await add('enters', s); expect(r.status).toBe(409); expect(r.body.error).toContain('1 person');
    expect((await add('enters', s, { confirm: 1 })).status).toBe(201);
    expect(await run()).toBe(1); expect(x.sent.map((m) => m.to)).toEqual(['told@example.org']);
  });
});

describe('reminders', () => {
  it('asks again the chosen number of times with working buttons, and stops at the answer', async () => {
    const a = await x.person('Amina', 'selected', { told: DAY }), b = await x.person('Omar', 'selected', { told: DAY }); await ask(a); await ask(b);
    expect((await add('no_answer', { amount: 2, unit: 'days', times: 2 })).status).toBe(201);
    expect(await run(DAY)).toBe(0); expect(await run(3 * DAY)).toBe(2);
    await x.db.update(applyMessages).set({ sentAt: new Date(Date.now() + 3 * DAY) }).where(eq(applyMessages.kind, 'rule')); expect(await run(3 * DAY + HOUR)).toBe(0);
    const m = x.sent.filter((y) => y.to === 'amina@example.org').at(-1)!, path = m.html!.match(/(\/checkin\/v1\/a\/[^"?]+)\?a=yes/)![1];
    await x.app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost:4400' }, body: 'answer=yes' });
    expect((await x.mgr.get(x.base)).body.coming.yes).toBe(1);
    expect(await run(6 * DAY)).toBe(1); expect(x.sent.at(-1)!.to).toBe('omar@example.org'); expect(await run(20 * DAY)).toBe(0);
  });
  it('leaves people alone who wrote back, and nothing goes out after the last day', async () => {
    const a = await x.person('Amina', 'selected', { told: DAY }), b = await x.person('Omar', 'selected', { told: DAY }), m = await ask(a); await ask(b); await x.connect();
    x.receive({ from: 'amina@example.org', replyTo: m.id, text: 'I am not sure yet', date: new Date(Date.now() + 60_000) }); await checkMailbox(x.db, x.cfg);
    await x.db.update(applyMessages).set({ answerBy: new Date(Date.now() + DAY) }).where(eq(applyMessages.toEmail, 'omar@example.org'));
    await add('no_answer', { amount: 2, unit: 'days', times: 1 }); expect(await run(3 * DAY)).toBe(0);
  });
});

describe('around the event', () => {
  it('writes the chosen days before, to people who come; not at all when its moment has passed', async () => {
    expect((await add('event', { audience: 'selected', when: 'before', amount: 3, hour: 10 })).status).toBe(409);   // no date yet
    const day = new Date(Date.now() + 10 * DAY).toISOString().slice(0, 10);
    await x.db.insert(applyEvents).values({ callId: x.call.id, date: day, time: '09:00', guestKey: 'g'.repeat(24), venueKey: 'v'.repeat(24) });
    const a = await x.person('Yes', 'selected', { told: DAY }), b = await x.person('No', 'selected', { told: DAY }); await x.person('Quiet', 'selected', { told: DAY });
    for (const [p, v] of [[a, 'yes'], [b, 'no']] as const) await x.mgr.post(`${x.base}/answer`, { who: `${p.id}:`, question: 'coming', answer: v });
    expect((await add('event', { audience: 'selected', when: 'before', amount: 3, hour: 10, onlyComing: true })).status).toBe(201);
    const at = Date.parse(`${day}T10:00:00Z`) - 3 * DAY - Date.now();
    expect(await run(at - 3 * HOUR)).toBe(0); expect(await run(at + 2 * HOUR)).toBe(1); expect(x.sent.at(-1)!.to).toBe('yes@example.org');
    await x.db.delete(applyMessages); expect(await run(at + 2 * DAY)).toBe(0);
  });
});

it('silence: a word to people who heard nothing, not to those waiting for our answer', async () => {
  await x.person('Quiet', 'under_evaluation', { ago: 20 * DAY });
  const s = { audience: 'review', amount: 14, unit: 'days', times: 1 }, p = await x.mgr.post(`${x.base}/rules/preview`, { trigger: 'silence', name: 'Quiet rule', settings: s, variants: x.text(), enabled: true });
  expect(p.body).toMatchObject({ now: 1, planned: 1 });
  const r = await add('silence', s); expect(r.body.fields?.[0]?.message ?? r.body.error).toContain('1'); await add('silence', s, { confirm: 1 });
  expect(await run()).toBe(1); expect(await run(40 * DAY)).toBe(0);
});

describe('emails that arrive', () => {
  const write = async () => { const a = await x.person('Amina', 'submitted'); await x.mgr.post(`${x.base}/send`, { audience: 'all', key: null, variants: x.text(), people: [`${a.id}:`], confirm: 1 }); await processQueue(x.db, x.cfg, soon()); await x.connect(); return a; };
  it('are confirmed once a day, never to automatic replies', async () => {
    await write(); await add('received', {});
    const got = async (o: object) => { x.receive({ from: 'amina@example.org', date: new Date(Date.now() + 1000), ...o }); await checkMailbox(x.db, x.cfg); await processQueue(x.db, x.cfg, soon()); return x.sent.length; };
    const n = x.sent.length; expect(await got({ headers: { 'Auto-Submitted': 'auto-replied' } })).toBe(n); expect(await got({ text: 'one' })).toBe(n + 1); expect(await got({ text: 'two' })).toBe(n + 1);
  });
  it('that wait too long are reported to the team once, without the person’s words or name', async () => {
    await write(); const [u] = await x.db.select().from(users).where(eq(users.email, 'mgr@afcd.test'));
    expect((await add('unanswered', { amount: 24, unit: 'hours', people: [u.id] }, { variants: {} })).status).toBe(201);
    x.receive({ from: 'amina@example.org', text: 'PrivateWords' }); await checkMailbox(x.db, x.cfg);
    const n = x.sent.length; expect((await runRules(x.db, x.cfg, new Date(Date.now() + 20 * HOUR))).alerts).toBe(0); expect((await runRules(x.db, x.cfg, new Date(Date.now() + 26 * HOUR))).alerts).toBe(1); expect((await runRules(x.db, x.cfg, new Date(Date.now() + 30 * HOUR))).alerts).toBe(0);
    expect(x.sent).toHaveLength(n + 1); expect(x.sent.at(-1)!.to).toBe('mgr@afcd.test'); expect(JSON.stringify(x.sent.at(-1))).not.toMatch(/PrivateWords|Amina|amina@/); void applyThreads;
  });
});

describe('the brakes', () => {
  const many = async (n: number) => { for (let i = 0; i < n; i++) await x.person(`P${i}`, 'submitted', { ago: 20 * DAY }); await add('silence', { audience: 'review', amount: 14, unit: 'days', times: 1 }, { confirm: n }); };
  it('pause stops everything; the daily maximum spreads the rest over the next days', async () => {
    await many(5); await brakes({ paused: true }); expect(await run()).toBe(0);
    await brakes({ dailyMax: 2 }); expect(await run()).toBe(2); expect(await run(HOUR)).toBe(0); expect(await run(25 * HOUR)).toBe(2); expect(await run(50 * HOUR)).toBe(1);
    expect((await brakes({ dailyMax: 5000 })).status).toBe(422);
  });
  it('also hold what is already in the queue', async () => {
    await many(2); expect((await runRules(x.db, x.cfg)).queued).toBe(2); await brakes({ paused: true });
    await processQueue(x.db, x.cfg); expect(x.sent).toHaveLength(0);
    const h = new Date().getUTCHours(), away = (h + 3) % 23; await brakes({ fromHour: away, toHour: away + 1 }); await processQueue(x.db, x.cfg, new Date(Date.now() + 1000)); expect(x.sent).toHaveLength(0);
    await brakes({ paused: true }); await brakes({}); await processQueue(x.db, x.cfg, new Date(Date.now() + 3 * DAY)); expect(x.sent).toHaveLength(2);
  });
  it('a reminder in the queue is dropped when the person writes first', async () => {
    const a = await x.person('Amina', 'selected', { told: DAY }); await ask(a); await add('no_answer', { amount: 1, unit: 'days', times: 1 }); const n = x.sent.length, at = new Date(Date.now() + 2 * DAY);
    expect((await runRules(x.db, x.cfg, at)).queued).toBe(1); await x.db.insert(applyThreads).values({ callId: x.call.id, submissionId: a.id, memberKey: '', state: 'open', lastInAt: new Date(Date.now() + DAY) });
    await processQueue(x.db, x.cfg, at); expect(x.sent).toHaveLength(n);
  });
  it('waiting for the daily maximum or a weekend does not make an event email late', () => {
    const b = { paused: false, fromHour: 9, toHour: 19, weekends: false, dailyMax: 100 };
    expect(lastAllowed(b, 'UTC', new Date('2027-01-09T10:00:00Z'), 1).toISOString()).toBe('2027-01-11T09:00:00.000Z');
    expect(lastAllowed(b, 'UTC', new Date('2027-01-07T10:00:00Z'), 250).toISOString()).toBe('2027-01-11T09:00:00.000Z');
  });
  it('knows the sending hours and weekends in the call’s time zone', () => {
    const b = { paused: false, fromHour: 9, toHour: 19, weekends: false, dailyMax: 10 }, tz = 'Asia/Tokyo';
    expect(inHours(b, tz, new Date('2027-01-08T01:00:00Z'))).toBe(true); expect(inHours(b, tz, new Date('2027-01-08T11:00:00Z'))).toBe(false); expect(inHours(b, tz, new Date('2027-01-09T01:00:00Z'))).toBe(false);
    expect(nextAllowed(b, tz, new Date('2027-01-08T11:20:00Z')).toISOString()).toBe('2027-01-11T00:00:00.000Z');
  });
  it('switching a rule off takes back what has not left; one person gets one automatic email at a time', async () => {
    await many(1); await add('silence', { audience: 'all', amount: 10, unit: 'days', times: 1 }, { confirm: 1 });
    expect((await runRules(x.db, x.cfg)).queued).toBe(1);
    const [m] = await x.db.select().from(applyMessages), [r] = await x.db.select().from(applyMailRules).where(eq(applyMailRules.id, m.ruleId!));
    await x.mgr.put(`${x.base}/rules/${r.id}`, { trigger: r.trigger, name: r.name, settings: r.settings, variants: r.variants, enabled: false, rev: r.rev });
    expect((await x.db.select().from(applyMessages))[0].status).toBe('cancelled');
    await x.db.update(applySubmissions).set({ status: 'withdrawn' }); expect(await run()).toBe(0);
  });
  it('refuses unfilled places, old versions and too short waits', async () => {
    expect((await add('enters', { audience: 'shortlisted', amount: 1, unit: 'days' }, { variants: x.text({ body: 'We meet at [place] soon.' }) })).status).toBe(422);
    expect((await add('silence', { audience: 'review', amount: 1, unit: 'days' })).status).toBe(422); expect((await add('no_answer', { amount: 1, unit: 'hours' })).status).toBe(422);
    const r = await add('no_answer', { amount: 2, unit: 'days' }); expect((await x.mgr.put(`${x.base}/rules/${r.body.id}`, { trigger: 'no_answer', name: 'Other', settings: { amount: 2, unit: 'days' }, variants: x.text(), enabled: true, rev: 99 })).status).toBe(409);
  });
});
