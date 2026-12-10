// Which errors the application form still shows after the applicant changes one answer (src/public/apply.ts).
import type { Lang } from '../server/modules/apply/engine.ts';

/** The changed answer's error goes once it is valid, or becomes its current problem; a hidden question's error goes too.
 *  The others stay (some only the server can find), and no new one appears before the applicant presses Next. */
export function errorsAfterChange(errors: Record<string, Lang>, changed: string, invalid: { field: string; message: Lang }[], visible: (id: string) => boolean) {
  const out: Record<string, Lang> = {};
  for (const [id, m] of Object.entries(errors)) {
    if (!visible(id)) continue;
    const now = id === changed ? invalid.find((e) => e.field === id)?.message : m;
    if (now) out[id] = now;
  }
  return out;
}
