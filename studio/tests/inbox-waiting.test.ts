// The reminder pop-up for unanswered messages: who counts as waiting, who is reminded, its settings and its timing.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { addUser, client, makeApp } from './helpers.ts';
import { formAckMessages, formSubmissions as S, seoSettings, submissionEvents, users } from '../src/server/db/schema.ts';
import { waiting } from '../src/server/modules/inbox/waiting.ts';
import { every, headline, isDue, parseSnooze, tomorrowMorning, waitedFor, type Waiting } from '../src/admin/waiting.ts';

let h: Awaited<ReturnType<typeof makeApp>>;
let admin: Awaited<ReturnType<typeof client>>, ids: Record<string, string>;
beforeEach(async () => {
  h = await makeApp();
  await addUser(h.db, 'admin@afcd.test', 'website_admin'); await addUser(h.db, 'mate@afcd.test', 'website_admin'); await addUser(h.db, 'ed@afcd.test', 'content_editor');
  admin = await client(h.app, 'admin@afcd.test');
  ids = Object.fromEntries((await h.db.select().from(users)).map((u) => [u.email.split('@')[0], u.id]));
});
afterEach(async () => { await h.close(); });

const add = async (name: string, hours: number, p: Partial<typeof S.$inferInsert> = {}) => (await h.db.insert(S).values({ formKey: 'contact', topic: 'Volunteering', name, email: 'fake@example.org',
  data: { message: `Fake message from ${name}` }, createdAt: new Date(Date.now() - hours * 3600_000), ...p }).returning({ id: S.id }))[0].id;
const names = async (who = 'admin') => (await waiting(h.db, { id: ids[who] })).people.map((p) => p.name);

describe('who is waiting for an answer', () => {
  it('lists unanswered messages older than a day, the longest wait first', async () => {
    await add('New Fake', 2); await add('Day Fake', 30); await add('Old Fake', 100, { status: 'in_progress', readAt: new Date() });
    const r = await admin.get('/inbox/waiting');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ enabled: true, repeatMinutes: 60, total: 2, late: true });
    expect(r.body.people.map((p: any) => [p.name, p.late])).toEqual([['Old Fake', true], ['Day Fake', false]]);
    expect(JSON.stringify(r.body)).not.toContain('fake@example.org');
  });

  it('leaves out answered, closed, archived, spam and newsletter entries', async () => {
    await add('Replied', 30, { status: 'replied' }); await add('Closed', 30, { status: 'closed' }); await add('Archived', 30, { archivedAt: new Date() });
    await add('Spam', 30, { spam: true }); await add('Newsletter', 30, { formKey: 'newsletter' });
    const sent = await add('Emailed', 30, { status: 'in_progress' });
    await h.db.insert(submissionEvents).values({ submissionId: sent, kind: 'email_sent' });
    expect((await admin.get('/inbox/waiting')).body).toMatchObject({ total: 0, late: false, ids: [], people: [] });
  });

  it('does not take the automatic confirmation, a note or an opened mail app for an answer', async () => {
    const id = await add('Still Waiting', 30);
    await h.db.insert(formAckMessages).values({ submissionId: id, toEmail: 'fake@example.org', status: 'sent', sentAt: new Date() });
    for (const kind of ['reply', 'note']) await h.db.insert(submissionEvents).values({ submissionId: id, kind });
    expect(await names()).toEqual(['Still Waiting']);
    await admin.raw('PATCH', `/inbox/messages/${id}`, { status: 'replied' });
    expect(await names()).toEqual([]);
  });

  it('reminds the assigned person first, and everyone once it is late or that person cannot answer', async () => {
    const id = await add('Assigned Fake', 30, { assignedTo: ids.mate });
    expect(await names('mate')).toEqual(['Assigned Fake']); expect(await names()).toEqual([]);
    await h.db.update(S).set({ createdAt: new Date(Date.now() - 73 * 3600_000) }).where(eq(S.id, id));
    expect(await names()).toEqual(['Assigned Fake']);
    await h.db.update(S).set({ createdAt: new Date(Date.now() - 30 * 3600_000) }).where(eq(S.id, id));
    await h.db.update(users).set({ active: false }).where(eq(users.id, ids.mate));
    expect(await names()).toEqual(['Assigned Fake']);
  });

  it('shows four people and counts the rest', async () => {
    for (let i = 0; i < 6; i++) await add(`Fake ${i}`, 60 - i);
    const r = await waiting(h.db, { id: ids.admin });
    expect(r.people).toHaveLength(4); expect(r.ids).toHaveLength(6); expect(r.total).toBe(6);
  });

  it('is only for people who can answer', async () => {
    await add('Private Fake', 30);
    expect((await (await client(h.app, 'ed@afcd.test')).get('/inbox/waiting')).status).toBe(403);
    expect((await h.app.request('/studio/api/inbox/waiting')).status).toBe(401);
  });
});

