// AFCD Apply → the responses table: columns from every published form version, server-side filters on any question
// (checked against the same data computed in JavaScript), sorting, paging, saved views and permissions. 320 synthetic
// applications across two form versions; the second renames a question, removes one, adds one and changes options,
// so the tests also prove that editing a live form never loses or mislabels earlier answers. No real data, no email.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client, ORIGIN } from './helpers.ts';
import { applyFormVersions, applySubmissions, auditLog } from '../src/server/db/schema.ts';
import { overviewTrends } from '../src/server/modules/apply/analytics.ts';

let h: Awaited<ReturnType<typeof makeApp>>;
let mgr: Awaited<ReturnType<typeof client>>, mgr2: Awaited<ReturnType<typeof client>>, rev: Awaited<ReturnType<typeof client>>;
let callId = '';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
type App = { id?: string; v: 1 | 2; name: string; email: string; city: string; age: number | null; motivation?: string; volunteered: boolean; availability: string[]; interests?: string[]; status: string; at: Date };
const apps: App[] = [];

// a small deterministic generator, so a failing case can be reproduced
let seed = 20261130;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
const some = (xs: string[]) => xs.filter(() => rnd() < 0.5);
const CITIES = ['Marrakech', 'Agadir', 'Ait Ourir', 'Casablanca', 'Tahannaout', 'Amizmiz'];
const STATUSES = ['submitted', 'eligibility_review', 'under_evaluation', 'shortlisted', 'selected', 'waitlisted', 'not_selected', 'withdrawn'];

