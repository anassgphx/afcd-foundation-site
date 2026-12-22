// AFCD Apply → program-level access. An applications user (manager, reviewer, viewer) can be limited to some programs
// (projects): they then see and act on only the calls linked to those projects, and calls without a project are out of
// their reach. Without any limit they see every call, as before. Super and website administrators are never limited.
//
// One guard (applyGuard) runs before every /apply route: it refuses, as "not found", any call, application, review,
// decision or message outside the user's programs, whether it comes in the address, the query (?call=) or the JSON body
// (callId, ids, submissionIds, decisionIds, projectSlug). Lists that span calls are filtered with scopeOf().
import type { Context, MiddlewareHandler } from 'hono';
import { eq, inArray, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import { audit, type Actor } from '../../audit.ts';
import { applyAccess, applyAssignments, applyCalls, applyDecisions, applyMessages, applySubmissions, projects, users } from '../../db/schema.ts';
import { HTTPException } from 'hono/http-exception';
import { AppError, type Env } from '../../http.ts';

type Me = NonNullable<Actor>;
export const LIMITABLE = ['application_manager', 'application_reviewer', 'application_viewer'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The projects a user is limited to, or null when they see every call. */
export async function programsOf(db: DB, user: { id: string; role: string }) {
  if (!(LIMITABLE as readonly string[]).includes(user.role)) return null;
  const rows = await db.select({ id: applyAccess.projectId }).from(applyAccess).where(eq(applyAccess.userId, user.id));
  return rows.length ? rows.map((r) => r.id) : null;
}
/** The calls a user may see (null = all). */
export async function callScope(db: DB, user: { id: string; role: string }) {
  const progs = await programsOf(db, user);
  if (!progs) return null;
  return { programs: progs, calls: (await db.select({ id: applyCalls.id }).from(applyCalls).where(inArray(applyCalls.projectId, progs))).map((r) => r.id) };
}

const scopes = new WeakMap<Request, { programs: string[]; calls: string[] } | null>();
/** The calls this request may touch, for lists that span calls: null = every call. */
export const scopeOf = (c: Context<Env>) => scopes.get(c.req.raw)?.calls ?? null;
/** SQL: the column is one of these calls (nothing when the list is empty); no condition when not limited. */
export const within = (col: AnyColumn, calls: string[] | null): SQL | undefined => (calls === null ? undefined : calls.length ? inArray(col, calls) : sql`false`);

async function callsOf(db: DB, kind: 'submission' | 'decision' | 'message' | 'assignment', ids: string[]) {
  const ok = ids.filter((x) => UUID.test(x));
  if (!ok.length) return [];
  const t = { submission: applySubmissions, decision: applyDecisions, message: applyMessages, assignment: applyAssignments }[kind];
  return (await db.select({ c: t.callId }).from(t).where(inArray(t.id, ok))).map((r) => r.c);
}

export function applyGuard(): MiddlewareHandler<Env> {
  return async (c, next) => {
    const u = c.var.user, db = c.var.db;
    if (!u) return next();
    const scope = await callScope(db, u);
    scopes.set(c.req.raw, scope);
    if (!scope) return next();
    const allowed = new Set(scope.calls);
    const check = (ids: string[]) => { if (ids.some((x) => !allowed.has(x))) throw new AppError(404, 'Not found, or outside the programs you can see.'); };
    const path = c.req.path.replace(/^\/studio\/api/, '');
    let m: RegExpExecArray | null;
    if ((m = /^\/apply\/calls\/([0-9a-f-]{36})(?:\/|$)/i.exec(path))) check([m[1]]);
    else if ((m = /^\/apply\/submissions\/([0-9a-f-]{36})(?:\/|$)/i.exec(path))) check(await callsOf(db, 'submission', [m[1]]).then((x) => (x.length ? x : [m![1]])));
    else if ((m = /^\/apply\/(?:reviews|assignments)\/([0-9a-f-]{36})(?:\/|$)/i.exec(path))) check(await callsOf(db, 'assignment', [m[1]]).then((x) => (x.length ? x : [m![1]])));
    else if ((m = /^\/apply\/messages\/([0-9a-f-]{36})(?:\/|$)/i.exec(path))) check(await callsOf(db, 'message', [m[1]]).then((x) => (x.length ? x : [m![1]])));
    else if ((m = /^\/apply\/decisions\/([0-9a-f-]{36})(?:\/|$)/i.exec(path))) check(await callsOf(db, 'decision', [m[1]]).then((x) => (x.length ? x : [m![1]])));
    const q = c.req.query('call');
    if (q) check([q]);
    const method = c.req.method;
    // the default email texts are shared by every call: only people who see every program may change them
    if (/^\/apply\/email-templates\//.test(path) && method !== 'GET' && !q) throw new HTTPException(403, { message: 'Only people who see every program can change the default email texts. Change this call’s own texts instead.' });
    // Every write body is read as JSON whatever its Content-Type says: the handlers parse it with c.req.json(), which
    // ignores the header, so checking only "application/json" let text/plain bodies past this guard (audit A-01).
    // Staff /apply routes take no file uploads, so a multipart body from someone limited to programs is refused outright:
    // skipping the check for it let a JSON body labelled multipart past this guard (audit S-01, 21 Dec 2026).
    if (method !== 'GET' && method !== 'HEAD' && /multipart\/form-data/i.test(c.req.header('content-type') ?? '')) throw new HTTPException(415, { message: 'Send this request as JSON.' });
    if (method !== 'GET' && method !== 'HEAD') {
      const b = await c.req.json().catch(() => null) as Record<string, unknown> | null;
      if (b && typeof b === 'object') {
        const arr = (k: string) => (Array.isArray(b[k]) ? (b[k] as unknown[]).filter((x): x is string => typeof x === 'string') : []);
        const one = (k: string) => (typeof b[k] === 'string' ? [b[k] as string] : []);
        if (one('callId').length) check(one('callId'));
        if (Array.isArray(b.ids)) check(await callsOf(db, path === '/apply/decisions/decide' ? 'decision' : 'submission', arr('ids')));
        if (Array.isArray(b.submissionIds)) check(await callsOf(db, 'submission', arr('submissionIds')));
        if (one('submissionId').length) check(await callsOf(db, 'submission', one('submissionId')));
        if (Array.isArray(b.decisionIds)) check(await callsOf(db, 'decision', arr('decisionIds')));
        // a new call, or a call's details: its project must be one of theirs (a call without a project would be out of reach)
        if ((method === 'POST' && path === '/apply/calls') || (method === 'PUT' && /^\/apply\/calls\/[0-9a-f-]{36}$/i.test(path))) {
          const slug = typeof b.projectSlug === 'string' ? b.projectSlug : '';
          const [p] = slug ? await db.select({ id: projects.id }).from(projects).where(eq(projects.slug, slug)) : [];
          if (!p || !scope.programs.includes(p.id)) throw new AppError(422, 'Choose one of your programs as the call’s project.', [{ path: 'projectSlug', message: 'Choose one of your programs.' }]);
        }
      }
    }
    return next();
  };
}

// ---------------------------------------------------------------- managing access (Users & roles)
export async function getAccess(db: DB, userId: string) {
  if (!UUID.test(userId)) throw new AppError(404, 'User not found.');
  const [u] = await db.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, userId));
  if (!u) throw new AppError(404, 'User not found.');
  const rows = await db.select({ id: projects.id, slug: projects.slug, name: projects.name }).from(applyAccess).innerJoin(projects, eq(projects.id, applyAccess.projectId)).where(eq(applyAccess.userId, userId));
  return { limitable: (LIMITABLE as readonly string[]).includes(u.role), programs: rows };
}

/** Sets the programs a user is limited to: [] = every program. Recorded in the audit log. */
export async function setAccess(db: DB, me: Me, userId: string, raw: unknown) {
  const b = z.object({ projectIds: z.array(z.string().uuid()).max(200) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose the programs.');
  const cur = await getAccess(db, userId);
  if (!cur.limitable && b.data.projectIds.length) throw new AppError(422, 'Only applications roles can be limited to programs.');
  const ids = [...new Set(b.data.projectIds)];
  const found = ids.length ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, ids)) : [];
  if (found.length !== ids.length) throw new AppError(422, 'Some of these projects no longer exist. Reload and try again.');
  await db.transaction(async (tx) => {
    await tx.delete(applyAccess).where(eq(applyAccess.userId, userId));
    if (ids.length) await tx.insert(applyAccess).values(ids.map((projectId) => ({ userId, projectId, createdBy: me.id })));
    const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId));
    await audit(tx, me, 'apply.access', { type: 'user', id: userId }, `${u.email}: ${ids.length ? `limited to ${found.map((p) => p.name).join(', ')}` : 'every program'}`, { projectIds: ids });
  });
  return getAccess(db, userId);
}

/** For Users & roles: every limited user's programs, and the projects one can choose from. */
export async function accessOverview(db: DB) {
  const rows = await db.select({ userId: applyAccess.userId, id: projects.id, name: projects.name }).from(applyAccess).innerJoin(projects, eq(projects.id, applyAccess.projectId));
  const byUser: Record<string, { id: string; name: string }[]> = {};
  for (const r of rows) (byUser[r.userId] ??= []).push({ id: r.id, name: r.name });
  const all = await db.select({ id: projects.id, name: projects.name, status: projects.status }).from(projects).orderBy(projects.name);
  return { byUser, projects: all, limitable: LIMITABLE };
}
