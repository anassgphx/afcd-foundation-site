// AFCD Apply → bulk actions on the selected applications. Before anything runs, the dialog says how many applications
// the action applies to and which ones are skipped, and why; the count must be typed to confirm. Every action goes
// through the existing, permission-checked API (all or none per call), and each application records the change.
import { useEffect, useRef, useState } from 'react';
import { api, post, postDownload, ApiError } from '../api.ts';
import { Icon, Modal, useCan, useMe, useToast } from '../ui.tsx';
import { StatusBadge, stageLabel } from './badges.tsx';
import { Composer } from './Composer.tsx';

export type BulkRow = { id: string; reference: string; applicantName: string; applicantEmail: string; status: string; eligibility: string; callId: string; callTitle: string };
type Kind = 'review' | 'shortlist' | 'eligibility' | 'assign' | 'email' | 'withdraw' | 'move' | 'decide';
// the same rules as the server (submissions.ts MOVES, decisions.ts DECIDABLE): any open stage to any other or withdrawn,
// withdrawn back to any open stage, a decided application reopened; decisions for any open stage
const OPEN = ['submitted', 'eligibility_review', 'under_evaluation', 'shortlisted', 'interview'];
const DECIDED = ['selected', 'waitlisted', 'not_selected'];
const MOVES: Record<string, string[]> = Object.fromEntries([...OPEN.map((s) => [s, [...OPEN.filter((x) => x !== s), 'withdrawn']]), ['withdrawn', OPEN], ...DECIDED.map((s) => [s, [...OPEN, 'withdrawn']])]);
const DECIDE_LABEL: Record<string, string> = { selected: 'Select', waitlisted: 'Put on the waiting list', not_selected: 'Mark not selected' };
const errText = (e: unknown) => (e instanceof ApiError && e.details?.length ? `${e.message} ${e.details.map((d) => d.message).join(' ')}` : (e as Error).message);
type Fixed = Exclude<Kind, 'move' | 'decide'>;
const TITLE: Record<Fixed, string> = { review: 'Send to In review', shortlist: 'Shortlist', eligibility: 'Confirm eligibility', assign: 'Assign a reviewer', email: 'Email the applicants', withdraw: 'Withdraw' };

/** Which of the chosen applications an action can apply to, and why the others are skipped. */
function split(kind: Kind, rows: BulkRow[], to = '') {
  const ok: BulkRow[] = [], skip: [BulkRow, string][] = [];
  for (const r of rows) {
    const why = kind === 'move' ? (r.status === to ? `already ${stageLabel(to)}` : MOVES[r.status]?.includes(to) ? '' : `${stageLabel(r.status)} cannot move to ${stageLabel(to)}`)
      : kind === 'decide' ? (OPEN.includes(r.status) ? '' : `${stageLabel(r.status)}: reopen it first`)
      : kind === 'review' ? (MOVES[r.status]?.includes('under_evaluation') ? '' : r.status === 'under_evaluation' ? 'already In review' : `${stageLabel(r.status)} cannot go back to In review`)
      : kind === 'shortlist' ? (r.status === 'under_evaluation' ? '' : r.status === 'shortlisted' ? 'already shortlisted' : `only In review can be shortlisted (this one is ${stageLabel(r.status)})`)
      : kind === 'withdraw' ? (MOVES[r.status]?.includes('withdrawn') ? '' : r.status === 'withdrawn' ? 'already withdrawn' : `${stageLabel(r.status)} cannot be withdrawn here`)
      : kind === 'email' ? (r.applicantEmail ? '' : 'no email address')
      : (r.status === 'withdrawn' ? 'withdrawn' : '');
    if (why) skip.push([r, why]); else ok.push(r);
  }
  return { ok, skip };
}
const byCall = (rows: BulkRow[]) => { const m = new Map<string, BulkRow[]>(); for (const r of rows) m.set(r.callId, [...(m.get(r.callId) ?? []), r]); return m; };

