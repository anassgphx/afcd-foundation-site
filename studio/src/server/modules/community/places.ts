// AFCD Community: the topics of the discussions, and a space of its own for a programme, project or event. Edited by the
// team in Studio (forms.manage). A topic's key and a space's address never change, so links and older posts keep working.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { communityFollows as F, communityPosts as P, communitySpaces as S, communityTopics as T } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { EVERYTHING } from './members.ts';
import { oneLine, parse, text } from './shared.ts';

type Me = NonNullable<Actor>;
export type Topic = Pick<typeof T.$inferSelect, 'key' | 'label' | 'labelFr' | 'labelAr' | 'active'>;
export type Space = Pick<typeof S.$inferSelect, 'id' | 'slug' | 'title' | 'intro' | 'link' | 'active'>;
export const GENERAL = 'general';
export const topics = (db: DB): Promise<Topic[]> => db.select({ key: T.key, label: T.label, labelFr: T.labelFr, labelAr: T.labelAr, active: T.active }).from(T).orderBy(asc(T.sort), asc(T.createdAt), asc(T.key));
export const spaces = (db: DB): Promise<Space[]> => db.select({ id: S.id, slug: S.slug, title: S.title, intro: S.intro, link: S.link, active: S.active }).from(S).orderBy(asc(S.sort), asc(S.createdAt), asc(S.id));

/** The topic and space of a post must exist; new posts can only use those still offered. */
export async function mustExist(db: DB, d: { topic: string; space: string | null }, was?: { topic: string; spaceId: string | null }) {
  if (!(await topics(db)).some((t) => t.key === d.topic && (t.active || t.key === was?.topic))) throw new AppError(422, 'Choose a topic.');
  if (d.space && !(await spaces(db)).some((s) => s.id === d.space && (s.active || s.id === was?.spaceId))) throw new AppError(422, 'This space is no longer open.');
}

// ---------------------------------------------------------------- Staff
const plainSlug = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
const name = oneLine(0, 40, '', 'Keep the name under 40 characters.').optional().default('');
const topicForm = z.object({ label: oneLine(2, 40, 'Give the topic a name.', 'Keep the name under 40 characters.'), labelFr: name, labelAr: name, active: z.boolean().optional().default(true) }).strict();
const spaceForm = z.object({ title: oneLine(3, 80, 'Give the space a name.', 'Keep the name under 80 characters.'), intro: text(0, 400, '', 'Keep the introduction under 400 characters.').optional().default(''), link: z.string().regex(/^(?:[a-z0-9-]+\.html)?$/, 'Choose a page of the website.').optional().default(''), active: z.boolean().optional().default(true) }).strict();
const say = (db: DB, me: Me, type: 'topic' | 'space', id: string, done: string) => audit(db, me, `community.${type}`, { type: `community_${type}`, id }, `${done} a community ${type}`);

