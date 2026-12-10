// Mailing list: folders (for newsletters) and lists (of people). Both are a name and a color, one level deep.
// Deleting a folder unfiles its newsletters; deleting a list keeps its people. A list that an unsent newsletter is
// addressed to can't be deleted.
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import { newsletterCampaigns as C, newsletterFolders, newsletterListMembers as LM, newsletterLists, newsletterSubscribers as S } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';

type Me = NonNullable<Actor>;
export const GROUP_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'] as const;
const TABLES = { folder: newsletterFolders, list: newsletterLists } as const;
export type GroupKind = keyof typeof TABLES;
const table = (kind: GroupKind) => TABLES[kind] as unknown as typeof newsletterFolders;   // the two tables have the same columns
const fields = z.object({
  name: z.string().trim().min(1, 'Give it a name.').max(60).refine((v) => !/[\r\n]/.test(v), 'One line only.'),
  color: z.enum(GROUP_COLORS),
}).strict();
function check<T>(r: { success: boolean; data?: T; error?: z.ZodError }): T {
  if (!r.success) throw new AppError(422, r.error?.issues[0]?.message ?? 'Check the details.');
  return r.data as T;
}
async function load(db: DB, kind: GroupKind, id: string) {
  const t = table(kind);
  const [g] = z.string().uuid().safeParse(id).success ? await db.select().from(t).where(eq(t.id, id)) : [];
  if (!g) throw new AppError(404, `This ${kind} doesn’t exist any more.`);
  return g;
}
async function nameFree(db: DB, kind: GroupKind, name: string, except?: string) {
  const t = table(kind);
  const [same] = await db.select({ id: t.id }).from(t).where(sql`lower(${t.name}) = lower(${name})`);
  if (same && same.id !== except) throw new AppError(409, `There is already a ${kind} called “${name}”.`);
}

export async function createGroup(db: DB, me: Me, kind: GroupKind, raw: unknown) {
  const d = check(fields.partial({ color: true }).safeParse(raw));
  await nameFree(db, kind, d.name);
  const [g] = await db.insert(table(kind)).values(d).returning();
  await audit(db, me, `mailing.${kind}_create`, { type: kind, id: g.id }, `Created the mailing ${kind} “${g.name}”`);
  return g;
}
export async function editGroup(db: DB, me: Me, kind: GroupKind, id: string, raw: unknown) {
  const g = await load(db, kind, id), t = table(kind);
  const d = check(fields.partial().safeParse(raw));
  if (d.name) await nameFree(db, kind, d.name, id);
  const [u] = await db.update(t).set({ ...d, updatedAt: new Date() }).where(eq(t.id, id)).returning();
  await audit(db, me, `mailing.${kind}_edit`, { type: kind, id }, g.name === u.name ? `Changed the color of the mailing ${kind} “${u.name}”` : `Renamed the mailing ${kind} “${g.name}” to “${u.name}”`);
  return u;
}
export async function removeGroup(db: DB, me: Me, kind: GroupKind, id: string) {
  const g = await load(db, kind, id);
  if (kind === 'list') {
    const used = await db.select({ title: C.title }).from(C).where(and(inArray(C.status, ['draft', 'scheduled']), sql`${C.audience}->'lists' @> ${JSON.stringify([id])}::jsonb`));
    if (used.length) throw new AppError(409, `“${used[0].title}”${used.length > 1 ? ` and ${used.length - 1} more` : ''} will be sent to this list. Change who it goes to first.`);
  }
  await db.delete(table(kind)).where(eq(table(kind).id, id));
  await audit(db, me, `mailing.${kind}_delete`, { type: kind, id }, `Deleted the mailing ${kind} “${g.name}”`);
}

