// The public AFCD Community pages: community.html (every discussion, "ask or share", the rules) and one page per
// discussion, community-<slug>.html. The Publisher writes them with the other Studio pages; refreshCommunityPages()
// rebuilds the site when a marker below no longer matches. A discussion page also asks for its replies when it opens
// (liveDiscussion), so a new reply shows before the next build. Everything a person typed is escaped and sits in <bdi>,
// which the French and Arabic build leaves as written; fixed wording is translated by lib/i18n-apply.mjs
// (COMMUNITY_STRINGS). Posting, joining, votes and reports are in assets/community.js.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { and, asc, count, eq, inArray, or } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { communityPosts as P, communityVotes as V } from '../../db/schema.ts';
import { mapText } from '../../../../../lib/i18n.mjs';
import { COMMUNITY_STRINGS } from '../../../../../lib/i18n-apply.mjs';
import { esc as escHtml } from '../pages/blocks.ts';
import { KIND_KEYS, KIND_LABEL, MIN_AGE, REASON_KEYS, REASON_LABEL, TOPIC_KEYS, TOPIC_LABEL, accountsOn, stateOf, type Kind, type State, type Topic } from './shared.ts';

export const HOME_FILE = 'community.html';
export const fileOf = (slug: string) => `community-${slug}.html`;
const OWN = /^community-[a-z0-9-]*[0-9a-f]{8}\.html$/;
const TEMPLATE = 2;   // goes up when the markup changes, so the built pages are rebuilt once after an update
// braces too: the site build fills {{placeholders}} in page sources; "$" because it uses String.replace
const esc = (s: string) => escHtml(s).replace(/\{/g, '&#123;').replace(/\}/g, '&#125;').replace(/\$/g, '&#36;');
/** For the page's title and description, which the build also copies into search data: plain characters only. */
const plain = (s: string, max: number) => { const t = s.replace(/&/g, ' and ').replace(/[<>{}$|\\"`]/g, ' ').replace(/\s+/g, ' ').trim(); return t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`; };

type Item = Pick<typeof P.$inferSelect, 'id' | 'parentId' | 'author' | 'name' | 'kind' | 'topic' | 'title' | 'slug' | 'body' | 'pinned' | 'closed' | 'best' | 'account' | 'rev' | 'publishedAt'>;
type Discussion = { d: Item; replies: Item[]; last: number };
async function load(db: DB, only?: string): Promise<Discussion[]> {
  const rows: Item[] = await db.select({ id: P.id, parentId: P.parentId, author: P.author, name: P.name, kind: P.kind, topic: P.topic, title: P.title, slug: P.slug, body: P.body, pinned: P.pinned, closed: P.closed, best: P.best, account: P.account, rev: P.rev, publishedAt: P.publishedAt })
    .from(P).where(and(eq(P.status, 'published'), eq(P.spam, false), only ? or(eq(P.id, only), eq(P.parentId, only)) : undefined)).orderBy(asc(P.publishedAt), asc(P.id));
  const by = new Map<string, Item[]>(); for (const r of rows) if (r.parentId) by.set(r.parentId, [...(by.get(r.parentId) ?? []), r]);
  return rows.filter((r) => !r.parentId && r.slug).map((d) => { const replies = by.get(d.id) ?? []; return { d, replies: inOrder(replies), last: Math.max(+d.publishedAt!, ...replies.map((r) => +r.publishedAt!)) }; })
    .sort((a, b) => Number(b.d.pinned) - Number(a.d.pinned) || b.last - a.last);
}
/** The best answer first, or else the team's first reply; the rest as they came. */
function inOrder(rs: Item[]) { const top = rs.find((r) => r.best) ?? rs.find((r) => r.author === 'team'); return top ? [top, ...rs.filter((r) => r !== top)] : rs; }

const asset = (cfg: Config, f: string) => { const p = resolve(cfg.siteRoot, 'assets', f); return existsSync(p) ? createHash('sha1').update(readFileSync(p)).digest('hex').slice(0, 8) : '0'; };
const mark = (cfg: Config, state: State, x: unknown) => createHash('sha1').update(JSON.stringify([TEMPLATE, state, asset(cfg, 'community.css'), asset(cfg, 'community.js'), x])).digest('hex').slice(0, 16);
const homeMark = (cfg: Config, state: State, on: boolean, all: Discussion[]) => mark(cfg, state, [on, ...all.map((x) => [x.d, x.replies.length, x.replies.some((r) => r.author === 'team'), x.last])]);
/** Is an account needed to take part in this discussion? Its own setting, or else the community's (on). */
const needs = (x: Discussion, on: boolean) => x.d.account ?? on;
const pageMark = (cfg: Config, state: State, on: boolean, x: Discussion) => mark(cfg, state, [needs(x, on), x.d, x.replies]);
const markOf = (html: string) => /data-studio-community="([^"]+)"/.exec(html)?.[1] ?? null;

/** Plain text → paragraphs. Links work only in what the team wrote. */
export function wordsHtml(s: string, links: boolean) {
  const line = (t: string) => !links ? esc(t) : t.split(/(https?:\/\/[^\s<>"]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g).map((x, i) => {
    if (i % 2 === 0) return esc(x);
    const tail = /[.,;:!?)\]]+$/.exec(x)?.[0] ?? '', url = tail ? x.slice(0, -tail.length) : x;
    return `<a href="${esc(/^https?:/i.test(url) ? url : `mailto:${url}`)}">${esc(url)}</a>${esc(tail)}`;
  }).join('');
  return s.trim().split(/\n{2,}/).filter(Boolean).map((p) => `<p><bdi>${p.split('\n').map(line).join('<br>')}</bdi></p>`).join('');
}
const day = (d: Date | null) => { const x = (d ?? new Date()).toISOString(); return `<time datetime="${x}">${x.slice(0, 10)}</time>`; };
const who = (p: Item) => p.author === 'team' ? '<strong class="cm-team">AFCD team</strong>' : p.name ? `<strong><bdi>${esc(p.name)}</bdi></strong>` : '<strong>Visitor</strong>';
const topicOf = (t: string) => ((TOPIC_KEYS as readonly string[]).includes(t) ? t as Topic : 'general');
const kindOf = (k: string) => ((KIND_KEYS as readonly string[]).includes(k) ? k as Kind : 'question');
const tag = (s: string, cls = '') => `<span class="cm-tag${cls}">${s}</span>`;
const heart = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M10 16.5S3.5 12.7 3.5 8.2A3.6 3.6 0 0 1 10 6.1a3.6 3.6 0 0 1 6.5 2.1c0 4.5-6.5 8.3-6.5 8.3Z"/></svg>';
const actions = (p: Item, votes: number) => `<div class="cm-acts"><button type="button" class="cm-vote" data-cm-vote="${p.id}" aria-pressed="false">${heart}<span>Helpful</span> <b>${votes}</b></button><button type="button" class="cm-link" data-cm-report="${p.id}">Report</button></div>`;
const replyHtml = (p: Item, votes: number) => `<li class="cm-post${p.author === 'team' ? ' is-team' : ''}" id="r-${p.id.slice(0, 8)}" data-cm-post="${p.id}"><div class="cm-by">${who(p)}${day(p.publishedAt)}${p.best ? tag('Best answer', ' is-best') : ''}</div><div class="cm-words">${wordsHtml(p.body, p.author === 'team')}</div>${actions(p, votes)}</li>`;
async function votesOf(db: DB, ids?: string[]) { return new Map((await db.select({ id: V.postId, n: count() }).from(V).where(ids ? inArray(V.postId, ids) : undefined).groupBy(V.postId)).map((v) => [v.id, v.n])); }
const repliesHtml = (rs: Item[], votes: Map<string, number>) => rs.map((r) => replyHtml(r, votes.get(r.id) ?? 0)).join('\n');

