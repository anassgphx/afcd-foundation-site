// Applications overview redesign: "Needs you today" shows only what this person can act on, the stage tiles add up,
// and the overview tells an approver how many proposed results wait for them (Overview.tsx, decisions.ts, routes.ts).
import { afterEach, describe, expect, it } from 'vitest';
import { makeApp, addUser, client } from './helpers.ts';
import { stageTiles, todayTasks } from '../src/admin/apply/Overview.tsx';

const apps = (status: Record<string, number>, needs = 0) => ({ total: 0, drafts: 0, status, eligibility: { needs_review: needs } });
const all = () => true;

describe('Needs you today', () => {
  it('lists each task with its count and a link that opens it', () => {
    const t = todayTasks({ applications: apps({ submitted: 12 }, 3), waiting: [], myPending: 4, toApprove: 2 }, all);
    expect(t.map((x) => [x.key, x.n])).toEqual([['new', 12], ['reviews', 4], ['flagged', 3], ['approve', 2]]);
    expect(t[0].to).toBe('/studio/apply/applicants?stage=new');
    expect(t[2].to).toBe('/studio/apply/applicants?eligibility=needs_review');
  });
  it('leaves out empty tasks and what the role cannot do', () => {
    expect(todayTasks({ applications: apps({}), waiting: [], myPending: 0, toApprove: null }, all)).toEqual([]);
    const reviewer = todayTasks({ applications: apps({ submitted: 5 }, 2), waiting: [], myPending: 1, toApprove: null }, (p) => p === 'apply.review');
    expect(reviewer.map((x) => x.key)).toEqual(['reviews']);
  });
  it('adds calls waiting for approval for those who approve calls', () => {
    const w = [{ id: 'c', reference: 'R', title: 'Sample call', status: 'in_review', opensAt: null, closesAt: null, timeZone: 'UTC' }];
    expect(todayTasks({ applications: apps({}), waiting: w }, (p) => p === 'apply.call.approve').map((x) => x.key)).toEqual(['calls']);
  });
});

describe('stage tiles', () => {
  it('groups statuses the way the pipeline does and splits in progress from decided', () => {
    const s = stageTiles({ submitted: 2, eligibility_review: 1, under_evaluation: 3, shortlisted: 1, interview: 1, selected: 2, not_selected: 1, withdrawn: 4 });
    expect(s.tiles.map((x) => [x.key, x.n])).toEqual([['new', 2], ['eligibility', 1], ['review', 3], ['shortlist', 2], ['decision', 3]]);
    expect([s.progress, s.decided]).toEqual([8, 3]);
    expect(s.tiles.reduce((n, x) => n + x.pct, 0)).toBeGreaterThanOrEqual(99);
  });
  it('names the selected people only when teams make them more than the applications', () => {
    const hint = (people?: number) => stageTiles({ selected: 31, not_selected: 81 }, people).tiles.at(-1)!.hint;
    expect([hint(40), hint(31), hint()]).toEqual(['31 selected · 40 people', '31 selected', '31 selected']);
  });
});

describe('overview: results waiting for approval', () => {
  let h: Awaited<ReturnType<typeof makeApp>> | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });
  it('is a number for those who approve results and null for others', async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'ed@afcd.test', 'content_reviewer');
    const mgr = await (await client(h.app, 'mgr@afcd.test')).get('/apply/overview');
    expect(mgr.status).toBe(200);
    expect(mgr.body.toApprove).toBe(0);
    const other = await (await client(h.app, 'ed@afcd.test')).get('/apply/overview');
    expect(other.status).toBe(200);
    expect(other.body.toApprove).toBeNull();
  });
});

