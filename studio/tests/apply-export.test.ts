// AFCD Apply → the Applicants tab's Export screen: live counts, the designed Excel workbook and the PDF's content.
// Who may export, what is never exported, and that each export is recorded. Fake data only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { inflateRawSync } from 'node:zlib';
import { addUser, client, makeApp } from './helpers.ts';
import { twoPrograms } from './security/fixtures.ts';
import { applyFormVersions, applySubmissions, auditLog } from '../src/server/db/schema.ts';
import { exportHtml, type PdfData } from '../src/admin/apply/exportPdf.ts';
import { buildFilter } from '../src/admin/apply/ExportStudio.tsx';

let h: Awaited<ReturnType<typeof makeApp>>, mgr: Awaited<ReturnType<typeof client>>, callId = '';
const KEYS = ['$reference', '$name', '$email', '$team', '$status', '$eligibility', '$score', '$submitted', 'city', 'age', 'motivation', 'availability'];
const EVIL = '=HYPERLINK("http://evil.example","click")', XSS = '<img src=x onerror=alert(1)>';

function unzip(buf: Buffer) {
  const out = new Map<string, string>(); let p = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const n = buf.readUInt16LE(p + 10); p = buf.readUInt32LE(p + 16);
  for (let i = 0; i < n; i++) {
    const size = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
    const lo = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    out.set(buf.subarray(p + 46, p + 46 + nl).toString(), inflateRawSync(buf.subarray(lo, lo + size)).toString()); p += 46 + nl + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}
const send = (who: typeof mgr, body: unknown, path = 'export') => h.app.request(`/studio/api/apply/calls/${callId}/${path}`, { method: 'POST',
  headers: { Cookie: who.cookie, Origin: 'http://localhost:4400', 'X-CSRF-Token': who.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const preview = async (body: object) => { const r = await send(mgr, { keys: KEYS, ...body }, 'export/preview'); return { status: r.status, body: await r.json() as any }; };
const excel = async (body: object) => { const r = await send(mgr, { keys: KEYS, format: 'xlsx', ...body }); expect(r.status).toBe(200); return unzip(Buffer.from(await r.arrayBuffer())); };

beforeAll(async () => {
  h = await makeApp();
  await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'view@afcd.test', 'application_viewer');
  mgr = await client(h.app, 'mgr@afcd.test');
  callId = (await mgr.post('/apply/calls', { title: 'Export call', slug: 'export-2099', summary: 'A programme.', description: 'Young people join a twelve-week programme on climate action and plan a local project with mentors every Saturday.', eligibility: ['Aged 18 to 30'],
    opensLocal: '2026-01-01T09:00', closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
  const form = (await mgr.post(`/apply/calls/${callId}/form`, { template: 'youth_program' })).body.form;
  await mgr.post(`/apply/calls/${callId}/form/publish`, { rev: form.rev });
  const [v] = await h.db.select().from(applyFormVersions).where(eq(applyFormVersions.callId, callId));
  // the availability question is marked sensitive
  const def = structuredClone(v.definition) as any; for (const p of def.pages) for (const f of p.fields) if (f.id === 'availability') f.private = true;
  await h.db.update(applyFormVersions).set({ definition: def }).where(eq(applyFormVersions.id, v.id));
  const ST = ['selected', 'selected', 'not_selected', 'waitlisted', 'withdrawn', 'submitted'];
  await h.db.insert(applySubmissions).values(ST.map((status, i) => ({ callId, versionId: v.id, reference: `T-${i}`, idempotencyKey: `export-test-${i}-0123456789`, lang: i === 1 ? 'ar' : 'en',
    applicantName: i === 1 ? 'سارة اختبار' : i === 2 ? XSS : `Test ${i}`, applicantEmail: `t${i}@example.org`, status: status as never, eligibility: (i < 4 ? 'eligible' : 'ineligible') as never, scoreBp: i < 3 ? 9000 - i * 1000 : null,
    team: i === 0 ? [{ name: 'Second Person', email: 'second@example.org', phone: '0600000000', age: '22' }] as never : [], submittedAt: new Date(Date.UTC(2026, 10, 1 + i, 12)),
    answers: { city: i < 3 ? 'Marrakech' : 'Rabat', age: 20 + i, motivation: i === 0 ? EVIL : 'Because it matters. '.repeat(20), availability: ['saturday'] }, eligibilityAuto: { result: 'eligible' as const, reasons: [], rules: [], formVersion: 1 } })));
  // one in the bin: never counted, never exported
  await h.db.insert(applySubmissions).values({ callId, versionId: v.id, reference: 'T-BIN', idempotencyKey: 'export-test-bin-0123456789', applicantName: 'Deleted Person', applicantEmail: 'bin@example.org', answers: {}, deletedAt: new Date(), eligibilityAuto: { result: 'eligible' as const, reasons: [], rules: [], formVersion: 1 } });
});
afterAll(async () => { await h.close(); });

describe('apply: export screen', () => {
  it('counts each quick filter with the others kept, and previews the first rows', async () => {
    const all = (await preview({})).body;
    expect(all).toMatchObject({ total: 6, everyone: 6, people: 7, team: { team: 1, individual: 5 } });
    const r = (await preview({ filter: { all: [{ key: '$status', op: 'is_any', value: ['selected'] }, { key: '$eligibility', op: 'is_any', value: ['eligible'] }] } })).body;
    expect(r.total).toBe(2);
    expect(r.status).toEqual({ selected: 2, not_selected: 1, waitlisted: 1 });       // stage choices ignore the stage condition, not the others
    expect(r.eligibility).toEqual({ eligible: 2 });
    expect((await preview({ team: 'team' })).body).toMatchObject({ total: 1, team: { team: 1, individual: 5 } });
    expect((await preview({ filter: { all: [{ key: 'city', op: 'is', value: 'rabat' }, { key: '$score', op: 'gte', value: 1 }] } })).body.total).toBe(0);
    expect(JSON.stringify(all)).not.toMatch(/Deleted Person|saturday/i);
  });

  it('builds the filter the server understands from the screen’s choices', async () => {
    const quick = { statuses: ['selected'], eligibility: [], langs: ['ar'], team: '' as const, period: 'dates' as const, from: '2026-11-01', to: '2026-11-03', min: '50', max: '', q: '' };
    // the person's own filter keeps its three levels inside the screen's quick filters
    const filter = buildFilter(quick, { any: [{ key: 'city', op: 'is', value: 'Marrakech' }, { all: [{ any: [{ key: 'age', op: 'gt', value: 90 }] }] }] });
    expect(filter.all).toHaveLength(5);
    expect((await preview({ filter })).body.total).toBe(1);
    expect(buildFilter({ ...quick, statuses: [], langs: [], min: '', from: '' }, { all: [{ key: 'city', op: 'is', value: '' }] }).all).toEqual([{ key: '$submitted', op: 'before', value: '2026-11-04' }]);
  });

  it('writes a workbook: summary with charts and links, grouped headings, a sheet per stage, team members', async () => {
    const f = await excel({ split: '$status' });
    const wb = f.get('xl/workbook.xml')!;
    expect([...wb.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1])).toEqual(['Summary', 'Applications', 'New', 'Selected', 'Waitlisted', 'Not selected', 'Withdrawn', 'Team members']);
    const sum = f.get('xl/worksheets/sheet1.xml')!, list = f.get('xl/worksheets/sheet2.xml')!, rels = f.get('xl/worksheets/_rels/sheet2.xml.rels')!;
    expect(sum).toContain(`location="'Applications'!A1"`); expect(sum).toContain('<drawing r:id="rId1"/>');
    expect([...f.keys()].filter((k) => k.startsWith('xl/charts/')).length).toBeGreaterThanOrEqual(3);
    expect(list).toContain('xSplit="2"'); expect(list).toContain('<selection pane="bottomRight" activeCell="C5" sqref="C5"/>'); expect(list).toContain('<mergeCells'); expect(list).toContain('type="dataBar"'); expect(list).toContain('<autoFilter ref="A4:K10"/>');
    expect(rels).toContain(`/studio/apply/calls/${callId}/applicants?app=`); expect(rels).toContain('mailto:t0@example.org');
    expect(f.get('xl/worksheets/sheet8.xml')).toContain('Second Person');
    // the parts of a sheet have to be in the order the format sets, or Excel calls the file damaged
    const order = ['<sheetPr', '<sheetViews', '<sheetFormatPr', '<cols', '<sheetData', '<autoFilter', '<mergeCells', '<conditionalFormatting', '<hyperlinks', '<pageMargins', '<pageSetup', '<headerFooter', '<ignoredErrors'].map((t) => list.indexOf(t));
    expect(order.every((x) => x > 0)).toBe(true); expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('never exports sensitive answers, deleted applications or a live formula', async () => {
    const f = await excel({}); const everything = [...f.values()].join('');
    expect(everything).not.toMatch(/saturday|Deleted Person|T-BIN/i);
    expect(everything).not.toContain('<f>'); expect(everything).toContain('=HYPERLINK(&quot;http://evil.example&quot;');
    expect((await send(mgr, { keys: ['availability'], format: 'xlsx' })).status).toBe(422);
    expect((await send(mgr, { keys: KEYS, split: 'availability' })).status).toBe(422);
    expect((await send(mgr, { keys: KEYS, split: 'motivation' })).status).toBe(422);
    expect((await send(mgr, { keys: KEYS, filter: { all: [{ key: 'city', op: 'is', value: 'Nowhere' }] } })).status).toBe(422);
  });

  it('gives the PDF’s content, escaped, in both layouts, and records every export', async () => {
    const get = async (layout: string) => await (await send(mgr, { keys: KEYS, format: 'pdf', layout, split: '$eligibility', filter: { all: [{ key: 'city', op: 'is', value: 'Marrakech' }] } })).json() as PdfData;
    const d = await get('list'), full = await get('full');
    expect(d).toMatchObject({ total: 3, sensitiveLeftOut: true, said: 'Town or city is Marrakech' });
    expect(JSON.stringify(d)).not.toMatch(/saturday/i);
    const html = exportHtml(d);
    expect(html).toContain('landscape'); expect(html).toContain('سارة اختبار'); expect(html).not.toContain('<img src=x'); expect(html).toContain('&lt;img src=x');
    expect((exportHtml(full).match(/<section class="app">/g) ?? [])).toHaveLength(3); expect(exportHtml(full)).toContain('Second Person');
    const logs = (await h.db.select().from(auditLog).where(eq(auditLog.action, 'apply.submission.export'))).filter((l) => (l.meta as any).format === 'pdf');
    expect(logs).toHaveLength(2); expect(logs[0].meta).toMatchObject({ count: 3, filter: 'Town or city is Marrakech', sensitiveLeftOut: ['availability'] });
  });

  it('needs the export permission', async () => {
    const view = await client(h.app, 'view@afcd.test');
    expect((await send(view, { keys: KEYS })).status).toBe(403); expect((await send(view, { keys: KEYS }, 'export/preview')).status).toBe(403);
  });

  it('is refused outside the person’s programs', async () => {
    const t = await twoPrograms();
    try {
      const L = await t.as('lab@example.test');
      for (const p of ['export', 'export/preview']) { expect((await L.post(`/apply/calls/${t.eco}/${p}`, { keys: ['$name'] })).status).toBe(404); expect((await L.post(`/apply/calls/${t.lab}/${p}`, { keys: ['$name'] })).status).toBe(200); }
    } finally { await t.h.close(); }
  });
});
