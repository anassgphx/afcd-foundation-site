// AFCD Apply → Participants tab, the numbers at the top, on one line: how full the programme is and who fills it, how they
// scored, and the waiting list. It always counts the selected people, whatever the list's filter; choosing "on their own" or
// "in teams" filters the list below.
import type { FilterRow } from './participantFilter.ts';
import './participant-summary.css';

const n1 = (n: number) => n.toFixed(1);
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Scores in steps of 5, from the ten under the lowest up to 100 (100 itself counts in the last step). */
export function scoreSteps(scores: number[]): { from: number; n: number }[] {
  if (!scores.length) return [];
  const start = Math.min(80, Math.floor(Math.min(...scores) / 10) * 10), out = Array.from({ length: (100 - start) / 5 }, (_, i) => ({ from: start + i * 5, n: 0 }));
  for (const x of scores) out[Math.min(out.length - 1, Math.floor((x - start) / 5))].n++;
  return out;
}

const R = 26, ROUND = 2 * Math.PI * R;
/** The places as a ring: people on their own, people in teams, and what is still free. */
function Ring({ parts, whole }: { parts: [string, number][]; whole: number }) {
  let at = 0; const on = parts.filter(([, n]) => n > 0), gap = on.length > 1 ? 2.5 : 0;
  return <svg className="ptk-ring" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r={R} className="is-free" />
    {on.map(([k, n]) => { const len = (n / whole) * ROUND, from = at; at += len; return <circle key={k} cx="32" cy="32" r={R} className={k} strokeDasharray={`${Math.max(1, len - gap)} ${ROUND}`} strokeDashoffset={-from} />; })}</svg>;
}

export function ParticipantSummary({ rows, places, waiting, isRole, onRole, showWait, onWait }: {
  /** the selected people, team members included */ rows: FilterRow[]; places: number | null; waiting: { n: number; avg: number | null };
  isRole: (roles: string[]) => boolean; onRole: (roles: string[]) => void; showWait: boolean; onWait: () => void }) {
  const total = rows.length, solo = rows.filter((r) => r.role === 'Individual').length, inTeams = total - solo, teams = new Set(rows.filter((r) => r.role !== 'Individual').map((r) => r.id)).size;
  const free = places ? places - total : 0;
  // one score per application: a team shares its lead's
  const scores = rows.filter((r) => r.role !== 'Member' && r.score !== null).map((r) => r.score!), avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  const steps = scoreSteps(scores), top = Math.max(1, ...steps.map((x) => x.n)), low = n1(Math.min(...scores)), high = n1(Math.max(...scores));
  const role = (keys: string[], n: number, words: string, tone: string) => n > 0 && <button type="button" className="ptk-key" aria-pressed={isRole(keys)} title="Show only these people in the list" onClick={() => onRole(keys)}><i className={tone} aria-hidden="true" /><b>{n}</b>{words}</button>;
  return <section className="card ptk" aria-label="Participants in numbers"><div className="ptk-in">
    <div className="ptk-c ptk-who">
      <Ring parts={[['is-solo', solo], ['is-team', inTeams]]} whole={Math.max(places ?? 0, total, 1)} />
      <div className="ptk-t"><p className="ptk-big"><b>{total}</b>{places ? `of ${places}` : ''}</p>
        <p className="ptk-sub">{!places ? (total === 1 ? 'person selected' : 'people selected') : free > 0 ? <>places filled, <b>{free} free</b></> : free < 0 ? <>places filled, <b className="is-over">{-free} too many</b></> : <>places, <b className="is-full">all filled</b></>}</p></div>
      <div className="ptk-keys">{role(['Individual'], solo, 'on their own', 'is-solo')}{role(['Lead', 'Member'], inTeams, `in ${s(teams, 'team')}`, 'is-team')}</div>
    </div>
    {scores.length > 0 && <div className="ptk-c"><div className="ptk-t"><p className="ptk-big"><b>{n1(avg)}</b>/100</p><p className="ptk-sub">average score</p></div>
      <div className="ptk-chart"><div className="ptk-hist" role="img" aria-label={`Scores from ${low} to ${high}, ${s(scores.length, 'application')}`}>{steps.map((x) => <span key={x.from} title={`${x.from} to ${x.from + 5}: ${s(x.n, 'application')}`}><i style={{ height: x.n ? `${Math.max(10, (x.n / top) * 100)}%` : 0 }} /></span>)}</div>
        {scores.length > 1 && <p className="ptk-ends">{low} to {high}</p>}</div></div>}
    <div className="ptk-c"><div className="ptk-t"><p className="ptk-big"><b>{waiting.n}</b></p><p className="ptk-sub">waiting list{waiting.avg !== null && <><span className="ptk-sep">, </span><span className="ptk-av">average {n1(waiting.avg)}</span></>}</p></div>
      {waiting.n > 0 && <button type="button" className="btn btn-sm" aria-pressed={showWait} title={showWait ? 'Take the waiting list out of the list below' : 'Add the waiting list to the list below'} onClick={onWait}>{showWait ? 'Hide' : 'Show'}</button>}</div>
  </div></section>;
}
