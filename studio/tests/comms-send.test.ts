// Communication centre: groups, sending to a group, stopping, and the Yes / No answers.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { applyAttendees, applyMessages, applySubmissions, auditLog } from '../src/server/db/schema.ts';
import { processQueue } from '../src/server/modules/apply/messages.ts';
import { client } from './helpers.ts';
import { DAY, HOUR, setUp } from './comms-setup.ts';

let x: Awaited<ReturnType<typeof setUp>>;
beforeEach(async () => { x = await setUp(); });
afterEach(async () => { await x.stop(); });
const soon = () => new Date(Date.now() + 11 * 60_000);
const local = (ms: number) => new Date(Date.now() + ms).toISOString().slice(0, 16);
const send = (o: Record<string, unknown>) => x.mgr.post(`${x.base}/send`, { audience: 'all', key: null, variants: x.text(), ...o });
const link = (html: string, a = 'yes') => html.match(new RegExp(`http://localhost:4400(/checkin/v1/a/[^"?]+)\\?a=${a}`))![1];
const page = (path: string, o: RequestInit = {}) => x.app.request(path, o);
const press = (path: string, a: string) => page(path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost:4400' }, body: `answer=${a}` });

describe('groups', () => {
  it('counts people, who was told, and who has no email', async () => {
    await x.person('Amina', 'selected', { told: DAY, team: [{ key: 'm1', name: 'Mate', email: 'mate@example.org'}] });
    await x.person('Bilal', 'selected', { told: 'approved' }); await x.person('Lina', 'waitlisted', { email: '' }); await x.person('Omar', 'submitted'); await x.person('Gone', 'withdrawn');
    const r = (await x.mgr.get(x.base)).body, g = Object.fromEntries(r.groups.map((y: any) => [y.key, y]));
    expect(g.all.people).toBe(5); expect(g.selected).toMatchObject({ people: 3, told: 2, toTell: 1, noEmail: 0 }); expect(g.waitlisted).toMatchObject({ people: 1, noEmail: 1, toTell: 0 }); expect(g.review.people).toBe(1);
    expect(r.coming).toMatchObject({ yes: 0, no: 0, notAsked: 3 });
  });
  it('needs both rights: a reviewer sees nothing of it', async () => {
    const rv = await client(x.app, 'ar@afcd.test');
    for (const p of ['', '/people', '/sent', '/threads', '/rules']) expect((await rv.get(x.base + p)).status).toBe(403);
    expect((await rv.post(`${x.base}/send`, {})).status).toBe(403);
    expect((await x.mgr.get('/apply/mailbox')).status).toBe(403);   // the mailbox is for administrators
  });
});

describe('sending to a group', () => {
  it('waits ten minutes, can be stopped, and each person gets their own email in their language', async () => {
    const a = await x.person('Amina', 'submitted', { lang: 'fr' }), b = await x.person('Omar', 'shortlisted');
    const variants = { en: { subject: 'Hello', body: 'Dear {{applicant_name}}, text.' }, fr: { subject: 'Bonjour', body: 'Bonjour {{applicant_name}}, texte.' } }, people = [`${a.id}:`, `${b.id}:`];
    expect((await send({ people, variants, confirm: 1 })).status).toBe(422);
    const r = await send({ people, variants, confirm: 2 });
    expect(r.status).toBe(200);
    expect((await processQueue(x.db, x.cfg)).sent).toBe(0);
    expect((await x.mgr.get(`${x.base}/sent`)).body.batches[0]).toMatchObject({ state: 'planned', total: 2, waiting: 2, audience: 'all' });
    expect((await processQueue(x.db, x.cfg, soon())).sent).toBe(2);
    expect(x.sent.map((m) => [m.to, m.subject]).sort()).toEqual([['amina@example.org', 'Bonjour'], ['omar@example.org', 'Hello']]);
    expect((await x.mgr.post(`${x.base}/sent/${r.body.batch}/stop`)).status).toBe(409);
    const r2 = await send({ people, variants, confirm: 2 });
    expect((await x.mgr.post(`${x.base}/sent/${r2.body.batch}/stop`)).body.stopped).toBe(2);
    await processQueue(x.db, x.cfg, soon()); expect(x.sent).toHaveLength(2);
    expect((await x.mgr.get(`${x.base}/sent`)).body.batches[0].state).toBe('stopped');
  });
  it('can be planned for later, and sent at once instead', async () => {
    const a = await x.person('Amina', 'submitted');
    expect((await send({ people: [`${a.id}:`], confirm: 1, sendAt: local(-DAY) })).status).toBe(422);
    expect((await send({ people: [`${a.id}:`], confirm: 1, sendAt: local(200 * DAY) })).status).toBe(422);
    const r = await send({ people: [`${a.id}:`], confirm: 1, sendAt: local(3 * DAY) });
    expect(r.status).toBe(200);
    expect((await x.mgr.get(x.base)).body.sending).toMatchObject({ planned: 1, queued: 0 });
    await processQueue(x.db, x.cfg, soon()); expect(x.sent).toHaveLength(0);
    await x.mgr.post(`${x.base}/sent/${r.body.batch}/now`); await processQueue(x.db, x.cfg); expect(x.sent).toHaveLength(1);
  });
  it('never gives a result away: untold people are refused, and someone who changed group is left out at the last moment', async () => {
    const a = await x.person('Amina', 'not_selected', { told: 'approved' }), b = await x.person('Omar', 'not_selected', { told: DAY }), c = await x.person('Lina', 'submitted');
    expect((await send({ audience: 'not_selected', people: [`${a.id}:`, `${b.id}:`], confirm: 2 })).body.error).toContain('not been told');
    expect((await send({ audience: 'not_selected', people: [`${b.id}:`], confirm: 1 })).status).toBe(200);
    expect((await send({ audience: 'selected', people: [`${b.id}:`], confirm: 1 })).status).toBe(409);
    expect((await send({ audience: 'review', people: [`${c.id}:`], confirm: 1 })).status).toBe(200);
    await x.db.update(applySubmissions).set({ status: 'not_selected' }).where(eq(applySubmissions.id, c.id));
    await processQueue(x.db, x.cfg, soon());
    expect(x.sent.map((m) => m.to)).toEqual(['omar@example.org']);
  });
  it('refuses an unfilled place and people of another call', async () => {
    const a = await x.person('Amina', 'submitted');
    expect((await send({ people: [`${a.id}:`], confirm: 1, variants: x.text({ body: 'We meet on [date] in the hall.' }) })).status).toBe(422);
    expect((await send({ people: ['00000000-0000-4000-8000-000000000000:'], confirm: 1 })).status).toBe(409);
  });
});

describe('answers', () => {
  const ask = async (p: { id: string }, question = 'coming', o: Record<string, unknown> = {}) => { const r = await send({ audience: question === 'coming' ? 'selected' : 'waitlisted', people: [`${p.id}:`], question, confirm: 1, ...o }); expect(r.status, JSON.stringify(r.body)).toBe(200); await processQueue(x.db, x.cfg, soon()); return x.sent.at(-1)!.html!; };
  it('opening the link records nothing; pressing the button does, and it can be changed', async () => {
    const a = await x.person('Amina', 'selected', { told: DAY, lang: 'fr' }), path = link(await ask(a));
    const g = await page(`${path}?a=yes`);
    expect(g.status).toBe(200); expect(g.headers.get('cache-control')).toBe('no-store'); expect(await g.text()).toContain('lang="fr"');
    expect((await x.db.select().from(applyMessages))[0].answer).toBeNull();
    expect((await press(path, 'maybe')).status).toBe(422);
    expect((await press(path, 'yes')).status).toBe(200);
    expect((await x.mgr.get(x.base)).body.coming).toMatchObject({ yes: 1, no: 0 });
    expect((await x.db.select().from(applyAttendees).where(eq(applyAttendees.submissionId, a.id)))[0].rsvp).toBe('coming');
    await press(path, 'no');
    const r = (await x.mgr.get(x.base)).body; expect(r.coming).toMatchObject({ yes: 0, no: 1 }); expect(r.freePlaces).toBe(1);
  });
  it('is refused with a changed link, after the last day, and once the person left the group', async () => {
    const a = await x.person('Amina', 'selected', { told: DAY }), path = link(await ask(a, 'coming', { answerBy: local(3 * DAY) }));
    expect((await page(path.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).status).toBe(404);
    await x.db.update(applyMessages).set({ answerBy: new Date(Date.now() - HOUR) });
    await press(path, 'yes'); expect((await x.db.select().from(applyMessages))[0].answer).toBeNull();
    await x.db.update(applyMessages).set({ answerBy: null }); await x.db.update(applySubmissions).set({ status: 'withdrawn' });
    await press(path, 'yes'); expect((await x.db.select().from(applyMessages))[0].answer).toBeNull();
  });
  it('asks “coming” only to selected people and offers places only to the waiting list; accepting changes no decision', async () => {
    const a = await x.person('Amina', 'selected', { told: DAY }), w = await x.person('Lina', 'waitlisted', { told: DAY });
    expect((await send({ people: [`${w.id}:`], question: 'coming', confirm: 1 })).status).toBe(422);
    expect((await send({ people: [`${a.id}:`], question: 'place', confirm: 1 })).status).toBe(422);
    await press(link(await ask(w, 'place')), 'yes');
    const r = (await x.mgr.get(x.base)).body; expect(r.offers.accepted).toHaveLength(1);
    expect((await x.db.select().from(applySubmissions).where(eq(applySubmissions.id, w.id)))[0].status).toBe('waitlisted');
  });
  it('staff can note an answer given by phone; no name or address goes to the audit log', async () => {
    const a = await x.person('Amina', 'selected', { told: DAY });
    expect((await x.mgr.post(`${x.base}/answer`, { who: `${a.id}:`, question: 'coming', answer: 'yes' })).status).toBe(200);
    expect((await x.mgr.get(x.base)).body.coming.yes).toBe(1);
    expect(JSON.stringify(await x.db.select().from(auditLog))).not.toMatch(/Amina|amina@/);
  });
  it('an answer noted before the question leaves stops that email and is kept', async () => {
    const a = await x.person('Amina', 'selected', { told: DAY }), n = x.sent.length; await send({ people: [`${a.id}:`], question: 'coming', confirm: 1 });
    expect((await x.mgr.post(`${x.base}/answer`, { who: `${a.id}:`, question: 'coming', answer: 'no' })).status).toBe(200);
    await processQueue(x.db, x.cfg, new Date(Date.now() + 11 * 60_000)); expect(x.sent).toHaveLength(n);
    expect((await x.mgr.get(`${x.base}/people`)).body.people[0]).toMatchObject({ coming: 'no', emails: 0 });
  });
  it('previews show the buttons with a link that opens nothing', async () => {
    const a = await x.person('Amina', 'selected', { told: DAY });
    const p = (await x.mgr.post(`${x.base}/preview`, { who: `${a.id}:`, subject: 'Hi {{applicant_name}}', body: 'Text for {{applicant_name}}.', question: 'coming' })).body;
    expect(p.subject).toBe('Hi Amina'); expect(p.html).toContain('their-own-link'); expect((await page('/checkin/v1/a/their-own-link')).status).toBe(404);
  });
});

it('migration 0060 can be undone by hand and applied again', async () => {
  const run = async (f: string) => { for (const q of readFileSync(new URL(f, import.meta.url), 'utf8').split('--> statement-breakpoint').join('\n').split(/;\s*(?:\n|$)/).map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter((s) => s && !/^(begin|commit)$/i.test(s))) await x.db.execute(sql.raw(q)); };
  await run('../drizzle/recovery/0060_communication_centre_down.sql');
  await expect(x.db.execute(sql.raw('select 1 from apply_threads'))).rejects.toThrow();
  await run('../drizzle/0060_communication_centre.sql');
  const p = await x.person('Amina', 'submitted');
  expect((await send({ people: [`${p.id}:`], confirm: 1 })).status).toBe(200);
  void and;
});