export async function saveTopic(db: DB, me: Me, key: string | null, raw: unknown) {
  const d = parse(topicForm, raw), all = await topics(db);
  if (all.some((t) => t.key !== key && t.label.toLowerCase() === d.label.toLowerCase())) throw new AppError(409, 'There is already a topic with this name.');
  if (key) {
    if (!all.some((t) => t.key === key)) throw new AppError(404, 'This topic no longer exists.');
    if (key === GENERAL && !d.active) throw new AppError(409, 'This topic is always offered: posts without another topic use it.');
    await db.update(T).set({ ...d, updatedAt: new Date() }).where(eq(T.key, key));
  } else {
    if (all.length >= 20) throw new AppError(409, 'There are already 20 topics. Delete one first.');
    const base = plainSlug(d.label) || 'topic'; key = all.some((t) => t.key === base) || base === 'topic' || base === EVERYTHING ? `${base}-${randomBytes(3).toString('hex')}` : base;
    await db.insert(T).values({ ...d, key, sort: all.length + 1 });
  }
  await say(db, me, 'topic', key, 'Saved'); return { key };
}
export async function deleteTopic(db: DB, me: Me, key: string) {
  if (key === GENERAL) throw new AppError(409, 'This topic is always offered: posts without another topic use it.');
  if ((await db.select({ n: count() }).from(P).where(and(eq(P.topic, key), isNull(P.parentId))))[0].n) throw new AppError(409, 'Some discussions use this topic. Hide it, or give them another topic first.');
  await db.transaction(async (tx) => { await tx.delete(F).where(and(eq(F.kind, 'topic'), eq(F.target, key))); await tx.delete(T).where(eq(T.key, key)); });
  await say(db, me, 'topic', key, 'Deleted');
}
export async function saveSpace(db: DB, me: Me, cfg: Config, id: string | null, raw: unknown) {
  const d = parse(spaceForm, raw), all = await spaces(db), was = all.find((s) => s.id === id);
  if (id && !was) throw new AppError(404, 'This space no longer exists.');
  if (d.link && d.link !== was?.link && !linkable(cfg).some((p) => p.file === d.link)) throw new AppError(422, 'Choose a page of the website.');
  if (d.link && all.some((s) => s.id !== id && s.link === d.link)) throw new AppError(409, 'Another space is already linked to this page.');
  if (id) await db.update(S).set({ ...d, updatedAt: new Date() }).where(eq(S.id, id));
  else {
    if (all.length >= 50) throw new AppError(409, 'There are already 50 spaces. Delete one first.');
    [{ id }] = await db.insert(S).values({ ...d, slug: `space-${plainSlug(d.title) || 'community'}-${randomBytes(4).toString('hex')}`, sort: all.length + 1 }).returning({ id: S.id });
  }
  await say(db, me, 'space', id!, 'Saved'); return { id: id! };
}
export async function deleteSpace(db: DB, me: Me, id: string) {
  if ((await db.select({ n: count() }).from(P).where(eq(P.spaceId, id)))[0].n) throw new AppError(409, 'This space has discussions. Hide it, or move them first.');
  await db.transaction(async (tx) => { await tx.delete(F).where(and(eq(F.kind, 'space'), eq(F.target, id))); await tx.delete(S).where(eq(S.id, id)); });
  await say(db, me, 'space', id, 'Deleted');
}
/** The new order, by key or id: every one of them, once. */
export async function reorder(db: DB, me: Me, type: 'topic' | 'space', raw: unknown) {
  const { order } = parse(z.object({ order: z.array(z.string().max(60)).max(60) }).strict(), raw), have = type === 'topic' ? (await topics(db)).map((t) => t.key) : (await spaces(db)).map((s) => s.id);
  if (order.length !== have.length || new Set(order).size !== order.length || order.some((x) => !have.includes(x))) throw new AppError(409, 'The list changed in the meantime. Reload the page.');
  await db.transaction(async (tx) => { for (const [i, x] of order.entries()) await (type === 'topic' ? tx.update(T).set({ sort: i + 1 }).where(eq(T.key, x)) : tx.update(S).set({ sort: i + 1 }).where(eq(S.id, x))); });
  await say(db, me, type, 'order', 'Moved');
}
/** For the team's list: how many discussions each one has. */
export async function used(db: DB) {
  const t = await db.select({ k: P.topic, n: count() }).from(P).where(isNull(P.parentId)).groupBy(P.topic), s = await db.select({ k: P.spaceId, n: count() }).from(P).where(isNull(P.parentId)).groupBy(P.spaceId);
  return { topics: Object.fromEntries(t.map((x) => [x.k, x.n])) as Record<string, number>, spaces: Object.fromEntries(s.flatMap((x) => (x.k ? [[x.k, x.n]] : []))) as Record<string, number> };
}
const tidy = (s: unknown) => String(s ?? '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;/g, '’').replace(/&quot;/g, '"').trim();
/** Pages a space can be about: the programmes, projects and events that have a page on the built website. */
export function linkable(cfg: Config): { file: string; name: string; group: string }[] {
  if (!existsSync(cfg.siteRoot)) return [];
  const title = (f: string) => tidy(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(readFileSync(resolve(cfg.siteRoot, f), 'utf8'))?.[1]).replace(/\s+/g, ' ');
  let pillars: string[] = []; try { pillars = (JSON.parse(readFileSync(resolve(cfg.siteRoot, 'src/data/pillars.json'), 'utf8')).pillars ?? []).map((p: { file?: string }) => p.file ?? ''); } catch { /* no programme pages yet */ }
  const group = (f: string) => (pillars.includes(f) ? 'Programmes' : /^project-/.test(f) ? 'Projects' : /^event-/.test(f) ? 'Events' : '');
  return readdirSync(cfg.siteRoot).filter((f) => /^[a-z0-9-]+\.html$/.test(f) && group(f)).map((f) => ({ file: f, name: title(f) || f, group: group(f) })).sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}
