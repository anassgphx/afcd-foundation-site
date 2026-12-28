// AFCD Community: search in the database, in English, French and Arabic. Each post keeps its words folded (no accents, one
// form for the Arabic alef, ya and ta marbuta, no "ال" at the start) in community_posts.search; a GIN index finds the
// words that start with what someone typed. Done here and not by a Postgres dictionary, so it works the same everywhere.
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import { communityPosts as P } from '../../db/schema.ts';

export const fold = (s: string) => s.toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae').normalize('NFKD').replace(/[\u0300-\u036f\u0640\u064b-\u065f\u0670]/g, '').replace(/ٱ/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
/** The different words of a text: letters and digits only, so they are safe inside a search query. */
export const wordsOf = (s: string) => [...new Set((fold(s).match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.replace(/^ال(?=.{2})/, '').slice(0, 40)))];

/** Posts written or corrected since the last time (search is null) get their words. */
export async function indexPosts(db: DB) {
  for (;;) {
    const rows = await db.select({ id: P.id, rev: P.rev, title: P.title, body: P.body }).from(P).where(isNull(P.search)).limit(200);
    for (const r of rows) await db.update(P).set({ search: wordsOf(`${r.title} ${r.body}`).join(' ') }).where(and(eq(P.id, r.id), eq(P.rev, r.rev)));
    if (rows.length < 200) return;
  }
}
const online = sql`${P.status} = 'published' and not ${P.spam}`;
const starts = (words: string[]) => sql`array_to_tsvector(string_to_array(${P.search}, ' ')) @@ ${words.map((w) => `'${w}':*`).join('|')}::tsquery`;
/** Discussions where every typed word starts a word of the discussion or of one of its replies. */
export function matches(q: string): SQL {
  const words = wordsOf(q).slice(0, 8); if (!words.length) return sql`false`;
  return and(...words.map((w) => sql`${P.id} in (select coalesce(${P.parentId}, ${P.id}) from ${P} where ${online} and ${starts([w])})`))!;
}
/** For the team: posts that have every typed word themselves, or whose sender's name does. */
export function says(q: string): SQL {
  const words = wordsOf(q).slice(0, 8), name = sql`lower(${P.name}) like ${`%${q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`}`;
  return words.length ? sql`(${and(...words.map((w) => starts([w])))} or ${name})` : name;
}

// ---------------------------------------------------------------- While someone types a title: discussions that look alike
const SMALL = new Set(wordsOf('the and for are can you your how what when where who why with about from this that have has does did will there would could les des une est sont que qui quoi dans pour avec sur comment quand pourquoi vous votre vos mon mes peut puis من في على عن هل كيف متى أين ما ماذا لماذا هذا هذه التي الذي أن إلى مع'));
const stem = (w: string, n = w.length) => w.slice(0, Math.max(4, n - 2));
/** The same word in another form: they start alike (volunteer, volunteering). */
const same = (a: string, b: string) => { const n = Math.min(a.length, b.length); return a === b || (n > 3 && stem(a, n) === stem(b, n)); };
export async function alike(db: DB, title: string) {
  const typed = wordsOf(title).filter((w) => w.length > 2 && !SMALL.has(w)).slice(0, 12); if (typed.length < 2) return [];
  await indexPosts(db);
  const near = await db.select({ title: P.title, slug: P.slug, body: P.body }).from(P).where(and(online, isNull(P.parentId), starts(typed.map((w) => w.slice(0, 4))))).orderBy(asc(P.createdAt)).limit(500);
  return near.map((d) => {
    const t = wordsOf(d.title), b = wordsOf(d.body); let score = 0, hits = 0;
    for (const w of typed) { const top = t.some((x) => same(w, x)); if (top || b.some((x) => same(w, x))) { hits++; score += top ? 2 : 1; } }
    return { title: d.title, slug: d.slug!, score: hits >= Math.max(2, Math.ceil(typed.length / 3)) && score > 2 ? score : 0 };
  }).filter((d) => d.score).sort((a, b) => b.score - a.score).slice(0, 3);
}

// ---------------------------------------------------------------- The list on the website: 20 at a time
export const PAGE = 20;
export const SORTS = ['latest', 'helpful', 'unanswered'] as const;
export type Ask = { sort: (typeof SORTS)[number]; topic: string; space: string; q: string; page: number };
export async function find(db: DB, a: Ask): Promise<{ ids: string[]; total: number }> {
  if (a.q) await indexPosts(db);
  const replies = sql`from community_posts r where r.parent_id = ${P.id} and r.status = 'published' and not r.spam`;
  const where = and(online, isNull(P.parentId), a.topic ? eq(P.topic, a.topic) : undefined, a.space ? eq(P.spaceId, a.space) : undefined, a.q ? matches(a.q) : undefined, a.sort === 'unanswered' ? sql`not exists (select 1 ${replies})` : undefined);
  const last = sql`greatest(${P.publishedAt}, (select max(r.published_at) ${replies})) desc`, votes = sql`(select count(*) from community_votes v where v.post_id = ${P.id}) desc`;
  const order = a.sort === 'helpful' ? [votes, last] : a.sort === 'unanswered' || a.q ? [last] : [sql`${P.pinned} desc`, last];
  const ids = await db.select({ id: P.id }).from(P).where(where).orderBy(...order, asc(P.publishedAt), asc(P.id)).limit(PAGE).offset((a.page - 1) * PAGE);
  const [{ n }] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(P).where(where);
  return { ids: ids.map((x) => x.id), total: n };
}
