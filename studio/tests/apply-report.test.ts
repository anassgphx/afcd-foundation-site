// AFCD Apply → a call's report (PDF, Word, Excel): one dataset over the Analytics filter and a date range, counts only
// unless applicants' answers are asked for (export permission, audited); the Excel workbook carries native charts.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { inflateRawSync } from 'node:zlib';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { makeApp, addUser, client } from './helpers.ts';
import { applyCalls, applySubmissions, auditLog, media, partnerProjects, partners, projects } from '../src/server/db/schema.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';

async function openCall(mgr: Awaited<ReturnType<typeof client>>, rev: Awaited<ReturnType<typeof client>>) {
  const r = await mgr.post('/apply/calls', { title: 'Report call', slug: 'report-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' });
  const id = r.body.id as string;
  const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
  await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
  await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' });
  await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
  await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' });
  await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
  return id;
}
async function apply(email: string, city: string, age: number, availability: string[]) {
  let token = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  token = (await req('POST', '/calls/report-2099/drafts', {})).body.token;
  await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: `Test ${email}`, email, city, age, motivation: `Motivation of ${email}. `.repeat(6), volunteered: age > 24, ...(age > 24 ? { volunteer_details: `Helped at a local association (${email}).` } : {}), availability, consent_privacy: true, consent_truth: true } });
  const r = await req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
  expect(r.status).toBe(200);
  return r.body.reference as string;
}
/** The files of a zip (an .xlsx), read with the central directory. */
function unzip(buf: Buffer) {
  const out = new Map<string, string>(); let p = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const n = buf.readUInt16LE(p + 10); p = buf.readUInt32LE(p + 16);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString(); const lo = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const data = buf.subarray(lo, lo + size); out.set(name, (method === 8 ? inflateRawSync(data) : data).toString()); p += 46 + nl + xl + cl;
  }
  return out;
}

