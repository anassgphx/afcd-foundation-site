// AFCD Apply → erasing one application for good (Law 09-08 art. 8, the right to erasure; security audit L-02).
// Only an application already in the bin (Deleted) can be erased, and only by a Super Administrator who types its
// reference. Everything about the applicant goes: the application with its answers, history, reviews, decisions, emails
// and check-in rows (the database removes these with it), the uploaded files (from the disk too), the unfinished copy
// and the resume links. The activity log keeps one line with the reference only: no name, no email, no answers.
// Applications left in the bin for BIN_DAYS are erased the same way by the scheduler. This cannot be undone.
// Not reachable from here: a copy someone exported to Google Sheets or downloaded; the confirmation says so.
import { and, eq, inArray, isNotNull, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyDrafts, applyFiles, applySubmissions } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { removeStored } from './files.ts';
import { mailFileKeys } from './comms-files.ts';

/** Days an application stays in the bin before it is erased for good. */
export const BIN_DAYS = 30;
const uuid = z.string().uuid();
type Sub = { id: string; reference: string; draftId: string | null };

async function eraseOne(db: DB, cfg: Config, me: Actor, s: Sub, why: 'request' | 'bin_expired') {
  const fileWhere = s.draftId ? or(eq(applyFiles.submissionId, s.id), eq(applyFiles.draftId, s.draftId)) : eq(applyFiles.submissionId, s.id);
  const keys = (await db.select({ id: applyFiles.id, k: applyFiles.storageKey }).from(applyFiles).where(fileWhere));
  const mail = await mailFileKeys(db, [s.id]);   // files of their emails (the rows go with the application)
  await db.transaction(async (tx) => {
    const t = tx as unknown as DB;
    if (keys.length) await t.delete(applyFiles).where(inArray(applyFiles.id, keys.map((f) => f.id)));
    await t.delete(applySubmissions).where(eq(applySubmissions.id, s.id));
    // the unfinished copy holds the same answers; its resume links, reminder and follow-up go with it
    if (s.draftId) await t.delete(applyDrafts).where(eq(applyDrafts.id, s.draftId));
    await audit(tx, me, 'apply.submission.erase', { type: 'apply_submission', id: s.id },
      why === 'request' ? `${s.reference} erased for good` : `${s.reference} erased for good after ${BIN_DAYS} days in Deleted`, { files: keys.length + mail.length, why });
  });
  // the files go once the database no longer points at them; one already missing is not an error
  for (const k of [...keys.map((f) => f.k), ...mail]) { try { removeStored(cfg, k); } catch { /* already gone */ } }
  return { files: keys.length + mail.length };
}

/** Erase one application that is in the bin. The caller has checked the person is a Super Administrator. */
export async function eraseSubmission(db: DB, cfg: Config, me: NonNullable<Actor>, id: string, raw: unknown) {
  if (!uuid.safeParse(id).success) throw new AppError(404, 'Application not found.');
  const [s] = await db.select({ id: applySubmissions.id, reference: applySubmissions.reference, draftId: applySubmissions.draftId, deletedAt: applySubmissions.deletedAt })
    .from(applySubmissions).where(eq(applySubmissions.id, id));
  if (!s) throw new AppError(404, 'Application not found.');
  if (!s.deletedAt) throw new AppError(409, `Delete ${s.reference} first: only an application in Deleted can be erased for good.`);
  const b = z.object({ confirm: z.string().trim().max(60) }).strict().safeParse(raw);
  if (!b.success || b.data.confirm.toUpperCase() !== s.reference.toUpperCase()) throw new AppError(422, `Type the reference (${s.reference}) to confirm.`, [{ path: 'confirm', message: 'Does not match' }]);
  return { ok: true, ...(await eraseOne(db, cfg, me, s, 'request')) };
}

/** Scheduler: erases applications that have been in the bin for more than BIN_DAYS. At most 200 a run. */
export async function emptyBin(db: DB, cfg: Config, now = new Date()) {
  const cut = new Date(now.getTime() - BIN_DAYS * 864e5);
  const old = await db.select({ id: applySubmissions.id, reference: applySubmissions.reference, draftId: applySubmissions.draftId })
    .from(applySubmissions).where(and(isNotNull(applySubmissions.deletedAt), lt(applySubmissions.deletedAt, cut))).limit(200);
  for (const s of old) await eraseOne(db, cfg, null, s, 'bin_expired');
  return old.length;
}
