// AFCD Apply → what counts as "a draft": an application someone started and has not submitted. Opening the form creates
// an empty draft, so one without a single answer only looked. One definition, so every screen shows the same number.
import { and, eq, sql } from 'drizzle-orm';
import { applyDrafts } from '../../db/schema.ts';

export const startedDraft = () => and(eq(applyDrafts.status, 'active'), sql`${applyDrafts.answers} <> '{}'::jsonb`);
