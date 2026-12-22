// AFCD Apply → "Where applicants stop": every form page in order, how many people reached it and how many drafts are on
// it now. Counts only. All data is fake.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { makeApp, addUser, client } from './helpers.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
type Step = { key: string; label: string; reached: number; here: number };

describe('apply: where applicants stop', () => {
  beforeEach(async () => { h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'editor@afcd.test', 'content_editor'); });

  it('counts, per page, who reached it and which drafts are on it', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
    const id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
    const form = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: form.rev });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' }); await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' }); await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
    const empty = (await mgr.get(`/apply/calls/${id}/analytics/funnel`)).body;
    expect(empty).toMatchObject({ started: 0, drafts: 0, submitted: 0 });
    const keys = (empty.steps as Step[]).map((s) => s.key);
    expect(keys.at(-1)).toBe('review');
    expect(keys.length).toBeGreaterThanOrEqual(3);
    const start = async (page: string | null, submit = false, answers: Record<string, unknown> = { full_name: 'Test' }) => {
      let token = '';
      const req = async (method: string, path: string, body?: unknown) => (await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })).json() as any;
      token = (await req('POST', '/calls/youth-2099/drafts', {})).token;
      if (page) await req('PUT', '/drafts/me', { rev: 1, answers, page });
      if (submit) {
        const [email, vol, avail, why] = ['a@example.org', true, ['saturday'], 'I led a beach clean-up in Agadir with my school.'] as [string, boolean, string[], string];
        await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: 'Test', email, city: 'Ait Ourir', age: 25, motivation: why.padEnd(120, ' and more.'), volunteered: vol, ...(vol ? { volunteer_details: 'Beach clean-up' } : {}), availability: avail, consent_privacy: true, consent_truth: true } });
        await req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
      }
    };
    await start(null); await start(null);          // opened the form and answered nothing: only looked
    await start(keys[0], false, {});                // saved, still no answer: only looked
    await start(keys[0]); await start(keys[0]);    // answered something on the first page
    await start(keys[1]);                          // stopped on the second page
    await start('review');                         // at the last step
    await start('gone_page');                      // a page the form no longer has: first page
    await start(null, true);                       // submitted
    const f = (await mgr.get(`/apply/calls/${id}/analytics/funnel`)).body as { started: number; drafts: number; submitted: number; steps: Step[] };
    expect(f).toMatchObject({ looked: 3, started: 6, drafts: 5, submitted: 1 });
    expect(f.steps[0]).toMatchObject({ reached: 6, here: 3 });
    expect(f.steps[1]).toMatchObject({ reached: 3, here: 1 });
    expect(f.steps.at(-1)).toMatchObject({ key: 'review', label: 'Review & submit', reached: 2, here: 1 });
    expect(JSON.stringify(f)).not.toContain('example.org');
    expect((await (await client(h!.app, 'editor@afcd.test')).get(`/apply/calls/${id}/analytics/funnel`)).status).toBe(403);   // S-03
    expect((await mgr.get('/apply/calls/not-a-call/analytics/funnel')).status).toBe(404);
  });
});
