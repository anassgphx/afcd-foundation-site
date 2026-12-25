// People still waiting for an answer: the contact messages behind Studio's reminder pop-up.
// Waiting = in the inbox (not spam, not archived), New or In progress, and no reply emailed from Studio. The automatic
// "we received your message" email is not an answer, and neither is opening a reply in a mail app: that one counts once
// someone marks the message as replied. Only people who can answer (forms.manage) are reminded.
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import { formSubmissions, submissionEvents, users } from '../../db/schema.ts';
import { can, type Role } from '../../rbac.ts';
import { load as notifications } from '../settings/notify.ts';

const S = formSubmissions;
const SHOWN = 4;
/** After this many times the reminder delay, a message is late: the pop-up gets stronger and everyone is reminded. */
export const LATE = 3;

export async function waiting(db: DB, me: { id: string }, now = new Date()) {
  const { reminders } = await notifications(db);
  const base = { enabled: reminders.enabled, repeatMinutes: reminders.repeatMinutes };
  if (!reminders.enabled) return { ...base, total: 0, late: false, ids: [], people: [] };
  const before = (hours: number) => new Date(now.getTime() - hours * 3600_000);
  const rows = await db.select({
    id: S.id, name: S.name, topic: S.topic, createdAt: S.createdAt, assignedTo: S.assignedTo,
    preview: sql<string>`left(coalesce(${S.data}->>'message', ''), 140)`,
    assigneeName: users.name, assigneeRole: users.role, assigneeActive: users.active,
  }).from(S).leftJoin(users, eq(users.id, S.assignedTo)).where(and(
    eq(S.formKey, 'contact'), eq(S.spam, false), isNull(S.archivedAt), inArray(S.status, ['new', 'in_progress']), lte(S.createdAt, before(reminders.afterHours)),
    sql`not exists (select 1 from ${submissionEvents} where ${submissionEvents.submissionId} = ${S.id} and ${submissionEvents.kind} = 'email_sent')`,
  )).orderBy(asc(S.createdAt)).limit(500);
  const lateAt = before(reminders.afterHours * LATE);
  // a message assigned to a teammate who can answer reminds only them, until it is late
  const list = rows.map((r) => ({ ...r, late: r.createdAt <= lateAt })).filter((r) => {
    const theirs = r.assignedTo && r.assignedTo !== me.id && r.assigneeActive && can(r.assigneeRole as Role, 'forms.manage');
    return !theirs || r.late;
  });
  return {
    ...base, total: list.length, late: list.some((r) => r.late), ids: list.map((r) => r.id),
    people: list.slice(0, SHOWN).map((r) => ({ id: r.id, name: r.name, topic: r.topic, preview: r.preview, createdAt: r.createdAt, late: r.late,
      mine: r.assignedTo === me.id, assigneeName: r.assignedTo && r.assignedTo !== me.id ? r.assigneeName : null })),
  };
}