export function BulkBar({ rows, onClear, onDone }: { rows: BulkRow[]; onClear: () => void; onDone: () => void }) {
  const can = useCan();
  const [kind, setKind] = useState<Kind | null>(null); const [to, setTo] = useState('');
  const toast = useToast(); const [exporting, setExporting] = useState(false);
  const emailed = useRef('');   // the list reloads only once the composer is closed, so its "Sent" screen stays
  async function exportXlsx() {
    setExporting(true);
    try { const name = await postDownload('/apply/submissions/export.xlsx', { ids: rows.map((r) => r.id) }); toast(`${name} downloaded: ${rows.length} application${rows.length === 1 ? '' : 's'}. It holds personal data: keep it private.`); }
    catch (e) { toast(errText(e), true); } finally { setExporting(false); }
  }
  const n = (k: Kind) => split(k, rows).ok.length;
  const btn = (k: Fixed, icon?: string) => <button type="button" className="btn btn-sm" onClick={() => setKind(k)} disabled={!n(k)} title={n(k) ? `${n(k)} of ${rows.length} can be changed` : 'None of the selected applications can'}>{icon && <Icon n={icon} />}{TITLE[k]}{n(k) !== rows.length && n(k) > 0 ? ` (${n(k)})` : ''}</button>;
  return <div className="sb-bulk bk-bar" role="toolbar" aria-label="Actions on the selected applications">
    <b>{rows.length} selected</b>
    {btn('review')}{btn('shortlist')}{btn('eligibility')}
    {can('apply.evaluation.manage') && btn('assign', 'users')}
    {can('apply.message') && btn('email', 'mail')}
    {btn('withdraw')}
    <MoveTo rows={rows} decide={can('apply.submission.manage')} onPick={(k, t) => { setTo(t); setKind(k); }} />
    <span style={{ flex: 1 }} />
    {can('apply.export') && <button type="button" className="btn btn-sm" disabled={exporting} onClick={exportXlsx} title="Download the selected applications as an Excel workbook"><Icon n="upload" style={{ transform: 'rotate(180deg)' }} />{exporting ? 'Preparing…' : 'Export to Excel'}</button>}
    <button type="button" className="btn btn-sm btn-ghost" onClick={onClear}>Clear</button>
    {kind === 'email' && <Composer ids={split('email', rows).ok.map((r) => r.id)} onClose={() => { setKind(null); if (emailed.current) { toast(emailed.current); emailed.current = ''; onDone(); } }} onDone={(m) => { emailed.current = m; }} />}
    {kind && kind !== 'email' && <BulkDialog kind={kind} to={to} rows={rows} onClose={() => setKind(null)} onDone={() => { setKind(null); onDone(); }} />}
  </div>;
}

/** "Move to…": every stage, the three decisions and Withdraw, each with how many of the selection it applies to. */
function MoveTo({ rows, decide, onPick }: { rows: BulkRow[]; decide: boolean; onPick: (kind: Kind, to: string) => void }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const m = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('mousedown', m); return () => document.removeEventListener('mousedown', m); }, [open]);
  const item = (kind: Kind, t: string, badge: 'stage' | 'decision', label: string) => { const n = split(kind, rows, t).ok.length;
    return <button key={t} type="button" role="menuitem" disabled={!n} className={t === 'withdrawn' ? 'danger' : ''} onClick={() => { setOpen(false); onPick(kind, t); }}>
      <StatusBadge category={badge} status={t} size="sm" />{label && <span>{label}</span>}{n !== rows.length && <em>{n} of {rows.length}</em>}</button>; };
  return <div className="adr-menu bk-move" ref={ref}>
    <button type="button" className="btn btn-sm" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>Move to…<Icon n="chev" width={12} height={12} style={{ transform: 'rotate(90deg)' }} /></button>
    {open && <div className="adr-menu-pop" role="menu">
      <small className="adr-menu-h" role="presentation">Stage</small>
      {OPEN.map((t) => item('move', t, 'stage', ''))}
      {decide && <><small className="adr-menu-h" role="presentation">Decision</small>{DECIDED.map((t) => item('decide', t, 'decision', DECIDE_LABEL[t]))}</>}
      <span className="adr-menu-sep" role="separator" />{item('move', 'withdrawn', 'stage', 'Withdraw')}
    </div>}
  </div>;
}

