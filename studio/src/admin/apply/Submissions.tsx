// AFCD Apply → Submissions: applications are personal data. The list is filtered and paged on the server (50 at a time);
// one application opens in the drawer (Drawer.tsx); the older separate application page was retired.
import { useCallback, useEffect, useState } from 'react';
import { api, del, post, ApiError } from '../api.ts';
import { Icon, Link, Modal, fmtDate, useCan, useToast } from '../ui.tsx';
import { TableSkeleton } from '../DataTable.tsx';
import './submissions.css';
import { StatusBadge as StatusBadge2 } from './badges.tsx';
import { ELIGIBILITY_STATES, STAGES } from '../../server/modules/apply/stages.ts';
import { BulkBar } from './Bulk.tsx';

export const APP_STATUS: Record<string, string> = Object.fromEntries(Object.entries(STAGES).map(([k, d]) => [k, d.label]));
export const ELIG: Record<string, string> = Object.fromEntries(Object.entries(ELIGIBILITY_STATES).map(([k, d]) => [k, d.label]));
export const EligBadge = ({ e, o }: { e: string; o?: boolean }) => <StatusBadge2 category="eligibility" status={e} size="sm" title={o ? 'Corrected by staff' : 'Automatic result'} label={o ? `${ELIG[e] ?? e} ✎` : undefined} />;

type Row = { id: string; reference: string; applicantName: string; applicantEmail: string; status: string; eligibility: string; overridden: boolean; submittedAt: string; lang: string; callId: string; callReference: string; callTitle: string; past?: boolean; teamSize?: number };
type Page = { items: Row[]; total: number; people?: number; next: string | null };
/** Individual, or Team of N (the applicant and the people they named). */
export const TeamBadge = ({ n }: { n?: number }) => (n ?? 1) > 1 ? <span className="sb-team is-team" title="The applicant and the team members they named"><Icon n="users" width={12} height={12} />Team of {n}</span> : <span className="sb-team">Individual</span>;

