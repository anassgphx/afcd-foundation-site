// AFCD Apply → deleting a call for good. Only for calls already archived (deleted once, restorable), and only by a Super
// Administrator who types the call's reference. Everything tied to the call goes: its form and versions, drafts,
// applications with their history, reviews, decisions and emails, uploaded files (from the disk too), rubric, email
// texts, saved views, the Google Sheets link and the call's history. The audit log keeps one line: who, which call, how
// many applications; never names or answers. This cannot be undone.
import { unlinkSync } from 'node:fs';
import { count, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyAssignments, applyCalls, applyDecisions, applyDrafts, applyFiles, applyFormVersions, applyMessages, applySubmissions } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { filePath } from './files.ts';
import { callMailFileKeys } from './comms-files.ts';

type Me = NonNullable<Actor>;
const uuid = z.string().uuid();

async function archived(db: DB, id: string) {
  if (!uuid.safeParse(id).success) throw new AppError(404, 'Call not found.');
  const [c] = await db.select({ id: applyCalls.id, reference: applyCalls.reference, title: applyCalls.title, status: applyCalls.status }).from(applyCalls).where(eq(applyCalls.id, id));
  if (!c) throw new AppError(404, 'Call not found.');
  if (c.status !== 'archived') throw new AppError(409, 'Only a deleted (archived) call can be deleted for good. Delete it first.');
  return c;
}

/** What deleting for good would erase, as counts, for the confirmation dialog. */
export async function purgePreview(db: DB, id: string) {
  const c = await archived(db, id);
  const n = async (t: typeof applySubmissions | typeof applyFiles | typeof applyDrafts | typeof applyMessages | typeof applyAssignments | typeof applyDecisions | typeof applyFormVersions) =>
    (await db.select({ n: count() }).from(t).where(eq((t as typeof applySubmissions).callId, id)))[0].n;
  return { reference: c.reference, title: c.title, applications: await n(applySubmissions), files: await n(applyFiles), drafts: await n(applyDrafts),
    emails: await n(applyMessages), reviews: await n(applyAssignments), decisions: await n(applyDecisions), formVersions: await n(applyFormVersions) };
}

export async function purgeCall(db: DB, cfg: Config, me: Me, id: string, raw: unknown) {
  const c = await archived(db, id);
  const b = z.object({ confirm: z.string().trim().max(40) }).strict().safeParse(raw);
  if (!b.success || b.data.confirm.toUpperCase() !== c.reference.toUpperCase()) throw new AppError(422, `Type the call's reference (${c.reference}) to confirm.`, [{ path: 'confirm', message: 'Does not match' }]);
  const before = await purgePreview(db, id);
  const keys = (await db.select({ k: applyFiles.storageKey }).from(applyFiles).where(eq(applyFiles.callId, id))).map((r) => r.k).concat(await callMailFileKeys(db, id));
  await db.transaction(async (tx) => {
    const t = tx as unknown as DB;
    // drafts and applications point at the form versions (kept on purpose for everyday deletes): they go first
    await t.delete(applyDrafts).where(eq(applyDrafts.callId, id));
    await t.delete(applySubmissions).where(eq(applySubmissions.callId, id));
    await t.delete(applyCalls).where(eq(applyCalls.id, id));
    await audit(tx, me, 'apply.call.purge', { type: 'apply_call', id }, `Deleted for good: ${c.reference} “${c.title}”, ${before.applications} application${before.applications === 1 ? '' : 's'} and ${before.files} file${before.files === 1 ? '' : 's'}`,
      before);
  });
  // the files go once the database no longer points at them; one that is already missing is not an error
  let removed = 0;
  for (const k of keys) { try { unlinkSync(filePath(cfg, k)); removed++; } catch { /* already gone */ } }
  return { ok: true, ...before, filesRemoved: removed };
}