import { intakeLine, timeline } from '../src/admin/apply/Calls.tsx';
describe('calls list: timeline and applications', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  const call = (o: Record<string, unknown>) => ({ status: 'open', opensAt: '2026-11-01T09:00:00Z', closesAt: '2026-12-18T22:00:00Z', timeZone: 'UTC', ...o }) as never;
  it('shows the window passed, the dates and the days left, flagged in the last week', () => {
    const t = timeline(call({}), now);
    expect(t.text).toBe('1 Nov → 18 Dec · 8 days left');
    expect(t.pct).toBeGreaterThan(80); expect(t.soon).toBe(false);
    expect(timeline(call({ closesAt: '2026-12-15T22:00:00Z' }), now).soon).toBe(true);
  });
  it('says when a call opens before it is open, and when it closed after', () => {
    expect(timeline(call({ status: 'scheduled', opensAt: '2026-12-15T09:00:00Z', closesAt: '2027-01-30T22:00:00Z' }), now)).toMatchObject({ pct: null, text: 'Opens 15 Dec · closes 30 Jan' });
    expect(timeline(call({ status: 'closed', closesAt: '2026-12-01T22:00:00Z' }), now)).toMatchObject({ pct: 100, text: '1 Nov → 1 Dec · closed' });
    expect(timeline(call({ status: 'draft', opensAt: null, closesAt: null }), now).text).toBe('No dates yet');
  });
  it('puts applications against the target with the forecast', () => {
    expect(intakeLine(call({}), { id: 'x', total: 184, target: 250, forecast: 262, state: 'on_track' }, undefined)).toMatchObject({ main: '184', target: ' / 250 target', note: 'On track for 262 by the deadline', tone: 'ok' });
    expect(intakeLine(call({}), { id: 'x', total: 61, target: 120, forecast: 104, state: 'behind' }, undefined)).toMatchObject({ note: 'Behind: heading for 104', tone: 'warn' });
    expect(intakeLine(call({ status: 'scheduled' }), { id: 'x', total: 0, target: 80, forecast: null, state: 'none' }, undefined).note).toBe('Not open yet · target 80');
    expect(intakeLine(call({ status: 'completed' }), undefined, 41)).toMatchObject({ main: '41', target: ' applications', note: '' });
  });
});

import { reviewProgress, type Mine } from '../src/admin/apply/Evaluation.tsx';
describe('my reviews: progress and where to continue', () => {
  const m = (o: Partial<Mine>): Mine => ({ id: 'a', status: 'assigned', reference: 'AFCD-2026-008-0117', callTitle: 'Sample call', createdAt: '2026-12-01T10:00:00Z', reviewStatus: null, ...o });
  it('counts finished, started and not started, and picks the review last worked on', () => {
    const p = reviewProgress([m({ id: '1' }), m({ id: '2', status: 'in_progress', reviewStatus: 'draft', updatedAt: '2026-12-10T10:00:00Z' }),
      m({ id: '3', status: 'in_progress', updatedAt: '2026-12-09T10:00:00Z' }), m({ id: '4', status: 'final' }), m({ id: '5', status: 'conflict' })]);
    expect([p.total, p.done, p.left, p.started, p.notStarted]).toEqual([5, 2, 3, 2, 1]);
    expect(p.next?.id).toBe('2'); expect(p.oneCall).toBe('Sample call');
  });
  it('falls back to the oldest not started, and to nothing when all are done', () => {
    expect(reviewProgress([m({ id: 'new', createdAt: '2026-12-05T00:00:00Z' }), m({ id: 'old', createdAt: '2026-12-01T00:00:00Z', callTitle: 'Other' })]).next?.id).toBe('old');
    expect(reviewProgress([m({ status: 'final' })]).next).toBeNull();
  });
});

describe('my reviews: scoring criteria', () => {
  let h: Awaited<ReturnType<typeof makeApp>> | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });
  it('answers every Studio user (empty without assignments)', async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'ed@afcd.test', 'content_editor');
    const r = await (await client(h.app, 'mgr@afcd.test')).get('/apply/my-reviews/rubrics');
    expect(r.status).toBe(200); expect(r.body).toEqual([]);
    expect((await (await client(h.app, 'ed@afcd.test')).get('/apply/my-reviews/rubrics')).body).toEqual([]);
  });
});