/** The applications table: filtered by the Applicants pipeline (call, stage statuses, eligibility, search). Bulk status changes for managers. */
export function SubmissionsTable({ call, status, eligibility, q, team = '', hint, onChanged, onOpen, onRows, reloadKey, bin }: { call: string; status: string; eligibility: string; q: string; team?: string; hint?: React.ReactNode; onChanged?: () => void; onOpen?: (id: string) => void; onRows?: (ids: string[]) => void; reloadKey?: number; bin?: boolean }) {
  const can = useCan(); const toast = useToast();
  const [rows, setRows] = useState<Row[] | null>(null); const [total, setTotal] = useState(0); const [people, setPeople] = useState(0); const [next, setNext] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set()); const [busy, setBusy] = useState(false); const [gone, setGone] = useState<Row | null>(null);
  const qs = (cursor?: string) => new URLSearchParams(Object.entries({ call, status, eligibility, q, team, bin: bin ? '1' : '', cursor: cursor ?? '' }).filter(([, v]) => v)).toString();
  const load = useCallback(async () => {
    setRows(null); setSel(new Set());
    try { const r = await api<Page>(`/apply/submissions?${qs()}`); setRows(r.items); setTotal(r.total); setPeople(r.people ?? r.total); setNext(r.next); } catch (e) { setRows([]); toast((e as Error).message, true); }
  }, [call, status, eligibility, q, team, reloadKey, bin]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (rows) onRows?.(rows.map((r) => r.id)); }, [rows]);
  const toIn = async (r: Row) => { setBusy(true); try { await post(`/apply/submissions/${r.id}/status`, { to: 'under_evaluation', reason: '' }); toast(`${r.reference} sent to In review`); await load(); onChanged?.(); } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not change the status.', true); } finally { setBusy(false); } };
  async function more() { if (!next) return; setBusy(true); try { const r = await api<Page>(`/apply/submissions?${qs(next)}`); setRows((x) => [...(x ?? []), ...r.items]); setNext(r.next); } finally { setBusy(false); } }
  const chosen = (rows ?? []).filter((r) => sel.has(r.id));
  const manage = can('apply.submission.manage') && !bin;   // the bin is read-only apart from Restore
  async function binAct(r: Row) {
    setBusy(true);
    try {
      if (bin) { await post(`/apply/submissions/${r.id}/restore`); toast(`${r.reference} restored`); }
      else { const x = await del<{ cancelledEmails: number }>(`/apply/submissions/${r.id}`); toast(`${r.reference} deleted. It is in Deleted.${x.cancelledEmails ? ` ${x.cancelledEmails} waiting email${x.cancelledEmails === 1 ? '' : 's'} cancelled.` : ''}`); }
      setGone(null); await load(); onChanged?.();
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not save.', true); } finally { setBusy(false); }
  }
  return <>
    <section className="card">
      {hint && <div className="pl-hint">{hint}</div>}
      {manage && chosen.length > 0 && <BulkBar rows={chosen} onClear={() => setSel(new Set())} onDone={() => { void load(); onChanged?.(); }} />}
      {!rows ? <TableSkeleton /> : !rows.length ? <div className="apl-empty"><span className="apl-empty-i" aria-hidden="true"><Icon n={eligibility || q ? 'search' : 'inbox'} width={22} height={22} /></span>
        <b>{bin ? 'Nothing in Deleted' : eligibility || q ? 'No match' : status ? 'Nobody at this stage' : 'No applications yet'}</b>
        <p>{bin ? 'Deleted applications show here.' : eligibility || q ? 'Try another search or filter.' : status ? 'Applications move here as you review them.' : 'They appear here as soon as someone submits.'}</p></div> :
        <div className="sb-scroll"><table className="table sb-table">
          <thead><tr>{manage && <th className="sb-c"><input type="checkbox" aria-label="Select all shown" checked={chosen.length === rows.length} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></th>}
            <th>Reference</th><th>Applicant</th><th>Type</th>{!call && <th className="sb-hide">Call</th>}<th>Stage</th><th>Eligibility</th><th className="r">Submitted</th>{onOpen && <th className="r"><span className="sr-only">Actions</span></th>}</tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id} className={sel.has(r.id) ? 'on' : ''}>
            {manage && <td className="sb-c"><input type="checkbox" aria-label={`Select ${r.reference}`} checked={sel.has(r.id)} onChange={(e) => setSel((x) => { const n = new Set(x); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n; })} /></td>}
            <td>{onOpen ? <button type="button" className="linkish mono sb-ref" onClick={() => onOpen(r.id)}>{r.reference}</button> : <Link to={`/studio/apply/applicants/${r.id}`} className="mono sb-ref">{r.reference}</Link>}</td>
            <td>{onOpen ? <button type="button" className="linkish sb-name sb-open" onClick={() => onOpen(r.id)}>{r.applicantName || '—'}</button> : <span className="sb-name">{r.applicantName || '—'}</span>}{r.past && <span className="sb-alum" title="Selected in another call">Past participant</span>}<small>{r.applicantEmail}</small></td>
            <td><TeamBadge n={r.teamSize} /></td>
            {!call && <td className="sb-hide"><small>{r.callTitle}</small></td>}
            <td><StatusBadge2 category="stage" status={r.status} /></td><td><StatusBadge2 category="eligibility" status={r.eligibility} title={r.overridden ? 'Confirmed by staff' : 'Automatic result'} /></td>
            <td className="r"><small>{fmtDate(r.submittedAt)}</small></td>
            {onOpen && <td className="r sb-acts">{manage && (r.status === 'submitted' || r.status === 'eligibility_review') && r.eligibility !== 'ineligible' && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void toIn(r)} title="Move to In review">Send to In review</button>}
              <button type="button" className="btn btn-sm" onClick={() => onOpen(r.id)}>View</button>
              {can('apply.submission.manage') && (bin ? <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setGone(r)}>Restore</button>
                : <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => setGone(r)}>Delete</button>)}</td>}</tr>)}</tbody></table></div>}
      {rows && rows.length > 0 && <div className="sb-foot"><span>{rows.length} of {total} shown{people > total ? ` · ${people} people with team members` : ''}</span>{next && <button className="btn btn-sm" disabled={busy} onClick={more}>{busy ? 'Loading…' : 'Show 50 more'}</button>}</div>}
    </section>
    {gone && <Modal size="sm" title={bin ? 'Restore this application?' : 'Delete this application?'} onClose={() => !busy && setGone(null)} footer={<><button className="btn" disabled={busy} onClick={() => setGone(null)}>Cancel</button>
      <button className={`btn ${bin ? 'btn-primary' : 'btn-danger'}`} disabled={busy} onClick={() => void binAct(gone)}>{busy ? 'Saving…' : bin ? 'Restore' : 'Delete'}</button></>}>
      <div className="modal-b stack"><p style={{ margin: 0 }}><span className="mono">{gone.reference}</span> · <b>{gone.applicantName || gone.applicantEmail || 'No name'}</b></p>
        {bin ? <p style={{ margin: 0 }}>It goes back to the applicants list, at the stage it was in.</p>
          : <><p style={{ margin: 0 }}>It moves to <b>Deleted</b> and is left out of lists, counts, reviews and emails. Emails still waiting to be sent to this applicant are cancelled.</p>
            <p style={{ margin: 0 }} className="muted">Nothing is erased: answers, files and history are kept, and you can restore it from Deleted. The applicant is not told.</p></>}</div></Modal>}
  </>;
}
