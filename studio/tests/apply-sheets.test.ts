// AFCD Apply → Google Sheets (0045): connect a Google account (drive.file only), link a call to a sheet Studio creates,
// write every application without sensitive answers (RAW, so nothing runs as a formula), update only when data changed.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import { makeApp, addUser, client, ORIGIN } from './helpers.ts';
import { SHEETS_SCOPE } from '../src/server/modules/google/client.ts';
import { syncAll } from '../src/server/modules/apply/sheets.ts';
import { applySheets, applySubmissions, auditLog, googleConnections } from '../src/server/db/schema.ts';

let h: Awaited<ReturnType<typeof makeApp>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const SITE = 'http://localhost:4321';
const DESC = 'Young people from Al Haouz join a twelve-week programme on climate action. Participants meet every Saturday, plan a local project with mentors and present it at the end.';
const ANSWERS = (email: string, city = 'Ait Ourir') => ({ full_name: 'Test Applicant', email, city, age: 25, motivation: 'Test motivation text. '.repeat(6),
  volunteered: false, availability: ['saturday'], consent_privacy: true, consent_truth: true });

function pub() {
  let token = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await h!.app.request(`/apply/v1${path}`, { method, headers: { Origin: SITE, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  return { req, set: (t: string) => { token = t; } };
}

async function openCall() {
  const mgr = await client(h!.app, 'mgr@afcd.test'), rev = await client(h!.app, 'rev@afcd.test');
  const id = (await mgr.post('/apply/calls', { title: 'Youth Programme 2099', slug: 'youth-2099', summary: 'A programme.', description: DESC, eligibility: ['Aged 18 to 30'], opensLocal: '2026-01-01T09:00',
    closesLocal: '2099-02-15T23:59', contactEmail: 'apply@afcd.test', privacyNotice: 'We collect your name, contact details and answers to assess your application, then delete them after a year.' })).body.id as string;
  const f = (await mgr.post(`/apply/calls/${id}/form`, { template: 'youth_program' })).body.form;
  await mgr.post(`/apply/calls/${id}/form/publish`, { rev: f.rev });
  await mgr.post(`/apply/calls/${id}/transition`, { action: 'submit' });
  await rev.post(`/apply/calls/${id}/transition`, { action: 'approve' });
  expect((await mgr.post(`/apply/calls/${id}/transition`, { action: 'schedule' })).body.status).toBe('open');
  await mgr.put(`/apply/calls/${id}/receipts`, { enabled: false });
  return { id, mgr };
}
async function apply(email: string) {
  const p = pub();
  const d = await p.req('POST', '/calls/youth-2099/drafts', {});
  if (d.status !== 201) return d;
  p.set(d.body.token);
  expect((await p.req('PUT', '/drafts/me', { rev: 1, answers: ANSWERS(email) })).status).toBe(200);
  return p.req('POST', '/drafts/me/submit', { idempotencyKey: `key-${Math.random().toString(36).slice(2)}-abcdefgh` });
}

const KEY = randomBytes(32).toString('base64');
const GOOGLE = { googleClientId: 'test-client.apps.googleusercontent.com', googleClientSecret: 'test-secret', encryptionKey: KEY, googleRedirectUri: `${ORIGIN}/studio/api/seo/google/callback` };

/** A stand-in for Google's OAuth and Sheets endpoints. */
function fakeGoogle() {
  const g = { challenges: new Map<string, string>(), sheets: new Map<string, { title: string; values: (string | number)[][] }>(), writes: 0, inputOption: '' };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
    if (url === 'https://oauth2.googleapis.com/token') {
      const p = new URLSearchParams(String(init!.body));
      if (p.get('grant_type') === 'authorization_code') {
        const ch = g.challenges.get(p.get('code')!);
        if (!ch || createHash('sha256').update(p.get('code_verifier')!).digest('base64url') !== ch) return json(400, { error: 'invalid_grant' });
        const idt = ['x', Buffer.from(JSON.stringify({ email: 'apply@afcdteam.com' })).toString('base64url'), 'sig'].join('.');
        return json(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: `openid email ${SHEETS_SCOPE}`, token_type: 'Bearer', id_token: idt });
      }
      return json(200, { access_token: 'at-2', expires_in: 3600, token_type: 'Bearer' });
    }
    if (url === 'https://oauth2.googleapis.com/revoke') return json(200, {});
    if (!auth?.startsWith('Bearer at-')) return json(401, { error: { message: 'Invalid credentials' } });
    if (url === 'https://sheets.googleapis.com/v4/spreadsheets') {
      const id = `sheet-${g.sheets.size + 1}`; g.sheets.set(id, { title: JSON.parse(String(init!.body)).properties.title, values: [] });
      return json(200, { spreadsheetId: id, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${id}` });
    }
    const m = /spreadsheets\/([^/]+)\/values\/([^?:]+)(:clear)?(\?valueInputOption=(\w+))?/.exec(url);
    if (m) { const s = g.sheets.get(m[1])!; if (m[3]) { s.values = []; return json(200, {}); } g.writes++; g.inputOption = m[5] ?? ''; s.values = JSON.parse(String(init!.body)).values; return json(200, { updatedRows: s.values.length }); }
    return json(404, { error: { message: `fake google: no route ${url}` } });
  }) as typeof fetch;
  return { g, http };
}

describe('apply: Google Sheets', () => {
  let fake: ReturnType<typeof fakeGoogle>;
  beforeEach(async () => { fake = fakeGoogle(); h = await makeApp({ googleHttp: fake.http, cfg: GOOGLE }); await addUser(h.db, 'mgr@afcd.test', 'application_manager'); await addUser(h.db, 'rev@afcd.test', 'content_reviewer'); await addUser(h.db, 'view@afcd.test', 'application_viewer'); });

  it('connects once, creates a sheet for a call, writes the applications, and updates only on change', async () => {
    const { id, mgr } = await openCall();
    await apply('a@example.org'); await apply('b@example.org');
    expect((await mgr.post(`/apply/calls/${id}/sheet`)).status).toBe(409);                  // not connected yet
    const start = await mgr.post('/apply/sheets/connect');
    const u = new URL(start.body.url);
    expect(u.searchParams.get('scope')).toBe(`openid email ${SHEETS_SCOPE}`);
    fake.g.challenges.set('c1', u.searchParams.get('code_challenge')!);
    const back = await h!.app.request(`/studio/api/seo/google/callback?state=${encodeURIComponent(u.searchParams.get('state')!)}&code=c1`, { headers: { Cookie: mgr.cookie } });
    expect(back.headers.get('location')).toBe('/studio/apply/sheets-connected?ok=1');
    const st = (await mgr.get('/apply/sheets')).body;
    expect(st.connection).toMatchObject({ status: 'connected', accountEmail: 'apply@afcdteam.com' });
    expect(JSON.stringify(st)).not.toMatch(/rt-1|at-1/);                                  // tokens never leave the server
    const [conn] = await h!.db.select().from(googleConnections);
    expect(conn.refreshTokenEnc).not.toContain('rt-1');                                  // encrypted at rest

    const viewer = await client(h!.app, 'view@afcd.test');
    expect((await viewer.post(`/apply/calls/${id}/sheet`)).status).toBe(403);
    const linked = await mgr.post(`/apply/calls/${id}/sheet`);
    expect(linked.status).toBe(201); expect(linked.body).toMatchObject({ changed: true, rows: 2 });
    const sheet = fake.g.sheets.get('sheet-1')!;
    expect(sheet.title).toMatch(/^AFCD-\d{4}-\d{3} · Youth Programme 2099 · applications$/);
    expect(fake.g.inputOption).toBe('RAW');
    expect(sheet.values[0].slice(0, 5)).toEqual(['Reference', 'Name', 'Email', 'Stage', 'Eligibility']);
    expect(sheet.values).toHaveLength(3);
    expect(sheet.values.flat()).toContain('Saturday');                                   // answers as labels
    // unchanged data is not sent again; a change is
    expect((await syncAll(h!.db, h!.cfg, fake.http)).synced).toBe(0);
    await h!.db.update(applySubmissions).set({ status: 'under_evaluation' }).where(eq(applySubmissions.applicantEmail, 'a@example.org'));
    expect((await syncAll(h!.db, h!.cfg, fake.http)).synced).toBe(1);
    expect(fake.g.sheets.get('sheet-1')!.values.flat()).toContain('In review');
    expect(fake.g.writes).toBe(2);
    // stop updating: the link goes, the sheet stays
    expect((await mgr.raw('DELETE', `/apply/calls/${id}/sheet`)).status).toBe(200);
    expect(await h!.db.select().from(applySheets)).toHaveLength(0);
    expect(fake.g.sheets.has('sheet-1')).toBe(true);
    const actions = (await h!.db.select().from(auditLog)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['apply.sheets.connect', 'apply.sheets.link', 'apply.sheets.unlink']));
  });
});
