// AFCD Apply → question card extras: one question split by another (counts only), and the written answers to a text
// question (for people who may read applications; filtered like the charts; never sensitive answers).
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { makeApp, addUser, client } from './helpers.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';

describe('apply: analytics card extras', () => {
  beforeEach(async () => { h = await makeApp(); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'editor@afcd.test', 'content_editor'); });

  it('splits answers by another question and lists written answers', async () => {
    const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
    const id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
      closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
    const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
    await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' }); await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
    await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' }); await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
    const people: [string, boolean, string[], string][] = [['a@example.org', true, ['saturday'], 'I led a beach clean-up in Agadir with my school.'], ['b@example.org', false, ['saturday', 'weekdays'], 'I want to learn how to start a project.'], ['c@example.org', true, ['weekdays'], 'Climate matters to my village.']];
    for (const [email, vol, avail, why] of people) {
      let token = '';
      const req = async (method: string, path: string, body?: unknown) => (await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })).json() as any;
      token = (await req('POST', '/calls/youth-2099/drafts', {})).token;
      await req('PUT', '/drafts/me', { rev: 1, answers: { full_name: 'Test', email, city: 'Ait Ourir', age: 25, motivation: why.padEnd(120, ' and more.'), volunteered: vol, ...(vol ? { volunteer_details: 'Beach clean-up' } : {}), availability: avail, consent_privacy: true, consent_truth: true } });
      await req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
    }
    const x = (await mgr.post(`/apply/calls/${id}/analytics/cross`, { a: 'availability', b: 'volunteered' })).body;
    const n = (a: string, b: string) => x.cells.find((c: { a: string; b: string }) => c.a === a && c.b === b)?.n ?? 0;
    expect(n('saturday', 'true')).toBe(1); expect(n('saturday', 'false')).toBe(1); expect(n('weekdays', 'true')).toBe(1); expect(n('weekdays', 'false')).toBe(1);
    expect(x.b.values.map((v: { label: string }) => v.label)).toEqual(['Yes', 'No']);
    // the filter applies: only people who volunteered
    const fx = (await mgr.post(`/apply/calls/${id}/analytics/cross`, { a: 'availability', b: 'volunteered', filter: { all: [{ key: 'volunteered', op: 'is_true' }] } })).body;
    expect(fx.cells.every((c: { b: string }) => c.b === 'true')).toBe(true);
    expect((await mgr.post(`/apply/calls/${id}/analytics/cross`, { a: 'motivation', b: 'volunteered' })).status).toBe(422);

    const ans = (await mgr.post(`/apply/calls/${id}/analytics/answers`, { key: 'motivation' })).body;
    expect(ans.total).toBe(3); expect(ans.rows[0].text).toContain('Climate matters');   // newest first
    expect((await mgr.post(`/apply/calls/${id}/analytics/answers`, { key: 'motivation', search: 'agadir' })).body.total).toBe(1);
    expect((await mgr.post(`/apply/calls/${id}/analytics/answers`, { key: 'availability' })).status).toBe(422);
    const editor = await client(h!.app, 'editor@afcd.test');
    expect((await editor.post(`/apply/calls/${id}/analytics/answers`, { key: 'motivation' })).status).toBe(403);   // S-03: content editors do not read applications
  });
});
