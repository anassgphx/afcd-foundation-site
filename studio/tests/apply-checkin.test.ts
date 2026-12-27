// AFCD Apply → event check-in: the check-in email 48 hours before, the personal page, guests, scanning at the door, self
// check-in and the attendance download. All data is fake; no email leaves the test (the sender is replaced).
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client, ORIGIN } from './helpers.ts';
import { applyAttendees, applyFormVersions, applySubmissions, auditLog, users } from '../src/server/db/schema.ts';
import { setSender, saveMailSettings, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { compose } from '../src/server/modules/settings/email-layout.ts';
import { runCheckins, tokenFrom } from '../src/server/modules/apply/checkin.ts';
import { utcToLocal } from '../src/server/modules/apply/time.ts';
import { BUILT_IN } from '../src/server/modules/apply/messages.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { setSender(null); await h?.close(); h = undefined; });
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const HOUR = 3600_000, TZ = 'Africa/Casablanca';
type Person = { id: string; kind: string; name: string; email: string; status: string; rsvp: string; arrival: string; invitedAt: string | null; remindedAt: string | null; checkedInAt: string | null; checkInVia: string | null; approval: string };

describe('apply: event check-in', () => {
  let sent: SendInput[], id: string, mgr: Awaited<ReturnType<typeof client>>, viewer: Awaited<ReturnType<typeof client>>;
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'door@afcd.test', 'application_viewer');
    sent = []; setSender(async (_s, m) => { sent.push(m); return { messageId: `<fake-${sent.length}@example.org>` }; });
    mgr = await client(h.app, 'mgr@afcd.test'); viewer = await client(h.app, 'door@afcd.test');
    const [u] = await h.db.select().from(users).where(eq(users.email, 'mgr@afcd.test'));
    await saveMailSettings(h.db, h.cfg, { id: u.id, email: u.email }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' });
    id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    const form = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: form.rev });
    const [v] = await h.db.select().from(applyFormVersions).where(eq(applyFormVersions.callId, id));
    const app = (i: number, name: string, email: string, status: string, lang = 'en') => ({ callId: id, versionId: v.id, reference: `AFCD-2099-001-000${i}`, idempotencyKey: `checkin-test-${i}-0123456789`, lang,
      answers: { motivation: 'Distinctive answer 4471' }, applicantName: name, applicantEmail: email, status: status as never, eligibilityAuto: { result: 'not_assessed' as const, reasons: [], rules: [], formVersion: 1 } });
    await h.db.insert(applySubmissions).values([app(1, 'Amina Example', 'Amina@example.org', 'selected', 'fr'), app(2, 'Youssef Example', 'youssef@example.org', 'selected'),
      app(3, 'Not Chosen', 'no@example.org', 'not_selected'), app(4, 'Waiting Person', 'wait@example.org', 'waitlisted'), app(5, 'Sara Example', 'sara@example.org', 'selected', 'ar')]);
  });

  /** The event `hours` from now, in the call's time zone. */
  const setEvent = async (hours: number, extra: Record<string, unknown> = {}) => {
    const local = utcToLocal(new Date(Date.now() + hours * HOUR), TZ);
    // the older set-up (automatic sending, staff scan personal codes) unless a test says otherwise
    return mgr.put(`/apply/calls/${id}/checkin/event`, { date: local.slice(0, 10), time: local.slice(11), venue: 'Hotel Example', address: '1 Example Avenue, Marrakech', autoSend: true, selfCheckIn: false, ...extra });
  };
  it('by default sends nothing by itself, and tells people to scan the venue’s code (no personal QR code)', async () => {
    const local = utcToLocal(new Date(Date.now() + 30 * HOUR), TZ);
    expect((await mgr.put(`/apply/calls/${id}/checkin/event`, { date: local.slice(0, 10), time: local.slice(11), venue: 'Hotel Example', address: '1 Example Avenue, Marrakech' })).status).toBe(200);
    expect((await view()).event).toMatchObject({ autoSend: false, selfCheckIn: true });
    expect(await runCheckins(h!.db, h!.cfg)).toEqual({ sent: 0, failed: 0 });              // inside the 48 hours, still nothing
    expect(sent).toHaveLength(0);
    expect((await mgr.post(`/apply/calls/${id}/checkin/send`, { all: true })).body.queued).toBe(3);
    await runCheckins(h!.db, h!.cfg);
    const en = sent.find((m) => m.to === 'youssef@example.org')!, fr = sent.find((m) => m.to === 'amina@example.org')!;
    expect(en.text).toContain('scan the QR code you will find there'); expect(en.text).not.toContain('Your QR code is below');
    expect(BUILT_IN.checkin_invite.en.button).toBe('Confirm my attendance'); expect(en.html).not.toContain('/checkin/v1/qr/');
    expect(fr.text).toContain('enregistrez-vous à l’accueil'); expect(BUILT_IN.checkin_invite.fr.button).toBe('Confirmer ma présence');
    const pg = await page(`/checkin/v1/p/${await tokenOf('youssef@example.org')}?lang=en`);
    expect(pg.text).toContain('At the welcome desk'); expect(pg.text).not.toContain('<svg');
  });
  const view = async (as = mgr) => (await as.get(`/apply/calls/${id}/checkin`)).body as { event: any; counts: Record<string, number>; people: Person[]; blocked: string | null };
  const who = async (email: string) => (await view()).people.find((p) => p.email === email)!;
  const tokenOf = async (email: string) => (await h!.db.select().from(applyAttendees).where(eq(applyAttendees.email, email)))[0].token;
  const page = async (path: string, form?: Record<string, string>) => {
    const r = await h!.app.request(path, form ? { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() } : {});
    return { status: r.status, text: await r.text(), robots: r.headers.get('x-robots-tag') };
  };

  it('lists only the selected participants and sends the check-in email once, 48 hours before, in each person’s language', async () => {
    expect((await view()).event).toBeNull();
    expect((await setEvent(100)).status).toBe(200);
    const v = await view();
    expect(v.people.map((p) => p.email).sort()).toEqual(['amina@example.org', 'sara@example.org', 'youssef@example.org']);
    expect(v.counts).toMatchObject({ expected: 3, participants: 3, guests: 0, emailed: 0, notSent: 3, arrived: 0 });
    expect(v.people.every((p) => p.status === 'not_sent')).toBe(true);
    expect(v.event.phase).toBe('before');
    // 100 hours before: nothing yet; inside the 48 hours: the email goes out, once
    expect(await runCheckins(h!.db, h!.cfg)).toEqual({ sent: 0, failed: 0 });
    const inWindow = new Date(Date.now() + 60 * HOUR);
    expect(await runCheckins(h!.db, h!.cfg, inWindow)).toEqual({ sent: 3, failed: 0 });
    expect(await runCheckins(h!.db, h!.cfg, new Date(inWindow.getTime() + 60_000))).toEqual({ sent: 0, failed: 0 });
    expect(sent).toHaveLength(3);
    const fr = sent.find((m) => m.to === 'amina@example.org')!, ar = sent.find((m) => m.to === 'sara@example.org')!;
    expect(fr.subject).toMatch(/^Enregistrement pour Youth Programme 2099/); expect(ar.subject).toMatch(/^تسجيل الحضور/);
    expect(fr.text).toContain('Hotel Example'); expect(fr.text).not.toContain('{{'); expect(fr.text).not.toContain('Distinctive answer');
    expect(fr.text).toContain(`${ORIGIN}/checkin/v1/p/${await tokenOf('amina@example.org')}`);
    expect((await who('amina@example.org')).status).toBe('no_reply');
    const log = (await h!.db.select().from(auditLog)).filter((x) => x.action.startsWith('apply.checkin')).map((x) => `${x.summary}${JSON.stringify(x.meta)}`).join('\n');
    expect(log).toContain('automatic'); expect(log).not.toContain('example.org');
  });

  it('puts the QR code picture in the email when the address is https', async () => {
    const m = await compose(h!.db, { subject: 'S', body: 'Body', image: { url: 'https://studio.example.org/checkin/v1/qr/abc.png', alt: 'Code', width: 180, caption: 'Show this code' } });
    expect(m.html).toContain('src="https://studio.example.org/checkin/v1/qr/abc.png"'); expect(m.html).toContain('Show this code');
    const bad = await compose(h!.db, { subject: 'S', body: 'Body', image: { url: 'javascript:alert(1)', alt: 'x', width: 10 } });
    expect(bad.html).not.toContain('javascript:');
  });

  it('opens the personal page without changing anything, saves the answer, and closes at the start', async () => {
    await setEvent(30);
    expect((await mgr.post(`/apply/calls/${id}/checkin/send`, { all: true })).body).toEqual({ queued: 3, skipped: 0 });
    expect((await mgr.post(`/apply/calls/${id}/checkin/send`, { all: true })).body.queued).toBe(0);   // pressed twice
    await runCheckins(h!.db, h!.cfg);
    const t = await tokenOf('youssef@example.org');
    const g = await page(`/checkin/v1/p/${t}`);
    expect(g.status).toBe(200); expect(g.robots).toContain('noindex'); expect(g.text).toContain('Hotel Example'); expect(g.text).toContain('<svg');
    expect(g.text).not.toContain('amina@example.org'); expect(g.text).not.toContain('Distinctive answer');
    expect((await who('youssef@example.org')).rsvp).toBe('pending');
    const p = await page(`/checkin/v1/p/${t}`, { answer: 'coming', arrival: '09:15', lang: 'en' });
    expect(p.text).toContain('your answer is saved'); expect(p.text).toContain('09:15');
    expect(await who('youssef@example.org')).toMatchObject({ rsvp: 'coming', arrival: '09:15', status: 'coming' });
    // the page after the answer stays in the language of the form that was sent (here French for an English-speaking person)
    const fr = await page(`/checkin/v1/p/${t}`, { answer: 'coming', arrival: '09:15', lang: 'fr' });
    expect(fr.text).toContain('Merci, votre réponse est enregistrée'); expect(fr.text).toContain('Bonjour'); expect(fr.text).not.toContain('Hello');
    await page(`/checkin/v1/p/${await tokenOf('sara@example.org')}`, { answer: 'not_coming', lang: 'ar' });
    expect((await view()).counts).toMatchObject({ coming: 1, notComing: 1, noReply: 1 });
    // the QR picture exists only for real, expected people
    const png = await h!.app.request(`/checkin/v1/qr/${t}.png`);
    expect(png.status).toBe(200); expect(png.headers.get('content-type')).toBe('image/png');
    expect((await h!.app.request('/checkin/v1/qr/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.png')).status).toBe(404);
    expect((await page('/checkin/v1/p/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(404);
    // after the start, answers can no longer change
    await setEvent(-1);
    const late = await page(`/checkin/v1/p/${t}`, { answer: 'not_coming', lang: 'en' });
    expect(late.text).toContain('event has started'); expect((await who('youssef@example.org')).rsvp).toBe('coming');
  });

  it('reminds only people who have not answered, once, and never after the start', async () => {
    await setEvent(30);
    await mgr.post(`/apply/calls/${id}/checkin/send`, { all: true }); await runCheckins(h!.db, h!.cfg);
    await page(`/checkin/v1/p/${await tokenOf('youssef@example.org')}`, { answer: 'coming', lang: 'en' });
    expect((await viewer.post(`/apply/calls/${id}/checkin/remind`, { all: true })).status).toBe(403);
    expect((await mgr.post(`/apply/calls/${id}/checkin/remind`, { all: true })).body).toEqual({ queued: 2, skipped: 0 });
    expect(await runCheckins(h!.db, h!.cfg)).toEqual({ sent: 2, failed: 0 });
    expect(sent.slice(3).map((m) => m.to).sort()).toEqual(['amina@example.org', 'sara@example.org']);
    expect(sent.slice(3).every((m) => /^(Rappel|تذكير)/.test(m.subject))).toBe(true);
    expect((await mgr.post(`/apply/calls/${id}/checkin/remind`, { all: true })).body.queued).toBe(0);
    await setEvent(-1);
    expect((await mgr.post(`/apply/calls/${id}/checkin/remind`, { all: true })).status).toBe(409);
  });

  it('takes guest registrations only through the private link, with approval, a limit and no duplicates', async () => {
    await setEvent(100);
    const path = ((await view()).event.links.guest as string).replace(ORIGIN, '');
    expect((await page(path)).text).toContain('not open');                         // closed until staff open it
    await setEvent(100, { guestsOpen: true, guestsApprove: true, guestsLimit: 2 });
    const form = await page(path);
    expect(form.status).toBe(200); expect(form.text).toContain('name="email"');
    expect((await page(path, { name: 'Guest One', email: 'Guest1@example.org', phone: '+212600000000', organization: 'Partner Org', lang: 'en' })).text).toContain('registration is received');
    expect((await page(path, { name: 'Guest One', email: 'guest1@example.org', lang: 'en' })).text).toContain('already registered');
    expect((await page(path, { name: 'X', email: 'bad', lang: 'en' })).text).toContain('Write your full name');
    expect((await page(path, { name: 'Robot', email: 'robot@example.org', website: 'http://spam.example', lang: 'en' })).text).toContain('registration is received');
    expect((await view()).people.some((p) => p.email === 'robot@example.org')).toBe(false);
    await page(path, { name: 'Guest Two', email: 'guest2@example.org', lang: 'fr' });
    expect((await page(path)).text).toContain('guest list is full');
    const g1 = await who('guest1@example.org');
    expect(g1).toMatchObject({ kind: 'guest', approval: 'pending', status: 'pending_approval' });
    expect((await view()).counts).toMatchObject({ expected: 3, pendingGuests: 2 });
    // a guest waiting for approval gets nothing and has no working code
    expect((await h!.app.request(`/checkin/v1/qr/${await tokenOf('guest1@example.org')}.png`)).status).toBe(404);
    expect(await runCheckins(h!.db, h!.cfg, new Date(Date.now() + 60 * HOUR))).toEqual({ sent: 3, failed: 0 });
    expect(sent.some((m) => m.to === 'guest1@example.org')).toBe(false);
    expect((await viewer.post(`/apply/calls/${id}/checkin/guests/decide`, { ids: [g1.id], approval: 'approved' })).status).toBe(403);
    expect((await mgr.post(`/apply/calls/${id}/checkin/guests/decide`, { ids: [g1.id], approval: 'approved' })).body.changed).toBe(1);
    expect(await runCheckins(h!.db, h!.cfg, new Date(Date.now() + 61 * HOUR))).toEqual({ sent: 1, failed: 0 });
    expect(sent.at(-1)!.to).toBe('guest1@example.org');
    expect((await who('guest1@example.org')).status).toBe('coming');
    // staff add a guest directly, and remove one
    expect((await mgr.post(`/apply/calls/${id}/checkin/guests`, { name: 'Invited Speaker', email: 'speaker@example.org', organization: 'University' })).status).toBe(201);
    expect((await mgr.post(`/apply/calls/${id}/checkin/guests`, { name: 'Again', email: 'speaker@example.org' })).status).toBe(409);
    expect((await mgr.post(`/apply/calls/${id}/checkin/guests`, { name: 'Amina', email: 'amina@example.org' })).status).toBe(409);
    expect((await mgr.raw('DELETE', `/apply/calls/${id}/checkin/guests/${(await who('guest2@example.org')).id}`)).status).toBe(200);
    // a new link: the old one stops working
    await mgr.post(`/apply/calls/${id}/checkin/links/guest`, {});
    expect((await page(path)).status).toBe(404);
  });

  it('a guest who is later selected becomes that participant (one row)', async () => {
    await setEvent(100, { guestsOpen: true, guestsApprove: false });
    const path = ((await view()).event.links.guest as string).replace(ORIGIN, '');
    expect((await page(path, { name: 'Will Be Chosen', email: 'wait@example.org', lang: 'en' })).text).toContain('You’re registered');
    expect((await who('wait@example.org')).kind).toBe('guest');
    await h!.db.update(applySubmissions).set({ status: 'selected' }).where(eq(applySubmissions.reference, 'AFCD-2099-001-0004'));
    const p = (await view()).people.filter((x) => x.email === 'wait@example.org');
    expect(p).toHaveLength(1); expect(p[0].kind).toBe('participant');
  });

  it('checks people in at the door by QR code or in the list, flags problems, and undoes', async () => {
    await setEvent(2);
    const other = (await mgr.post('/apply/calls', { title: 'Other Call 2099', slug: 'other-2099', summary: 'Another.', description: DESC, eligibility: ['Anyone'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
    await view();
    const t = await tokenOf('amina@example.org');
    const scan = (code: string, as = viewer, call = id) => as.post(`/apply/calls/${call}/checkin/scan`, { code });
    expect((await scan(`${ORIGIN}/checkin/v1/p/${t}`)).body).toMatchObject({ result: 'ok', person: { name: 'Amina Example', kind: 'participant' } });
    expect((await scan(t)).body.result).toBe('already');
    expect((await scan('https://example.org/something-else')).body.result).toBe('unknown');
    expect((await scan(t, mgr, other)).body.result).toBe('other_event');
    expect(await who('amina@example.org')).toMatchObject({ checkInVia: 'scan' });
    expect((await view()).counts.arrived).toBe(1);
    // someone no longer selected is flagged, not checked in
    await h!.db.update(applySubmissions).set({ status: 'withdrawn' }).where(eq(applySubmissions.reference, 'AFCD-2099-001-0002'));
    expect((await scan(await tokenOf('youssef@example.org'))).body.result).toBe('not_selected');
    // ticked in the list, and undone
    const sara = await who('sara@example.org');
    expect((await viewer.put(`/apply/calls/${id}/checkin/people/${sara.id}`, { arrived: true })).status).toBe(200);
    expect(await who('sara@example.org')).toMatchObject({ checkInVia: 'list' });
    await viewer.put(`/apply/calls/${id}/checkin/people/${sara.id}`, { arrived: false });
    expect((await who('sara@example.org')).checkedInAt).toBeNull();
    expect(tokenFrom(`${ORIGIN}/checkin/v1/p/${t}?lang=fr`)).toBe(t);
  });

  it('lets people check themselves in at the venue on the event day only, when staff turn it on', async () => {
    await setEvent(1);
    const path = ((await view()).event.links.venue as string).replace(ORIGIN, '');
    expect((await page(path, { email: 'amina@example.org', lang: 'en' })).text).toContain('not open');
    const today = utcToLocal(new Date(Date.now() + HOUR), TZ).slice(0, 10) === utcToLocal(new Date(), TZ).slice(0, 10);
    await setEvent(today ? 1 : 2, { selfCheckIn: true });
    if (!today) return;                                                             // run just before midnight: the event is tomorrow
    expect((await page(path, { email: 'nobody@example.org', lang: 'en' })).text).toContain('could not find');
    expect((await page(path, { email: 'Amina@Example.org', lang: 'en' })).text).toContain('Welcome, Amina!');
    expect((await page(path, { email: 'amina@example.org', lang: 'en' })).text).toContain('already checked in');
    expect(await who('amina@example.org')).toMatchObject({ checkInVia: 'self' });
    await setEvent(72, { selfCheckIn: true });
    expect((await page(path, { email: 'sara@example.org', lang: 'en' })).text).toContain('opens on the day');
  });

  it('a whole room on one Wi-Fi can check in; only guessing emails is stopped', async () => {
    const today = utcToLocal(new Date(Date.now() + HOUR), TZ).slice(0, 10) === utcToLocal(new Date(), TZ).slice(0, 10);
    if (!today) return;                                                             // run just before midnight: the event is tomorrow
    await setEvent(1, { selfCheckIn: true });
    const path = ((await view()).event.links.venue as string).replace(ORIGIN, '');
    await h!.db.insert(applyAttendees).values(Array.from({ length: 40 }, (_, i) => ({ callId: id, kind: 'guest' as const, name: `Guest ${i}`, email: `room${i}@example.org`, approval: 'approved' as const, token: `room-token-${i}-0123456789abcdef` })));
    for (let i = 0; i < 40; i++) expect((await page(path, { email: `room${i}@example.org`, lang: 'en' })).text).toContain('Welcome, Guest!');
    for (let i = 0; i < 60; i++) expect((await page(path, { email: `guess${i}@example.org`, lang: 'en' })).text).toContain('could not find');
    for (const email of ['guess60@example.org', 'amina@example.org']) expect((await page(path, { email, lang: 'en' })).text).toContain('Too many tries');   // the answer no longer tells who is on the list
    const other = await h!.app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'x-forwarded-for': '203.0.113.9' }, body: 'email=amina%40example.org&lang=en' });
    expect(await other.text()).toContain('Welcome, Amina!');
  });

  it('downloads the attendance list (managers only) and records it', async () => {
    await setEvent(2);
    await view();
    await viewer.post(`/apply/calls/${id}/checkin/scan`, { code: await tokenOf('youssef@example.org') });
    expect((await viewer.post(`/apply/calls/${id}/checkin/export`, { which: 'arrived' })).status).toBe(403);
    const r = await h!.app.request(`/studio/api/apply/calls/${id}/checkin/export`, { method: 'POST', headers: { Cookie: mgr.cookie, Origin: ORIGIN, 'X-CSRF-Token': mgr.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ which: 'arrived' }) });
    expect(r.status).toBe(200); expect(r.headers.get('content-disposition')).toContain('arrived.xlsx');
    expect((await r.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    const log = await h!.db.select().from(auditLog).where(eq(auditLog.action, 'apply.checkin.export'));
    expect(log).toHaveLength(1); expect(log[0].summary).toContain('1 person');
  });

  it('uses the call’s own check-in text, and keeps the personal link out of the subject', async () => {
    await setEvent(30);
    const tpl = (await mgr.get(`/apply/email-templates?call=${id}`)).body.templates.find((t: { key: string }) => t.key === 'checkin_invite');
    expect(tpl.group).toBe('event'); expect(Object.keys(tpl.variables)).toContain('checkin_link');
    const en = { subject: 'Your place at {{venue}}', heading: 'Welcome', body: 'Hello {{applicant_name}}, see you on {{event_date}} at {{event_time}}. {{checkin_link}}', button: 'Open' };
    expect((await mgr.put(`/apply/email-templates/checkin_invite?call=${id}`, { variants: { en: { ...en, subject: 'Link {{checkin_link}}' } }, rev: 0 })).status).toBe(422);
    expect((await mgr.put(`/apply/email-templates/checkin_invite?call=${id}`, { variants: { en }, rev: 0 })).status).toBe(200);
    const prev = (await mgr.get(`/apply/calls/${id}/checkin/preview?kind=invite&lang=en`)).body;
    expect(prev.subject).toBe('Your place at Hotel Example');
    await mgr.post(`/apply/calls/${id}/checkin/send`, { all: true }); await runCheckins(h!.db, h!.cfg);
    expect(sent.find((m) => m.to === 'youssef@example.org')!.subject).toBe('Your place at Hotel Example');
  });
});
