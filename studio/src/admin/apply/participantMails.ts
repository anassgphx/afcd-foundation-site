// AFCD Apply → Participants tab: the emails already sent, put together the way people think of them. The same email sent
// one person at a time ("Decision: waiting list" to eleven people in five minutes) is one line, not eleven.
export type Got = { id: string; who: string; to: string; status: string; at: string | null; error: string | null; decision: boolean };
export type Batch = { people: Got[]; id: string; message: string; subject: string; /** the decision it tells, when it tells one */ about: string | null; at: string; by: string | null; total: number; sent: number; waiting: number; failed: number; cancelled: number; problems: { id: string; to: string; error: string | null }[] };
/** One or more sendings of the same email; `from` is the first of them, `at` the last. */
export type Sending = Batch & { from: string; title: string };

const TITLE: Record<string, string> = { selected: 'Decision: selected', waitlisted: 'Decision: waiting list', not_selected: 'Decision: not selected' };
const CLOSE = 60 * 60_000;

/** Newest first, in and out. Sendings join when they are the same email (the same decision in any language, or the same
 *  subject), by the same person, less than an hour apart, and to different people: an email sent again stays its own line. */
export function together(batches: Batch[]): Sending[] {
  const out: Sending[] = [];
  for (const b of batches) {
    const who = new Set(b.people.map((p) => p.who));
    const g = out.find((x) => (b.about ? x.about === b.about : !x.about && x.subject === b.subject) && x.by === b.by && Date.parse(x.from) - Date.parse(b.at) <= CLOSE && !x.people.some((p) => who.has(p.who)));
    if (!g) { out.push({ ...b, from: b.at, title: (b.about && TITLE[b.about]) || b.subject }); continue; }
    // the first sending gives the line its id, so an open window stays open when one more is added
    Object.assign(g, { id: b.id, from: b.at, people: [...g.people, ...b.people], problems: [...g.problems, ...b.problems], total: g.total + b.total, sent: g.sent + b.sent, waiting: g.waiting + b.waiting, failed: g.failed + b.failed, cancelled: g.cancelled + b.cancelled });
  }
  return out;
}
