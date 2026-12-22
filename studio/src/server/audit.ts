// Append-only audit trail. Nothing in the app updates or deletes audit rows.
import type { DB } from './db/client.ts';
import { auditLog } from './db/schema.ts';

export type Actor = { id: string; email: string } | null;

export async function audit(
  db: Pick<DB, 'insert'>, actor: Actor, action: string,
  entity: { type?: string; id?: string } = {}, summary = '', meta?: Record<string, unknown>, ip?: string | null,
) {
  await db.insert(auditLog).values({
    actorId: actor?.id ?? null, actorEmail: actor?.email ?? null, action,
    entityType: entity.type ?? null, entityId: entity.id ?? null, summary, meta: meta ?? null, ip: ip ?? null,
  });
}

// ---------------------------------------------------------------- refused actions (security audit fix B)
const deniedSeen = new Map<string, number>();
const DENIED_EVERY_MS = 10 * 60_000;
/** Records a refused action (403) by a signed-in person: once per person, method and path every 10 minutes,
 *  so a broken screen cannot flood the log. Never throws: logging must not change the answer. */
export async function recordDenied(db: Pick<DB, 'insert'>, user: { id: string; email: string }, method: string, path: string, reason: string, ip: string | null, now = Date.now()) {
  const key = `${user.id}|${method}|${path}`;
  const last = deniedSeen.get(key);
  if (last !== undefined && now - last < DENIED_EVERY_MS) return;
  deniedSeen.set(key, now);
  if (deniedSeen.size > 5000) for (const [k, t] of deniedSeen) if (now - t >= DENIED_EVERY_MS) deniedSeen.delete(k);
  try {
    await audit(db, user, 'auth.permission_denied', { type: 'route', id: `${method} ${path}`.slice(0, 200) }, reason.slice(0, 200), undefined, ip);
  } catch { /* the refusal still stands */ }
}