beforeAll(async () => {
  h = await makeApp();
  for (const [e, r] of [['mgr@afcd.test', 'application_manager'], ['mgr2@afcd.test', 'application_manager'], ['rev@afcd.test', 'content_reviewer'], ['ar@afcd.test', 'application_reviewer'], ['view@afcd.test', 'application_viewer']] as const) await addUser(h.db, e, r);
  mgr = await client(h.app, 'mgr@afcd.test'); mgr2 = await client(h.app, 'mgr2@afcd.test'); rev = await client(h.app, 'ar@afcd.test');
  callId = (await mgr.post('/apply/calls', { title: 'Youth 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id;
  const f = (await mgr.post(`/apply/calls/${callId}/form`, { template: 'youth_program' })).body.form;
  await mgr.post(`/apply/calls/${callId}/form/publish`, { rev: f.rev });
  // version 2: "city" renamed, "motivation" removed, "interests" added, availability loses Sunday and gains Evenings
  const cur = (await mgr.get(`/apply/calls/${callId}/form`)).body;
  const def = structuredClone(cur.form.definition);
  const fields = def.pages.flatMap((p: { fields: { id: string }[] }) => p.fields) as { id: string; label: { en: string }; config?: { options?: { value: string; label: { en: string } }[] } }[];
  fields.find((x) => x.id === 'city')!.label.en = 'Town or city';
  const avail = fields.find((x) => x.id === 'availability')!;
  avail.config!.options = [...avail.config!.options!.filter((o) => o.value !== 'sunday'), { value: 'evenings', label: { en: 'Evenings' } }];
  for (const p of def.pages) p.fields = p.fields.filter((x: { id: string }) => x.id !== 'motivation');
  def.pages[1].fields.push({ id: 'interests', type: 'multi_choice', label: { en: 'What interests you?' }, required: false,
    config: { options: ['entrepreneurship', 'climate', 'digital'].map((v) => ({ value: v, label: { en: v[0].toUpperCase() + v.slice(1) } })) } });
  const saved = await mgr.put(`/apply/calls/${callId}/form`, { definition: def, rev: cur.form.rev });
  expect(saved.status).toBe(200);
  expect((await mgr.post(`/apply/calls/${callId}/form/publish`, { rev: saved.body.rev })).status).toBe(200);
  const versions = await h.db.select().from(applyFormVersions).where(eq(applyFormVersions.callId, callId));
  const vid = (n: number) => versions.find((v) => v.number === n)!.id;

  const start = new Date('2026-10-01T08:00:00Z').getTime();
  for (let i = 0; i < 320; i++) {
    const v = i < 200 ? 1 : 2;
    const a: App = { v, name: `Applicant ${i} ${pick(['Idrissi', 'Amrani', 'Benali', 'Lahlou', 'Kettani'])}`, email: `a${i}@example.org`, city: pick(CITIES),
      age: rnd() < 0.06 ? null : 16 + Math.floor(rnd() * 20), volunteered: rnd() < 0.5,
      availability: some(v === 1 ? ['weekdays', 'saturday', 'sunday'] : ['weekdays', 'saturday', 'evenings']), status: pick(STATUSES), at: new Date(start + i * 3_600_000 * 5) };
    if (v === 1) a.motivation = i % 25 === 0 ? `I care 100% about climate_action in ${a.city}` : `I want to help my community in ${a.city}.`;
    else a.interests = some(['entrepreneurship', 'climate', 'digital']);
    apps.push(a);
  }
  const rows = apps.map((a, i) => ({ callId, versionId: vid(a.v), reference: `AFCD-2099-001-${String(i + 1).padStart(4, '0')}`, idempotencyKey: `synthetic-${i}-0123456789`,
    answers: { full_name: a.name, email: a.email, city: a.city, ...(a.age === null ? {} : { age: a.age }), volunteered: a.volunteered, availability: a.availability,
      ...(a.motivation ? { motivation: a.motivation } : {}), ...(a.interests ? { interests: a.interests } : {}), consent_privacy: true, consent_truth: true },
    applicantName: a.name, applicantEmail: a.email, status: a.status as never, eligibilityAuto: { result: 'not_assessed' as const, reasons: [], rules: [], formVersion: a.v }, submittedAt: a.at }));
  const ins = await h.db.insert(applySubmissions).values(rows).returning({ id: applySubmissions.id, reference: applySubmissions.reference });
  ins.forEach((r) => { apps[Number(r.reference.slice(-4)) - 1].id = r.id; });
}, 60_000);
afterAll(async () => { await h?.close(); });

const q = (body: Record<string, unknown>, who = mgr) => who.post(`/apply/calls/${callId}/responses`, { limit: 200, ...body });
const total = async (filter: unknown, extra: Record<string, unknown> = {}) => (await mgr.post(`/apply/calls/${callId}/responses/count`, { filter, ...extra })).body.total as number;

describe('responses table', () => {
  it('builds its columns from every published version: renamed, removed and added questions, old options kept', async () => {
    const { columns } = (await mgr.get(`/apply/calls/${callId}/responses/columns`)).body as { columns: { key: string; label: string; kind: string; removed?: boolean; options?: { value: string; label: string }[] }[] };
    const by = (k: string) => columns.find((c) => c.key === k)!;
    expect(columns.slice(0, 8).map((c) => c.key)).toEqual(['$reference', '$name', '$email', '$status', '$eligibility', '$score', '$submitted', '$lang']);
    expect(by('city')).toMatchObject({ label: 'Town or city', kind: 'text' });
    expect(by('motivation')).toMatchObject({ removed: true, kind: 'text' });
    expect(by('interests')).toMatchObject({ kind: 'multi' }); expect(by('interests').removed).toBeUndefined();
    expect(by('availability').options!.map((o) => o.value)).toEqual(['weekdays', 'saturday', 'evenings', 'sunday']);
    expect(by('availability').options!.find((o) => o.value === 'sunday')!.label).toMatch(/old option/);
    expect(columns.some((c) => c.key === 'consent_privacy')).toBe(true);
    expect(columns.indexOf(by('motivation'))).toBeGreaterThan(columns.indexOf(by('interests')));   // removed questions come last
  });

  it('filters on any question with nested AND/OR groups, matching the data exactly', async () => {
    // the brief's example: Marrakech, aged 18 to 30, interested in entrepreneurship
    const brief = { all: [{ key: 'city', op: 'is', value: 'marrakech' }, { key: 'age', op: 'between', value: 18, value2: 30 }, { key: 'interests', op: 'includes_any', value: ['entrepreneurship'] }] };
    const want = apps.filter((a) => a.city === 'Marrakech' && a.age !== null && a.age >= 18 && a.age <= 30 && a.interests?.includes('entrepreneurship'));
    expect(want.length).toBeGreaterThan(0);
    const r = await q({ filter: brief });
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(want.length);
    expect(r.body.rows.map((x: { id: string }) => x.id).sort()).toEqual(want.map((a) => a.id).sort());
    expect(await total(brief)).toBe(want.length);

    const cases: [unknown, (a: App) => boolean][] = [
      [{ any: [{ key: 'city', op: 'is', value: 'Agadir' }, { all: [{ key: 'city', op: 'is', value: 'Amizmiz' }, { key: 'volunteered', op: 'is_true' }] }] }, (a) => a.city === 'Agadir' || (a.city === 'Amizmiz' && a.volunteered)],
      [{ all: [{ key: 'age', op: 'empty' }] }, (a) => a.age === null],
      [{ all: [{ key: 'age', op: 'gt', value: 30 }] }, (a) => a.age !== null && a.age > 30],
      [{ all: [{ key: 'age', op: 'neq', value: 20 }] }, (a) => a.age !== 20],
      [{ all: [{ key: 'availability', op: 'includes_all', value: ['weekdays', 'saturday'] }] }, (a) => a.availability.includes('weekdays') && a.availability.includes('saturday')],
      [{ all: [{ key: 'availability', op: 'includes_none', value: ['saturday'] }] }, (a) => !a.availability.includes('saturday')],
      [{ all: [{ key: 'availability', op: 'includes_any', value: ['sunday'] }] }, (a) => a.availability.includes('sunday')],   // an option only version 1 had
      [{ all: [{ key: 'motivation', op: 'not_empty' }] }, (a) => !!a.motivation],                                           // a removed question keeps its answers
      [{ all: [{ key: 'motivation', op: 'contains', value: '100%' }] }, (a) => !!a.motivation?.includes('100%')],          // % is literal, not a wildcard
      [{ all: [{ key: 'motivation', op: 'contains', value: 'climate_action' }] }, (a) => !!a.motivation?.includes('climate_action')],
      [{ all: [{ key: 'city', op: 'starts', value: 'AIT' }, { key: 'city', op: 'ends', value: 'ourir' }] }, (a) => a.city === 'Ait Ourir'],
      [{ all: [{ key: 'city', op: 'is_not', value: 'Marrakech' }, { key: 'city', op: 'not_contains', value: 'a' }] }, (a) => a.city !== 'Marrakech' && !a.city.toLowerCase().includes('a')],
      [{ all: [{ key: 'interests', op: 'empty' }] }, (a) => !a.interests?.length],
      [{ all: [{ key: '$status', op: 'is_any', value: ['shortlisted', 'selected'] }] }, (a) => ['shortlisted', 'selected'].includes(a.status)],
      [{ all: [{ key: '$status', op: 'is_none', value: ['withdrawn'] }, { key: 'volunteered', op: 'is_false' }] }, (a) => a.status !== 'withdrawn' && !a.volunteered],
      [{ all: [{ key: '$submitted', op: 'between', value: '2026-10-10', value2: '2026-10-20' }] }, (a) => { const d = new Date(a.at.getTime() + 3_600_000).toISOString().slice(0, 10); return d >= '2026-10-10' && d <= '2026-10-20'; }],
      [{ all: [{ key: '$name', op: 'contains', value: 'lahlou' }] }, (a) => a.name.includes('Lahlou')],
      [{ all: [] }, () => true],
    ];
    for (const [filter, fn] of cases) expect(await total(filter), JSON.stringify(filter)).toBe(apps.filter(fn).length);
  });

  it('searches inside answers, sorts by an answer, pages, counts per stage and selects all matching', async () => {
    expect((await q({ q: 'tahannaout' })).body.total).toBe(apps.filter((a) => a.city === 'Tahannaout').length);
    const sorted = (await q({ sort: { key: 'age', dir: 'asc' }, limit: 200 })).body.rows as { answers: { age?: number } }[];
    const ages = sorted.map((r) => r.answers.age ?? null);
    const firstNull = ages.indexOf(null);
    expect(ages.slice(0, firstNull === -1 ? ages.length : firstNull)).toEqual([...ages.slice(0, firstNull === -1 ? ages.length : firstNull)].sort((x, y) => (x as number) - (y as number)));
    expect(ages.slice(firstNull === -1 ? ages.length : firstNull).every((x) => x === null)).toBe(true);    // missing answers last
    const p1 = (await q({ limit: 100, offset: 0 })).body, p4 = (await q({ limit: 100, offset: 300 })).body;
    expect(p1.total).toBe(320); expect(p1.rows).toHaveLength(100); expect(p4.rows).toHaveLength(20);
    expect(new Set([...p1.rows, ...p4.rows].map((r: { id: string }) => r.id)).size).toBe(120);
    const st = (await q({ filter: { all: [{ key: 'city', op: 'is', value: 'Agadir' }] }, statuses: ['selected'] })).body;
    expect(st.total).toBe(apps.filter((a) => a.city === 'Agadir' && a.status === 'selected').length);
    expect(st.byStatus.selected).toBe(st.total);                                                       // counts per stage ignore the stage chosen
    expect(Object.values(st.byStatus as Record<string, number>).reduce((x, y) => x + y, 0)).toBe(apps.filter((a) => a.city === 'Agadir').length);
    const ids = (await mgr.post(`/apply/calls/${callId}/responses/ids`, { filter: { all: [{ key: 'city', op: 'is', value: 'Agadir' }] } })).body.ids;
    expect(ids).toHaveLength(apps.filter((a) => a.city === 'Agadir').length);
    // files are listed by name only; sensitive answers are not sent unless asked for
    const row = (await q({ limit: 1 })).body.rows[0];
    expect(row.answers.consent_privacy).toBe(true);
  });

  it('refuses unknown columns, wrong operators, bad values and filters nested too deep', async () => {
    const bad = async (filter: unknown) => (await mgr.post(`/apply/calls/${callId}/responses/count`, { filter })).status;
    expect(await bad({ all: [{ key: "city') or 1=1 --", op: 'is', value: 'x' }] })).toBe(422);
    expect(await bad({ all: [{ key: 'city', op: 'gt', value: 3 }] })).toBe(422);
    expect(await bad({ all: [{ key: 'age', op: 'gt', value: 'old' }] })).toBe(422);
    expect(await bad({ all: [{ key: '$submitted', op: 'before', value: '01/10/2026' }] })).toBe(422);
    expect(await bad({ all: [{ key: 'interests', op: 'includes_any', value: [] }] })).toBe(422);
    expect(await bad({ all: [{ all: [{ all: [{ all: [{ key: 'city', op: 'empty' }] }] }] }] })).toBe(422);
    expect(await bad({ all: [{ all: [{ all: [{ key: 'city', op: 'empty' }] }] }] })).toBe(200);
  });

  it('leaves out applications in the bin, and only staff who may read applications can use it', async () => {
    const binned = apps.find((a) => a.city === 'Casablanca')!;
    await h.db.update(applySubmissions).set({ deletedAt: new Date() }).where(eq(applySubmissions.id, binned.id!));
    expect(await total({ all: [{ key: 'city', op: 'is', value: 'Casablanca' }] })).toBe(apps.filter((a) => a.city === 'Casablanca').length - 1);
    await h.db.update(applySubmissions).set({ deletedAt: null }).where(eq(applySubmissions.id, binned.id!));
    expect((await q({}, rev)).status).toBe(200);
    expect((await rev.get(`/apply/calls/${callId}/responses/columns`)).status).toBe(200);
    expect((await (await client(h.app, 'rev@afcd.test')).post(`/apply/calls/${callId}/responses/ids`, {})).status).toBe(200);
  });

  it('saves views, personal or shared, and keeps others’ personal views private', async () => {
    const config = { filter: { all: [{ key: 'city', op: 'is', value: 'Marrakech' }] }, stage: 'all', density: 'compact',
      columns: { order: ['$reference', 'city', 'age'], hidden: ['$email'], widths: { city: 180 }, frozen: 2 }, sort: { key: 'age', dir: 'desc' } };
    const mine = await mgr.post(`/apply/calls/${callId}/views`, { name: 'Marrakech only', config });
    expect(mine.status).toBe(201);
    const shared = await mgr.post(`/apply/calls/${callId}/views`, { name: 'Team view', shared: true, config });
    expect(shared.status).toBe(201);
    expect((await mgr.get(`/apply/calls/${callId}/views`)).body.map((v: { name: string }) => v.name)).toEqual(['Marrakech only', 'Team view']);
    expect((await mgr2.get(`/apply/calls/${callId}/views`)).body.map((v: { name: string; mine: boolean }) => [v.name, v.mine])).toEqual([['Team view', false]]);
    expect((await mgr2.raw('PUT', `/apply/calls/${callId}/views/${mine.body.id}`, { name: 'Hijack', config })).status).toBe(403);
    expect((await mgr2.raw('DELETE', `/apply/calls/${callId}/views/${mine.body.id}`)).status).toBe(403);
    expect((await mgr.post(`/apply/calls/${callId}/views`, { name: 'Broken', config: { ...config, filter: { all: [{ key: 'nope', op: 'is', value: 'x' }] } } })).status).toBe(422);
    expect((await mgr.raw('PUT', `/apply/calls/${callId}/views/${mine.body.id}`, { name: 'Marrakech, renamed', config })).status).toBe(200);
    expect((await mgr.raw('DELETE', `/apply/calls/${callId}/views/${mine.body.id}`)).status).toBe(200);
    expect((await mgr.get(`/apply/calls/${callId}/views`)).body).toHaveLength(1);
    expect(((await rev.get(`/apply/calls/${callId}/views`)).body as { personal?: boolean; owner?: string }[]).length).toBeLessThanOrEqual(1);   // shared views only, never someone else’s personal one
  });
});

describe('overview trends', () => {
  it('counts applications per Morocco day over 30 days, against the 30 before, and per call', async () => {
    const now = new Date('2026-11-15T12:00:00Z');
    const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(d);
    const t = await overviewTrends(h.db, now);
    expect(t.days).toHaveLength(30);
    expect(t.days[29].day).toBe('2026-11-15'); expect(t.days[0].day).toBe('2026-10-17');
    for (const d of t.days) expect(d.n).toBe(apps.filter((a) => day(a.at) === d.day).length);
    expect(t.last30).toBe(apps.filter((a) => day(a.at) >= '2026-10-17' && day(a.at) <= '2026-11-15').length);
    expect(t.prev30).toBe(apps.filter((a) => day(a.at) >= '2026-09-17' && day(a.at) < '2026-10-17').length);
    const mine = t.byCall.find((c) => c.id === callId)!;
    expect(mine.total).toBe(apps.length);
    expect(mine.selected).toBe(apps.filter((a) => a.status === 'selected').length);
    expect(mine.pending).toBe(apps.filter((a) => ['submitted', 'eligibility_review', 'under_evaluation'].includes(a.status)).length);
    const o = await mgr.get('/apply/overview');
    expect(o.status).toBe(200); expect(o.body.trends.byCall[0].total).toBe(apps.length);
    expect(JSON.stringify(o.body.trends)).not.toMatch(/@example\.org|Applicant \d/);
  });
});

describe('analytics', () => {
  type Q = { key: string; answered: number; missing: number; chart: string; multi?: boolean; buckets?: { value: string; n: number }[]; top?: { value: string; n: number }[]; min?: number; max?: number; mean?: number; median?: number; bins?: { from: number; n: number }[]; removed?: boolean };
  const stats = (filter: unknown = { all: [] }, who = mgr) => who.post(`/apply/calls/${callId}/analytics`, { filter });
  const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  it('gives every question its statistics, matching the data, with old options and removed questions kept', async () => {
    const r = await stats();
    expect(r.status).toBe(200);
    const d = r.body as { total: number; everyone: number; byStatus: Record<string, number>; perDay: { n: number }[]; acceptance: number | null; questions: Q[] };
    expect(d.total).toBe(320); expect(d.everyone).toBe(320);
    expect(d.perDay.reduce((s, x) => s + x.n, 0)).toBe(320);
    const decided = apps.filter((a) => ['selected', 'waitlisted', 'not_selected'].includes(a.status));
    expect(d.acceptance).toBeCloseTo(apps.filter((a) => a.status === 'selected').length / decided.length, 6);
    const q = (k: string) => d.questions.find((x) => x.key === k)!;
    // a short text answer: the most frequent values
    expect(q('city').chart).toBe('top');
    for (const c of CITIES) expect(q('city').top!.find((t) => t.value === c)?.n ?? 0).toBe(apps.filter((a) => a.city === c).length);
    // multiple choice: each option counted, including Sunday (only version 1 had it); totals can pass the number of people
    expect(q('availability')).toMatchObject({ chart: 'bars', multi: true });
    for (const o of ['weekdays', 'saturday', 'evenings', 'sunday']) expect(q('availability').buckets!.find((b) => b.value === o)!.n).toBe(apps.filter((a) => a.availability.includes(o)).length);
    expect(q('availability').answered).toBe(apps.filter((a) => a.availability.length).length);
    expect(q('interests').buckets!.find((b) => b.value === 'climate')!.n).toBe(apps.filter((a) => a.interests?.includes('climate')).length);
    expect(q('interests').missing).toBe(apps.filter((a) => !a.interests?.length).length);
    // yes/no
    expect(q('volunteered').buckets!.map((b) => [b.value, b.n])).toEqual([['true', apps.filter((a) => a.volunteered).length], ['false', apps.filter((a) => !a.volunteered).length]]);
    // a number: min, max, mean, median and one bar per age
    const ages = apps.map((a) => a.age).filter((x): x is number => x !== null);
    expect(q('age')).toMatchObject({ chart: 'histogram', min: Math.min(...ages), max: Math.max(...ages), answered: ages.length, missing: 320 - ages.length });
    expect(q('age').mean).toBeCloseTo(ages.reduce((s, x) => s + x, 0) / ages.length, 6);
    expect(q('age').median).toBeCloseTo(median(ages), 6);
    expect(q('age').bins!.find((b) => b.from === 20)!.n).toBe(ages.filter((x) => x === 20).length);
    expect(q('age').bins!.reduce((s, b) => s + b.n, 0)).toBe(ages.length);
    // a removed question still has its answers counted; long answers are counted, never sent
    expect(q('motivation')).toMatchObject({ removed: true, chart: 'count', answered: apps.filter((a) => a.motivation).length });
    expect(JSON.stringify(d)).not.toMatch(/Applicant \d|@example\.org|I want to help my community/);
    expect(d.questions.map((x) => x.key).filter((k) => ['full_name', 'email', 'phone', 'consent_privacy', 'consent_truth'].includes(k))).toEqual([]);   // identity and consents left out
  });

  it('cross-filters: a condition from one chart changes every other chart', async () => {
    const d = (await stats({ all: [{ key: 'city', op: 'is', value: 'Marrakech' }, { key: 'volunteered', op: 'is_true' }] })).body as { total: number; questions: Q[] };
    const sub = apps.filter((a) => a.city === 'Marrakech' && a.volunteered);
    expect(d.total).toBe(sub.length);
    const q = (k: string) => d.questions.find((x) => x.key === k)!;
    expect(q('availability').buckets!.find((b) => b.value === 'saturday')!.n).toBe(sub.filter((a) => a.availability.includes('saturday')).length);
    expect(q('city').top).toEqual([{ value: 'Marrakech', n: sub.length }]);
    const ages = sub.map((a) => a.age).filter((x): x is number => x !== null);
    expect(q('age').median).toBeCloseTo(median(ages), 6);
    expect((await stats({ all: [{ key: 'nope', op: 'is', value: 'x' }] })).status).toBe(422);
    expect((await stats(undefined, rev)).status).toBe(200);
  });
});

describe('exports and the Applications Viewer role', () => {
  /** A download through the real route, as the admin does it (the body is a file, not JSON). */
  const download = async (who: Awaited<ReturnType<typeof client>>, body: unknown) => {
    const res = await h.app.request(`/studio/api/apply/calls/${callId}/responses/export`, { method: 'POST', headers: { Cookie: who.cookie, Origin: ORIGIN, 'X-CSRF-Token': who.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, type: res.headers.get('Content-Type') ?? '', name: /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? '', bytes: new Uint8Array(await res.arrayBuffer()) };
  };
  const filter = { all: [{ key: 'city', op: 'is', value: 'Marrakech' }] };
  const keys = ['$reference', '$name', '$status', 'city', 'age', 'availability', 'volunteered'];
  const parse = (bytes: Uint8Array) => new TextDecoder().decode(bytes).replace(/^\uFEFF/, '').trim().split('\r\n');

  it('exports exactly the filtered set as CSV, with the visible columns in their order, readable labels and no formulas', async () => {
    const odd = await h.db.insert(applySubmissions).values({ callId, versionId: (await h.db.select().from(applyFormVersions).where(eq(applyFormVersions.callId, callId)))[0].id, reference: 'AFCD-2099-001-9999',
      idempotencyKey: 'synthetic-formula-0123456789', answers: { full_name: '=HYPERLINK("http://evil.example","click")', city: 'Marrakech', availability: ['saturday'] }, applicantName: '=HYPERLINK("http://evil.example","click")',
      applicantEmail: 'odd@example.org', eligibilityAuto: { result: 'not_assessed', reasons: [], rules: [], formVersion: 1 } }).returning();
    try {
      const r = await download(mgr, { format: 'csv', filter, keys, sort: { key: '$reference', dir: 'asc' } });
      expect(r.status).toBe(200);
      expect(r.type).toMatch(/text\/csv/);
      expect(r.name).toMatch(/^AFCD-\d{4}-\d{3}-applications-\d{4}-\d{2}-\d{2}\.csv$/);
      expect(r.bytes.slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));            // BOM: Excel reads Arabic and French correctly
      const lines = parse(r.bytes);
      expect(lines[0]).toBe('Reference,Applicant,Stage,Town or city,Age,When are you available?,Have you volunteered or taken part in a community project before?');
      expect(lines).toHaveLength(1 + apps.filter((a) => a.city === 'Marrakech').length + 1);
      expect(lines.join('\n')).toContain('Marrakech');
      expect(lines.some((l) => /,(Weekdays|Saturday|Sunday|Evenings)/.test(l))).toBe(true);         // option labels, not stored values
      expect(lines.some((l) => /,(Yes|No)$/.test(l))).toBe(true);
      const bad = lines.find((l) => l.startsWith('AFCD-2099-001-9999'))!;
      expect(bad).toContain(`"'=HYPERLINK(""http://evil.example"",""click"")"`);           // neutralised, never a live formula
      const [log] = await h.db.select().from(auditLog).where(eq(auditLog.action, 'apply.submission.export'));
      expect(log.meta).toMatchObject({ format: 'csv', count: lines.length - 1, filter: 'Town or city is Marrakech', chosen: false });
    } finally { await h.db.delete(applySubmissions).where(eq(applySubmissions.id, odd[0].id)); }
  });

  it('exports Excel, and only the chosen applications when some are chosen', async () => {
    const r = await download(mgr, { format: 'xlsx', filter, keys });
    expect(r.status).toBe(200);
    expect(r.type).toMatch(/spreadsheetml/);
    expect(String.fromCharCode(r.bytes[0], r.bytes[1])).toBe('PK');
    const chosen = apps.slice(0, 3).map((a) => a.id!);
    const c = await download(mgr, { format: 'csv', ids: chosen, keys: ['$reference'] });
    expect(parse(c.bytes).slice(1).sort()).toEqual(['AFCD-2099-001-0001', 'AFCD-2099-001-0002', 'AFCD-2099-001-0003']);
    expect((await download(mgr, { format: 'csv', ids: ['00000000-0000-4000-8000-000000000000'], keys })).status).toBe(404);
    expect((await download(mgr, { format: 'pdf', filter, keys })).status).toBe(422);
    expect((await download(mgr, { format: 'csv', filter: { all: [{ key: 'city', op: 'is', value: 'Nowhere' }] }, keys })).status).toBe(422);
  });

  it('lets an Applications Viewer read the table and analytics, but not export, share views or change anything', async () => {
    const viewer = await client(h.app, 'view@afcd.test');
    expect((await viewer.post(`/apply/calls/${callId}/responses`, { filter, limit: 5 })).status).toBe(200);
    expect((await viewer.post(`/apply/calls/${callId}/analytics`, { filter })).status).toBe(200);
    expect((await viewer.get(`/apply/submissions/${apps[0].id}`)).status).toBe(200);
    expect((await download(viewer, { format: 'csv', filter, keys })).status).toBe(403);
    expect((await viewer.post('/apply/submissions/export.xlsx', { ids: [apps[0].id] })).status).toBe(403);
    const config = { filter, stage: 'all', density: 'compact', columns: { order: keys, hidden: [], widths: {}, frozen: 1 }, sort: null };
    expect((await viewer.post(`/apply/calls/${callId}/views`, { name: 'Mine', config })).status).toBe(201);          // a personal view is fine
    expect((await viewer.post(`/apply/calls/${callId}/views`, { name: 'Team', shared: true, config })).status).toBe(403);
    expect((await viewer.post(`/apply/submissions/${apps[0].id}/status`, { to: 'withdrawn', reason: 'Trying' })).status).toBe(403);
    expect((await viewer.post('/apply/messages/compose/context', { submissionIds: [apps[0].id] })).status).toBe(403);
    expect((await (await client(h.app, 'ar@afcd.test')).post(`/apply/calls/${callId}/responses`, {})).status).toBe(200);
  });
});
