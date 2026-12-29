// AFCD Apply → a call's Participants tab: everyone whose "Selected" decision was approved, straight from their
// applications (nothing typed again), with the waiting list on request. Choose which answers to show, then export
// (Excel or CSV, through the same audited export as the responses table) or print a sign-in sheet. Sensitive answers
// and files never appear here.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api, post, postDownload, ApiError } from '../api.ts';
import { Icon, Link, Modal, useCan, useMe, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { STAGES, stageCount } from './Applicants.tsx';
import { STAGES as STAGE_DEF } from '../../server/modules/apply/stages.ts';
import { Composer } from './Composer.tsx';
import { EmailPanel, LastEmail, useParticipantEmails, type Reach } from './ParticipantEmails.tsx';
import { ParticipantSummary } from './ParticipantSummary.tsx';
import { ParticipantFilter } from './ParticipantFilter.tsx';
import { EMPTY, facetsOf, filterRows, isOn, norm, sayFilter, type Cond, type FilterRow, type FilterState } from './participantFilter.ts';
import './participants.css';
import { Menu } from './Menu.tsx';

type Col = { key: string; label: string; type?: string; kind?: string; options?: string[]; page?: string; removed: boolean };
type Person = { id: string; reference: string; name: string; email: string; status: 'selected' | 'waitlisted'; lang: string; values: Record<string, string>; lists?: Record<string, string[]>; age?: string; scoreBp?: number | null; scoreReviews?: number; decisionEmailAt?: string | null;
  team?: { key: string; name: string; email: string; phone: string; age: string }[]; role?: 'Lead' | 'Member' | 'Individual'; key?: string; who?: string };
/** One line per person: each applicant, then the team members they named (name, email and phone are theirs: the
 *  member's phone and email fill the phone and email columns, other answers belong to the lead). */
const expand = (list: Person[], phoneKeys: string[], emailKeys: string[] = []): Person[] => list.flatMap((p) => [{ ...p, key: p.id, who: `${p.id}:`, role: p.team?.length ? 'Lead' as const : 'Individual' as const },
  ...(p.team ?? []).map((m, i) => ({ ...p, key: `${p.id}:${i}`, who: `${p.id}:${m.key}`, role: 'Member' as const, name: m.name, email: m.email, age: m.age, lists: undefined,
    values: Object.fromEntries([...phoneKeys.map((k) => [k, m.phone]), ...emailKeys.map((k) => [k, m.email])]) }))]);
type Data = { groups: { id: string; name: string }[]; groupOf: Record<string, string>; call: { id: string; reference: string; title: string; timeZone: string; places: number | null; location: string };
  program?: { name: string | null; logo: { url: string; w: number; h: number } | null }; phoneKey: string | null; columns: Col[]; selected: Person[]; waitlisted: Person[] };
const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
const KEY = (id: string) => `afcd-participants:${id}`;
const MAX_COLS = 6;
const FKEY = (id: string) => `afcd-participants-filter:${id}`;
/** The evaluation score out of 100 (one decimal), and its colour band. */
const score = (bp: number | null | undefined) => (bp === null || bp === undefined ? null : Math.round(bp / 10) / 10);
const band = (s: number) => (s >= 70 ? 'hi' : s >= 50 ? 'mid' : 'lo');
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** A chosen column that is empty, or only repeats each person's name or email (a "Full name" question, say), adds nothing: hide it. */
const useful = (cols: Col[], people: Person[]) => cols.filter((c) => people.some((p) => { const v = p.values[c.key] ?? ''; return v && !same(v, p.name) && !same(v, p.email); }));
/** Applications in order (name, or best score first), each followed by its team members. */
const order = (list: Person[], by: 'name' | 'score') => (by === 'name' ? list : [...list].sort((a, b) => (b.scoreBp ?? -1) - (a.scoreBp ?? -1) || a.name.localeCompare(b.name)));

export function CallParticipants({ callId }: { callId: string }) {
  const can = useCan(); const toast = useToast(); const me = useMe();
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState('');
  const [wait, setWait] = useState(false); const waitRow = useRef<HTMLTableRowElement>(null);
  // shown from the numbers at the top: go to it, as it comes after all the selected people
  const jump = useRef(false);
  useEffect(() => { if (wait && jump.current) waitRow.current?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, [wait]);
  const [keys, setKeys] = useState<string[] | null>(null);
  const [pick, setPick] = useState(false);
  const [sheet, setSheet] = useState({ sign: true, present: false, score: true, program: true });
  const [busy, setBusy] = useState('');
  const [by, setBy] = useState<'name' | 'score'>('name');
  const [mail, setMail] = useState(false);
  const [undo, setUndo] = useState<Person | null>(null);
  // the filter is kept while this browser tab is open, so opening an application and coming back does not lose it
  const [filter, setFilterTo] = useState<FilterState>(() => { try { return { ...EMPTY, ...JSON.parse(sessionStorage.getItem(FKEY(callId)) || '{}') }; } catch { return EMPTY; } });
  const setFilter = (f: FilterState) => { setFilterTo(f); try { sessionStorage.setItem(FKEY(callId), JSON.stringify(f)); } catch { /* private mode */ } };
  const mayMail = can('apply.message'), mails = useParticipantEmails(callId, mayMail);
  const [ticked, setTicked] = useState<Set<string>>(new Set()); const [writing, setWriting] = useState<string[] | null>(null);
  const reload = () => api<Data>(`/apply/calls/${callId}/participants`).then(setD).catch((e) => setErr(errText(e)));
  useEffect(() => { void reload(); }, [callId]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the chosen columns are remembered in this browser for this call; by default the phone number(s)
  useEffect(() => {
    if (!d || keys) return;
    let saved: string[] | null = null;
    try { saved = JSON.parse(localStorage.getItem(KEY(callId)) || 'null'); } catch { /* none */ }
    const have = new Set(d.columns.map((c) => c.key));
    setKeys(Array.isArray(saved) ? saved.filter((k) => have.has(k)).slice(0, MAX_COLS) : d.phoneKey ? [d.phoneKey] : d.columns.filter((c) => c.type === 'phone' && !c.removed).slice(0, 1).map((c) => c.key));
  }, [d]);
  const choose = (k: string[]) => { setKeys(k); try { localStorage.setItem(KEY(callId), JSON.stringify(k)); } catch { /* private mode */ } };
  const cols = useMemo(() => (keys ?? []).map((k) => d?.columns.find((c) => c.key === k)).filter(Boolean) as Col[], [keys, d]);
  if (err) return <div className="notice n-warn"><div>{err}</div></div>;
  if (!d || !keys) return <Loading />;
  const phoneKeys = d.columns.filter((c) => c.type === 'phone').map((c) => c.key);
  const emailKeys = d.columns.filter((c) => c.type === 'email').map((c) => c.key);
  const everyone = expand([...order(d.selected, by), ...(wait ? order(d.waitlisted, by) : [])], phoneKeys, emailKeys);
  const toRow = (p: Person): FilterRow => ({ who: p.who!, id: p.id, name: p.name, email: p.email, reference: p.reference, role: p.role!, status: p.status, lang: p.lang, score: score(p.scoreBp), phones: [...phoneKeys.map((k) => p.values[k] ?? ''), ...(p.role === 'Member' ? [p.team!.find((m) => p.who === `${p.id}:${m.key}`)?.phone ?? ''] : [])],
    age: p.age, group: d.groupOf[p.who!] ?? null, told: !!mails.data?.told.includes(p.who!), last: mails.data?.last[p.who!]?.status, values: p.values, lists: p.lists });
  const rows = everyone.map(toRow);
  const facets = facetsOf(rows, d.columns, d.groups, mayMail && !!mails.data), filtered = isOn(filter);
  const matching = filtered ? filterRows(rows, facets, d.columns, filter) : rows, kept = new Set(matching.map((r) => r.who));
  const people = everyone.filter((p) => kept.has(p.who!));
  const shownCols = useful(cols, people), hidden = cols.filter((c) => !shownCols.includes(c));
  // the numbers at the top: always the selected people, whatever the filter or the waiting list
  const chosenPeople = expand(d.selected, phoneKeys, emailKeys).map(toRow);
  const mean = (l: Person[]) => { const v = l.map((p) => score(p.scoreBp)).filter((x) => x !== null); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };
  const sameSet = (c: Cond | undefined, k: string[]) => !!c?.in && !c.not && c.in.length === k.length && k.every((x) => c.in!.includes(norm(x)));
  const toggle = (key: string, values: string[]) => { const { [key]: old, ...rest } = filter.by; setFilter({ ...filter, by: sameSet(old, values) ? rest : { ...rest, [key]: { in: values } } }); };
  const hasScore = sheet.score && everyone.some((p) => score(p.scoreBp) !== null);
  const mayUndo = can('apply.submission.manage');
  const teams = everyone.some((p) => p.role === 'Member');
  const places = d.call.places;
  const allReach: Reach[] = everyone.map((p) => ({ who: p.who!, name: p.name, email: p.email, selected: p.status === 'selected', group: d.groupOf[p.who!] ?? null, told: !!mails.data?.told.includes(p.who!) }));
  const names = new Map(expand([...d.selected, ...d.waitlisted], []).map((p) => [p.who!, p.name]));   // the waiting list too: they are written to as well
  const reach = allReach.filter((p) => kept.has(p.who));
  // the waiting list still to be told, even while the list hides it; with a filter on, only those it shows
  const untold: Reach[] = (filtered && wait ? reach.filter((p) => !p.selected) : filtered ? [] : expand(d.waitlisted, phoneKeys, emailKeys).map((p): Reach => ({ who: p.who!, name: p.name, email: p.email, selected: false, group: d.groupOf[p.who!] ?? null, told: !!mails.data?.told.includes(p.who!) }))).filter((p) => p.email && !p.told);
  const waits = new Set(untold.map((p) => p.who));
  const choosePeople = (who: string[]) => { if (!wait && who.some((w) => waits.has(w))) { jump.current = false; setWait(true); } setTicked(new Set(who)); };
  const chosen = reach.filter((p) => ticked.has(p.who));   // only people on screen: the waiting list leaves with its tick box
  const tick = (who: string) => setTicked((t) => { const n = new Set(t); if (!n.delete(who)) n.add(who); return n; });

  async function exportAs(format: 'csv' | 'xlsx') {
    setBusy(format);
    try {
      const name = await postDownload(`/apply/calls/${callId}/responses/export`, { format, kind: 'participants', keys: ['$reference', '$name', '$email', ...(wait ? ['$status'] : []), ...cols.map((c) => c.key)],
        statuses: wait ? ['selected', 'waitlisted'] : ['selected'], sort: { key: '$name', dir: 'asc' },
        ...(filtered ? { ids: [...new Set(people.map((p) => p.id))], people: people.map((p) => p.who) } : {}) });
      toast(`${name} downloaded. It holds personal data: keep it private.`);
    } catch (e) { toast(errText(e), true); } finally { setBusy(''); }
  }
  async function printList() {
    setBusy('print');
    try {
      await post(`/apply/calls/${callId}/participants/printed`, { count: people.length, columns: cols.map((c) => c.label), waitlist: wait });
      printSheet(d!, people, shownCols, sheet, wait, me.user.name, filtered ? sayFilter(facets, filter) : '');
    } catch (e) { toast(errText(e), true); } finally { setBusy(''); }
  }

  return <div className="pt">
    <ParticipantSummary rows={chosenPeople} places={places} waiting={{ n: d.waitlisted.length, avg: mean(d.waitlisted) }} showWait={wait} onWait={() => { jump.current = true; setWait(!wait); }}
      isRole={(k) => sameSet(filter.by.$role, k)} onRole={(k) => toggle('$role', k.map(norm))} />

    {mayMail && (everyone.length > 0 || !!mails.data?.batches.length) && <EmailPanel mails={mails} tz={d.call.timeZone} filtered={filtered} people={reach} everyone={allReach} untold={untold} names={names} groups={d.groups} chosen={chosen} onChoose={choosePeople} onWrite={() => setWriting(chosen.map((p) => p.who))} />}
    {everyone.length > 0 && <ParticipantFilter rows={rows} shown={matching} facets={facets} cols={d.columns} state={filter} onChange={setFilter} />}
    {everyone.length === 0 ? <>{d.waitlisted.length > 0 && <label className="ap-check pts-wait"><input type="checkbox" checked={wait} onChange={(e) => setWait(e.target.checked)} />Show the waiting list ({d.waitlisted.length})</label>}<ParticipantsEmpty callId={callId} places={places} /></>
      : <section className="card pt-list"><div className="pts-tools"><h2>{filtered ? 'People shown' : 'Participants'}<span>{people.length}</span></h2>
        {hasScore && <div className="pt-order" role="group" aria-label="Order"><button type="button" className={by === 'name' ? 'on' : ''} aria-pressed={by === 'name'} onClick={() => setBy('name')}>By name</button>
          <button type="button" className={by === 'score' ? 'on' : ''} aria-pressed={by === 'score'} onClick={() => setBy('score')}>By score</button></div>}
        <button type="button" className={`btn btn-sm${pick ? ' on' : ''}`} aria-expanded={pick} onClick={() => setPick(!pick)}><Icon n="settings" />Columns{cols.length ? <span className="muted">{cols.length}</span> : null}</button>
        {can('mailing.manage') && d.selected.length > 0 && <button type="button" className="btn btn-sm" onClick={() => setMail(true)}>Add to mailing list</button>}
        {can('apply.export') && <>
          <Menu button={{ className: 'btn btn-sm', disabled: !people.length || !!busy, children: <><Icon n="download" />{busy === 'xlsx' || busy === 'csv' ? 'Exporting…' : 'Export'}<Icon n="chev" width={12} height={12} style={{ transform: 'rotate(90deg)' }} /></> }}>
            <button type="button" role="menuitem" onClick={() => void exportAs('xlsx')}>Excel file</button>
            <button type="button" role="menuitem" onClick={() => void exportAs('csv')}>CSV file</button></Menu>
          <button type="button" className="btn btn-sm" disabled={!people.length || !!busy} onClick={printList}>{busy === 'print' ? 'Opening…' : 'Print'}</button></>}</div>
      {pick && <div className="pt-pick" aria-label="Columns to show">
      <p className="muted">Name, reference and email are always shown. Add up to {MAX_COLS} answers from the form; sensitive answers and files are never listed here.</p>
      <ul>{d.columns.map((c) => { const on = keys.includes(c.key); return <li key={c.key}><label className="ap-check">
        <input type="checkbox" checked={on} disabled={!on && keys.length >= MAX_COLS} onChange={() => choose(on ? keys.filter((k) => k !== c.key) : [...keys, c.key])} />
        <span>{c.label}{c.removed && <small className="pt-tag">removed</small>}</span></label></li>; })}</ul>
      {can('apply.export') && <div className="pt-sheet"><b>Printed sheet</b>
        <label className="ap-check"><input type="checkbox" checked={sheet.present} onChange={(e) => setSheet({ ...sheet, present: e.target.checked })} />A “Present” box</label>
        <label className="ap-check"><input type="checkbox" checked={sheet.sign} onChange={(e) => setSheet({ ...sheet, sign: e.target.checked })} />A signature column</label>
        <label className="ap-check"><input type="checkbox" checked={sheet.score} onChange={(e) => setSheet({ ...sheet, score: e.target.checked })} />Score (here and on paper)</label>
        <label className="ap-check"><input type="checkbox" checked={sheet.program} onChange={(e) => setSheet({ ...sheet, program: e.target.checked })} />The program’s logo and name</label></div>}
    </div>}
      {people.length === 0 ? <div className="pfb-empty"><div><b>Nobody matches this filter</b><p>Remove a condition, or clear the filter to see everyone.</p></div><button type="button" className="btn" onClick={() => setFilter(EMPTY)}>Clear the filter</button></div> : <><div className="pt-scroll"><table className="pt-t">
        <thead><tr>{mayMail && <th className="pt-ck"><input type="checkbox" aria-label="Choose everyone in this list" checked={chosen.length === reach.length} ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < reach.length; }} onChange={() => setTicked(new Set(chosen.length === reach.length ? [] : reach.map((p) => p.who)))} /></th>}<th className="pt-n">#</th><th>Name</th>{teams && <th>Role</th>}{hasScore && <th>Score</th>}<th>Reference</th><th>Email</th>{shownCols.map((c) => <th key={c.key}>{c.label}</th>)}{mayUndo && <th className="pt-act"><span className="sr-only">Actions</span></th>}</tr></thead>
        <tbody>{(() => { let g = -1, last = ''; const firstWait = people.findIndex((p) => p.status === 'waitlisted'), across = 4 + (mayMail ? 1 : 0) + (teams ? 1 : 0) + (hasScore ? 1 : 0) + shownCols.length + (mayUndo ? 1 : 0);
        const inWait = firstWait < 0 ? [] : people.slice(firstWait), apps = new Set(inWait.map((p) => p.id)).size, waitSaid = `${apps === inWait.length ? '' : `${apps} ${apps === 1 ? 'application' : 'applications'}, `}${inWait.length} ${inWait.length === 1 ? 'person' : 'people'}`;
        return people.map((p, i) => { if (p.id !== last) { g++; last = p.id; } const s = score(p.scoreBp); const size = 1 + (p.team?.length ?? 0);
          const waits = p.status === 'waitlisted';
          return <Fragment key={p.key}>{i === firstWait && <tr className="pt-wh" ref={waitRow}><td colSpan={across}><div><b>Waiting list</b><span>{waitSaid}</span><button type="button" className="btn btn-sm" onClick={() => setWait(false)}>Hide</button></div></td></tr>}
          <tr className={`${waits ? 'pt-w' : ''}${g % 2 ? ' pt-g1' : ''}${p.role === 'Lead' ? ' pt-lead' : ''}${mayMail && ticked.has(p.who!) ? ' pt-on' : ''}`}>{mayMail && <td className="pt-ck"><input type="checkbox" aria-label={`Choose ${p.name || p.reference}`} checked={ticked.has(p.who!)} onChange={() => tick(p.who!)} /></td>}<td className="pt-n">{waits ? i - firstWait + 1 : i + 1}</td>
          <td>{p.role === 'Member' ? <span className="pt-member">{p.name || '—'}</span> : <Link to={`/studio/apply/calls/${callId}/applicants?view=pipeline&app=${p.id}`}><b>{p.name || '—'}</b></Link>}</td>
          {teams && <td><span className={`pt-role is-${(p.role ?? 'Individual').toLowerCase()}`}>{p.role}</span>{p.role === 'Lead' && <small className="pt-size">team of {size}</small>}</td>}
          {hasScore && <td>{p.role === 'Member' ? <span className="pt-same" title="The team shares the lead’s score">team</span>
            : s === null ? <span className="muted">—</span>
            : <span className={`pt-score is-${band(s)}`} title={`${p.scoreReviews ?? 0} final review${p.scoreReviews === 1 ? '' : 's'}`}><b>{s.toFixed(1)}</b><span className="pt-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, s)}%` }} /></span></span>}</td>}
          <td className="mono">{p.reference}</td><td>{!p.email ? <span className="apo-pill apo-t-warn">No email</span> : mayMail ? <button type="button" className="pt-to" title={`Write to ${p.name || p.email}`} onClick={() => setWriting([p.who!])}>{p.email}</button> : p.email}{mayMail && <LastEmail m={mails.data?.last[p.who!]} tz={d.call.timeZone} />}</td>
          {shownCols.map((c) => <td key={c.key}>{p.values[c.key] || <span className="muted">—</span>}</td>)}
          {mayUndo && <td className="pt-act">{p.role !== 'Member' && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setUndo(p)} title="Take this decision back: the application returns to the stage it was in before"><Icon n="undo" />Undo decision</button>}</td>}</tr></Fragment>; }); })()}</tbody></table></div>
        <p className="pt-foot muted">{by === 'score' ? 'Best score first' : 'Sorted by name'}, each team kept together.{hidden.length ? ` Not shown (empty, or the same as the name or email): ${hidden.map((c) => c.label).join(', ')}.` : ''} This list holds personal data: exports and prints are recorded in the activity log.</p></>}</section>}
    {writing && <Composer ids={[...new Set(writing.map((w) => w.split(':')[0]))]} people={writing} initialKey={writing.length > 1 && writing.every((w) => reach.some((p) => p.who === w && p.selected && !p.told)) ? 'decision_selected' : writing.every((w) => waits.has(w)) ? 'decision_waitlisted' : undefined}
      onClose={() => setWriting(null)} onDone={() => { setTicked(new Set()); void mails.load(); }} />}
    {mail && <MailingDialog callId={callId} reference={d.call.reference} onClose={() => setMail(false)} />}
    {undo && <UndoDialog p={undo} tz={d.call.timeZone} onClose={() => setUndo(null)} onDone={(msg, warn) => { setUndo(null); toast(msg, warn); void reload(); }} />}
  </div>;
}

type Undone = { reference: string; from: string; to: string; people: number; emailSentAt: string | null; cancelledEmails: number };
/** Takes a final decision back: the application returns to the stage it was in before (its team with it), the decision
 *  stays in the history, and nothing is sent. When the decision email already went out, it says so first. */
function UndoDialog({ p, tz, onClose, onDone }: { p: Person; tz: string; onClose: () => void; onDone: (msg: string, warn?: boolean) => void }) {
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const size = 1 + (p.team?.length ?? 0);
  const what = p.status === 'selected' ? 'selection' : 'waiting-list decision';
  const sent = p.decisionEmailAt ? new Date(p.decisionEmailAt).toLocaleString('en-GB', { timeZone: tz, day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '';
  async function go() {
    setBusy(true); setError('');
    try {
      const r = await post<Undone>(`/apply/submissions/${p.id}/undo-decision`, { reason });
      const to = (STAGE_DEF as Record<string, { label: string } | undefined>)[r.to]?.label ?? r.to;
      onDone(`${p.name}${r.people > 1 ? ` and their team (${r.people} people)` : ''}: decision undone, back to ${to}.${r.emailSentAt ? ' The decision email had already been sent: contact them yourself.' : ''}`, !!r.emailSentAt);
    } catch (e) { setError(errText(e)); setBusy(false); }
  }
  return <Modal size="sm" title={`Undo the ${what} of ${p.name}?`} onClose={onClose}
    footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button type="button" className="btn btn-danger" disabled={busy || reason.trim().length < 3} onClick={() => void go()}>{busy ? 'Undoing…' : 'Undo decision'}</button></>}>
    <div className="modal-b pt-undo">
      <p><b>{p.reference}</b> goes back to the stage it was in before the decision and leaves this list{size > 1 ? <>, <b>with the whole team ({size} people)</b></> : ''}. The decision stays in the history. No email is sent.</p>
      {sent ? <p className="pt-undo-warn"><Icon n="alert" /><span>The decision email was already sent on <b>{sent}</b>. {size > 1 ? 'They think the team is' : 'They think they are'} {p.status === 'selected' ? 'selected' : 'on the waiting list'}: contact them yourself.</span></p>
        : <p className="muted">The decision email has not been sent{p.status === 'selected' ? '; if one is waiting to go out, it is cancelled' : ''}.</p>}
      <p className="muted">On the check-in list they show as no longer selected.</p>
      <label className="field"><span>Reason (kept in the history)</span><textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: they told us they can no longer take part" autoFocus /></label>
      {error && <p className="field-error" role="alert">{error}</p>}
    </div>
  </Modal>;
}

type MailReport = { participants: number; noQuestion: boolean; add: number; tag: number; already: number; declined: number; unsubscribed: number; noEmail: number; dryRun: boolean; tags: string[] };
/** The selected participants join the mailing list as alumni: first what would happen (nothing is changed), then on
 *  confirmation. Only people who ticked the form's newsletter question; nobody who unsubscribed is brought back. */
function MailingDialog({ callId, reference, onClose }: { callId: string; reference: string; onClose: () => void }) {
  const toast = useToast();
  const [r, setR] = useState<MailReport | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { post<MailReport>(`/apply/calls/${callId}/participants/mailing`, { dryRun: true }).then(setR).catch((e) => setErr(errText(e))); }, [callId]);
  const n = r ? r.add + r.tag : 0;
  async function go() {
    setBusy(true);
    try {
      const x = await post<MailReport>(`/apply/calls/${callId}/participants/mailing`, { dryRun: false });
      toast(`${x.add} added to the mailing list${x.tag ? `, ${x.tag} already there tagged` : ''}.`); onClose();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }
  const line = (k: number, text: string) => (k ? <li><b>{k}</b> {text}</li> : null);
  return <Modal size="sm" title="Add participants to the mailing list" onClose={() => !busy && onClose()} footer={<><button type="button" className="btn" disabled={busy} onClick={onClose}>{r && !n ? 'Close' : 'Cancel'}</button>
    {r && n > 0 && <button type="button" className="btn btn-primary" disabled={busy} onClick={go}>{busy ? 'Adding…' : `Add ${n} ${n === 1 ? 'person' : 'people'}`}</button>}</>}>
    <div className="modal-b stack pt-mail">
      {err ? <div className="notice n-warn"><div>{err}</div></div> : !r ? <p className="muted">Checking who agreed…</p> : r.noQuestion ? <>
        <p style={{ margin: 0 }}>Nobody can be added: this call’s form has no question marked as the applicant’s <b>newsletter consent</b>.</p>
        <p className="muted" style={{ margin: 0 }}>In the form builder, add a Consent question such as “I would like to receive AFCD’s newsletter”, and in its settings choose “This question is the applicant’s… Newsletter consent”. It works for applications made after you publish it.</p></> : <>
        <p style={{ margin: 0 }}>Of the {r.participants} selected {r.participants === 1 ? 'participant' : 'participants'} of {reference}:</p>
        <ul className="pt-mail-l">
          {line(r.add, `will join the list, tagged ${r.tags.map((x) => `“${x}”`).join(' and ')}. Their consent is the newsletter question they ticked in their application.`)}
          {line(r.tag, 'are already on the list and will get the tags only.')}
          {line(r.already, 'are already on the list with these tags.')}
          {line(r.declined, 'did not tick the newsletter question, so they are left out.')}
          {line(r.unsubscribed, 'unsubscribed earlier and are left out (only they can subscribe again).')}
          {line(r.noEmail, 'have no valid email address.')}
        </ul>
        {n === 0 && <p className="muted" style={{ margin: 0 }}>Nobody to add.</p>}
        <p className="muted" style={{ margin: 0 }}>No email is sent now. They get the newsletter like everyone on the list, with an unsubscribe link in each one. Recorded in the activity log.</p></>}
    </div></Modal>;
}

/** The printed sign-in sheet: AFCD's logo and the program's, the call, a short summary, then one line per person with
 *  each team kept together (the lead, then their members). Built in a hidden frame on this page (no pop-up to block)
 *  with text nodes only, then the browser's print dialog; the frame is removed afterwards. A chosen column that only
 *  repeats the name or the email (a "Full name" question, say) is left out of the paper copy. */
function printSheet(d: Data, people: Person[], cols: Col[], sheet: { sign: boolean; present: boolean; score: boolean; program: boolean }, wait: boolean, printedBy: string, filter = '') {
  document.getElementById('pt-print')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'pt-print'; frame.title = 'Participant list for printing'; frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const w = frame.contentWindow!, doc = frame.contentDocument!;
  doc.open(); doc.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><title></title></head><body></body></html>'); doc.close();
  doc.title = `Participants · ${d.call.title}`;
  const shown = useful(cols, people);
  const hasScore = sheet.score && people.some((p) => score(p.scoreBp) !== null);
  const teams = people.some((p) => p.role === 'Member');
  const extra = shown.length + (sheet.sign ? 1 : 0) + (sheet.present ? 1 : 0) + (wait ? 1 : 0) + (hasScore ? 1 : 0);
  const wide = extra > 2, tight = extra > 5;   // many columns: landscape, then a smaller type so emails stay on one line
  const ref = d.call.reference;
  const style = doc.createElement('style');
  style.textContent = `@page { size: A4 ${wide ? 'landscape' : 'portrait'}; margin: 12mm 12mm 16mm;
      @bottom-left { content: "AFCD Foundation · ${ref.replace(/[^\w -]/g, '')} · Participant list"; font: 7.5pt Arial, sans-serif; color: #78716C; }
      @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt Arial, sans-serif; color: #78716C; } }
    * { box-sizing: border-box; }
    body { font: 9.5pt/1.4 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #1C1917; margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .top { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding-bottom: 10px; }
    .top img { display: block; object-fit: contain; } .afcd { height: 30px; width: auto; } .prog { height: 44px; max-width: 160px; width: auto; }
    .prog-name { font-size: 9pt; font-weight: 600; color: #44403C; text-align: right; }
    .rule { height: 3px; border-radius: 2px; background: linear-gradient(90deg, #6D5BD0, #E0457B 35%, #F29F38 65%, #6BB04F); margin-bottom: 14px; }
    .eyebrow { font-size: 7.5pt; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: #78716C; margin: 0 0 3px; }
    h1 { font-size: 17pt; line-height: 1.15; margin: 0 0 5px; letter-spacing: -.01em; }
    .meta { margin: 0 0 12px; color: #57534E; font-size: 8.5pt; } .meta span + span::before { content: "·"; margin: 0 7px; color: #A8A29E; }
    table { width: 100%; border-collapse: separate; border-spacing: 0; border: 1px solid #D6D3D1; border-radius: 8px; overflow: hidden; }
    th { background: #F5F5F4; color: #44403C; font-size: 7.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; text-align: left; padding: 7px 8px; border-bottom: 1px solid #D6D3D1; }
    td { font-size: ${tight ? '7.8pt' : '8.8pt'}; padding: 7px ${tight ? 6 : 8}px; border-bottom: 1px solid #E7E5E4; vertical-align: middle; height: ${sheet.sign ? 34 : 26}px; }
    tbody tr:last-child td { border-bottom: 0; } th + th, td + td { border-left: 1px solid #F0EFEE; }
    tr.g1 td { background: #FBFAF9; } tr.wl td { background: #FEFAEF; } tr.lead td { border-bottom-color: #F0EFEE; }
    td.n { width: 26px; text-align: right; color: #A8A29E; font-variant-numeric: tabular-nums; }
    .nm { font-weight: 600; } tr.member .nm { font-weight: 400; padding-left: 14px; position: relative; } tr.member .nm::before { content: "↳"; position: absolute; left: 0; color: #A8A29E; }
    .role { display: inline-block; font-size: 7.5pt; font-weight: 600; border-radius: 999px; padding: 1px 7px; background: #F5F5F4; color: #57534E; white-space: nowrap; }
    .role.lead { background: #E6F4F1; color: #0F6B5C; } .role.member { background: #EEF2FF; color: #3F3D9E; }
    .team { display: block; font-size: 7.5pt; color: #78716C; margin-top: 1px; }
    .sc { white-space: nowrap; font-weight: 700; font-variant-numeric: tabular-nums; } .sc i { display: inline-block; width: 34px; height: 4px; border-radius: 2px; background: #E7E5E4; margin-left: 6px; vertical-align: middle; overflow: hidden; }
    .sc i b { display: block; height: 100%; } .sc.hi { color: #15803D; } .sc.hi i b { background: #16A34A; } .sc.mid { color: #B45309; } .sc.mid i b { background: #F59E0B; } .sc.lo { color: #B91C1C; } .sc.lo i b { background: #EF4444; }
    .sc-team { font-size: 7.5pt; color: #A8A29E; }
    .ref { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 8pt; color: #57534E; white-space: nowrap; }
    .mail, .ph { white-space: nowrap; } .none { color: #B45309; font-style: italic; font-size: 8.5pt; }
    td.box { width: 54px; text-align: center; } td.box i { display: inline-block; width: 13px; height: 13px; border: 1.3px solid #57534E; border-radius: 3px; }
    td.sig { width: ${wide ? '48mm' : '40mm'}; }
    tr { break-inside: avoid; } thead { display: table-header-group; }
    .end { display: flex; justify-content: space-between; gap: 24px; margin-top: 16px; break-inside: avoid; }
    .end p { margin: 0; font-size: 7.5pt; color: #78716C; max-width: 52%; }
    .check { display: flex; gap: 20px; font-size: 8.5pt; color: #44403C; } .check span { display: inline-block; min-width: 130px; border-bottom: 1px solid #A8A29E; height: 18px; vertical-align: bottom; margin-left: 6px; }`;
  doc.head.append(style);
  const el = (tag: string, text?: string, cls?: string) => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const img = (src: string, alt: string, cls: string) => { const i = doc.createElement('img'); i.src = src; i.alt = alt; i.className = cls; return i; };
  const when = new Intl.DateTimeFormat('en-GB', { timeZone: d.call.timeZone, dateStyle: 'long', timeStyle: 'short' }).format(new Date());

  // header: AFCD on the left, the program on the right
  const top = el('header', undefined, 'top');
  top.append(img(`${location.origin}/studio/brand/afcd-logo.png`, 'AFCD Foundation', 'afcd'));
  const prog = sheet.program ? d.program : null;
  if (prog?.logo) top.append(img(new URL(prog.logo.url, location.origin).href, prog.name ?? '', 'prog'));
  else if (prog?.name) top.append(el('div', prog.name, 'prog-name'));
  const meta = el('p', undefined, 'meta');
  const n = people.length, apps = new Set(people.map((p) => p.id)).size;
  for (const t of [ref, prog?.name ?? '', d.call.location, `${n} ${n === 1 ? 'person' : 'people'}${apps !== n ? ` in ${apps} applications` : ''}`, `Printed ${when}${printedBy ? ` by ${printedBy}` : ''}`]) if (t) meta.append(el('span', t));
  if (filter) meta.append(el('span', `Filtered by ${filter}`));
  doc.body.append(top, el('div', undefined, 'rule'), el('p', wait ? 'Participants and waiting list' : 'Participant list', 'eyebrow'), el('h1', d.call.title), meta);

  // the list: one line per person, each team together, every other application shaded
  const table = el('table'); const head = el('tr');
  for (const h of ['#', 'Name', ...(teams ? ['Role'] : []), ...(hasScore ? ['Score'] : []), 'Reference', 'Email', ...(wait ? ['List'] : []), ...shown.map((c) => c.label), ...(sheet.present ? ['Present'] : []), ...(sheet.sign ? ['Signature'] : [])]) head.append(el('th', h));
  const thead = el('thead'); thead.append(head); const tbody = el('tbody');
  let group = -1, last = ''; const firstWait = people.findIndex((p) => p.status === 'waitlisted');
  people.forEach((p, i) => {
    if (p.id !== last) { group++; last = p.id; }
    const size = 1 + (p.team?.length ?? 0);
    const tr = el('tr', undefined, [`g${group % 2}`, p.role === 'Member' ? 'member' : p.role === 'Lead' ? 'lead' : '', p.status === 'waitlisted' ? 'wl' : ''].filter(Boolean).join(' '));
    tr.append(el('td', String(p.status === 'waitlisted' ? i - firstWait + 1 : i + 1), 'n'), el('td', p.name || '—', 'nm'));
    if (teams) {
      const td = el('td');
      if (p.role === 'Individual') td.append(el('span', 'Individual', 'role'));
      else { td.append(el('span', p.role ?? '', `role ${p.role === 'Lead' ? 'lead' : 'member'}`)); if (p.role === 'Lead') td.append(el('span', `team of ${size}`, 'team')); }
      tr.append(td);
    }
    if (hasScore) {
      const td = el('td'); const s = score(p.scoreBp);
      if (p.role === 'Member') td.append(el('span', 'team', 'sc-team'));
      else if (s !== null) { const x = el('span', s.toFixed(1), `sc ${band(s)}`); const bar = el('i'); const fill = el('b'); fill.style.width = `${Math.min(100, s)}%`; bar.append(fill); x.append(bar); td.append(x); }
      else td.append(el('span', '—', 'sc-team'));
      tr.append(td);
    }
    tr.append(el('td', p.reference, 'ref'));
    tr.append(p.email ? el('td', p.email, 'mail') : (() => { const td = el('td'); td.append(el('span', 'No email', 'none')); return td; })());
    if (wait) tr.append(el('td', p.status === 'selected' ? 'Selected' : 'Waiting list'));
    for (const c of shown) tr.append(el('td', p.values[c.key] ?? '', c.type === 'phone' || c.type === 'email' ? 'ph' : undefined));
    if (sheet.present) { const td = el('td', undefined, 'box'); td.append(el('i')); tr.append(td); }
    if (sheet.sign) tr.append(el('td', '', 'sig'));
    tbody.append(tr);
  });
  table.append(thead, tbody);

  // sign-off and the privacy note
  const end = el('footer', undefined, 'end');
  end.append(el('p', 'Personal data: keep this sheet private, share it only with the team running the session, and destroy it when it is no longer needed.'));
  const check = el('div', undefined, 'check');
  for (const t of ['Checked by', 'Date']) { const x = el('div', t); x.append(el('span')); check.append(x); }
  end.append(check);
  doc.body.append(table, end);

  w.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500));
  // print once the logos have loaded (or after 3 seconds, without them)
  const imgs = [...doc.images].map((i) => (i.complete ? Promise.resolve() : new Promise<void>((ok) => { i.onload = () => ok(); i.onerror = () => { i.remove(); ok(); }; })));
  void Promise.race([Promise.all(imgs), new Promise((ok) => setTimeout(ok, 3000))]).then(() => { w.focus(); w.print(); });
}

/** Before anyone is selected: what this tab will hold, and where the people come from. */
function ParticipantsEmpty({ callId, places }: { callId: string; places: number | null }) {
  const [counts, setCounts] = useState<{ status: Record<string, number>; total: number; drafts: number } | null>(null);
  useEffect(() => { api(`/apply/submissions/counts?call=${callId}`).then(setCounts).catch(() => {}); }, [callId]);
  const short = stageCount(counts, STAGES.find((s) => s.key === 'shortlist')!.statuses) ?? 0;
  const steps: [string, string][] = [
    ['Results are approved', 'One person proposes “Selected” or “Waiting list”, another approves it. Applicants are told only then.'],
    ['People appear here', 'Each selected person is listed with their reference and email; nothing is typed again. Add the waiting list with one tick.'],
    ['Lists for the sessions', 'Choose up to a few answers as columns (a phone number, a city), then print a sign-in sheet or export to Excel.'],
    ['Stay in touch', 'Add participants to a mailing list. Personal data follows the call’s retention rules.'],
  ];
  return <>
    <section className="card pt-empty">
      <span className="apo-ico apo-t-ok"><Icon n="users" /></span>
      <div><b>No participants yet</b>
        <p>People appear here once results are approved for them.{places ? ` This call has ${places} places.` : ''}</p></div>
      <Link className="btn btn-sm" to={`/studio/apply/calls/${callId}/applicants?stage=${short ? 'shortlist' : 'decision'}`}>{short ? `See the shortlist (${short})` : 'Go to decisions'}</Link>
    </section>
    <section className="card pt-how" aria-labelledby="pt-how-h">
      <h2 id="pt-how-h">What happens on this tab</h2>
      <ol>{steps.map(([b, s], i) => <li key={b}><span aria-hidden="true">{i + 1}</span><b>{b}</b><small>{s}</small></li>)}</ol>
    </section>
  </>;
}
