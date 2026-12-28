// "Needs you today" and the stage tiles, shared by Applications › Overview and the Studio dashboard. Counts only.
import type { Tone } from './kit.tsx';

type Counts = { applications: { status: Record<string, number>; eligibility: Record<string, number> }; waiting: { title: string }[] };

export type Task = { key: string; n: number; title: string; sub: string; cta: string; to: string; tone: Tone };

/** "Needs you today": only what this person can act on, and only when there is something (no zero rows). */
export function todayTasks(d: Counts & { myPending?: number | null; toApprove?: number | null }, can: (p: string) => boolean): Task[] {
  const s = d.applications.status; const fresh = s.submitted ?? 0; const flagged = d.applications.eligibility.needs_review ?? 0;
  const APPS = '/studio/apply/applicants';
  const all: (Task | false)[] = [
    can('apply.submission.read') && fresh > 0 && { key: 'new', n: fresh, title: `New application${fresh === 1 ? '' : 's'} to screen`, sub: 'Not looked at yet', cta: 'Screen now', to: `${APPS}?stage=new`, tone: 'info' },
    (d.myPending ?? 0) > 0 && { key: 'reviews', n: d.myPending!, title: `Review${d.myPending === 1 ? '' : 's'} assigned to you`, sub: 'Not final yet', cta: 'Continue', to: '/studio/apply/reviews', tone: 'violet' },
    can('apply.submission.read') && flagged > 0 && { key: 'flagged', n: flagged, title: 'Flagged by the eligibility rules', sub: 'The form’s rules need a person to check', cta: 'Check', to: `${APPS}?eligibility=needs_review`, tone: 'warn' },
    (d.toApprove ?? 0) > 0 && { key: 'approve', n: d.toApprove!, title: `Result${d.toApprove === 1 ? '' : 's'} waiting for your approval`, sub: 'Proposed by another team member · emails go after approval', cta: 'Approve', to: `${APPS}?stage=decision`, tone: 'ok' },
    can('apply.call.approve') && d.waiting.length > 0 && { key: 'calls', n: d.waiting.length, title: `Call${d.waiting.length === 1 ? '' : 's'} waiting for approval`, sub: d.waiting.map((c) => c.title).slice(0, 2).join(' · '), cta: 'Review', to: '/studio/apply/calls?status=in_review', tone: 'teal' },
  ];
  return all.filter(Boolean) as Task[];
}

/** The stage tiles: everything not withdrawn, grouped the way the team works through it. They count applications; with teams, the selected people are named too. */
export function stageTiles(s: Record<string, number>, selectedPeople = 0) {
  const n = (...ks: string[]) => ks.reduce((x, k) => x + (s[k] ?? 0), 0);
  const tiles = [
    { key: 'new', label: 'New', n: n('submitted'), hint: 'Not looked at yet', tone: 'info' as Tone },
    { key: 'eligibility', label: 'Eligibility', n: n('eligibility_review'), hint: 'Being screened', tone: 'warn' as Tone },
    { key: 'review', label: 'In review', n: n('under_evaluation'), hint: 'With reviewers', tone: 'violet' as Tone },
    { key: 'shortlist', label: 'Shortlist', n: n('shortlisted', 'interview'), hint: n('interview') ? `${n('interview')} at interview` : 'Including interviews', tone: 'ok' as Tone },
    { key: 'decision', label: 'Decision', n: n('selected', 'waitlisted', 'not_selected'), hint: n('selected') ? `${n('selected')} selected${selectedPeople > n('selected') ? ` · ${selectedPeople} people` : ''}` : 'Decided and approved', tone: 'neutral' as Tone },
  ];
  const total = Math.max(1, tiles.reduce((x, t) => x + t.n, 0));
  return { tiles: tiles.map((t) => ({ ...t, pct: Math.round((t.n / total) * 100) })), progress: tiles.slice(0, 4).reduce((x, t) => x + t.n, 0), decided: tiles[4].n };
}