describe('apply: call report', () => {
  beforeEach(async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'view@afcd.test', 'application_viewer');
  });

  it('builds the dataset over the filter and dates, keeps answers to people allowed to export, and audits it', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test'), view = await client(h!.app, 'view@afcd.test');
    const id = await openCall(mgr, rev);
    // empty: reads cleanly
    const empty = await mgr.raw('POST', `/apply/calls/${id}/report?format=pdf`, {});
    expect(empty.status).toBe(200);
    expect(empty.body.analytics.total).toBe(0); expect(empty.body.applicants).toEqual([]);
    const r1 = await apply('a@example.com', 'Marrakech', 22, ['saturday']); await apply('b@example.com', 'marrakech ', 27, ['saturday', 'sunday']); await apply('c@example.com', 'Ait Ourir', 30, ['sunday']);
    await h!.db.update(applySubmissions).set({ status: 'selected', scoreBp: 8250 }).where(eq(applySubmissions.reference, r1));

    const all = (await mgr.raw('POST', `/apply/calls/${id}/report?format=docx`, {})).body;
    expect(all.analytics.total).toBe(3); expect(all.call.reference).toMatch(/^AFCD-/);
    expect(all.analytics.questions.find((q: { key: string }) => q.key === 'city').top[0]).toEqual({ value: 'Marrakech', n: 2 });
    expect(JSON.stringify(all)).not.toContain('@example.com');
    // the Analytics filter and a date range narrow it
    const one = (await mgr.raw('POST', `/apply/calls/${id}/report`, { filter: { all: [{ key: 'city', op: 'is', value: 'Ait Ourir' }] } })).body;
    expect(one.analytics.total).toBe(1); expect(one.scope.filter).toContain('Ait Ourir');
    expect((await mgr.raw('POST', `/apply/calls/${id}/report`, { from: '2000-01-01', to: '2000-01-31' })).body.analytics.total).toBe(0);
    expect((await mgr.raw('POST', `/apply/calls/${id}/report`, { from: '2026-02-01', to: '2026-01-01' })).status).toBe(422);

    // applicants' answers: only with the export permission, and recorded as an export
    expect((await view.raw('POST', `/apply/calls/${id}/report`, { answers: true })).status).toBe(422);
    expect((await view.raw('POST', `/apply/calls/${id}/report`, {})).status).toBe(200);
    const withAnswers = (await mgr.raw('POST', `/apply/calls/${id}/report?format=pdf`, { answers: true })).body;
    expect(withAnswers.applicants).toHaveLength(3); expect(withAnswers.applicants[0].email).toBe('a@example.com');
    expect(withAnswers.written.find((w: { key: string }) => w.key === 'motivation').rows).toHaveLength(3);
    const logs = await h!.db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(logs.some((l) => l.action === 'apply.submission.export' && /with applicants’ answers/.test(l.summary))).toBe(true);
    expect(logs.filter((l) => l.action === 'apply.report').length).toBeGreaterThanOrEqual(3);
  });

  it('downloads an Excel workbook with native charts, and answers only when asked', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
    const id = await openCall(mgr, rev);
    await apply('a@example.com', 'Marrakech', 22, ['saturday']); await apply('b@example.com', 'Tahannaout', 27, ['sunday']);
    const get = async (b: unknown) => {
      const res = await h!.app.request(`/studio/api/apply/calls/${id}/report.xlsx`, { method: 'POST', headers: { Cookie: mgr.cookie, Origin: 'http://localhost:4400', 'X-CSRF-Token': mgr.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      expect(res.status).toBe(200); expect(res.headers.get('content-disposition')).toMatch(/report-.*\.xlsx/);
      return unzip(Buffer.from(await res.arrayBuffer()));
    };
    // the pop-up's cover preview
    const cover = await mgr.get(`/apply/calls/${id}/report`);
    expect(cover.body).toEqual({ title: 'Report call', reference: expect.stringMatching(/^AFCD-/), program: null, logo: null, poster: null, donors: [] });
    // the AFCD logo is on the Summary sheet when the site has it
    mkdirSync(join(h!.siteRoot, 'assets/brand'), { recursive: true });
    await sharp({ create: { width: 640, height: 133, channels: 4, background: '#fff' } }).png().toFile(join(h!.siteRoot, 'assets/brand/afcd-logo.png'));
    const z = await get({});
    expect([...z.keys()]).toContain('xl/media/logo1-1.png');
    expect(z.get('xl/worksheets/sheet1.xml')).toContain('<drawing r:id="rId1"/>');
    expect(z.get('xl/drawings/drawing1.xml')).toContain('descr="AFCD Foundation"');
    const book = z.get('xl/workbook.xml')!;
    for (const s of ['Summary', 'Daily intake', 'Stage', 'Eligibility', 'Language', 'Questions', 'About']) expect(book).toContain(`name="${s}"`);
    expect(book).not.toContain('name="Applications"');
    const charts = [...z.keys()].filter((k) => k.startsWith('xl/charts/chart'));
    expect(charts.length).toBeGreaterThan(5);
    expect(z.get('[Content_Types].xml')).toContain('/xl/charts/chart1.xml');
    expect(z.get(charts[0])).toContain('<c:numCache>');
    expect([...z.values()].join('')).not.toContain('@example.com');
    const z2 = await get({ answers: true });
    expect(z2.get('xl/workbook.xml')).toContain('name="Applications"');
    expect([...z2.values()].join('')).toContain('a@example.com');
    const logs = await h!.db.select().from(auditLog).where(and(eq(auditLog.entityId, id), eq(auditLog.action, 'apply.submission.export')));
    expect(logs.length).toBe(1);
  });

  it('puts the program’s poster and its own partners on the cover, and compares applied with selected', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
    const id = await openCall(mgr, rev), db = h!.db;
    const pic = async (key: string) => (await db.insert(media).values({ originalName: `${key}.png`, storageKey: key, mime: 'image/png', width: 900, height: 900, bytes: 10 }).returning())[0].id;
    const [p] = await db.insert(projects).values({ slug: 'prog', name: 'Green Hub', posterMediaId: await pic('poster1'), logoMediaId: await pic('logo1') }).returning();
    const add = async (name: string, linked: boolean) => { const [x] = await db.insert(partners).values({ slug: name.toLowerCase(), name, nameKey: name.toLowerCase(), scope: 'international', status: 'published', logoMediaId: await pic(`l${name}`) }).returning(); if (linked) await db.insert(partnerProjects).values({ partnerId: x.id, projectId: p.id }); return x.id; };
    const donor = await add('Embassy', true), other = await add('Union', false);
    await db.update(applyCalls).set({ projectId: p.id }).where(eq(applyCalls.id, id));
    const refs: string[] = [];
    for (let i = 0; i < 4; i++) refs.push(await apply(`p${i}@example.com`, i < 3 ? 'Marrakech' : 'Safi', i < 2 ? 22 : 29, i % 2 ? ['saturday'] : ['sunday']));
    for (const r of refs.slice(0, 2)) await db.update(applySubmissions).set({ status: 'selected', scoreBp: 8000 }).where(eq(applySubmissions.reference, r));
    await db.update(applySubmissions).set({ scoreBp: 10000 }).where(eq(applySubmissions.reference, refs[2]));
    // the first one selected is a team of two: it takes two places
    await db.update(applySubmissions).set({ team: [{ key: 't1', name: 'Mate', email: '', phone: '', age: '', source: 'form' }] }).where(eq(applySubmissions.reference, refs[0]));
    await db.update(applyCalls).set({ places: 3 }).where(eq(applyCalls.id, id));

    const cover = (await mgr.get(`/apply/calls/${id}/report`)).body;
    expect(cover.poster.url).toContain('poster1'); expect(cover.donors.map((x: { id: string }) => x.id)).toEqual([donor]);
    const d = (await mgr.raw('POST', `/apply/calls/${id}/report`, {})).body;
    expect(d.call.donors.map((x: { name: string }) => x.name)).toEqual(['Embassy']); expect(d.call.poster.url).toContain('poster1');
    expect((await mgr.raw('POST', `/apply/calls/${id}/report`, { donors: [] })).body.call.donors).toEqual([]);
    expect((await mgr.raw('POST', `/apply/calls/${id}/report`, { donors: [other] })).status).toBe(422);   // not a partner of this program
    // Excel: AFCD's logo and the donor's, not the program's
    mkdirSync(join(h!.siteRoot, 'assets/brand'), { recursive: true }); mkdirSync(h!.cfg.mediaDir, { recursive: true });
    const blank = () => sharp({ create: { width: 200, height: 100, channels: 4, background: '#fff' } });
    await blank().png().toFile(join(h!.siteRoot, 'assets/brand/afcd-logo.png'));
    for (const u of [d.call.donors[0].logo.url, d.call.programLogo.url]) await blank().webp().toFile(join(h!.cfg.mediaDir, u.split('/').pop()));
    const res = await h!.app.request(`/studio/api/apply/calls/${id}/report.xlsx`, { method: 'POST', headers: { Cookie: mgr.cookie, Origin: 'http://localhost:4400', 'X-CSRF-Token': mgr.csrf, 'Content-Type': 'application/json' }, body: '{}' });
    const z = unzip(Buffer.from(await res.arrayBuffer())); expect([...z.keys()].filter((k) => k.startsWith('xl/media/'))).toHaveLength(2);
    expect(z.get('xl/workbook.xml')).toContain('name="Applied and selected"'); expect(z.get('xl/drawings/drawing1.xml')).toContain('descr="Embassy"');
    // applied against selected, by age group; scores by step of ten, 100 in the last one
    const age = d.depth.splits.find((s: { profile: string }) => s.profile === 'age');
    expect(age.rows.map((r: { label: string; applied: number; selected: number }) => [r.label, r.applied, r.selected])).toEqual([['21 to 24', 2, 2], ['25 to 29', 2, 0]]);
    expect(d.depth.scores.bins.map((b: { n: number }) => b.n)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 2, 1]);
    expect([d.depth.selected, d.depth.people]).toEqual([2, { teams: 1, all: 5, selected: 3 }]);
    expect(d.findings[0]).toMatchObject({ key: 'places', title: '3 people selected for 3 places' }); expect(z.get('xl/worksheets/sheet1.xml')).toContain('Of 3 places, team members included');
    expect(d.depth.when.grid.flat().reduce((a: number, b: number) => a + b, 0)).toBe(4);
    // the short report never carries answers, even when asked for
    const short = (await mgr.raw('POST', `/apply/calls/${id}/report`, { length: 'short', answers: true })).body;
    expect(short.applicants).toEqual([]); expect(short.scope.answers).toBe(false); expect(JSON.stringify(short)).not.toContain('@example.com');
    // the Analytics tab: the same figures over its filter, and no advice for a part of the call
    const part = (await mgr.raw('POST', `/apply/calls/${id}/analytics/depth`, { filter: { all: [{ key: 'city', op: 'is', value: 'Safi' }] } })).body;
    expect(part.depth.total).toBe(1); expect(part.advice).toEqual([]);
    expect(JSON.stringify(part)).not.toContain('@example.com');
  });
});