/** What an open discussion page asks for: its replies as they are now, in the page's language. */
export async function liveDiscussion(db: DB, id: string, lang: string) {
  const [x] = await load(db, id); if (!x) return null;
  const votes = await votesOf(db, [id, ...x.replies.map((r) => r.id)]), html = repliesHtml(x.replies, votes), dict = lang === 'fr' || lang === 'ar' ? COMMUNITY_STRINGS[lang] : null;
  return { html: dict ? mapText(html, (k: string, _kind: string, at: string) => (at === 'bdi' ? null : dict[k] ?? null)) : html, count: x.replies.length, votes: votes.get(id) ?? 0, closed: x.d.closed };
}

// ---------------------------------------------------------------- For search engines (schema.org)
/** JSON for a <script> in a page source: in people's words, everything the page build or the browser could act on is written as \uXXXX. */
const ldJson = (o: object) => JSON.stringify(o).replace(/"(?:[^"\\]|\\.)*"/g, (s) => s.replace(/[<>&{}$\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))
  .replace(/"url":"\\u007b\\u007bpage_url\\u007d\\u007d/g, '"url":"{{page_url}}');   // only our own "url" fields: quotes in people's words are escaped
/** A question with replies → QAPage; anything else → DiscussionForumPosting. Only what the page itself shows. The page build fills in {{page_url}}. */
export function searchData({ d, replies }: Discussion, votes: Map<string, number>) {
  const url = '{{page_url}}', at = (p: Item) => (p.publishedAt ?? new Date()).toISOString();
  const by = (p: Item) => ({ author: p.author === 'team' ? { '@type': 'Organization', name: 'AFCD Foundation' } : { '@type': 'Person', name: p.name || 'Visitor' }, datePublished: at(p) });
  const reply = (p: Item, type: string) => ({ '@type': type, text: p.body, url: `${url}#r-${p.id.slice(0, 8)}`, ...by(p) }), up = (p: Item) => ({ upvoteCount: votes.get(p.id) ?? 0 });
  if (kindOf(d.kind) === 'question' && replies.length) {
    const answers = replies.map((r) => ({ ...reply(r, 'Answer'), ...up(r) })), best = replies.findIndex((r) => r.best), rest = answers.filter((_a, i) => i !== best);
    return ldJson({ '@context': 'https://schema.org', '@type': 'QAPage', mainEntity: { '@type': 'Question', name: d.title, text: d.body || d.title, url, answerCount: replies.length, ...up(d), ...by(d),
      ...(best >= 0 ? { acceptedAnswer: answers[best] } : {}), ...(rest.length ? { suggestedAnswer: rest } : {}) } });
  }
  return ldJson({ '@context': 'https://schema.org', '@type': 'DiscussionForumPosting', headline: d.title, text: d.body || d.title, url, ...by(d),
    interactionStatistic: { '@type': 'InteractionCounter', interactionType: 'https://schema.org/LikeAction', userInteractionCount: votes.get(d.id) ?? 0 }, commentCount: replies.length, ...(replies.length ? { comment: replies.map((r) => reply(r, 'Comment')) } : {}) });
}

// ---------------------------------------------------------------- Shared parts of the pages
const HOME = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 7.2 8 2.8l5.5 4.4V13a.8.8 0 0 1-.8.8H9.6V10H6.4v3.8H3.3a.8.8 0 0 1-.8-.8V7.2Z"/></svg>';
const head = (o: { crumbs: string; label: string; h1: string; lead: string }) => `<section class="page-head phd">
  <div class="phd-glow" aria-hidden="true"></div>
  <div class="wrap relative pb-7 pt-4 lg:pb-9 lg:pt-5">
    <div class="phd-top">
      <nav aria-label="Breadcrumb" class="phd-crumbs"><ol><li><a href="index.html" class="phd-home" aria-label="Home">${HOME}</a></li><li class="phd-sep" aria-hidden="true">/</li>${o.crumbs}</ol></nav>
      <span class="phd-rule" aria-hidden="true"></span>
      <span class="phd-label"><span class="tb-dot" aria-hidden="true"></span>${o.label}</span>
    </div>
    <div class="phd-body">
      ${o.h1}
      <div class="phd-aside">${o.lead}</div>
    </div>
  </div>
  <div class="phd-hr" aria-hidden="true"></div>
</section>`;
const legal = (withLink: string, without: string) => `<!--legal:privacy-policy.html-->${withLink}<!--legal:else-->${without}<!--/legal-->`;
const field = (id: string, label: string, control: string, hint = '') => `<div class="cm-f"><label for="cm-${id}">${label}</label>${control}${hint ? `<p class="cm-h" id="cm-h-${id}">${hint}</p>` : ''}<p class="cm-e" id="cm-e-${id}" aria-live="polite"></p></div>`;
const hp = '<input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" class="hp">';
const close = '<button type="button" class="cm-x" data-cm-close aria-label="Close"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button>';
// data-cm-if: the script shows one or the other, for a browser that posted before or a signed-in person
const account = `<div class="cm-me" data-cm-me hidden><div data-cm-if="guest"><p>This browser remembers your first name and your posts.</p><button type="button" class="cm-link" data-cm-leave>Remove my details</button></div>
      <div data-cm-if="account" hidden><p><span>Signed in as</span> <bdi data-cm-name></bdi></p><details><summary>My account</summary><label class="cm-ok"><input type="checkbox" data-cm-notify><span>Email me about replies and my posts</span></label><div class="cm-row"><button type="button" class="cm-link" data-cm-out>Sign out</button><button type="button" class="cm-link is-bad" data-cm-leave>Delete my account</button></div></details></div></div>`;
const rules = `<section class="cm-rules" id="rules"><h2>Community rules</h2><ul><li>Be kind and respectful. No insults, hate or harassment.</li><li>Stay on topic: our programmes, volunteering, ideas and civil society.</li><li>Protect privacy. Leave out phone numbers, addresses and details about other people.</li><li>No advertising and no spam.</li></ul><p class="cm-h">The AFCD team reads every post before it appears and can remove posts that break these rules.</p></section>`;
const WORDS: Record<string, string> = {
  title: 'Write a title of at least 12 characters.', body: 'Write a little more, so others can understand you.', reply: 'Write a reply first.', name: 'Add your first name.', email: 'Add a valid email address.', code: 'This code is not right or has expired.', consent: 'Please accept the community rules first.',
  waiting: 'Thank you. The AFCD team reads every post before it appears. Come back to this page to see the replies.',
  many: 'You are going very fast. Please wait a few minutes and try again.', same: 'You already sent this.', paused: 'The community is not taking new posts right now.', closed: 'This discussion is closed.', fail: 'Something went wrong. Please try again in a moment.', off: 'The community isn’t connected yet, so nothing was sent.', gone: 'This post is no longer online.',
  own: 'You can’t mark your own post.', answered: 'Others have answered, so you can’t delete this discussion yourself. Write to us and we will help.', reported: 'Thank you. The AFCD team will look at this post.', check: 'Waiting for a check. Only you can see it.', del: 'Delete', sure: 'Press again to delete', nameteam: 'Use your first name only.', copied: 'Link copied.', nomail: 'We can’t send codes right now. Please try again later.', reload: 'This page has changed. Reload it and try again.',
};
const nameBox = (hint: string) => field('name', 'First name', '<input id="cm-name" name="name" type="text" maxlength="40" autocomplete="given-name" aria-describedby="cm-h-name cm-e-name">', hint);
const consentBox = `<div class="cm-f" data-cm-consent><label class="cm-ok"><input type="checkbox" name="consent" aria-describedby="cm-e-consent"><span>${legal(`I am ${MIN_AGE} or older and I accept the community rules and the <a href="privacy-policy.html">Privacy Policy</a>.`, `I am ${MIN_AGE} or older and I accept the community rules.`)}</span></label><p class="cm-e" id="cm-e-consent" aria-live="polite"></p></div>`;
/** Who is posting: a first name (consent is not asked again of a browser that already posted), or an account. */
const sign = (needed: boolean) => (needed ? '<p class="cm-h" data-cm-if="guest">You need an account to post. It is free: we send a code to your email, with no password.</p>' : `<div class="cm-sign" data-cm-if="guest">${nameBox('Shown with your post. No account and no email needed.')}${consentBox}</div>`) + hp;
const join = `<dialog class="cm-dlg" id="cm-join" aria-labelledby="cm-join-t"><form novalidate data-cm-join>${close}
    <h2 id="cm-join-t">Join to post</h2><p class="cm-note">No password: we send a code to your email. Joined before? Use the same email.</p>
    ${nameBox('Shown with your posts.')}
    ${field('email', 'Email', '<input id="cm-email" name="email" type="email" maxlength="160" autocomplete="email" aria-describedby="cm-h-email cm-e-email">', 'Never shown to visitors.')}
    ${consentBox}
    ${hp}<button type="submit" class="btn-dark btn-cta cm-send">Send me a code</button><p class="cm-done is-bad" role="status" data-cm-say></p></form>
  <form novalidate data-cm-code hidden>${close}
    <h2>Enter your code</h2><p class="cm-note">We sent a 6-digit code to <bdi data-cm-to></bdi>. It works for 15 minutes.</p>
    ${field('code', 'Code', '<input id="cm-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" aria-describedby="cm-e-code">')}
    <div class="cm-row"><button type="submit" class="btn-dark btn-cta cm-send">Continue</button><button type="button" class="cm-link" data-cm-back>Use another email</button></div><p class="cm-done is-bad" role="status" data-cm-say></p></form></dialog>
`;
const dialogs = `<dialog class="cm-dlg" id="cm-report" aria-labelledby="cm-report-t"><form novalidate data-cm-reporting>${close}
    <h2 id="cm-report-t">Report this post</h2><p class="cm-note">Only the AFCD team sees your report.</p>
    ${field('reason', 'What is wrong?', `<select id="cm-reason" name="reason">${REASON_KEYS.map((k) => `<option value="${k}">${REASON_LABEL[k]}</option>`).join('')}</select>`)}
    ${field('note', 'Note (optional)', '<textarea id="cm-note" name="note" rows="3" maxlength="500"></textarea>')}
    ${hp}<button type="submit" class="btn-dark btn-cta cm-send">Send report</button><p class="cm-done" role="status" data-cm-say></p></form></dialog>
<dialog class="cm-dlg" id="cm-leave" aria-labelledby="cm-leave-t"><form novalidate data-cm-leaving>${close}
    <h2 id="cm-leave-t"><span data-cm-if="guest">Remove your details?</span><span data-cm-if="account" hidden>Delete your account?</span></h2><p class="cm-note" data-cm-if="guest">Your name, votes and waiting posts are deleted for good. Posts that are online stay, without your name.</p><p class="cm-note" data-cm-if="account" hidden>Your email, votes and waiting posts are deleted for good. Posts that are online stay, without your name.</p>
    <button type="submit" class="btn-dark btn-cta cm-send"><span data-cm-if="guest">Remove my details</span><span data-cm-if="account" hidden>Delete my account</span></button><p class="cm-done is-bad" role="status" data-cm-say></p></form></dialog>
<div hidden data-cm-words>${Object.entries(WORDS).map(([k, v]) => `<p data-w="${k}">${v}</p>`).join('')}</div>`;
const tail = (cfg: Config, needed: boolean) => `${needed ? join : ''}${dialogs}
</div>
<link rel="stylesheet" href="assets/community.css?v=${asset(cfg, 'community.css')}">
<script src="assets/community.js?v=${asset(cfg, 'community.js')}" defer></script>
`;
const noscript = '<noscript><p class="cm-note">This form needs JavaScript. You can also write to us from the Contact page.</p></noscript>';

// ---------------------------------------------------------------- The two kinds of page
const card = ({ d, replies }: Discussion) => `<li data-cm-item data-topic="${topicOf(d.topic)}"><article class="cm-card"><h3><a href="${fileOf(d.slug!)}"><bdi>${esc(d.title)}</bdi></a></h3>${d.body ? `<p class="cm-cut"><bdi>${esc(plain(d.body, 180))}</bdi></p>` : ''}
        <div class="cm-meta">${d.pinned ? tag('Pinned', ' is-dark') : ''}${tag(KIND_LABEL[kindOf(d.kind)])}${tag(TOPIC_LABEL[topicOf(d.topic)])}${replies.some((r) => r.author === 'team') ? tag('AFCD replied', ' is-team') : ''}<span class="cm-n"><span>Replies:</span> ${replies.length}</span>${day(d.publishedAt)}</div></article></li>`;
const newForm = (needed: boolean) => `<form class="cm-form" id="cm-new" novalidate>
        <h2>Ask or share</h2>
        ${field('kind', 'What is it?', `<select id="cm-kind" name="kind">${KIND_KEYS.map((k) => `<option value="${k}">${{ question: 'A question', idea: 'An idea', experience: 'An experience to share' }[k]}</option>`).join('')}</select>`)}
        ${field('title', 'Title', '<input id="cm-title" name="title" type="text" maxlength="140" aria-describedby="cm-e-title">')}
        <div class="cm-like" data-cm-like role="status" hidden><p>These discussions may already answer you:</p><ul></ul></div>
        ${field('body', 'Details', '<textarea id="cm-body" name="body" rows="5" maxlength="2000" aria-describedby="cm-h-body cm-e-body"></textarea>', 'Please leave out phone numbers, addresses and other private details.')}
        ${field('topic', 'Topic', `<select id="cm-topic" name="topic">${TOPIC_KEYS.map((k) => `<option value="${k}"${k === 'general' ? ' selected' : ''}>${TOPIC_LABEL[k]}</option>`).join('')}</select>`)}
        ${sign(needed)}<button type="submit" class="btn-dark btn-cta cm-send">Send</button>
        <p class="cm-done" data-cm-say role="status" tabindex="-1"></p>${noscript}
      </form>`;
const pausedBox = '<div class="cm-form"><h2>Ask or share</h2><p class="cm-note">The community is not taking new posts right now. You can still read everything here, or write to us directly.</p><a class="btn-dark btn-cta cm-send" href="contact.html#message">Contact us</a></div>';

function homeSource(cfg: Config, state: State, needed: boolean, all: Discussion[]) {
  const used = TOPIC_KEYS.filter((k) => all.some((x) => topicOf(x.d.topic) === k));
  const list = all.length ? `<div class="cm-tools" data-cm-tools hidden><label class="cm-search"><span class="sr-only">Search discussions</span><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.5"/><path d="m13.5 13.5 3.5 3.5"/></svg><input type="search" placeholder="Search discussions"></label>
        ${used.length > 1 ? `<div class="cm-chips" role="group" aria-label="Topic"><button type="button" data-t="" aria-pressed="true">All</button>${used.map((k) => `<button type="button" data-t="${k}" aria-pressed="false">${TOPIC_LABEL[k]}</button>`).join('')}</div>` : ''}</div>
      <ul class="cm-list">
      ${all.map(card).join('\n      ')}
      </ul>
      <div class="cm-none" data-cm-none role="status"><p hidden>No discussion matches your search. You can start one.</p></div>`
    : '<div class="cm-empty"><p>No discussions yet.</p><p>Be the first to ask a question or share an idea.</p></div>';
  return `---
title: AFCD Community · AFCD Foundation
description: Ask questions, share ideas and talk with others about AFCD Foundation programmes, volunteering and civil society in Morocco.
active: contact
---
<span id="top"></span>
<div data-studio-community="${homeMark(cfg, state, needed, all)}" data-cm data-state="${state}"${needed ? ' data-account' : ''}>
${head({ crumbs: '<li aria-current="page" class="phd-cur">AFCD Community</li>', label: 'Pilot project', h1: '<h1 class="sh-title sh-xl phd-title">AFCD Community</h1>', lead: `<p class="phd-lead">Ask, share an idea and answer each other. ${needed ? 'Everyone can read; joining takes a minute.' : 'No account needed.'}</p>` })}
<section class="cm-main">
  <div class="wrap cm-cols">
    <div class="cm-left">
      <h2 class="sr-only">Discussions</h2>
      <a class="btn-dark btn-cta cm-jump" href="#share">Ask or share</a>
      <ul class="cm-list cm-mine" data-cm-waiting hidden></ul>
      ${list}
    </div>
    <div class="cm-right" id="share">
      ${account}
      ${state === 'open' ? newForm(needed) : pausedBox}
      ${rules}
    </div>
  </div>
</section>
${tail(cfg, needed)}`;
}
/** Plain links, filled in by the script with this page's address: nothing is loaded from WhatsApp or Facebook. */
const share = `<div class="cm-share" data-cm-share role="group" aria-label="Share this discussion" hidden><span>Share this discussion</span><a class="cm-pill" data-s="whatsapp" target="_blank" rel="noopener noreferrer">WhatsApp</a><a class="cm-pill" data-s="facebook" target="_blank" rel="noopener noreferrer">Facebook</a><button type="button" class="cm-pill" data-s="copy">Copy link</button><span class="cm-copied" role="status"></span></div>`;
function discussionSource(cfg: Config, state: State, on: boolean, x: Discussion, votes: Map<string, number>) {
  const { d, replies } = x, needed = needs(x, on), title = plain(d.title, 46), open = state === 'open' && !d.closed;
  const about = plain(d.body || replies[0]?.body || '', 110);
  return `---
title: ${title} · AFCD Community
description: ${about ? `${about} ` : ''}Read the replies in the AFCD Community and add yours.
active: contact
parent: AFCD Community|community.html
---
<span id="top"></span>
<div data-studio-community="${pageMark(cfg, state, on, x)}" data-cm data-state="${state}"${needed ? ' data-account' : ''} data-discussion="${d.id}">
${head({ crumbs: '<li><a href="community.html">AFCD Community</a></li><li class="phd-sep" aria-hidden="true">/</li><li aria-current="page" class="phd-cur">Discussion</li>', label: 'Pilot project', h1: `<h1 class="sh-title sh-xl phd-title cm-h1"><bdi>${esc(d.title)}</bdi></h1>`,
    lead: `<div class="cm-meta">${d.pinned ? tag('Pinned', ' is-dark') : ''}${tag(KIND_LABEL[kindOf(d.kind)])}${tag(TOPIC_LABEL[topicOf(d.topic)])}${d.closed ? tag('Closed', ' is-dark') : ''}</div>` })}
<section class="cm-main">
  <div class="wrap cm-cols">
    <div class="cm-left">
      <div class="cm-post cm-first" data-cm-post="${d.id}"><div class="cm-by">${who(d)}${day(d.publishedAt)}</div>${d.body ? `<div class="cm-words">${wordsHtml(d.body, d.author === 'team')}</div>` : ''}${actions(d, votes.get(d.id) ?? 0)}</div>
      ${share}
      <h2 class="cm-h2">Replies <span data-cm-count>${replies.length}</span></h2>
      <ul class="cm-list" data-cm-replies>${repliesHtml(replies, votes)}</ul>
      <p class="cm-empty" data-cm-noreply${replies.length ? ' hidden' : ''}>No replies yet.</p>
      <ul class="cm-list cm-mine" data-cm-waiting hidden></ul>
      ${open ? `<form class="cm-form" id="cm-reply" novalidate><h2>Your reply</h2>${field('body', 'Reply', '<textarea id="cm-body" name="body" rows="5" maxlength="2000" aria-describedby="cm-h-body cm-e-body"></textarea>', 'Please leave out phone numbers, addresses and other private details.')}
        ${sign(needed)}<button type="submit" class="btn-dark btn-cta cm-send">Send reply</button><p class="cm-done" data-cm-say role="status" tabindex="-1"></p>${noscript}</form>`
    : `<p class="cm-empty">${d.closed ? 'This discussion is closed.' : 'The community is not taking new posts right now.'}</p>`}
    </div>
    <div class="cm-right">
      ${account}
      <a class="cm-back" href="community.html">See all discussions</a>
      ${rules}
    </div>
  </div>
</section>
<script type="application/ld+json">${searchData(x, votes)}</script>
${tail(cfg, needed)}`;
}

/** Every community page of the site: file name → source. None while the community is hidden. */
export async function communitySources(db: DB, cfg: Config): Promise<Map<string, string>> {
  const state = await stateOf(db), out = new Map<string, string>(); if (state === 'hidden') return out;
  const all = await load(db), votes = await votesOf(db), on = await accountsOn(db);
  out.set(HOME_FILE, homeSource(cfg, state, on, all));
  for (const x of all) out.set(fileOf(x.d.slug!), discussionSource(cfg, state, on, x, votes));
  return out;
}
const ours = (f: string) => f === HOME_FILE || OWN.test(f);
/** Writes them, and takes pages that should be gone out of the sources and the built site (build.mjs never deletes). */
export async function writeCommunityPages(db: DB, cfg: Config, pagesDir: string, outDirs: string[]) {
  const want = await communitySources(db, cfg);
  for (const dir of [pagesDir, ...outDirs]) if (existsSync(dir)) for (const f of readdirSync(dir)) if (ours(f) && !want.has(f)) rmSync(resolve(dir, f));
  mkdirSync(pagesDir, { recursive: true });
  for (const [f, src] of want) { const file = resolve(pagesDir, f), tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`; writeFileSync(tmp, src); renameSync(tmp, file); }
}
/** Is any built community page missing, out of date, or still there when it should be gone? */
export async function communityPagesStale(db: DB, cfg: Config) {
  const state = await stateOf(db), want = new Map<string, string>();
  if (state !== 'hidden') { const all = await load(db), on = await accountsOn(db); want.set(HOME_FILE, homeMark(cfg, state, on, all)); for (const x of all) want.set(fileOf(x.d.slug!), pageMark(cfg, state, on, x)); }
  if (existsSync(cfg.siteRoot) && readdirSync(cfg.siteRoot).some((f) => ours(f) && !want.has(f))) return true;
  return [...want].some(([f, m]) => { const p = resolve(cfg.siteRoot, f); return !existsSync(p) || markOf(readFileSync(p, 'utf8')) !== m; });
}
