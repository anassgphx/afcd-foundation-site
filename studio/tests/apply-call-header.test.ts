// Call workspace: the deadline box in the header, the "next step" banner on the Overview, the pace line on Analytics
// and the per-call outbox count behind the Emails banner (CallHeader.tsx, Workspace.tsx, Analytics.tsx, routes.ts).
import { afterEach, describe, expect, it } from 'vitest';
import { makeApp, addUser, client } from './helpers.ts';
import { intakeNote } from '../src/admin/apply/Analytics.tsx';
import { callClock, type CallHead } from '../src/admin/apply/CallHeader.tsx';
import { nextStep } from '../src/admin/apply/Workspace.tsx';

const head = (o: Partial<CallHead>): CallHead => ({ id: 'c1', reference: 'AFCD-2026-008', title: 'Sample call', status: 'open', timeZone: 'UTC',
  opensAt: '2026-11-10T09:00:00Z', closesAt: '2026-12-22T22:00:00Z', serverTime: '2026-12-11T12:00:00Z', problems: [], actions: [], page: null, history: { events: [] }, ...o });
const counts = (status: Record<string, number>) => ({ status, total: Object.values(status).reduce((a, b) => a + b, 0), drafts: 0 });

describe('call header clock', () => {
  it('counts the days left while open, with the deadline in the call time zone', () => {
    expect(callClock(head({}))).toEqual({ big: '12 days left', small: 'Closes Tue 22 Dec, 22:00', tone: 'warn' });
  });
  it('turns rose in the last two days and counts hours on the last day', () => {
    expect(callClock(head({ serverTime: '2026-12-22T17:00:00Z' }))).toMatchObject({ big: '5 hours left', tone: 'bad' });
  });
  it('shows the opening date before it opens, and nothing without dates', () => {
    expect(callClock(head({ status: 'scheduled', serverTime: '2026-11-05T09:00:00Z' }))).toMatchObject({ big: 'Opens 10 Nov', small: 'In 5 days', tone: 'info' });
    expect(callClock(head({ status: 'draft', opensAt: null, closesAt: null }))).toBeNull();
  });
});

describe('next step on the overview', () => {
  const x = { formPublished: true, rubric: true, counts: counts({}) };
  it('asks to finish the details first, then the form', () => {
    expect(nextStep({ status: 'draft', problems: ['Add a deadline'] }, x)?.to).toBe('/details');
    expect(nextStep({ status: 'draft', problems: [] }, { ...x, formPublished: false })?.to).toBe('/form');
  });
  it('asks for the rubric when reviewers are waiting', () => {
    const n = nextStep({ status: 'under_evaluation', problems: [] }, { ...x, rubric: false, counts: counts({ under_evaluation: 17 }) });
    expect(n?.title).toBe('Next step: publish the scoring rubric');
    expect(n?.text).toContain('17 applications are with reviewers');
  });
  it('points to new applications, and says nothing when nothing waits', () => {
    expect(nextStep({ status: 'open', problems: [] }, { ...x, counts: counts({ submitted: 1 }) })?.title).toBe('1 new application to look at');
    expect(nextStep({ status: 'open', problems: [] }, x)).toBeNull();
    expect(nextStep({ status: 'completed', problems: [] }, x)).toBeNull();
  });
});

describe('pace line on analytics', () => {
  const it0 = { total: 40, drafts: 10, week: 12, pace: 2, open: true, opensAt: null, closesAt: null, daysLeft: 11, forecast: 64, target: 120, places: 30 };
  it('warns when the forecast is under the target, and says on track otherwise', () => {
    expect(intakeNote({ intake: it0 } as never)).toMatchObject({ tone: 'warn', title: 'Behind target: about 64 applications by the deadline, target 120' });
    expect(intakeNote({ intake: { ...it0, forecast: 130 } } as never)?.tone).toBe('ok');
  });
  it('stays quiet without a target, a forecast, or once closed', () => {
    expect(intakeNote({ intake: { ...it0, target: null } } as never)).toBeNull();
    expect(intakeNote({ intake: { ...it0, forecast: null } } as never)).toBeNull();
    expect(intakeNote({ intake: { ...it0, open: false } } as never)).toBeNull();
    expect(intakeNote(null)).toBeNull();
  });
});

describe('outbox count for one call', () => {
  let h: Awaited<ReturnType<typeof makeApp>> | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });
  it('answers for people who write to applicants, and not for others', async () => {
    h = await makeApp();
    await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'ed@afcd.test', 'content_editor');
    const mgr = await client(h.app, 'mgr@afcd.test');
    const id = (await mgr.post('/apply/calls', { title: 'Sample call', slug: 'sample-call' })).body.id as string;
    const r = await mgr.get(`/apply/calls/${id}/outbox`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ queued: 0, failed: 0, sent: 0 });
    expect(typeof r.body.ready).toBe('boolean');
    expect((await (await client(h.app, 'ed@afcd.test')).get(`/apply/calls/${id}/outbox`)).status).toBe(403);
  });
});