/** Lists with how many of their people are subscribed (the ones who get email) and how many there are in all. */
export async function lists(db: DB) {
  const rows = await db.select().from(newsletterLists).orderBy(asc(sql`lower(${newsletterLists.name})`));
  const n = await db.select({ id: LM.listId, subscribed: sql<number>`(count(*) filter (where ${S.status} = 'subscribed'))::int`, total: count() })
    .from(LM).innerJoin(S, eq(S.id, LM.subscriberId)).groupBy(LM.listId);
  return rows.map((l) => ({ id: l.id, name: l.name, color: l.color, subscribed: n.find((x) => x.id === l.id)?.subscribed ?? 0, total: n.find((x) => x.id === l.id)?.total ?? 0 }));
}
export async function listsOf(db: DB, subscriberIds: string[]) {
  const out = new Map<string, string[]>();
  if (!subscriberIds.length) return out;
  for (const r of await db.select({ s: LM.subscriberId, l: LM.listId }).from(LM).where(inArray(LM.subscriberId, subscriberIds))) out.set(r.s, [...(out.get(r.s) ?? []), r.l]);
  return out;
}
export const listIds = z.array(z.string().uuid()).max(50).transform((x) => [...new Set(x)]);
/** Throws when one of these lists doesn't exist. */
export async function assertLists(db: DB, ids: string[]) {
  if (!ids.length) return;
  const found = await db.select({ id: newsletterLists.id }).from(newsletterLists).where(inArray(newsletterLists.id, ids));
  if (found.length !== ids.length) throw new AppError(409, 'One of these lists doesn’t exist any more. Reload the page.');
}
export async function addToLists(db: DB, ids: string[], subscriberIds: string[]) {
  const values = ids.flatMap((listId) => subscriberIds.map((subscriberId) => ({ listId, subscriberId })));
  let added = 0;
  for (let i = 0; i < values.length; i += 500) added += (await db.insert(LM).values(values.slice(i, i + 500)).onConflictDoNothing().returning({ id: LM.subscriberId })).length;
  return added;
}
export async function setLists(db: DB, subscriberId: string, ids: string[]) {
  await assertLists(db, ids);
  await db.transaction(async (tx) => {
    await tx.delete(LM).where(eq(LM.subscriberId, subscriberId));
    if (ids.length) await tx.insert(LM).values(ids.map((listId) => ({ listId, subscriberId })));
  });
}
const membersSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), remove: z.boolean().default(false) }).strict();
export async function changeMembers(db: DB, me: Me, listId: string, raw: unknown) {
  const g = await load(db, 'list', listId);
  const d = check(membersSchema.safeParse(raw));
  const people = (await db.select({ id: S.id }).from(S).where(inArray(S.id, d.ids))).map((x) => x.id);
  const changed = d.remove
    ? (await db.delete(LM).where(and(eq(LM.listId, listId), inArray(LM.subscriberId, d.ids))).returning({ id: LM.subscriberId })).length
    : await addToLists(db, [listId], people);
  if (changed) await audit(db, me, 'mailing.list_members', { type: 'list', id: listId }, `${d.remove ? 'Removed' : 'Added'} ${changed} subscriber(s) ${d.remove ? 'from' : 'to'} the list “${g.name}”`);
  return changed;
}

export const folders = (db: DB) => db.select().from(newsletterFolders).orderBy(asc(sql`lower(${newsletterFolders.name})`));
export const loadFolder = (db: DB, id: string) => load(db, 'folder', id);
const moveSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), folderId: z.string().uuid().nullable() }).strict();
/** Files newsletters in a folder (or unfiles them). Not an edit: "last edited" and "test sent" stay as they were. */
export async function moveCampaigns(db: DB, me: Me, raw: unknown) {
  const d = check(moveSchema.safeParse(raw));
  const f = d.folderId ? await loadFolder(db, d.folderId) : null;
  const rows = await db.update(C).set({ folderId: d.folderId }).where(and(inArray(C.id, d.ids), eq(C.kind, 'campaign'), sql`${C.folderId} is distinct from ${d.folderId}::uuid`)).returning({ id: C.id });
  if (rows.length) await audit(db, me, 'mailing.campaign_move', { type: 'mailing' }, f ? `Moved ${rows.length} campaign(s) to the folder “${f.name}”` : `Took ${rows.length} campaign(s) out of their folder`, { ids: rows.map((r) => r.id) });
  return rows.length;
}
