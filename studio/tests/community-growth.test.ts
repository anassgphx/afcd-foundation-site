// AFCD Community, step 2: pages of 20 with search and order, topics and spaces, following by email with a weekly summary,
// trusted members, and building only the pages that changed.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { makeApp, addUser, client, fakeRunner } from './helpers.ts';
import { auditLog, communityFollows, communityMembers, communityPosts, communitySpaces, communityVotes, users } from '../src/server/db/schema.ts';
import { sendCommunityEmails } from '../src/server/modules/community/alerts.ts';
import { saveMailSettings, setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { communitySources, staleCommunity } from '../src/server/modules/community/render.ts';
import { fold, wordsOf } from '../src/server/modules/community/search.ts';
import { eraseCommunityData } from '../src/server/modules/community/service.ts';
import { Publisher, type BuildRunner } from '../src/server/modules/publish/service.ts';
import { mapText } from '../../lib/i18n.mjs';
import { COMMUNITY_STRINGS, ownWords } from '../../lib/i18n-apply.mjs';
import { communityLink } from '../../lib/community-link.mjs';

const P = communityPosts, M = communityMembers, F = communityFollows, DAY = 864e5;
let h: Awaited<ReturnType<typeof makeApp>>, adm: Awaited<ReturnType<typeof client>>, sent: SendInput[], builds: (string[] | 'whole')[], runner: BuildRunner, failPartial = false, n = 0, k = 0;
async function call(method: string, path: string, body?: unknown, token?: string) {
  const r = await h.app.request(`/community/v1${path}`, { method, headers: { Origin: 'https://example.org', 'X-Forwarded-For': '203.0.113.7', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}
/** Someone with an account (or, with `email: null`, a browser that posted before), signed in. */
async function person(name: string, over: Partial<typeof M.$inferInsert> = {}) {
  const token = `${++n}`.padStart(43, 'g'), email = over.email === undefined ? `${name.toLowerCase()}@example.org` : over.email;
  const [m] = await h.db.insert(M).values({ name, tokenHash: createHash('sha256').update(token).digest('hex'), consentAt: new Date(), mailToken: email ? `mail-${n}`.padEnd(43, 'm') : null, ...over, email }).returning();
  return { token, id: m.id };
}
const mailOn = async () => { const [u] = await h.db.select().from(users).where(eq(users.email, 'admin@afcd.test')); await saveMailSettings(h.db, h.cfg, { id: u.id, email: u.email }, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'no-reply@example.org', replyTo: '' }); };
const followOn = async () => { await mailOn(); expect((await adm.put('/community/follow', { on: true })).status).toBe(200); };
/** A discussion already online. */
async function live(title: string, over: Partial<typeof P.$inferInsert> = {}) {
  const [p] = await h.db.insert(P).values({ kind: 'question', topic: 'general', title, body: 'Invented text for a test.', slug: `invented-${(++k).toString(16).padStart(8, '0')}`, name: 'Salma', status: 'published', publishedAt: new Date(Date.now() - 1e6 + k * 1000), ...over }).returning(); return p;
}
const say = (over = {}) => ({ kind: 'question', topic: 'general', space: null, title: 'Can I volunteer at weekends?', body: 'I work on weekdays.', website: '', name: 'Salma', consent: true, ...over });
const one = async (id: string) => (await h.db.select().from(P).where(eq(P.id, id)))[0];
const last = async () => (await h.db.select().from(P)).sort((a, b) => +b.createdAt - +a.createdAt)[0];
const act = async (id: string, a: string) => adm.post(`/community/posts/${id}/${a}`, { rev: (await one(id)).rev });
const page = (f = 'community.html') => readFileSync(join(h.siteRoot, f), 'utf8');
const list = async (q: Record<string, string | number> = {}) => (await call('GET', `/discussions?${new URLSearchParams(Object.entries(q).map(([a, b]) => [a, String(b)]))}`)).body as { html: string; pager: string; total: number };
const titles = (html: string) => [...html.matchAll(/<h3><a [^>]*><bdi>([^<]*)/g)].map((m) => m[1]);

beforeEach(async () => {
  sent = []; builds = []; failPartial = false;
  setSender(async (_s, m) => { sent.push(m); return { messageId: '<fake@example.org>' }; });
  const fake = fakeRunner({}); runner = async (cfg, mode) => { if (mode.kind === 'live') { builds.push(mode.files ?? 'whole'); if (mode.files && failPartial) throw new Error('no'); } return fake(cfg, mode); };
  h = await makeApp({ runner, cfg: { publicSiteUrl: 'https://example.org/' } });
  await addUser(h.db, 'admin@afcd.test', 'website_admin'); await addUser(h.db, 'ed@afcd.test', 'content_editor');
  adm = await client(h.app, 'admin@afcd.test');
  expect((await adm.put('/community/state', { state: 'open' })).status).toBe(200); builds = [];
});
afterEach(async () => { setSender(null); await h?.close(); });

describe('pages of 20, order and search', () => {
  it('writes 20 discussions a page, with links, and takes away a page that is no longer needed', async () => {
    const all = []; for (let i = 0; i < 41; i++) all.push(await live(`Invented discussion ${String(i).padStart(2, '0')}`));
    await adm.put('/community/state', { state: 'paused' });
    expect(titles(page())).toHaveLength(20); expect(titles(page())[0]).toBe('Invented discussion 40'); expect(titles(page('community-page-2.html'))[0]).toBe('Invented discussion 20'); expect(titles(page('community-page-3.html'))).toEqual(['Invented discussion 00']);
    expect(page()).toContain('href="community-page-2.html" rel="next"'); expect(page('community-page-2.html')).toContain('href="community.html" rel="prev"');
    await act(all[5].id, 'remove'); expect(existsSync(join(h.siteRoot, 'community-page-3.html'))).toBe(false); expect(existsSync(join(h.siteRoot, 'community-page-2.html'))).toBe(true);
  });
  it('orders by newest activity, most helpful or without a reply, and never shows what is not online', async () => {
    const a = await live('First invented one'), b = await live('Second invented one'), c = await live('Third invented one'); await live('Waiting invented one', { status: 'waiting', publishedAt: null }); await live('Spam invented one', { spam: true });
    await h.db.insert(P).values([{ parentId: a.id, body: 'A new reply', status: 'published', publishedAt: new Date() }, { parentId: c.id, body: 'Not checked', status: 'waiting' }]);
    for (const x of ['Omar', 'Nora']) await h.db.insert(communityVotes).values({ postId: b.id, memberId: (await person(x)).id });
    expect(titles((await list()).html)).toEqual([a, c, b].map((x) => x.title)); expect(titles((await list({ sort: 'helpful' })).html)[0]).toBe(b.title);
    const u = await list({ sort: 'unanswered' }); expect(titles(u.html)).toEqual([c, b].map((x) => x.title)); expect(u.total).toBe(2);
    for (const q of ['waiting', 'spam', 'checked']) expect((await list({ q })).total).toBe(0);
    await act(b.id, 'pin'); expect(titles((await list()).html)[0]).toBe(b.title);
  });
  it('finds words in English, French and Arabic, with or without accents, also in replies', async () => {
    const en = await live('Volunteering in Marrakech'), fr = await live('Où sont les réunions du bénévolat ?', { body: 'À la médiathèque.' }), ar = await live('كيف أشارك في البرنامج؟', { body: 'أريد المشاركة في الأنشطة.' });
    await h.db.insert(P).values({ parentId: en.id, body: 'We meet near the library.', status: 'published', publishedAt: new Date() });
    const found = async (q: string) => titles((await list({ q })).html);
    expect(await found('volunteer marrak')).toEqual([en.title]); expect(await found('library')).toEqual([en.title]); expect(await found('volunteer library')).toEqual([en.title]);
    expect(await found('reunion benevolat')).toEqual([fr.title]); expect(await found('MÉDIATHÈQUE')).toEqual([fr.title]);
    expect(await found('برنامج')).toEqual([ar.title]); expect(await found('البرنامج اشارك')).toEqual([ar.title]); expect(await found('انشطه')).toEqual([ar.title]);
    expect(await found('nothing like it')).toEqual([]); expect(fold('Œuvre ÉTÉ')).toBe('oeuvre ete'); expect(wordsOf("a'b:* & c|(d)")).toEqual(['a', 'b', 'c', 'd']);
    for (const q of ["'", "a' | 'b", ':*', '\\', '%', '!!', '<->', "x'); select 1; --"]) expect((await call('GET', `/discussions?q=${encodeURIComponent(q)}`)).status).toBe(200);
    await adm.put(`/community/posts/${en.id}`, { kind: 'question', topic: 'general', title: 'Helping in Marrakech', body: 'Changed by the team.', rev: en.rev }); expect(await found('volunteering')).toEqual([]); expect(await found('helping')).toHaveLength(1);
  });
  it('sends pages in the reader’s language, with people’s words untouched and escaped', async () => {
    for (let i = 0; i < 21; i++) await live(i ? `Invented talk ${i}` : '<img src=x onerror=alert(1)> talk', { topic: 'volunteering', body: '<script>x</script>' });
    const fr = await list({ q: 'talk', lang: 'fr' }), two = await list({ q: 'talk', lang: 'ar', page: 2 });
    expect(fr.total).toBe(21); expect(titles(fr.html)).toHaveLength(20); expect(fr.pager).toContain('Suivant'); expect(fr.html).toContain('Réponses'); expect(fr.html).toContain('Bénévolat'); expect(two.html).toContain('التطوع'); expect(two.pager).toContain('data-cm-page="1"');
    expect(fr.html + two.html).not.toMatch(/<img src=x|<script/); expect((await list({ page: 99 })).html).toBe('');
    for (const odd of ['page=-1', 'page=x', 'sort=drop', 'topic=%27', 'space=']) expect((await call('GET', `/discussions?${odd}`)).status).toBe(200);
    expect((await call('GET', '/discussions?space=nope')).status).toBe(404);
  });
  it('suggests look-alikes for a title, and limits very many searches', async () => {
    const a = await live('How can I volunteer with your programmes?'); await live('Opening hours of the office');
    expect((await call('GET', `/similar?title=${encodeURIComponent('Volunteering in a programme')}`)).body.found).toEqual([{ title: a.title, file: `community-${a.slug}.html` }]);
    expect((await call('GET', '/similar?title=how')).body.found).toEqual([]);
    let r = 200; for (let i = 0; i < 245 && r === 200; i++) r = (await call('GET', '/similar?title=x')).status; expect(r).toBe(429);
  });
});

describe('topics and spaces', () => {
  it('lets the team change topics; visitors can only choose the ones offered', async () => {
    const t = (await adm.get('/community/places')).body.topics; expect(t.map((x: any) => x.key)).toEqual(['programmes', 'volunteering', 'ideas', 'civic', 'general']);
    const r = await adm.post('/community/topics', { label: 'Training', labelFr: 'Formation', labelAr: 'تكوين' }); expect(r.body.key).toBe('training');
    expect(page()).toContain('<option value="training" data-fr="Formation" data-ar="تكوين">Training</option>'); expect((await adm.post('/community/topics', { label: 'training' })).status).toBe(409);
    const s = await person('Salma', { email: null }); expect((await call('POST', '/discussions', say({ topic: 'training' }), s.token)).status).toBe(200);
    expect((await call('POST', '/discussions', say({ topic: 'nope', title: 'Another title for this' }), s.token)).status).toBe(422); expect((await adm.raw('DELETE', '/community/topics/training')).status).toBe(409);   // in use
    await adm.put('/community/topics/training', { label: 'Training', labelFr: 'Formation', labelAr: '', active: false }); expect(page()).not.toContain('value="training"'); expect((await call('POST', '/discussions', say({ topic: 'training', title: 'Another title for this' }), s.token)).status).toBe(422);
    const p = await last(); expect((await adm.put(`/community/posts/${p.id}`, { kind: 'idea', topic: 'training', title: p.title, body: p.body, rev: p.rev })).status).toBe(200);   // it keeps its hidden topic
    expect((await adm.put('/community/topics/general', { label: 'Other', active: false })).status).toBe(409); expect((await adm.raw('DELETE', '/community/topics/general')).status).toBe(409); expect((await adm.raw('DELETE', '/community/topics/ideas')).status).toBe(200);
    expect((await adm.put('/community/topics/order', { order: ['general', 'training', 'programmes', 'volunteering', 'civic'] })).status).toBe(200); expect((await adm.get('/community/places')).body.topics[0].key).toBe('general'); expect((await adm.put('/community/topics/order', { order: ['general'] })).status).toBe(409);
  });
  it('gives a project its own space, linked both ways, and takes it off again', async () => {
    writeFileSync(join(h.siteRoot, 'project-eco-citizen.html'), '<h1>Eco Citizen</h1>');
    expect((await adm.get('/community/places')).body.pages).toEqual([{ file: 'project-eco-citizen.html', name: 'Eco Citizen', group: 'Projects' }]);
    expect((await adm.post('/community/spaces', { title: 'Eco Citizen', link: 'project-other.html' })).status).toBe(422);
    const r = await adm.post('/community/spaces', { title: 'Eco <Citizen> {{x}}', intro: 'Questions about <b>waste</b>.', link: 'project-eco-citizen.html' }); expect(r.status).toBe(200);
    expect((await adm.post('/community/spaces', { title: 'Second one', link: 'project-eco-citizen.html' })).status).toBe(409); expect(builds).toContain('whole');   // the project page now invites to it
    const [s] = await h.db.select().from(communitySpaces), file = `community-${s.slug}.html`; expect(s.slug).toMatch(/^space-eco-citizen-x-[0-9a-f]{8}$/);
    const src = (await communitySources(h.db, h.cfg)).get(file)!; expect(src).toContain('\nabout: project-eco-citizen.html\n'); expect(page(file)).toContain('href="project-eco-citizen.html"'); expect(page(file)).not.toMatch(/<b>waste|\{\{x|<Citizen>/); expect(page()).toContain(`href="${file}"`);
    const at = (f: string) => communityLink('<main>x</main>', { file: f, open: true, pillars: [], spaces: { 'event-y.html': file } }); expect(at('event-y.html')).toContain(`href="${file}"`); expect(at('event-z.html')).toBe('<main>x</main>');
    const t = await person('Salma', { email: null }); expect((await call('POST', '/discussions', say({ space: s.id }), t.token)).status).toBe(200); const p = await last(); await act(p.id, 'approve');
    await live('Outside the space'); expect((await list({ space: s.id })).total).toBe(1); expect(titles(page(file))).toEqual([p.title]); expect(page(`community-${p.slug}.html`)).toContain(`href="${file}"`);
    expect((await adm.raw('DELETE', `/community/spaces/${s.id}`)).status).toBe(409);
    await adm.put(`/community/spaces/${s.id}`, { title: s.title, intro: s.intro, link: s.link, active: false }); expect(existsSync(join(h.siteRoot, file))).toBe(false); expect(page()).not.toContain(file); expect(existsSync(join(h.siteRoot, `community-${p.slug}.html`))).toBe(true);
    expect((await call('POST', '/discussions', say({ space: s.id, title: 'Another title for this' }), t.token)).status).toBe(422);
  });
  it('only lets the team manage them', async () => {
    const ed = await client(h.app, 'ed@afcd.test'); for (const r of [await ed.get('/community/places'), await ed.post('/community/topics', { label: 'Mine' }), await ed.post('/community/spaces', { title: 'Mine too' }), await ed.put('/community/follow', { on: true })]) expect(r.status).toBe(403);
    expect((await h.app.request('/studio/api/community/places')).status).toBe(401);
  });
  it('has French and Arabic for every fixed phrase of the new pages', async () => {
    await followOn(); await adm.post('/community/spaces', { title: 'Eco Citizen', intro: 'Invented.' }); const [s] = await h.db.select().from(communitySpaces); for (let i = 0; i < 21; i++) await live(`Invented discussion ${i}`, { spaceId: s.id, topic: i ? 'general' : 'ideas' });
    await person('Trusted', { trustedAt: new Date() });
    const places = (await adm.get('/community/places')).body.topics;
    for (const lang of ['fr', 'ar'] as const) {
      const missing = new Set<string>(), typed = new Set<string>([s.title, ...places.map((t: any) => (lang === 'fr' ? t.labelFr : t.labelAr))]);   // the team's own words
      for (const src of (await communitySources(h.db, h.cfg)).values()) mapText(`<!DOCTYPE html>\n<html lang="en" dir="ltr">\n<head>\n</head>\n<body><main>${ownWords(src.replace(/^---[\s\S]*?---\n/, '').replace(/<!--legal:else-->[\s\S]*?<!--\/legal-->/g, '').replace(/<!--legal:[^>]*-->/g, ''), lang)}</main></body></html>`,
        (key: string, _k: string, where: string) => { if (where !== 'bdi' && !(key in COMMUNITY_STRINGS[lang]) && !typed.has(key)) missing.add(key); return null; });
      expect([...missing]).toEqual([]);
    }
  });
});

describe('following by email', () => {
  it('is off until the team turns it on, and needs a checked email', async () => {
    const d = await live('A discussion to follow'), a = await person('Salma'), guest = await person('Nora', { email: null }), f = (token: string, over = {}) => call('PUT', '/follow', { kind: 'discussion', target: d.id, on: true, ...over }, token);
    expect(page()).not.toContain('data-cm-follow'); expect((await f(a.token)).status).toBe(409); expect((await adm.put('/community/follow', { on: true })).status).toBe(409);   // Studio can’t send emails yet
    await followOn(); expect(page()).toContain('data-cm-follow="topic:all"'); expect(page()).toContain('id="cm-join"'); expect(page()).not.toContain('data-account');   // posting still needs no account
    expect((await f(guest.token)).status).toBe(401); expect((await f(a.token)).body.follows).toEqual([`discussion:${d.id}`]); expect((await call('GET', '/me', undefined, a.token)).body.follows).toEqual([`discussion:${d.id}`]);
    expect((await f(a.token, { target: guest.id })).status).toBe(404); expect((await f(a.token, { kind: 'topic', target: 'nope' })).status).toBe(404); expect((await f(a.token, { on: false })).body.follows).toEqual([]);
    expect((await call('POST', '/code', { name: 'Omar', email: 'omar@example.org', consent: true, website: '' })).status).toBe(200); expect(sent).toHaveLength(1);
  });
  it('tells followers about new replies: not the author, not who wrote it, at most once an hour', async () => {
    await followOn(); const author = await person('Salma'), a = await person('Omar'), b = await person('Nora'), d = await live('A discussion to follow', { memberId: author.id }), quiet = () => h.db.update(P).set({ tell: null, alert: null });   // only followers' emails here
    for (const x of [author, a, b]) await call('PUT', '/follow', { kind: 'discussion', target: d.id, on: true }, x.token);
    await call('POST', `/discussions/${d.id}/replies`, { body: 'I know this one.', website: '', name: 'Omar', consent: true }, a.token); expect(await sendCommunityEmails(h.db, h.cfg)).toBe(0);   // not checked yet
    await act((await last()).id, 'approve'); await quiet();
    const both = await Promise.all([sendCommunityEmails(h.db, h.cfg), sendCommunityEmails(h.db, h.cfg)]); expect(both[0] + both[1]).toBe(1); expect(sent).toHaveLength(1); expect(sent[0].to).toBe('nora@example.org'); expect(sent[0].text).toContain('I know this one.'); expect(sent[0].text + sent[0].html).not.toMatch(/omar/i); expect(sent[0].text).toContain('/emails/stop/');
    await adm.post(`/community/discussions/${d.id}/reply`, { body: 'Yes, from the team.' }); await quiet(); sent = []; await sendCommunityEmails(h.db, h.cfg); expect(sent.map((m) => m.to)).toEqual(['omar@example.org']);   // Nora had one just now
    await h.db.update(F).set({ mailedAt: new Date(Date.now() - 2 * 36e5) }).where(eq(F.memberId, b.id)); sent = []; await sendCommunityEmails(h.db, h.cfg); expect(sent.map((m) => m.to)).toEqual(['nora@example.org']); sent = []; expect(await sendCommunityEmails(h.db, h.cfg)).toBe(0);
    await adm.put('/community/follow', { on: false }); await adm.post(`/community/discussions/${d.id}/reply`, { body: 'One more.' }); await quiet(); await h.db.update(F).set({ mailedAt: null }); expect(await sendCommunityEmails(h.db, h.cfg)).toBe(0);
  });
  it('sends one weekly summary of what someone follows, only when there is something new', async () => {
    await followOn(); await adm.post('/community/spaces', { title: 'Eco Citizen' }); const [s] = await h.db.select().from(communitySpaces), a = await person('Omar'), b = await person('Nora'), c = await person('Salma'), old = new Date(Date.now() - 8 * DAY);
    for (const [who, kind, target] of [[a, 'topic', 'ideas'], [a, 'space', s.id], [b, 'topic', 'all'], [c, 'topic', 'civic']] as const) expect((await call('PUT', '/follow', { kind, target, on: true }, who.token)).status).toBe(200);
    await live('An idea someone had', { topic: 'ideas' }); await live('Inside the space', { spaceId: s.id }); await live('Not followed by Omar'); await live('Omar wrote this idea', { topic: 'ideas', memberId: a.id }); await live('Older idea', { topic: 'ideas', publishedAt: new Date(Date.now() - 9 * DAY) });
    expect(await sendCommunityEmails(h.db, h.cfg)).toBe(0);   // they began today
    await h.db.update(M).set({ weeklyAt: old }); await Promise.all([sendCommunityEmails(h.db, h.cfg), sendCommunityEmails(h.db, h.cfg)]); expect(sent.map((m) => m.to).sort()).toEqual(['nora@example.org', 'omar@example.org']);
    const o = sent.find((m) => m.to.startsWith('omar'))!; expect(o.text).toContain('An idea someone had'); expect(o.text).toContain('Inside the space'); expect(o.text).not.toMatch(/Not followed|Omar wrote|Older idea/); expect(sent.find((m) => m.to.startsWith('nora'))!.text).toContain('Not followed by Omar');
    sent = []; expect(await sendCommunityEmails(h.db, h.cfg)).toBe(0);
    await h.db.update(M).set({ weeklyAt: old }); const link = /emails\/stop\/([\w-]+)/.exec(o.text)![1]; expect((await h.app.request(`/community/v1/emails/stop/${link}`, { method: 'POST' })).status).toBe(200);
    await h.db.update(M).set({ blockedAt: new Date() }).where(eq(M.id, b.id)); expect(await sendCommunityEmails(h.db, h.cfg)).toBe(0); expect((await h.db.select().from(M).where(eq(M.id, a.id)))[0]).toMatchObject({ weekly: false, notify: false });
  });
  it('forgets what someone follows with their account, and what no longer exists', async () => {
    await followOn(); const d = await live('A discussion to follow'), a = await person('Omar'); for (const [kind, target] of [['topic', 'all'], ['discussion', d.id]]) await call('PUT', '/follow', { kind, target, on: true }, a.token); expect(await h.db.select().from(F)).toHaveLength(2);
    await act(d.id, 'remove'); expect((await adm.raw('DELETE', `/community/posts/${d.id}`)).status).toBe(200); await eraseCommunityData(h.db); expect(await h.db.select().from(F).where(and(eq(F.kind, 'discussion'), eq(F.target, d.id)))).toHaveLength(0);
    expect((await call('DELETE', '/me', undefined, a.token)).status).toBe(200); expect(await h.db.select().from(F)).toHaveLength(0);
  });
});

describe('trusted members', () => {
  const trust = (id: string, a = 'trust') => adm.post(`/community/members/${id}/${a}`, {});
  it('puts their posts online at once, to be checked afterwards; anything risky still waits', async () => {
    const a = await person('Salma'), g = await person('Nora', { email: null }); expect(page()).toContain('reads every post before it appears'); expect((await trust(g.id)).status).toBe(409);
    expect((await call('POST', '/discussions', say(), a.token)).body.status).toBe('waiting'); expect((await trust(a.id)).status).toBe(200); expect(page()).not.toContain('reads every post before it appears'); expect(page()).toContain('except those of a few trusted members');
    expect((await call('POST', '/discussions', say({ title: 'A trusted question here' }), a.token)).body.status).toBe('published'); const p = await last(); expect(p).toMatchObject({ status: 'published', checkAfter: true });
    const reply = async (body: string) => (await call('POST', `/discussions/${p.id}/replies`, { body, website: '', name: 'Salma', consent: true }, a.token)).body.status;
    expect((await list({ q: 'trusted' })).total).toBe(1); expect(await reply('See https://x.example now')).toBe('waiting'); expect(await reply('Call me on 0612345678 please')).toBe('waiting');
    expect(await reply('A quick trusted reply')).toBe('published'); expect((await call('GET', `/discussions/${p.id}`)).body.count).toBe(1);
    const l = (await adm.get('/community?view=check')).body; expect(l.total).toBe(2); expect(l.counts.check).toBe(2); expect((await adm.get('/community/count')).body.waiting).toBeGreaterThanOrEqual(2);
    await act(p.id, 'checked'); expect((await adm.get('/community?view=check')).body.total).toBe(1); expect(await one(p.id)).toMatchObject({ status: 'published', checkAfter: false });
    await h.db.update(P).set({ createdAt: new Date(Date.now() - 30 * 36e5) }).where(eq(P.checkAfter, true)); expect((await adm.get('/inbox/waiting')).body.community).toMatchObject({ total: 1, view: 'check' });
    const again = l.rows.find((x: any) => x.parentId); expect((await adm.post('/community/bulk', { action: 'checked', posts: [{ id: again.id, rev: again.rev }] })).body).toMatchObject({ done: 1 });
    await trust(a.id, 'untrust'); expect((await call('POST', '/discussions', say({ title: 'No longer trusted here' }), a.token)).body.status).toBe('waiting'); expect(page()).toContain('reads every post before it appears');
  });
  it('ends when the person is blocked, and is written in the log without a name', async () => {
    const a = await person('Salma'); await trust(a.id); await adm.post(`/community/members/${a.id}/block`, {}); expect((await h.db.select().from(M).where(eq(M.id, a.id)))[0].trustedAt).toBeNull(); expect((await trust(a.id)).status).toBe(409);
    await adm.post(`/community/members/${a.id}/unblock`, {}); expect((await call('POST', '/discussions', say(), a.token)).body.status).toBe('waiting');
    const log = JSON.stringify((await h.db.select().from(auditLog)).filter((x) => x.action.startsWith('community'))); expect(log).toContain('trusted'); expect(log).not.toMatch(/salma/i);
  });
});

describe('the team’s list and the build', () => {
  it('searches on the server and loads 50 at a time', async () => {
    for (let i = 0; i < 55; i++) await live(`Invented discussion ${i}`, i === 3 ? { title: 'Le bénévolat à Fès', topic: 'ideas' } : {}); const get = async (q: string) => (await adm.get(`/community?view=online&${q}`)).body;
    const first = await get(''), two = await get('from=50'); expect(first.rows).toHaveLength(50); expect(two.rows).toHaveLength(5); expect(first.total).toBe(55); expect(new Set([...first.rows, ...two.rows].map((r: any) => r.id)).size).toBe(55);
    for (const [q, total] of [['q=benevolat', 1], ['topic=ideas', 1], ['q=salma', 55], ['q=%25', 0], ['who=none', 55], ['who=me', 0]] as const) expect([q, (await get(q)).total]).toEqual([q, total]);
  });
  it('builds only the community pages that changed', async () => {
    const d = await live('The first invented one'), e = await live('The second invented one'); await adm.put('/community/state', { state: 'paused' }); await adm.put('/community/state', { state: 'open' }); expect(await staleCommunity(h.db, h.cfg)).toBeNull(); builds = [];
    await adm.post(`/community/discussions/${d.id}/reply`, { body: 'Yes.' }); await new Publisher(h.db, h.cfg, runner).refreshCommunityPages(); expect(builds).toHaveLength(1); expect([...builds[0]].sort()).toEqual([`community-${d.slug}.html`, 'community.html'].sort()); expect(page(`community-${d.slug}.html`)).toContain('Yes.');
    builds = []; failPartial = true; await act(e.id, 'remove'); expect(builds.at(-1)).toBe('whole'); expect(existsSync(join(h.siteRoot, `community-${e.slug}.html`))).toBe(false);   // falls back to the whole site
    failPartial = false; builds = []; await adm.put('/community/state', { state: 'hidden' }); expect(builds).toEqual(['whole']); expect(existsSync(join(h.siteRoot, 'community.html'))).toBe(false);
  });
});