function BulkDialog({ kind, to, rows, onClose, onDone }: { kind: Kind; to: string; rows: BulkRow[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const me = useMe();
  const { ok, skip } = split(kind, rows, to);
  const [now, setNow] = useState(true);   // Super Administrator: approve the decisions at once
  const selfApprove = kind === 'decide' && me.user.role === 'super_admin';
  const title = kind === 'move' ? (to === 'withdrawn' ? 'Withdraw' : `Move to ${stageLabel(to)}`) : kind === 'decide' ? DECIDE_LABEL[to] : TITLE[kind as Fixed];
  const [reason, setReason] = useState(''); const [count, setCount] = useState(''); const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<'eligible' | 'needs_review' | 'ineligible'>('eligible');
  const [pool, setPool] = useState<{ id: string; name: string; email: string }[]>([]); const [revs, setRevs] = useState<Set<string>>(new Set());
  const [report, setReport] = useState<string[] | null>(null);
  useEffect(() => { if (kind === 'assign') api(`/apply/reviewers${new Set(rows.map((r) => r.callId)).size === 1 ? `?call=${rows[0].callId}` : ''}`).then(setPool).catch(() => {}); }, [kind]);
  const calls = byCall(ok);
  const needsReason = kind === 'review' || kind === 'shortlist' || kind === 'eligibility' || kind === 'withdraw' || kind === 'move' || kind === 'decide';
  const ready = Number(count) === ok.length && ok.length > 0 && (!needsReason || reason.trim().length >= 3)
    && (kind !== 'assign' || revs.size > 0);
  async function run() {
    setBusy(true); const out: string[] = [];
    try {
      if (kind === 'review' || kind === 'shortlist' || kind === 'withdraw' || kind === 'move') {
        const target = kind === 'move' ? to : kind === 'review' ? 'under_evaluation' : kind === 'shortlist' ? 'shortlisted' : 'withdrawn';
        const r = await post<{ moved: number }>('/apply/submissions/bulk-status', { ids: ok.map((x) => x.id), to: target, reason: reason.trim(), confirm: ok.length });
        out.push(`${r.moved} moved to ${stageLabel(target)}.`);
      } else if (kind === 'decide') {
        const ids = ok.map((x) => x.id);
        const r = await post<{ proposed: number }>('/apply/decisions', { ids, outcome: to, reason: reason.trim(), confirm: ids.length });
        out.push(`${r.proposed} decision${r.proposed === 1 ? '' : 's'} proposed: ${stageLabel(to)}.`);
        if (selfApprove && now) {
          const mine = (await api<{ id: string; submissionId: string; outcome: string }[]>('/apply/decisions?status=proposed')).filter((d) => ids.includes(d.submissionId) && d.outcome === to).map((d) => d.id);
          try { await post('/apply/decisions/decide', { ids: mine, approve: true, note: '', confirm: mine.length }); out[0] = `${mine.length} ${stageLabel(to).toLowerCase()}: decision${mine.length === 1 ? '' : 's'} approved and recorded.`; }
          catch (e) { out.push(`Not approved yet: ${errText(e)} Approve them in the Decision tab.`); }
        } else out.push('Someone else approves them in the Decision tab.');
      } else if (kind === 'eligibility') {
        const r = await post<{ updated: number }>('/apply/submissions/bulk-eligibility', { ids: ok.map((x) => x.id), result, reason: reason.trim(), confirm: ok.length });
        out.push(`${r.updated} marked ${result.replace('_', ' ')}.`);
      } else {
        // per call: a failure in one call (for example its rubric is not published) does not stop the others
        for (const [callId, list] of calls) {
          const title = list[0].callTitle;
          try {
            const r = await post<{ created: number; notEnoughReviewers?: number }>(`/apply/calls/${callId}/assignments`, { submissionIds: list.map((x) => x.id), reviewerIds: [...revs] }); out.push(`${title}: ${r.created} assignment${r.created === 1 ? '' : 's'} created${r.notEnoughReviewers ? `, ${r.notEnoughReviewers} still need more reviewers` : ''}.`);
          } catch (e) { out.push(`${title}: not done. ${errText(e)}`); }
        }
      }
      setReport(out); toast(out[0] ?? 'Done');
    } catch (e) { toast(errText(e), true); } finally { setBusy(false); }
  }
  if (report) return <Modal size="sm" title={title} onClose={onDone} footer={<button className="btn btn-primary" onClick={onDone}>Done</button>}>
    <div className="modal-b stack"><ul className="bk-report">{report.map((x) => <li key={x}>{x}</li>)}</ul></div></Modal>;
  return <Modal title={`${title}: ${ok.length} of ${rows.length}`} onClose={() => !busy && onClose()} footer={<><button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
    <button className={`btn ${kind === 'withdraw' || to === 'withdrawn' ? 'btn-danger' : 'btn-primary'}`} disabled={busy || !ready} onClick={run}>{busy ? 'Working…' : title}</button></>}>
    <div className="modal-b stack">
      <div className="bk-sum"><span><b>{ok.length}</b> will change</span>{skip.length > 0 && <span><b>{skip.length}</b> skipped</span>}{calls.size > 1 && <span>{calls.size} calls</span>}</div>
      {skip.length > 0 && <details className="bk-skip"><summary>Why {skip.length} {skip.length === 1 ? 'is' : 'are'} skipped</summary><ul>{skip.map(([r, why]) => <li key={r.id}><span className="mono">{r.reference}</span> {r.applicantName}: {why}</li>)}</ul></details>}
      {kind === 'move' && ok.some((r) => DECIDED.includes(r.status)) && <div className="notice n-warn"><div>{ok.filter((r) => DECIDED.includes(r.status)).length} already {ok.filter((r) => DECIDED.includes(r.status)).length === 1 ? 'has' : 'have'} a decision. Moving sets it aside (it stays in the history); applicants already emailed are not told.</div></div>}
      {kind === 'decide' && (selfApprove ? <label className="ap-check"><input type="checkbox" checked={now} onChange={(e) => setNow(e.target.checked)} />Approve at once (you are a Super Administrator)</label>
        : <div className="notice n-info"><div>The decisions are proposed; someone else approves them in the Decision tab.</div></div>)}
      {(kind === 'review' || kind === 'shortlist' || (kind === 'move' && ['under_evaluation', 'shortlisted', 'interview'].includes(to))) && ok.some((r) => r.eligibility === 'ineligible') && <div className="notice n-warn"><div>{ok.filter((r) => r.eligibility === 'ineligible').length} of them {ok.filter((r) => r.eligibility === 'ineligible').length === 1 ? 'is' : 'are'} marked ineligible. Moving does not change that; your reason is recorded on each.</div></div>}
      {kind === 'eligibility' && <div className="bk-seg" role="radiogroup" aria-label="Assessment">{(['eligible', 'needs_review', 'ineligible'] as const).map((k) => <label key={k} className={result === k ? 'on' : ''}><input type="radio" name="bk-el" checked={result === k} onChange={() => setResult(k)} /><StatusBadge category="eligibility" status={k} size="sm" /></label>)}</div>}
      {kind === 'assign' && <fieldset className="bk-revs"><legend>Reviewers</legend>{pool.length ? pool.map((p) => <label key={p.id} className="ap-check"><input type="checkbox" checked={revs.has(p.id)} onChange={(e) => setRevs((s) => { const x = new Set(s); if (e.target.checked) x.add(p.id); else x.delete(p.id); return x; })} />{p.name} <small className="muted">{p.email}</small></label>) : <p className="muted">No user can review applications yet.</p>}
        <small className="muted">Each application gets as many reviewers as its call’s rubric asks for, shared among the people you tick. The rubric must be published.</small></fieldset>}
      {needsReason && <label className="field"><span>Reason (kept on each application)</span><textarea className="textarea" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
      <label className="field"><span>Type {ok.length} to confirm</span><input className="input" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} /></label>
      <small className="muted">Applicants are not notified.</small>
    </div></Modal>;
}