describe('reminder settings', () => {
  const base = { newMessages: { enabled: false, recipients: [], intervalMinutes: 60 } };
  it('changes the delay, or switches the pop-up off', async () => {
    await add('Recent Fake', 5);
    expect(await names()).toEqual([]);
    expect((await admin.put('/settings/notifications', { ...base, reminders: { enabled: true, afterHours: 4, repeatMinutes: 30 } })).status).toBe(200);
    expect(await waiting(h.db, { id: ids.admin })).toMatchObject({ total: 1, repeatMinutes: 30 });
    await admin.put('/settings/notifications', { ...base, reminders: { enabled: false, afterHours: 4, repeatMinutes: 30 } });
    expect(await waiting(h.db, { id: ids.admin })).toMatchObject({ enabled: false, total: 0, people: [] });
    expect((await admin.put('/settings/notifications', { ...base, reminders: { enabled: true, afterHours: 5, repeatMinutes: 30 } })).status).toBe(422);
  });

  it('works with settings saved before it existed, and keeps the choice when an old version is restored', async () => {
    await h.db.insert(seoSettings).values({ key: 'settings:notifications', draft: base });
    expect((await admin.get('/settings/notifications')).body.settings.reminders).toEqual({ enabled: true, afterHours: 24, repeatMinutes: 60 });
    await admin.put('/settings/notifications', { ...base, reminders: { enabled: true, afterHours: 48, repeatMinutes: 240 } });
    await admin.put('/settings/notifications', { newMessages: { ...base.newMessages, intervalMinutes: 15 } });
    expect((await admin.get('/settings/notifications')).body.settings.reminders.afterHours).toBe(48);
  });
});

describe('when the pop-up shows', () => {
  const w = (ids: string[], p: Partial<Waiting> = {}): Waiting => ({ enabled: true, repeatMinutes: 60, total: ids.length, late: false, ids, people: [], ...p });
  it('comes back after the pause, or sooner for someone new', () => {
    expect(isDue(null, null, 0)).toBe(false); expect(isDue(w([]), null, 0)).toBe(false); expect(isDue(w(['a'], { enabled: false }), null, 0)).toBe(false);
    expect(isDue(w(['a']), null, 0)).toBe(true);
    const s = { until: 1000, ids: ['a', 'b'] };
    expect(isDue(w(['a']), s, 999)).toBe(false); expect(isDue(w(['a']), s, 1000)).toBe(true); expect(isDue(w(['a', 'c']), s, 5)).toBe(true);
  });
  it('survives damaged storage and words the times plainly', () => {
    for (const x of [null, 'x', '{}', '{"until":"1","ids":[]}']) expect(parseSnooze(x)).toBeNull();
    expect(parseSnooze('{"until":1,"ids":["a"]}')).toEqual({ until: 1, ids: ['a'] });
    const now = new Date(2026, 11, 31, 18, 30).getTime();
    expect(new Date(tomorrowMorning(now)).toString()).toBe(new Date(2027, 0, 1, 9).toString());
    const ago = (hrs: number) => waitedFor(new Date(now - hrs * 3600_000).toISOString(), now);
    expect([ago(0.5), ago(1), ago(26), ago(49)]).toEqual(['less than an hour', '1 hour', '26 hours', '2 days']);
    expect([30, 60, 240, 1440].map(every)).toEqual(['30 minutes', '1 hour', '4 hours', '1 day']);
    expect([headline(1), headline(3)]).toEqual(['1 person is waiting for your answer', '3 people are waiting for your answer']);
  });
});
