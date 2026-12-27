// Applications → Follow-up: the programmes with selected people, and one programme on its own page (FollowUp.tsx).
// A programme's people are those selected in its call; nothing else here goes through the call.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Icon, Link, Modal, useCan } from '../ui.tsx';
import { TableSkeleton } from '../DataTable.tsx';
import { Attention, Empty } from './kit.tsx';
import { ProgrammeFollowUp, ProgrammeLogo } from './FollowUp.tsx';
import { dayText, errText, people, plural, type Thumb } from './followup-types.ts';
import './followup.css';

type Row = { id: string; reference: string; title: string; projectName: string | null; thumb: Thumb; startDate: string | null; endDate: string | null; people: number; groups: number; on: number; drafts: number; asked: number; answered: number };
type CallRow = { id: string; title: string; reference: string; status: string };
const page = (id: string) => `/studio/apply/follow-up/${id}`;
export const FollowUpProgramme = ({ id }: { id: string }) => <ProgrammeFollowUp callId={id} />;

export function FollowUpPage() {
  const can = useCan();
  const [rows, setRows] = useState<Row[] | null>(null), [error, setError] = useState(''), [adding, setAdding] = useState(false);
  const load = () => api<Row[]>('/apply/follow-up').then((x) => { setRows(x); setError(''); }).catch((e) => setError(errText(e)));
  useEffect(() => { void load(); }, []);
  const add = can('apply.call.manage') && <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}><Icon n="plus" />Add a programme</button>;
  return <><div className="page-h"><div><small className="apo2-eyebrow">Applications</small><h1>Follow-up</h1><p>Forms and evaluations for the people you selected, from the selection email to the end of the programme.</p></div>{!!rows?.length && add}</div>
    {error ? <Attention tone="bad" icon="alert" title="The programmes could not be loaded" action={<button type="button" className="btn btn-sm" onClick={() => void load()}>Try again</button>}>{error}</Attention>
      : !rows ? <div className="card"><TableSkeleton /></div>
      : !rows.length ? <Empty icon="users" tone="violet" title="No programme to follow yet" action={add}>A programme appears here as soon as its first participant is selected. You can also add one now and prepare its forms.</Empty>
      : <ul className="fo-progs">{rows.map((r) => { const facts = [people(r.people), r.groups ? plural(r.groups, 'group') : '', r.startDate ? `${dayText(r.startDate)}${r.endDate && r.endDate !== r.startDate ? ` to ${dayText(r.endDate)}` : ''}` : ''].filter(Boolean);
        return <li key={r.id}><Link className="card fo-prog" to={page(r.id)}>
          <ProgrammeLogo thumb={r.thumb} />
          <span className="fo-main"><b dir="auto">{r.title}</b><span>{facts.join(', ')}</span></span>
          {r.on ? <span className="fo-count is-off"><b>{r.answered}<small> / {r.asked}</small></b><span className="fo-meter"><i style={{ width: `${r.asked ? (r.answered / r.asked) * 100 : 0}%` }} /></span><small>answers to {plural(r.on, 'form')}</small></span>
            : <span className="fo-count is-off"><small>{r.drafts ? `${plural(r.drafts, 'form')} in draft` : 'No form yet'}</small></span>}
          <Icon n="chev" /></Link></li>; })}</ul>}
    {adding && <AddProgramme listed={(rows ?? []).map((r) => r.id)} onClose={() => setAdding(false)} />}</>;
}

/** Prepare the forms of a call before anyone is selected. */
function AddProgramme({ listed, onClose }: { listed: string[]; onClose: () => void }) {
  const [calls, setCalls] = useState<CallRow[] | null>(null), [error, setError] = useState('');
  useEffect(() => { api<CallRow[]>('/apply/calls').then((x) => setCalls(x.filter((c) => c.status !== 'archived' && !listed.includes(c.id)))).catch((e) => setError(errText(e))); }, []);
  return <Modal size="sm" title="Add a programme" onClose={onClose}><div className="modal-b stack">
    <p className="fo-p">Choose the call whose participants you will follow.</p>
    {error ? <p className="fo-warn">{error}</p> : !calls ? <div className="skeleton" style={{ height: 160 }} /> : !calls.length ? <p className="fo-p"><b>Every call is already here.</b></p>
      : <ul className="fo-pick">{calls.map((c) => <li key={c.id}><Link to={page(c.id)}><span><b dir="auto">{c.title || 'Untitled call'}</b><small>{c.reference}</small></span><Icon n="chev" /></Link></li>)}</ul>}
  </div></Modal>;
}
