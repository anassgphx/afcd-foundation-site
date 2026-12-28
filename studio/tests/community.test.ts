// AFCD Community: posting with and without an account and the switches for it, joining with an email code, emails, what is public and when, moderation, votes, reports, the pages (escaping, French and Arabic), privacy and retention.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client, fakeRunner } from './helpers.ts';
import { auditLog, communityCodes, communityMembers, communityPosts, communityReports, communitySavedReplies, communitySessions, communityVotes, users } from '../src/server/db/schema.ts';
import { sendCommunityEmails } from '../src/server/modules/community/alerts.ts';
import { saveMailSettings, setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { contactQuestions, eraseCommunityData } from '../src/server/modules/community/service.ts';
import { communityPagesStale, communitySources, wordsHtml } from '../src/server/modules/community/render.ts';
import { Publisher } from '../src/server/modules/publish/service.ts';
import { buildLanguages, mapText } from '../../lib/i18n.mjs';
import { COMMUNITY_LINK_STRINGS, COMMUNITY_STRINGS, TOPBAR_STRINGS } from '../../lib/i18n-apply.mjs';
import { topbarValues } from '../../lib/topbar.mjs';
import { communityFooter, communityLink } from '../../lib/community-link.mjs';

const refresh = () => new Publisher(h.db, h.cfg, fakeRunner({ fail: () => failBuild })).refreshCommunityPages();
let h: Awaited<ReturnType<typeof makeApp>>, adm: Awaited<ReturnType<typeof client>>, sent: SendInput[], failMail = false, failBuild = false;
const SITE = 'https://example.org', P = communityPosts;
async function call(method: string, path: string, body?: unknown, o: { token?: string; ip?: string; origin?: string } = {}) {
  if (body && o.token && /^\/discussions/.test(path)) body = { name: names.get(o.token) ?? 'Salma', consent: true, ...body };
  const r = await h.app.request(`/community/v1${path}`, { method, headers: { Origin: o.origin ?? SITE, 'X-Forwarded-For': o.ip ?? '203.0.113.7', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) as any, headers: r.headers };
}
/** A browser that posted before under this name: its token. */
const names = new Map<string, string>();
let n = 0;
async function visitor_(name: string) {
  const token = `${++n}`.padStart(43, 'v'); names.set(token, name);
  await h.db.insert(communityMembers).values({ name, tokenHash: createHash('sha256').update(token).digest('hex'), consentAt: new Date() });
  return token;
}
const ask = (name: string, over = {}) => ({ name, email: `${name}@Example.org`, consent: true, website: '', ...over });
const codeIn = (m: SendInput) => /\b(\d{6})\b/.exec(m.text)![1];
async function join_(name: string, ip = '203.0.113.7') {
  const r = await call('POST', '/code', ask(name), { ip }); expect(r.status).toBe(200);
  const v = await call('POST', '/verify', { id: r.body.id, code: codeIn(sent.at(-1)!) }, { ip }); expect(v.status).toBe(200);
  return v.body.token as string;
}
const mailOn = async () => { const [u] = await h.db.select().from(users).where(eq(users.email, 'admin@afcd.test')); await saveMailSettings(h.db, h.cfg, { id: u.id, email: u.email }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' }); };
/** The switch for the whole community. */
async function accounts(on: boolean) { if (on) await mailOn(); expect((await adm.put('/community/accounts', { on })).status).toBe(200); }
const own = async (id: string, account: boolean | null) => adm.put(`/community/posts/${id}/account`, { account, rev: (await one(id)).rev });
const topic = (over = {}) => ({ kind: 'question', topic: 'volunteering', title: 'Can I volunteer at weekends?', body: 'I live in Marrakech and work on weekdays.', website: '', ...over });
const posts = () => h.db.select().from(P);
const one = async (id: string) => (await h.db.select().from(P).where(eq(P.id, id)))[0];
const act = async (id: string, a: string) => adm.post(`/community/posts/${id}/${a}`, { rev: (await one(id)).rev });
const page = (f = 'community.html') => readFileSync(join(h.siteRoot, f), 'utf8');
/** A discussion by this member, approved by the team. */
async function online(token: string, over = {}) {
  expect((await call('POST', '/discussions', topic(over), { token })).status).toBe(200);
  const p = (await posts()).filter((x) => !x.parentId).sort((a, b) => +b.createdAt - +a.createdAt)[0];
  if (p.status === 'waiting') expect((await act(p.id, 'approve')).status).toBe(200);
  return one(p.id);
}

beforeEach(async () => {
  sent = []; failMail = failBuild = false; names.clear();
  setSender(async (_s, m) => { if (failMail) throw new Error('421 try again later'); sent.push(m); return { messageId: '<fake@example.org>' }; });
  h = await makeApp({ runner: fakeRunner({ fail: () => failBuild }), cfg: { publicSiteUrl: 'https://example.org/' } });
  await addUser(h.db, 'admin@afcd.test', 'website_admin'); await addUser(h.db, 'ed@afcd.test', 'content_editor');
  adm = await client(h.app, 'admin@afcd.test');
  expect((await adm.put('/community/state', { state: 'open' })).status).toBe(200);
});
afterEach(async () => { setSender(null); await h?.close(); });

describe('opening the community', () => {
  it('has no page and takes nothing until the team opens it, and can be paused or taken off', async () => {
    const t = await visitor_('Salma'), d = await online(t), file = `community-${d.slug}.html`;
    expect(existsSync(join(h.siteRoot, file))).toBe(true); expect(page()).toContain('id="cm-new"');
    await adm.put('/community/state', { state: 'paused' });
    expect(page()).not.toContain('id="cm-new"'); expect(page()).toContain('weekends');
    for (const r of [await call('POST', '/discussions', topic(), { token: t }), await call('POST', `/discussions/${d.id}/replies`, { body: 'Me too' }, { token: t }), await call('POST', `/posts/${d.id}/vote`, { on: true }, { token: t })]) expect(r.status).toBe(503);
    await adm.put('/community/state', { state: 'hidden' });
    expect(readdirSync(h.siteRoot).filter((f) => f.startsWith('community'))).toEqual([]); expect(readdirSync(join(h.siteRoot, 'src/pages')).filter((f) => f.startsWith('community'))).toEqual([]);
    expect((await call('GET', `/discussions/${d.id}`)).status).toBe(404); expect((await call('POST', '/discussions', topic(), { token: t })).status).toBe(404);
    expect(await posts()).toHaveLength(1);   // nothing is deleted
  });
});

describe('posting without an account', () => {
  const first = (over = {}) => topic({ name: 'Salma', consent: true, ...over });
  it('needs only a first name and a yes to the rules; the browser is remembered, not the person', async () => {
    const r = await call('POST', '/discussions', first()); expect(r.status).toBe(200); expect(r.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(r.body.status).toBe('waiting'); expect(r.body.token).toMatch(/^[\w-]{43}$/);
    const again = await call('POST', '/discussions', first({ title: 'A second question here', name: 'Salma B' }), { token: r.body.token }); expect(again.body.token).toBeUndefined();
    expect((await call('GET', '/me', undefined, { token: r.body.token })).body).toMatchObject({ name: 'Salma B', votes: [], own: [], waiting: [{}, {}] });
    expect((await posts()).map((p) => p.name).sort()).toEqual(['Salma', 'Salma B']); expect(await h.db.select().from(communityMembers)).toHaveLength(1);
    const stored = JSON.stringify([await h.db.select().from(communityMembers), await posts()]); expect(stored).not.toContain(r.body.token); expect(stored).not.toContain('203.0.113.7'); expect(sent).toHaveLength(0);
    expect((await call('POST', '/code', ask('Salma'))).status).toBe(409); expect(page()).not.toContain('cm-join'); expect(page()).toContain('No account needed.');
  });
  it('refuses bad names, no consent, other websites and floods', async () => {
    for (const bad of [{ consent: false }, { consent: undefined }, { name: 'S' }, { name: '' }, { name: 'AFCD Team' }, { name: 'a@b.co' }, { name: 'www.shop' }, { email: 'a@b.co' }]) expect((await call('POST', '/discussions', first(bad))).status, JSON.stringify(bad)).toBe(422);
    expect((await call('POST', '/discussions', first(), { origin: 'https://evil.example' })).status).toBe(403); expect(await h.db.select().from(communityMembers)).toHaveLength(0);
    const st = []; for (let i = 0; i < 41; i++) st.push((await call('POST', '/discussions', first({ title: `Question number ${i} here` }), { ip: '192.0.2.9' })).status);
    expect(st.filter((x) => x === 200)).toHaveLength(40); expect(st[40]).toBe(429); expect((await call('POST', '/discussions', first(), { ip: '192.0.2.10' })).status).toBe(200);
  });
  it('sends bots and link lists to spam, with the same answer', async () => {
    expect((await call('POST', '/discussions', first({ website: 'x' }))).body.status).toBe('waiting'); expect((await call('POST', '/discussions', first({ title: 'Buy cheap things now', body: 'https://a.example https://b.example https://c.example' }))).body.status).toBe('waiting');
    expect((await posts()).map((p) => [p.spam, p.hold])).toEqual([[true, 'bot'], [true, 'links']]);
  });
});

describe('joining, when accounts are on', () => {
  beforeEach(async () => { await accounts(true); });
  it('sends a code, never says who is a member, and keeps no code, token or IP address in clear', async () => {
    const r = await call('POST', '/code', ask('Salma')); expect(r.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(sent).toHaveLength(1); expect(sent[0].to).toBe('salma@example.org'); expect(sent[0].subject).not.toMatch(/\d{6}/);
    const code = codeIn(sent[0]), v = await call('POST', '/verify', { id: r.body.id, code });
    expect(v.body).toMatchObject({ name: 'Salma', account: true, notify: true });
    const stored = JSON.stringify([await h.db.select().from(communityCodes), await h.db.select().from(communitySessions)]);
    expect(stored).not.toContain(v.body.token); expect(stored).not.toContain('203.0.113.7'); expect(stored).not.toContain(`"${code}"`);
    const again = await call('POST', '/code', ask('Salma')); expect(Object.keys(again.body)).toEqual(['id']);
    expect((await call('POST', '/verify', { id: again.body.id, code: codeIn(sent[1]) })).status).toBe(200);
    expect(await h.db.select().from(communityMembers)).toHaveLength(1);
  });
  it('allows five tries, one use and fifteen minutes', async () => {
    const id = (await call('POST', '/code', ask('Salma'))).body.id, code = codeIn(sent[0]), wrong = code === '000000' ? '000001' : '000000';
    const tries = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/verify', { id, code: wrong }))); expect(tries.every((t) => t.status === 422)).toBe(true);
    expect((await call('POST', '/verify', { id, code })).status).toBe(422);
    const b = (await call('POST', '/code', ask('Salma'))).body.id, c = codeIn(sent[1]);
    const twice = await Promise.all([call('POST', '/verify', { id: b, code: c }), call('POST', '/verify', { id: b, code: c })]); expect(twice.map((x) => x.status).sort()).toEqual([200, 422]);
    const late = (await call('POST', '/code', ask('Salma'))).body.id; await h.db.update(communityCodes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(communityCodes.id, late));
    expect((await call('POST', '/verify', { id: late, code: codeIn(sent[2]) })).status).toBe(422);
  });
  it('refuses bad input, other websites, floods and reserved names; a bot gets no email', async () => {
    for (const bad of [{ consent: false }, { email: 'nope' }, { name: 'S' }, { name: 'AFCD Team' }, { name: 'a@b.co' }, { role: 'team' }]) expect((await call('POST', '/code', ask('Salma', bad))).status, JSON.stringify(bad)).toBe(422);
    expect((await call('POST', '/code', ask('Salma'), { origin: 'https://evil.example' })).status).toBe(403);
    expect((await call('POST', '/code', ask('Bot', { website: 'x' }))).status).toBe(200); expect(sent).toHaveLength(0);
    const st = []; for (let i = 0; i < 5; i++) st.push((await call('POST', '/code', ask('Salma'), { ip: `198.51.100.${i}` })).status); expect(st).toEqual([200, 200, 200, 200, 429]);
    const ip = []; for (let i = 0; i < 11; i++) ip.push((await call('POST', '/code', ask(`Person${'abcdefghijkl'[i]}`), { ip: '192.0.2.9' })).status); expect(ip.filter((s) => s === 200)).toHaveLength(10); expect(ip[10]).toBe(429);
    failMail = true; expect((await call('POST', '/code', ask('Nora'), { ip: '192.0.2.10' })).status).toBe(503);
  });
});

describe('the account switches', () => {
  it('are off at first, need working email, and only the Inbox team can change them', async () => {
    expect((await adm.get('/community')).body).toMatchObject({ accounts: false, mailReady: false, own: { needed: 0, free: 0 } });
    const d = await online(await visitor_('Salma')); expect((await adm.put('/community/accounts', { on: true })).status).toBe(409); expect((await own(d.id, true)).status).toBe(409);
    const ed = await client(h.app, 'ed@afcd.test'); expect((await ed.put('/community/accounts', { on: false })).status).toBe(403); expect((await ed.put(`/community/posts/${d.id}/account`, { account: false, rev: 1 })).status).toBe(403);
    expect((await adm.put(`/community/posts/${d.id}/account`, { account: false, rev: 1 })).status).toBe(409);   // changed meanwhile
  });
  it('for the community: posting, replying and voting need an account, then no longer', async () => {
    const v = await visitor_('Salma'), d = await online(v); await accounts(true); const o = await visitor_('Omar');
    expect(page()).toContain('id="cm-join"'); expect(page()).toContain('data-account'); expect(page()).not.toContain('No account needed.'); expect(await communityPagesStale(h.db, h.cfg)).toBe(false);
    for (const t of [undefined, o]) for (const r of [await call('POST', '/discussions', topic({ name: 'Omar', consent: true }), { token: t }), await call('POST', `/discussions/${d.id}/replies`, { body: 'Me too', name: 'Omar', consent: true }, { token: t }), await call('POST', `/posts/${d.id}/vote`, { on: true }, { token: t })]) expect(r.status).toBe(401);
    const a = await join_('Nora'); expect((await call('POST', `/discussions/${d.id}/replies`, { body: 'Me too', name: 'Someone else' }, { token: a })).body).toEqual({ status: 'waiting' }); expect((await posts()).find((p) => p.body === 'Me too')!.name).toBe('Nora');
    expect((await call('POST', `/posts/${d.id}/vote`, { on: true }, { token: a })).body.count).toBe(1);
    expect((await adm.get('/community/members')).body.members.map((m: any) => [m.name, m.email]).sort()).toEqual([['Nora', 'nora@example.org'], ['Omar', ''], ['Salma', '']]);
    await accounts(false); expect((await call('POST', `/discussions/${d.id}/replies`, { body: 'Back again' }, { token: o })).status).toBe(200); expect((await call('POST', `/discussions/${d.id}/replies`, { body: 'Still here' }, { token: a })).status).toBe(200); expect(page()).not.toContain('id="cm-join"');
  });
  it('for one discussion: its own setting wins, both ways, and it can follow the community again', async () => {
    const o = await visitor_('Omar'), d = await online(await visitor_('Salma')), e = await online(await visitor_('Lina'), { title: 'Another discussion here' }), say = async (id: string, body: string) => (await call('POST', `/discussions/${id}/replies`, { body }, { token: o })).status, file = `community-${d.slug}.html`;
    await mailOn(); expect((await own(d.id, true)).body.site).toBe('updated'); expect(page(file)).toContain('id="cm-join"'); expect(page()).not.toContain('id="cm-join"');
    expect(await say(d.id, 'One')).toBe(401); expect(await say(e.id, 'Two')).toBe(200); expect((await adm.get('/community')).body).toMatchObject({ accounts: false, own: { needed: 1, free: 0 } }); await join_('Nora');
    await accounts(true); await own(d.id, false); expect(page(file)).not.toContain('id="cm-join"'); expect(await say(d.id, 'Three')).toBe(200); expect(await say(e.id, 'Four')).toBe(401);
    await own(d.id, null); expect(await say(d.id, 'Five')).toBe(401); const r = (await posts()).find((p) => p.parentId)!; expect((await own(r.id, true)).status).toBe(409);
    await adm.post('/community/discussions', { kind: 'idea', topic: 'ideas', title: 'Open to every visitor', body: 'Tell us.', account: false, publish: true }); expect(await say((await posts()).find((p) => p.title === 'Open to every visitor')!.id, 'Six')).toBe(200);
  });
  it('keep a visitor’s posts, votes and block when they join from the same browser', async () => {
    const v = await visitor_('Salma'), d = await online(v), e = await online(await visitor_('Omar'), { title: 'Another discussion here' }); await call('POST', `/posts/${e.id}/vote`, { on: true }, { token: v }); await adm.post(`/community/members/${d.memberId}/block`); await accounts(true);
    const r = await call('POST', '/code', ask('Salma')), t = (await call('POST', '/verify', { id: r.body.id, code: codeIn(sent.at(-1)!) }, { token: v })).body.token;
    expect((await call('GET', '/me', undefined, { token: t })).body).toMatchObject({ account: true, votes: [e.id], own: [d.id] }); expect((await call('GET', '/me', undefined, { token: v })).status).toBe(401);
    expect((await call('POST', '/discussions', topic({ title: 'Trying once again' }), { token: t })).body).toEqual({ status: 'waiting' }); expect((await posts()).find((p) => p.title === 'Trying once again')).toMatchObject({ spam: true, hold: 'blocked' });
  });
  it('let people sign out, choose their emails and delete the account', async () => {
    await accounts(true); const t = await join_('Salma'), d = await online(t);
    expect((await call('PUT', '/me', { notify: false }, { token: t })).body.notify).toBe(false); expect((await call('PUT', '/me', { notify: false }, { token: await visitor_('Omar') })).status).toBe(409);
    await call('POST', '/signout', {}, { token: t }); expect((await call('GET', '/me', undefined, { token: t })).status).toBe(401);
    const again = await join_('Salma'); await call('DELETE', '/me', undefined, { token: again }); expect(JSON.stringify([await posts(), await h.db.select().from(communityMembers), await h.db.select().from(communityCodes), await h.db.select().from(communitySessions)])).not.toMatch(/salma/i); expect((await one(d.id)).status).toBe('published');
  });
});

describe('posting', () => {
  it('waits for the team, and shows a waiting post only in the browser that sent it', async () => {
    expect((await call('GET', '/me')).status).toBe(401); expect((await call('GET', '/me', undefined, { token: 'x'.repeat(43) })).status).toBe(401);
    const a = await visitor_('Salma'), b = await visitor_('Omar');
    expect((await call('POST', '/discussions', topic(), { token: a })).body.status).toBe('waiting');
    const [p] = await posts(); expect(p.hold).toBe('check'); expect(page()).not.toContain('weekends');
    expect((await call('GET', '/me', undefined, { token: a })).body.waiting).toHaveLength(1); expect((await call('GET', '/me', undefined, { token: b })).body.waiting).toHaveLength(0);
    expect((await call('GET', `/discussions/${p.id}`)).status).toBe(404); expect((await adm.get('/community/count')).body.waiting).toBe(1);
    expect((await act(p.id, 'approve')).body.site).toBe('updated');
    expect(page()).toContain('weekends'); expect(page(`community-${p.slug}.html`)).toContain('Marrakech'); expect(page() + page(`community-${p.slug}.html`)).toContain('<bdi>Salma</bdi>');
  });
  it('checks every post, however many were approved, and says why to look twice', async () => {
    const t = await visitor_('Salma'); for (let i = 0; i < 4; i++) await online(t, { title: `Question number ${i} from me` });
    await h.db.update(P).set({ createdAt: new Date(Date.now() - 36e5) });
    for (const [body, hold] of [['A plain fifth question.', 'check'], ['Look at https://a.example now', 'links'], ['Call me on 0612 34 56 78', 'contact_details']]) {
      expect((await call('POST', '/discussions', topic({ title: `About ${body}`, body }), { token: t })).body.status).toBe('waiting'); expect((await posts()).find((p) => p.body === body)!.hold).toBe(hold);
    }
  });
  it('refuses bad input, the same post twice and a flood', async () => {
    const t = await visitor_('Salma');
    for (const bad of [{ title: 'Short' }, { body: 'x' }, { body: 'x'.repeat(2001) }, { topic: 'other' }, { kind: 'poll' }, { status: 'published' }, { author: 'team' }]) expect((await call('POST', '/discussions', topic(bad), { token: t })).status, JSON.stringify(bad)).toBe(422);
    expect((await call('POST', '/discussions', topic(), { token: t })).status).toBe(200); expect((await call('POST', '/discussions', topic(), { token: t })).status).toBe(409);
    const st = []; for (let i = 0; i < 5; i++) st.push((await call('POST', '/discussions', topic({ title: `Another question ${i}` }), { token: t })).status); expect(st).toEqual([200, 200, 200, 200, 429]);
  });
  it('shows an approved reply at once, in the reader’s language', async () => {
    const a = await visitor_('Salma'), b = await visitor_('Omar'), d = await online(a);
    expect((await call('POST', `/discussions/${d.id}/replies`, { body: 'Reply' }, { token: b })).body.status).toBe('waiting');
    const r = (await posts()).find((x) => x.parentId)!; expect((await call('GET', `/discussions/${d.id}`)).body.count).toBe(0);
    await act(r.id, 'approve'); await adm.post(`/community/discussions/${d.id}/reply`, { body: 'Yes, see https://example.org/x.' });
    const en = (await call('GET', `/discussions/${d.id}`)).body, fr = (await call('GET', `/discussions/${d.id}?lang=fr`)).body;
    expect(en.count).toBe(2); expect(en.html.indexOf('AFCD team')).toBeLessThan(en.html.indexOf('Omar')); expect(en.html).toContain('href="https://example.org/x"');
    expect(fr.html).toContain('Équipe AFCD'); expect(fr.html).toContain('<bdi>Reply</bdi>');
    await act(d.id, 'close'); expect((await call('POST', `/discussions/${d.id}/replies`, { body: 'Too late' }, { token: b })).status).toBe(409);
  });
  it('counts one vote per browser, never on one’s own post, without rebuilding the website', async () => {
    const a = await visitor_('Salma'), b = await visitor_('Omar'), d = await online(a);
    expect((await call('POST', `/posts/${d.id}/vote`, { on: true }, { token: a })).status).toBe(409);
    await call('POST', `/posts/${d.id}/vote`, { on: true }, { token: b }); expect((await call('POST', `/posts/${d.id}/vote`, { on: true }, { token: b })).body).toEqual({ on: true, count: 1 });
    expect(await communityPagesStale(h.db, h.cfg)).toBe(false); expect((await call('GET', '/me', undefined, { token: b })).body.votes).toEqual([d.id]);
    expect((await call('POST', `/posts/${d.id}/vote`, { on: false }, { token: b })).body.count).toBe(0);
    const v = (await call('POST', `/posts/${d.id}/vote`, { on: true })).body; expect(v).toMatchObject({ on: true, count: 1 });   // a browser we don’t know yet, without a name
    expect((await call('GET', '/me', undefined, { token: v.token })).body).toMatchObject({ name: '', votes: [d.id] }); expect((await adm.get('/community/members')).body.members).toHaveLength(2);
  });
  it('lets people delete their own post, but not a discussion others answered, nor anyone else’s post', async () => {
    const a = await visitor_('Salma'), b = await visitor_('Omar'), d = await online(a);
    expect((await call('DELETE', `/posts/${d.id}`, undefined, { token: b })).status).toBe(404);
    await adm.post(`/community/discussions/${d.id}/reply`, { body: 'Yes.' }); expect((await call('DELETE', `/posts/${d.id}`, undefined, { token: a })).status).toBe(409);
    const e = await online(a, { title: 'A second question here' }); expect((await call('DELETE', `/posts/${e.id}`, undefined, { token: a })).status).toBe(200);
    expect(await communityPagesStale(h.db, h.cfg)).toBe(true); await refresh(); expect(existsSync(join(h.siteRoot, `community-${e.slug}.html`))).toBe(false);
  });
});

describe('the team', () => {
  it('is the only one who can see or change anything', async () => {
    const t = await visitor_('Salma'), d = await online(t), ed = await client(h.app, 'ed@afcd.test');
    expect((await ed.get('/community')).status).toBe(403); expect((await ed.get('/community/members')).status).toBe(403); expect((await ed.post(`/community/posts/${d.id}/remove`, { rev: d.rev })).status).toBe(403);
    expect((await h.app.request('/studio/api/community')).status).toBe(401); expect((await h.app.request('/studio/api/community', { headers: { Authorization: `Bearer ${t}` } })).status).toBe(401);
  });
  it('approves, refuses, removes, pins and chooses the best answer; never overwrites a colleague', async () => {
    const a = await visitor_('Salma'), b = await visitor_('Omar'), d = await online(a), e = await online(b, { title: 'An older idea to share', kind: 'idea' });
    expect((await adm.post(`/community/posts/${d.id}/pin`, { rev: 1 })).status).toBe(409);
    expect((await act(d.id, 'pin')).status).toBe(200); expect(page().indexOf(d.title)).toBeLessThan(page().indexOf(e.title));
    await call('POST', `/discussions/${d.id}/replies`, { body: 'First reply' }, { token: b }); await call('POST', `/discussions/${d.id}/replies`, { body: 'Second reply' }, { token: b });
    const rs = (await posts()).filter((x) => x.parentId); for (const r of rs) await act(r.id, 'approve'); await act(rs[0].id, 'best'); await act(rs[1].id, 'best');
    expect((await posts()).filter((x) => x.best).map((x) => x.id)).toEqual([rs[1].id]); expect(page(`community-${d.slug}.html`)).toContain('Best answer');
    expect((await adm.raw('DELETE', `/community/posts/${d.id}`)).status).toBe(409);
    await act(d.id, 'remove'); expect(existsSync(join(h.siteRoot, `community-${d.slug}.html`))).toBe(false); expect(page()).not.toContain(d.title); expect((await call('GET', `/discussions/${d.id}`)).status).toBe(404);
    expect((await call('POST', `/posts/${rs[0].id}/vote`, { on: true }, { token: a })).status).toBe(404);
    await act(d.id, 'reopen'); await act(d.id, 'approve'); expect(page()).toContain(d.title);
    await act(e.id, 'remove'); expect((await adm.raw('DELETE', `/community/posts/${e.id}`)).status).toBe(200);
  });
  it('corrects a post and keeps the first wording for staff only', async () => {
    const d = await online(await visitor_('Salma')); const { kind, topic: tp, title } = d;
    expect((await adm.put(`/community/posts/${d.id}`, { kind, topic: tp, title, body: 'I live near the city.', rev: d.rev })).status).toBe(200);
    expect(page(`community-${d.slug}.html`)).toContain('near the city'); expect(page(`community-${d.slug}.html`)).not.toContain('Marrakech'); expect((await one(d.id)).original).toContain('Marrakech');
  });
  it('keeps the change when the website build fails, and catches up later', async () => {
    const d = await online(await visitor_('Salma')); failBuild = true; expect((await act(d.id, 'remove')).body.site).toBe('later'); expect((await one(d.id)).status).toBe('removed');
    failBuild = false; expect(await refresh()).toBe(true); expect(page()).not.toContain(d.title);
  });
  it('blocks a browser quietly: waiting posts refused, the next ones go to spam, votes don’t count', async () => {
    const t = await visitor_('Salma'), d = await online(t), e = await online(await visitor_('Omar'), { title: 'Another discussion here' }); await call('POST', '/discussions', topic({ title: 'Still waiting for you' }), { token: t });
    expect((await adm.post(`/community/members/${d.memberId}/block`, { removePosts: true })).status).toBe(200);
    expect((await posts()).filter((p) => p.memberId === d.memberId).map((p) => p.status).sort()).toEqual(['refused', 'removed']); expect(existsSync(join(h.siteRoot, `community-${d.slug}.html`))).toBe(false);
    const r = await call('POST', '/discussions', topic({ title: 'Trying once again' }), { token: t }); expect(r.body).toEqual({ status: 'waiting' }); expect((await posts()).find((p) => p.title === 'Trying once again')).toMatchObject({ spam: true, hold: 'blocked' });
    expect((await call('POST', `/posts/${e.id}/vote`, { on: true }, { token: t })).body.count).toBe(0);
    await adm.post(`/community/members/${d.memberId}/unblock`); await call('POST', '/discussions', topic({ title: 'Allowed again now' }), { token: t }); expect((await posts()).find((p) => p.title === 'Allowed again now')!.spam).toBe(false);
  });
  it('sees reports from anyone, once per visitor, and can keep the post', async () => {
    const d = await online(await visitor_('Salma')); const rep = (ip: string, over = {}) => call('POST', `/posts/${d.id}/report`, { reason: 'rude', note: 'Please look', website: '', ...over }, { ip });
    expect((await rep('192.0.2.1', { reason: 'nope' })).status).toBe(422); await rep('192.0.2.1'); await rep('192.0.2.1'); await rep('192.0.2.2');
    const l = (await adm.get('/community?view=reported')).body; expect(l.rows).toHaveLength(1); expect(l.rows[0].reports).toHaveLength(2); expect(JSON.stringify(await h.db.select().from(communityReports))).not.toContain('192.0.2');
    await act(d.id, 'keep'); expect((await adm.get('/community?view=reported')).body.rows).toHaveLength(0); expect((await one(d.id)).status).toBe('published');
  });
  it('lists what has no team reply, and starts from the Contact page questions', async () => {
    const d = await online(await visitor_('Salma')); expect((await adm.get('/community?view=unanswered')).body.rows.map((r: any) => r.id)).toEqual([d.id]);
    writeFileSync(join(h.siteRoot, 'contact.html'), readFileSync(join(__dirname, '../../src/pages/contact.html'), 'utf8').replace(/\sdata-sf="[^"]*"/g, ''));
    expect(contactQuestions(h.cfg)).toHaveLength(4); expect((await adm.get('/community')).body.contactQuestions).toBe(4);
    expect((await adm.post('/community/import-contact')).body.added).toBe(4); expect((await adm.post('/community/import-contact')).body.added).toBe(0); expect((await adm.get('/community')).body.contactQuestions).toBe(0);
    await adm.post(`/community/discussions/${d.id}/reply`, { body: 'Yes, you can.' }); expect((await adm.get('/community?view=unanswered')).body.rows).toHaveLength(0);
    const q = (await adm.get('/community')).body.rows; expect(q).toHaveLength(4); expect(q.every((x: any) => x.author === 'team' && x.replies === 1)).toBe(true); expect(page()).not.toContain(q[0].title);
    await act(q[0].id, 'approve'); expect(page()).toContain('AFCD replied');
  });
  it('never writes anyone’s words, name or email in the activity log', async () => {
    const d = await online(await visitor_('Salma')); await adm.post(`/community/discussions/${d.id}/reply`, { body: 'Every Saturday.' }); await act(d.id, 'remove');
    const log = (await h.db.select().from(auditLog)).filter((x) => x.action.startsWith('community')); expect(log.length).toBeGreaterThan(3); expect(JSON.stringify(log)).not.toMatch(/weekends|salma|Marrakech|Saturday/i);
  });
});

describe('emails to people with an account', () => {
  beforeEach(async () => { await accounts(true); });
  it('tells the author about approval and replies, once, and stops when asked', async () => {
    const a = await join_('Salma'), b = await join_('Omar'), d = await online(a); sent = [];
    expect(await sendCommunityEmails(h.db, h.cfg)).toBe(1); expect(sent[0]).toMatchObject({ to: 'salma@example.org' }); expect(sent[0].text).toContain('https://example.org/community-');
    await adm.post(`/community/discussions/${d.id}/reply`, { body: 'Yes, every Saturday.' }); await call('POST', `/discussions/${d.id}/replies`, { body: 'I will come' }, { token: a });
    const own = (await posts()).find((x) => x.body === 'I will come')!; await act(own.id, 'approve'); await h.db.update(P).set({ tell: null });
    const both = await Promise.all([sendCommunityEmails(h.db, h.cfg), sendCommunityEmails(h.db, h.cfg)]); expect(both[0] + both[1]).toBe(1);
    expect(sent[1].subject).toContain('team replied'); expect(sent[1].text).toContain('every Saturday'); expect(sent[1].text + sent[1].html).not.toMatch(/omar/i);
    const link = /https?:\/\/[^\s"<]+\/community\/v1\/emails\/stop\/[\w-]+/.exec(sent[1].text)![0], path = new URL(link).pathname;
    expect((await h.app.request(path)).status).toBe(200); expect((await h.db.select().from(communityMembers)).every((m) => m.notify)).toBe(true);
    expect((await h.app.request(path, { method: 'POST' })).status).toBe(200); await call('POST', `/discussions/${d.id}/replies`, { body: 'Me too' }, { token: b });
    await act((await posts()).find((x) => x.body === 'Me too')!.id, 'approve'); await h.db.update(P).set({ tell: null }); expect(await sendCommunityEmails(h.db, h.cfg)).toBe(0);
  });
  it('marks a failed email and drops old ones', async () => {
    const d = await online(await join_('Salma')); failMail = true; await sendCommunityEmails(h.db, h.cfg); expect((await one(d.id)).tell).toBe('failed');
    failMail = false; sent = []; await h.db.update(P).set({ tell: 'due', publishedAt: new Date(Date.now() - 3 * 864e5) }); expect(await sendCommunityEmails(h.db, h.cfg)).toBe(0); expect((await one(d.id)).tell).toBeNull();
  });
});

describe('the pages', () => {
  it('escape everything people type, in the text, the title and the live replies', async () => {
    const a = await visitor_('Salma'), d = await online(a, { title: '<img src=x onerror=alert(1)> {{nav}} $& "quoted"', body: '<script>x</script> {{title}} https://a.example' });
    await call('POST', `/discussions/${d.id}/replies`, { body: '<b onclick=x>hi</b> {{title}}' }, { token: a }); await act((await posts()).find((x) => x.parentId)!.id, 'approve');
    const live = (await call('GET', `/discussions/${d.id}`)).body.html, src = (await communitySources(h.db, h.cfg)).get(`community-${d.slug}.html`)!;
    for (const x of [page(), page(`community-${d.slug}.html`), src, live]) { expect(x).not.toMatch(/<img src=x|<script>x|<b onclick|\{\{(nav|title)/); }
    expect(src.split('---')[1]).not.toMatch(/[<>{}$"\\]/); expect(src).not.toContain('href="https://a.example');
    expect(wordsHtml('javascript:alert(1)', true)).not.toContain('<a'); expect(wordsHtml('https://x.example/"onclick="a', true)).not.toContain('"onclick'); expect(wordsHtml('https://x.example', false)).not.toContain('<a');
  });
  it('have French and Arabic for every fixed phrase, and never translate what people wrote', async () => {
    const b = await visitor_('Topic'), d = await online(await visitor_('Report'), { title: 'Discussions Replies Close', body: 'Helpful and Report' }); await online(b, { title: 'An idea about gardens', kind: 'idea', topic: 'ideas' }); await online(b, { title: 'What I learned there', kind: 'experience', topic: 'civic' });
    await act(d.id, 'pin'); await adm.post(`/community/discussions/${d.id}/reply`, { body: 'Send' }); await act((await posts()).find((x) => x.parentId)!.id, 'best');
    const legal = (s: string) => [s.replace(/<!--legal:else-->[\s\S]*?<!--\/legal-->/g, '').replace(/<!--legal:[^>]*-->/g, ''), s.replace(/<!--legal:[^>]*\.html-->[\s\S]*?<!--legal:else-->/g, '').replace(/<!--\/legal-->/g, '')];
    const check = async () => { const missing = new Set<string>(); for (const [f, src] of await communitySources(h.db, h.cfg)) for (const s of legal(src.replace(/^---[\s\S]*?---\n/, '')))
      mapText(`<!DOCTYPE html>\n<html lang="en" dir="ltr">\n<head>\n${f === 'community.html' ? `<title>AFCD Community · AFCD Foundation</title>\n<meta name="description" content="${/description: (.*)/.exec(src)![1]}">\n` : ''}</head>\n<body><main id="main">${s}</main></body></html>`,
        (k: string, _kind: string, where: string) => { if (where !== 'bdi' && !(k in COMMUNITY_STRINGS.fr && k in COMMUNITY_STRINGS.ar)) missing.add(k); return null; }); expect([...missing]).toEqual([]); };
    await check(); await accounts(true); await check(); await accounts(false); await act(d.id, 'close'); await check(); const html = legal((await communitySources(h.db, h.cfg)).get(`community-${d.slug}.html`)!.replace(/^---[\s\S]*?---\n/, ''))[0];
    await adm.put('/community/state', { state: 'paused' }); await check(); await h.db.delete(P); await check();
    const root = mkdtempSync(join(tmpdir(), 'cm-i18n-')); mkdirSync(join(root, 'src/i18n'), { recursive: true }); mkdirSync(join(root, 'out/assets'), { recursive: true });
    writeFileSync(join(root, 'src/i18n/fr.json'), JSON.stringify({ status: 'approved', revision: 'r1', strings: {} })); writeFileSync(join(root, 'out/assets/main.js'), '');
    writeFileSync(join(root, 'out/community-x-0000aaaa.html'), `<!DOCTYPE html>\n<html lang="en" dir="ltr">\n<head>\n<title>x</title>\n</head>\n<body><main id="main">${html}</main></body></html>`);
    buildLanguages({ src: join(root, 'src'), outDir: join(root, 'out'), files: ['community-x-0000aaaa.html'], site: 'https://example.org/', production: true, lastmod: () => '2026-12-01', noindexFiles: new Set() });
    const fr = readFileSync(join(root, 'out/fr/community-x-0000aaaa.html'), 'utf8'); expect(fr).toContain('Règles de la communauté'); expect(fr).toContain('<bdi>Discussions Replies Close</bdi>'); expect(fr).toContain('<bdi>Report</bdi>');
  });
});

describe('checking many posts, saved replies, assigning and numbers', () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 36e5);
  const ids = async () => Object.fromEntries((await h.db.select().from(users)).map((u) => [u.email.split('@')[0], u.id])) as Record<string, string>;
  const waitingPosts = async (n: number) => (await h.db.insert(P).values(Array.from({ length: n }, (_x, i) => ({ kind: 'question' as const, topic: 'general', title: `Invented question number ${i}`, body: 'Invented text for a test.', slug: `invented-${i}-0000000${i}`, name: 'Salma' }))).returning());

  it('approves or refuses several at once, skips what a colleague changed, and builds the website once', async () => {
    const [a, b, c] = await waitingPosts(3), [r] = await h.db.insert(P).values({ parentId: a.id, body: 'A reply that waits too.', name: 'Omar' }).returning();
    await h.db.update(P).set({ rev: 9 }).where(eq(P.id, c.id));
    const item = (p: { id: string; rev: number }) => ({ id: p.id, rev: p.rev });
    const res = await adm.post('/community/bulk', { action: 'approve', posts: [r, a, b, c].map(item) });
    expect(res.status).toBe(200); expect(res.body).toMatchObject({ done: 3, skipped: 1, site: 'updated' });
    expect([(await one(a.id)).status, (await one(r.id)).status, (await one(b.id)).status, (await one(c.id)).status]).toEqual(['published', 'published', 'published', 'waiting']);
    expect(page()).toContain('Invented question number 1'); expect(page()).not.toContain('Invented question number 2');
    expect((await h.db.select().from(auditLog)).filter((x) => x.action === 'community.pages_refresh').length).toBeLessThanOrEqual(2);   // opening the community, then once for all of them
    const d = await waitingPosts(1).catch(() => []); expect(d).toEqual([]);   // same slug: refused by the database
    expect((await adm.post('/community/bulk', { action: 'refuse', posts: [{ id: c.id, rev: 9 }] })).body).toMatchObject({ done: 1, skipped: 0, site: null }); expect((await one(c.id)).status).toBe('refused');
    for (const bad of [{ action: 'remove', posts: [item(a)] }, { action: 'approve', posts: [] }, { action: 'approve', posts: Array.from({ length: 101 }, () => item(a)) }]) expect((await adm.post('/community/bulk', bad)).status).toBe(422);
  });
  it('keeps saved replies for the team only', async () => {
    const r = await adm.post('/community/saved-replies', { title: 'How to volunteer', body: 'Invented answer.' }); expect(r.status).toBe(200);
    expect((await adm.put(`/community/saved-replies/${r.body.id}`, { title: 'Volunteering', body: 'Changed answer.' })).status).toBe(200);
    expect((await adm.get('/community/saved-replies')).body.replies).toEqual([{ id: r.body.id, title: 'Volunteering', body: 'Changed answer.' }]);
    expect((await adm.post('/community/saved-replies', { title: '', body: '' })).status).toBe(422);
    const ed = await client(h.app, 'ed@afcd.test'); for (const x of [await ed.get('/community/saved-replies'), await ed.post('/community/saved-replies', { title: 'Mine', body: 'Text' }), await ed.post('/community/bulk', { action: 'approve', posts: [] })]) expect(x.status).toBe(403);
    expect(page()).not.toContain('Changed answer');
    expect((await adm.raw('DELETE', `/community/saved-replies/${r.body.id}`)).status).toBe(200); expect(await h.db.select().from(communitySavedReplies)).toEqual([]);
    expect(JSON.stringify(await h.db.select().from(auditLog))).not.toMatch(/Changed answer|Invented answer/);
  });
  it('gives a post to someone who can answer, without changing the post or the website', async () => {
    await addUser(h.db, 'mate@afcd.test', 'website_admin'); const u = await ids(), [p] = await waitingPosts(1), to = (id: string | null) => adm.put(`/community/posts/${p.id}/assigned`, { to: id });
    expect((await to(u.mate)).status).toBe(200); expect(await one(p.id)).toMatchObject({ assignedTo: u.mate, rev: p.rev });
    expect((await to(u.ed)).status).toBe(422);   // cannot answer
    const l = (await adm.get('/community?view=review')).body; expect(l.rows[0].assignedTo).toBe(u.mate); expect(l.team.map((x: any) => x.id).sort()).toEqual([u.admin, u.mate].sort());
    expect((await act(p.id, 'approve')).status).toBe(200); expect((await one(p.id)).assignedTo).toBe(u.mate); expect(page()).not.toContain(u.mate);
    expect((await to(null)).status).toBe(200); expect((await one(p.id)).assignedTo).toBe(null);
  });
  it('counts the last 30 days: posts, people, time to check and time to our reply', async () => {
    const empty = (await adm.get('/community')).body.stats; expect(empty).toEqual({ posts: 0, people: 0, checkHours: null, replyHours: null });
    const [m] = await h.db.insert(communityMembers).values({ name: 'Salma', tokenHash: 'x', consentAt: new Date() }).returning(), base = { kind: 'question' as const, topic: 'general', body: 'Invented.', name: 'Salma', memberId: m.id, status: 'published' as const };
    const [a] = await h.db.insert(P).values([{ ...base, title: 'First invented', slug: 'a-00000001', createdAt: ago(50), publishedAt: ago(48) }, { ...base, title: 'Second invented', slug: 'b-00000002', createdAt: ago(30), publishedAt: ago(24) },
      { ...base, title: 'Old invented', slug: 'c-00000003', createdAt: ago(24 * 40), publishedAt: ago(24 * 39) }, { ...base, title: 'Spam invented', slug: 'd-00000004', spam: true, status: 'waiting', createdAt: ago(1) }]).returning();
    await h.db.insert(P).values([{ parentId: a.id, author: 'team', status: 'published', body: 'Later', createdAt: ago(10), publishedAt: ago(10) }, { parentId: a.id, author: 'team', status: 'published', body: 'First', createdAt: ago(38), publishedAt: ago(38) }]);
    expect((await adm.get('/community')).body.stats).toEqual({ posts: 2, people: 1, checkHours: 4, replyHours: 10 });
  });
  it('reminds the team of posts and reports nobody looked at, the assigned person first', async () => {
    await addUser(h.db, 'mate@afcd.test', 'website_admin'); const u = await ids(), mate = await client(h.app, 'mate@afcd.test'), due = async (c = adm) => (await c.get('/inbox/waiting')).body.community;
    const [a, b, c] = await waitingPosts(3); expect(await due()).toMatchObject({ total: 0, ids: [] });
    await h.db.update(P).set({ createdAt: ago(30) }).where(eq(P.id, a.id)); await h.db.update(P).set({ createdAt: ago(40), spam: true }).where(eq(P.id, b.id));
    expect(await due()).toMatchObject({ total: 1, ids: [a.id], late: false, view: 'review' });
    await adm.put(`/community/posts/${a.id}/assigned`, { to: u.mate }); expect((await due()).total).toBe(0); expect((await due(mate)).total).toBe(1);
    await h.db.update(P).set({ createdAt: ago(80) }).where(eq(P.id, a.id)); expect(await due()).toMatchObject({ total: 1, late: true });   // late: everyone
    await act(a.id, 'approve'); expect((await due()).total).toBe(0);
    await h.db.insert(communityReports).values({ postId: a.id, reason: 'rude', createdAt: ago(25) }); expect(await due(mate)).toMatchObject({ total: 1, ids: [a.id], view: 'reported' });
    expect(JSON.stringify(await due(mate))).not.toMatch(/Invented|Salma/);
    await adm.put('/community/state', { state: 'hidden' }); expect((await due(mate)).total).toBe(0); expect(c.status).toBe('waiting');
  });
});

describe('finding and sharing', () => {
  const ld = (html: string) => { const all = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]; expect(all.length).toBe(1); return JSON.parse(all[0][1]); };
  it('describes a question and its answers for search engines, and other discussions as posts', async () => {
    const t = await visitor_('Salma'), q = await online(t), file = `community-${q.slug}.html`, src = async () => (await communitySources(h.db, h.cfg)).get(file)!;
    expect(ld(await src())).toMatchObject({ '@type': 'DiscussionForumPosting', headline: q.title, commentCount: 0 });   // no answer yet: not a question page
    await adm.post(`/community/discussions/${q.id}/reply`, { body: 'Yes, you can.' });
    expect(ld(await src())).toMatchObject({ '@type': 'QAPage', mainEntity: { '@type': 'Question', name: q.title, answerCount: 1, url: '{{page_url}}', author: { '@type': 'Person', name: 'Salma' }, suggestedAnswer: [{ text: 'Yes, you can.', author: { '@type': 'Organization' } }] } });
    await act((await posts()).find((x) => x.parentId)!.id, 'best'); const best = ld(await src()).mainEntity; expect(best.acceptedAnswer.text).toBe('Yes, you can.'); expect(best.suggestedAnswer).toBeUndefined();
  });
  it('keeps people’s words harmless inside the search data', async () => {
    const body = '</script><script>alert(1)</script> "url":"{{page_url}} {{nav}} $& "quoted" \\ back', d = await online(await visitor_('Salma'), { kind: 'idea', title: 'An idea </script> {{title}}', body }), src = (await communitySources(h.db, h.cfg)).get(`community-${d.slug}.html`)!;
    const x = ld(src); expect(x.text).toBe(body); expect(x.headline).toBe('An idea </script> {{title}}'); expect(src).not.toMatch(/<script>alert|\{\{(nav|title)/); expect(src.match(/\{\{page_url/g)).toHaveLength(1);
  });
  it('has the share links and the place for similar discussions, with no outside address in the page', async () => {
    const d = await online(await visitor_('Salma')), html = page(`community-${d.slug}.html`); for (const s of ['whatsapp', 'facebook', 'copy']) expect(html).toContain(`data-s="${s}"`);
    expect(html).not.toMatch(/wa\.me|facebook\.com\/sharer/); expect(page()).toContain('data-cm-like');
  });
  it('is in the top strip and the footer of every page, only while the community is online', () => {
    const src = join(h.cfg.siteRoot, 'src'), file = join(src, 'pages/community.html'), had = existsSync(file); if (!had) writeFileSync(file, 'x');
    const strip = (menu: object | null = null) => topbarValues(src, menu as never).pubsLink;
    expect(strip()).toContain('<a class="tb-pub" href="community.html">'); expect(strip({ header: { items: [{ href: 'community.html' }] } })).not.toContain('community.html');
    rmSync(file); expect(strip()).not.toContain('community.html'); if (had) writeFileSync(file, 'x');
    const foot = readFileSync(resolve(__dirname, '../../src/partials/footer.html'), 'utf8'), on = communityFooter(foot, true);
    expect(on.match(/href="community\.html" class="ft-link"/g)).toHaveLength(1); expect(on.indexOf('href="community.html"')).toBeLessThan(on.indexOf('href="contact.html" class="ft-link"'));
    expect(communityFooter(on, true)).toBe(on); expect(communityFooter(foot, false)).toBe(foot);
    for (const lang of ['fr', 'ar'] as const) expect(TOPBAR_STRINGS[lang]['AFCD Community']).toBeTruthy();
  });
  it('invites people from project and programme pages, only while the community is online', () => {
    const o = { open: true, pillars: ['youth-empowerment'] }, html = '<main><p>x</p><section class="cta-wrap py-10">y</section></main>', at = (file: string, over = {}) => communityLink(html, { file, ...o, ...over });
    for (const f of ['project-x.html', 'youth-empowerment.html']) { expect(at(f)).toContain('href="community.html"'); expect(at(f).indexOf('data-community-link')).toBeLessThan(at(f).indexOf('cta-wrap')); }
    expect(at('project-x.html', { open: false })).toBe(html); expect(at('about.html')).toBe(html); expect(communityLink('<main>x</main>', { file: 'project-x.html', ...o })).toMatch(/data-community-link[\s\S]*<\/main>/);
    const missing: string[] = []; mapText(`<!DOCTYPE html>\n<html lang="en" dir="ltr">\n<head>\n</head>\n<body>${at('project-x.html').replace(/>[xy]</g, '><')}</body></html>`, (k: string) => { if (!(k in COMMUNITY_LINK_STRINGS.fr && k in COMMUNITY_LINK_STRINGS.ar)) missing.push(k); return null; }); expect(missing).toEqual([]);
  });
});

describe('privacy', () => {
  it('forgets someone: what is online stays without the name, the rest goes', async () => {
    const a = await visitor_('Salma'), b = await visitor_('Omar'), d = await online(a); await call('POST', '/discussions', topic({ title: 'Not checked by anyone' }), { token: a }); const e = await online(b, { title: 'Another discussion here' }); await call('POST', `/posts/${e.id}/vote`, { on: true }, { token: a });
    expect((await call('DELETE', '/me', undefined, { token: a })).status).toBe(200); expect((await call('GET', '/me', undefined, { token: a })).status).toBe(401);
    const left = await posts(); expect(left).toHaveLength(2); expect(left.find((p) => p.id === d.id)).toMatchObject({ name: '', memberId: null }); expect(await h.db.select().from(communityVotes)).toHaveLength(0);
    await refresh(); expect(page(`community-${d.slug}.html`)).toContain('<strong>Visitor</strong>');
    const all = JSON.stringify([left, await h.db.select().from(communityMembers)]); expect(all).not.toMatch(/salma/i);
  });
  it('erases on time: refused posts, IP hashes and unused visitor records', async () => {
    const a = await visitor_('Salma'), d = await online(a), old = (days: number) => new Date(Date.now() - days * 864e5);
    await h.db.insert(P).values([{ title: 'old refused', body: 'x', status: 'refused', updatedAt: old(31) }, { title: 'new refused', body: 'x', status: 'refused' }, { title: 'old spam', body: 'x', spam: true, updatedAt: old(31) }, { title: 'old waiting', body: 'x', status: 'waiting', createdAt: old(366) }]);
    await h.db.update(P).set({ createdAt: old(31) }).where(eq(P.id, d.id)); await h.db.update(communityMembers).set({ ipHash: 'x', createdAt: old(31) }); await accounts(true); await join_('Nora'); await h.db.update(communityCodes).set({ createdAt: old(2) }); await h.db.update(communitySessions).set({ expiresAt: old(1) });
    await eraseCommunityData(h.db); expect((await posts()).map((p) => p.title).sort()).toEqual([d.title, 'new refused'].sort()); expect((await one(d.id)).ipHash).toBeNull();
    expect((await h.db.select().from(communityMembers)).every((m) => m.ipHash === null)).toBe(true); expect(await h.db.select().from(communityCodes)).toHaveLength(0); expect(await h.db.select().from(communitySessions)).toHaveLength(0);
    await h.db.update(communityMembers).set({ lastSeenAt: old(731) }); await eraseCommunityData(h.db); expect(await h.db.select().from(communityMembers)).toHaveLength(0); expect((await one(d.id)).name).toBe('');
  });
});
