// AFCD Apply → Calls: the list and the call editor. The server decides every transition; this screen shows only the
// actions it allows for this role and status, and asks for a reason where the history needs one.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, post, put, ApiError } from '../api.ts';
import { Icon, Link, Modal, ago, fmtDate, navigate, useCan, useMe, useToast } from '../ui.tsx';
import { Field, ListEditor } from '../Editor.tsx';
import { BusyButton, CallHeader, type Act, type Ev } from './CallHeader.tsx';
import { RetentionPicker } from './Retention.tsx';
import { DataTable, EmptyState, ListToolbar, TableSkeleton, useUrlState, type Column } from '../DataTable.tsx';
import { MediaPicker, type MediaItem } from '../pages/Media.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { CALL_STATUS, CALL_TYPES, CallBadge, ZONES, inZone, relative, typeLabel } from './shared.tsx';
import { thumbTone } from './kit.tsx';
import { Menu } from './Menu.tsx';

const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
const RELEASED = ['scheduled', 'open', 'paused', 'closed', 'under_evaluation', 'completed'];

type Row = { id: string; reference: string; slug: string; title: string; callType: string; status: string; opensAt: string | null; closesAt: string | null; timeZone: string;
  location: string; format: string; places: number | null; unlisted: boolean; updatedAt: string; pillarName: string | null; projectName: string | null;
  thumb: { url: string; kind: 'logo' | 'image' } | null };

// the design's tabs, in the order a call moves
const GROUPS: [string, string, (s: string) => boolean][] = [
  ['all', 'All', (s) => s !== 'archived'], ['open', 'Open', (s) => s === 'open' || s === 'paused'], ['scheduled', 'Scheduled', (s) => s === 'scheduled' || s === 'approved'],
  ['draft', 'Drafts & approval', (s) => ['draft', 'changes_requested', 'in_review'].includes(s)], ['evaluating', 'Evaluating', (s) => s === 'closed' || s === 'under_evaluation'],
  ['completed', 'Completed', (s) => s === 'completed'], ['archived', 'Archived', (s) => s === 'archived'],
];
export type Intake = { id: string; total: number; target: number | null; forecast: number | null; state: string };
export type Counts = Record<string, { total: number }>;
const DAY = 86400_000;
const short = (iso: string, tz: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: tz });
/** A call's timeline: how much of the open window has passed, and one line with the dates and what comes next. */
export function timeline(r: Pick<Row, 'status' | 'opensAt' | 'closesAt' | 'timeZone'>, now: number): { pct: number | null; text: string; soon: boolean } {
  const o = r.opensAt ? new Date(r.opensAt).getTime() : null, c = r.closesAt ? new Date(r.closesAt).getTime() : null;
  const dates = [r.opensAt && short(r.opensAt, r.timeZone), r.closesAt && short(r.closesAt, r.timeZone)].filter(Boolean).join(' → ');
  if (!o && !c) return { pct: null, text: 'No dates yet', soon: false };
  if (['scheduled', 'approved', 'draft', 'changes_requested', 'in_review'].includes(r.status) || (o && now < o))
    return { pct: null, text: `${o ? `Opens ${short(r.opensAt!, r.timeZone)}` : 'Not open yet'}${c ? ` · closes ${short(r.closesAt!, r.timeZone)}` : ''}`, soon: false };
  const pct = o && c && c > o ? Math.min(100, Math.max(0, Math.round(((now - o) / (c - o)) * 100))) : null;
  if ((r.status === 'open' || r.status === 'paused') && c) {
    const days = Math.max(0, Math.ceil((c - now) / DAY));
    return { pct, text: `${dates} · ${r.status === 'paused' ? 'paused · ' : ''}${days === 0 ? 'closes today' : `${days} day${days === 1 ? '' : 's'} left`}`, soon: days <= 7 };
  }
  return { pct: c && now >= c ? 100 : pct, text: `${dates}${c && now >= c ? ' · closed' : ''}`, soon: false };
}
/** Applications against the target, with the forecast while the call is open. */
export function intakeLine(r: Pick<Row, 'status'>, i: Intake | undefined, total: number | undefined): { main: string; target: string; note: string; tone: '' | 'ok' | 'warn' } {
  const n = i?.total ?? total ?? 0; const target = i?.target ?? null;
  if (['scheduled', 'approved', 'draft', 'changes_requested', 'in_review'].includes(r.status)) return { main: '', target: '', note: target ? `Not open yet · target ${target}` : 'Not open yet', tone: '' };
  if (i?.state === 'on_track' && target && i.forecast !== null) return { main: String(n), target: ` / ${target} target`, note: `On track for ${i.forecast} by the deadline`, tone: 'ok' };
  if (i?.state === 'behind' && target && i.forecast !== null) return { main: String(n), target: ` / ${target} target`, note: `Behind: heading for ${i.forecast}`, tone: 'warn' };
  if (i?.state === 'reached') return { main: String(n), target: ` / ${target} target`, note: 'Target reached', tone: 'ok' };
  return { main: String(n), target: target ? ` / ${target} target` : ` application${n === 1 ? '' : 's'}`, note: '', tone: '' };
}
// links from the overview use plain statuses
const groupOf = (k: string) => (k === 'under_evaluation' || k === 'closed' ? 'evaluating' : k === 'in_review' || k === 'changes_requested' ? 'draft' : GROUPS.some((g) => g[0] === k) ? k : 'all');

export function CallsList() {
  const can = useCan(); const toast = useToast(); const me = useMe();
  const [purge, setPurge] = useState<Row | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [st, set] = useUrlState({ status: 'all', q: '', new: '' });
  const [gone, setGone] = useState<{ row: Row; restore: boolean } | null>(null);
  const load = () => api<Row[]>('/apply/calls').then(setRows).catch((e) => { setRows([]); toast(e.message, true); });
  const [intake, setIntake] = useState<Record<string, Intake>>({}); const [counts, setCounts] = useState<Counts>({});
  useEffect(() => { load(); api<Intake[]>('/apply/intake').then((l) => setIntake(Object.fromEntries(l.map((x) => [x.id, x])))).catch(() => {});
    if (can('apply.submission.read')) api<Counts>('/apply/submissions/by-call').then(setCounts).catch(() => {}); }, []);
  const tab = groupOf(st.status);
  const base = (rows ?? []).filter((r) => !st.q || `${r.title} ${r.reference} ${r.location}`.toLowerCase().includes(st.q.toLowerCase()));
  const shown = base.filter((r) => GROUPS.find((g) => g[0] === tab)![2](r.status));
  const tabs: [string, string, number][] = GROUPS.map(([k, l, f]) => [k, l, base.filter((r) => f(r.status)).length]);
  const now = Date.now();
  // no per-column CSV: the export is the server's (role-checked and recorded in the audit log)
  const columns: Column<Row>[] = [
    { key: 'title', header: 'Call', sort: (r) => r.title, render: (r) => <div className="dt-main"><span className={`dt-thumb${r.thumb?.kind === 'logo' ? ' cl-logo' : ''}${r.thumb ? '' : ` ${thumbTone(r.status)}`}`}>{r.thumb ? <img src={r.thumb.url} alt="" loading="lazy" /> : <Icon n="spark" />}</span><span className="min-w-0">
      <Link className="title" to={`/studio/apply/calls/${r.id}`}>{r.title}</Link><span className="sub"><span className="mono">{r.reference}</span>{[typeLabel(r.callType), r.projectName ?? r.pillarName].filter(Boolean).map((x) => ` · ${x}`).join('')}</span></span></div> },
    { key: 'status', header: 'Status', filter: { type: 'set', title: 'Status', get: (r) => r.status, label: (v) => CALL_STATUS[v] ?? v }, sort: (r) => r.status, render: (r) => <CallBadge s={r.status} /> },
    { key: 'closes', header: 'Timeline', sort: (r) => r.closesAt ?? '9999', render: (r) => { const tl = timeline(r, now); return <span className="cl-tl">
      <span className="cl-tl-bar" aria-hidden="true">{tl.pct !== null && <i style={{ width: `${tl.pct}%` }} />}</span><small className={tl.soon ? 'soon' : ''}>{tl.text}</small></span>; } },
    { key: 'apps', header: 'Applications', hideBelow: 760, sort: (r) => -(intake[r.id]?.total ?? counts[r.id]?.total ?? 0), render: (r) => { const x = intakeLine(r, intake[r.id], counts[r.id]?.total); return <span className="cl-in">
      {x.main ? <span><b>{x.main}</b><span className="muted">{x.target}</span></span> : null}{x.note && <small className={x.tone}>{x.note}</small>}</span>; } },
    // one main button per row, the rest in ⋯
    { key: 'actions', header: '', align: 'right', render: (r) => { const draft = ['draft', 'changes_requested', 'in_review', 'approved'].includes(r.status); return <span className="ap-rowacts">
      {draft ? <Link className="btn btn-sm" to={`/studio/apply/calls/${r.id}/details`}>Edit</Link> : <Link className="btn btn-sm btn-primary" to={`/studio/apply/calls/${r.id}`}>Open</Link>}
      <Menu float button={{ className: 'btn btn-sm icon-btn cl-more', 'aria-label': `More actions for ${r.title || r.reference}`, children: <span aria-hidden="true">⋯</span> }}>
        {draft ? <button type="button" role="menuitem" onClick={() => navigate(`/studio/apply/calls/${r.id}`)}><Icon n="eye" width={14} height={14} />Open</button>
          : <button type="button" role="menuitem" onClick={() => navigate(`/studio/apply/calls/${r.id}/details`)}><Icon n="edit" width={14} height={14} />Edit details</button>}
        {!draft && <button type="button" role="menuitem" onClick={() => navigate(`/studio/apply/calls/${r.id}/applicants`)}><Icon n="users" width={14} height={14} />Applicants</button>}
        {can('apply.call.manage') && <hr />}
        {can('apply.call.manage') && (r.status === 'archived'
          ? <><button type="button" role="menuitem" onClick={() => setGone({ row: r, restore: true })}>Restore</button>
            {me.user.role === 'super_admin' && <button type="button" role="menuitem" className="danger" onClick={() => setPurge(r)}>Delete forever</button>}</>
          : <button type="button" role="menuitem" className="danger" onClick={() => setGone({ row: r, restore: false })}>Delete</button>)}
      </Menu></span>; } },
  ];
  return <>
    <div className="page-h"><div><small className="apo2-eyebrow">Applications</small><h1>Calls</h1><p>Each call opens and closes on its own dates. Every status and deadline change is kept in its history.</p></div>
      <div className="ap-row">
        {can('apply.export') && rows && rows.length > 0 && <a className="btn" href="/studio/api/apply/calls/export.csv" download><Icon n="upload" style={{ transform: 'rotate(180deg)' }} />Export CSV</a>}
        <Link className="btn" to="/studio/apply/calls/templates"><Icon n="book" />Form templates</Link>
        {can('apply.call.manage') && <button className="btn btn-primary" onClick={() => set('new', '1')}><Icon n="plus" />New call</button>}
      </div></div>
    <section className="card ap-calls">
      <ListToolbar tabs={tabs} value={tab} onChange={(v) => set('status', v)} q={st.q} setQ={(v) => set('q', v)} placeholder="Search calls or references" />
      {!rows ? <TableSkeleton /> : <DataTable id="apply-calls" rows={shown} total={base.length} rowKey={(r) => r.id} columns={columns} initialSort={{ key: 'closes', dir: 'asc' }}
        onOpen={(r) => navigate(`/studio/apply/calls/${r.id}`)}
        empty={<EmptyState icon="spark" text={rows.length ? 'No calls match these filters' : 'No calls yet'} sub={rows.length ? undefined : 'A call collects applications between its opening and its deadline.'}
          onClear={st.q || tab !== 'all' ? () => { set('q', ''); set('status', 'all'); } : undefined}
          action={!rows.length && can('apply.call.manage') ? <button className="btn btn-sm btn-primary" onClick={() => set('new', '1')}><Icon n="plus" />New call</button> : undefined} />} />}
    </section>
    {st.new && can('apply.call.manage') && <NewCall onClose={() => set('new', '')} />}
    {gone && <DeleteCall row={gone.row} restore={gone.restore} onClose={() => setGone(null)} onDone={() => { setGone(null); void load(); }} />}
    {purge && <PurgeCall row={purge} onClose={() => setPurge(null)} onDone={() => { setPurge(null); void load(); }} />}
  </>;
}

type Purge = { reference: string; title: string; applications: number; files: number; drafts: number; emails: number; reviews: number; decisions: number; formVersions: number };
/** Delete an archived call for good: what goes is listed, and the reference must be typed. Cannot be undone. */
export function PurgeCall({ row, onClose, onDone }: { row: Pick<Row, 'id' | 'title' | 'reference'>; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [p, setP] = useState<Purge | null>(null); const [typed, setTyped] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  useEffect(() => { api<Purge>(`/apply/calls/${row.id}/purge`).then(setP).catch((e) => setErr(e instanceof ApiError ? e.message : (e as Error).message)); }, [row.id]);
  const ok = typed.trim().toUpperCase() === row.reference.toUpperCase();
  async function go() {
    setBusy(true); setErr('');
    try { await post(`/apply/calls/${row.id}/purge`, { confirm: typed.trim() }); toast(`${row.reference} and everything in it were deleted for good.`); onDone(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : (e as Error).message); setBusy(false); }
  }
  const line = (n: number, one: string, many: string) => (n ? <li><b>{n.toLocaleString('en-GB')}</b> {n === 1 ? one : many}</li> : null);
  return <Modal size="sm" title="Delete this call for good?" onClose={() => !busy && onClose()} footer={<><button className="btn" disabled={busy} onClick={onClose}>Cancel</button>
    <BusyButton className="btn btn-danger" busy={busy} busyLabel="Deleting" disabled={!ok || !p} onClick={() => void go()}>Delete forever</BusyButton></>}>
    <div className="modal-b stack">
      <p style={{ margin: 0 }}><b>{row.title || 'Untitled call'}</b> <span className="mono">({row.reference})</span> and everything in it will be erased. <b>This cannot be undone.</b></p>
      {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}
      {!p ? !err && <p className="muted" style={{ margin: 0 }}>Counting what it holds…</p> : <ul className="pc-list">
        {line(p.applications, 'application, with its answers, history, reviews and decisions', 'applications, with their answers, history, reviews and decisions')}
        {line(p.files, 'uploaded file', 'uploaded files')}{line(p.drafts, 'unfinished application', 'unfinished applications')}{line(p.emails, 'email sent or queued', 'emails sent or queued')}
        <li>The form{p.formVersions ? ` and its ${p.formVersions} published version${p.formVersions === 1 ? '' : 's'}` : ''}, rubric, email texts, saved views and the call’s history</li></ul>}
      <p className="muted" style={{ margin: 0 }}>The activity log keeps one line saying who deleted it, with no names or answers. If you may need these applications later, export them first (Applicants → Table → Export).</p>
      <label className="field"><span>Type <b className="mono">{row.reference}</b> to confirm</span><input className="input mono" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} /></label>
    </div></Modal>;
}

// Delete = Archive (the server's rule: drafts, approved and completed calls). Nothing is erased and Restore brings it back.
export const DELETABLE = ['draft', 'changes_requested', 'approved', 'completed'];
const NOT_YET: Record<string, string> = {
  in_review: 'It is waiting for approval. Send it back to draft first (Edit → Back to draft).',
  scheduled: 'It is scheduled to open. Unschedule it first (Edit → Unschedule).',
  open: 'People can still apply. Close it and finish the evaluation first; then it can be deleted.',
  paused: 'People can still apply once it resumes. Close it and finish the evaluation first; then it can be deleted.',
  closed: 'Its applications are still being handled. Start and finish the evaluation (Edit → Mark completed) first.',
  under_evaluation: 'Its applications are being evaluated. Mark it completed first (Edit → Mark completed).',
};

export function DeleteCall({ row, restore, onClose, onDone }: { row: Pick<Row, 'id' | 'title' | 'reference' | 'status'>; restore: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const ok = restore || DELETABLE.includes(row.status);
  const name = <><b>{row.title || 'Untitled call'}</b> <span className="mono">({row.reference})</span></>;
  async function go() {
    setBusy(true);
    try { await post(`/apply/calls/${row.id}/transition`, { action: restore ? 'restore' : 'archive' }); toast(restore ? `${row.reference} restored` : `${row.reference} deleted. It is in Archived.`); onDone(); }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Could not save.', true); setBusy(false); }
  }
  if (!ok) return <Modal size="sm" title="This call can’t be deleted yet" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Close</button>
    <Link className="btn btn-primary" to={`/studio/apply/calls/${row.id}/details`}>Edit call</Link></>}>
    <div className="modal-b stack"><p style={{ margin: 0 }}>{name} is {(CALL_STATUS[row.status] ?? row.status).toLowerCase()}.</p><p style={{ margin: 0 }}>{NOT_YET[row.status] ?? 'Its status does not allow it.'}</p></div></Modal>;
  return <Modal size="sm" title={restore ? 'Restore this call?' : 'Delete this call?'} onClose={() => !busy && onClose()} footer={<><button className="btn" disabled={busy} onClick={onClose}>Cancel</button>
    <button className={`btn ${restore ? 'btn-primary' : 'btn-danger'}`} disabled={busy} onClick={() => void go()}>{busy ? 'Saving…' : restore ? 'Restore' : 'Delete'}</button></>}>
    <div className="modal-b stack">{restore
      ? <p style={{ margin: 0 }}>{name} comes back as a draft (or as completed, if it was completed when deleted).</p>
      : <><p style={{ margin: 0 }}>{name} moves to the <b>Archived</b> tab.</p>
        <p style={{ margin: 0 }} className="muted">Nothing is erased: its form, applications and history are kept. You can restore it from Archived.</p></>}</div></Modal>;
}

type Tpl = { id: string; builtIn: boolean; name: string; description: string; category: string; questions: number; pages: number };
/** A new call, and where its application form starts: a template (built-in or your own) or a blank form. */
function NewCall({ onClose }: { onClose: () => void }) {
  const can = useCan();
  const [title, setTitle] = useState(''); const [type, setType] = useState('youth_program'); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [tpls, setTpls] = useState<Tpl[] | null>(null); const [tpl, setTpl] = useState<string | null>('youth_program');
  useEffect(() => { api<Tpl[]>('/apply/templates').then((l) => { setTpls(l); if (!l.some((t) => t.id === 'youth_program')) setTpl(l[0]?.id ?? null); }).catch(() => { setTpls([]); setTpl(null); }); }, []);
  const pick = (t: Tpl | null) => { setTpl(t?.id ?? null); if (t && CALL_TYPES.some(([v]) => v === t.category)) setType(t.category); };
  async function create() {
    setBusy(true); setErr('');
    try {
      const slug = slugify(title) || `call-${Date.now().toString(36)}`;
      const r = await post<{ id: string }>('/apply/calls', { title: title.trim(), slug, callType: type });
      // the call exists from here; a form that fails to start is created later from the Form tab
      if (can('apply.form.edit') && tpls) { try { await post(`/apply/calls/${r.id}/form`, tpl ? { template: tpl } : {}); } catch { /* the Form tab offers the choice again */ } }
      navigate(`/studio/apply/calls/${r.id}`);
    } catch (e) { setErr(e instanceof ApiError && e.details?.length ? e.details.map((d) => d.message).join(' ') : (e as Error).message); setBusy(false); }
  }
  return <Modal title="New call" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button>
    <button className="btn btn-primary" disabled={busy || title.trim().length < 3} onClick={create}>{busy ? 'Creating…' : 'Create call'}</button></>}>
    <div className="modal-b stack">
      <div className="nc-row">
        <label className="field"><span>Title</span><input className="input" autoFocus maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && title.trim().length >= 3) create(); }} placeholder="e.g. Green Fellows 2027" /></label>
        <label className="field"><span>Type</span><select className="select" value={type} onChange={(e) => setType(e.target.value)}>{CALL_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      </div>
      {can('apply.form.edit') && <fieldset className="nc-start"><legend>Start the application form from</legend>
        {!tpls ? <Loading /> : <div className="nc-tpls">
          {tpls.map((t) => <button type="button" key={t.id} className={`nc-tpl${tpl === t.id ? ' on' : ''}`} aria-pressed={tpl === t.id} onClick={() => pick(t)}><b>{t.name}</b><small>{t.builtIn ? `${t.questions} questions` : `Your template · ${t.questions} questions`}</small></button>)}
          <button type="button" className={`nc-tpl${tpl === null ? ' on' : ''}`} aria-pressed={tpl === null} onClick={() => pick(null)}><b>Blank form</b><small>Name and email, then your questions</small></button>
        </div>}
        <small className="muted">You can change every question afterwards in the call’s Form tab. Your own templates are managed under <Link to="/studio/apply/calls/templates">Calls › Templates</Link>.</small>
      </fieldset>}
      <small className="muted">It gets a reference (AFCD-year-number) and stays a draft until you submit it for review.</small>
      {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}
    </div>
  </Modal>;
}

// ---------------------------------------------------------------- Editor
type Tr = { title?: string; summary?: string; description?: string };
type Form = { title: string; slug: string; summary: string; description: string; i18n: { fr?: Tr; ar?: Tr }; callType: string; audience: string; eligibility: string[]; location: string;
  format: string; language: string; pillarKey: string | null; projectSlug: string | null; heroMediaId: string | null; opensLocal: string | null; closesLocal: string | null; timeZone: string;
  places: number | null; contactEmail: string; terms: string; privacyNotice: string; seoTitle: string; seoDescription: string; unlisted: boolean; announce: boolean };
const KEYS: (keyof Form)[] = ['title', 'slug', 'summary', 'description', 'i18n', 'callType', 'audience', 'eligibility', 'location', 'format', 'language', 'pillarKey', 'projectSlug', 'heroMediaId',
  'opensLocal', 'closesLocal', 'timeZone', 'places', 'contactEmail', 'terms', 'privacyNotice', 'seoTitle', 'seoDescription', 'unlisted', 'announce'];
type Loaded = Form & { id: string; reference: string; status: string; rev: number; opensAt: string | null; closesAt: string | null; openedAt: string | null; closedAt: string | null;
  media: MediaItem | null; problems: string[]; actions: Act[]; serverTime: string;
  page: null | { file: string; expected: boolean; onSite: boolean; current: boolean; hasForm?: boolean }; history: { events: Ev[]; revisions: { id: string; number: number; reason: string; createdAt: string }[] } };

/** The five steps of a call's details, one shown at a time. Each lists the fields it covers, to mark it done. */
const STEPS5: { id: string; label: string; desc: string; optional?: boolean }[] = [
  { id: 'basics', label: 'Basics', desc: 'What applicants see first: the name, a one-line summary and an image.' },
  { id: 'description', label: 'Description', desc: 'What the programme is, and who can apply.' },
  { id: 'when', label: 'Dates and place', desc: 'The server opens and closes the call at these times, in the time zone you choose.' },
  { id: 'privacy', label: 'Contact and privacy', desc: 'Applicants agree to these before they apply.' },
  { id: 'extras', label: 'Extras', desc: 'Program, page address, search engines and translations. All optional.', optional: true },
];

export function CallEditor({ id }: { id: string }) {
  const can = useCan(); const toast = useToast();
  const [c, setC] = useState<Loaded | null>(null); const [f, setF] = useState<Form | null>(null); const [hero, setHero] = useState<MediaItem | null>(null);
  const fRef = useRef<Form | null>(null); fRef.current = f;
  const [pillars, setPillars] = useState<{ key: string; name: string }[]>([]); const [projects, setProjects] = useState<{ slug: string; name: string }[]>([]);
  const [dirty, setDirty] = useState(false); const [busy, setBusy] = useState(false); const [errs, setErrs] = useState<string[]>([]);
  const [picker, setPicker] = useState(false);
  const [st, setSt] = useUrlState({ step: 'basics' });
  const step = STEPS5.some((x) => x.id === st.step) ? st.step : 'basics';
  const failed = useRef<string | null>(null);

  const fill = (d: Loaded) => { setC(d); const nf = Object.fromEntries(KEYS.map((k) => [k, (d as any)[k]])) as Form; setF(nf); setHero(d.media); setDirty(false); };
  const load = useCallback(async () => {
    const [d, pl, pr] = await Promise.all([api<Loaded>(`/apply/calls/${id}`), api('/pillars').catch(() => []), api('/projects').catch(() => [])]);
    fill(d); setPillars(pl); setProjects(pr);
  }, [id]);
  useEffect(() => { load().catch((e) => toast(e.message, true)); }, [load]);

  const status = c?.status ?? 'draft'; const released = RELEASED.includes(status);
  const editable = can('apply.call.manage') && !['in_review', 'archived'].includes(status);
  // drafts save themselves; an approved call goes back to draft when edited, and a released one keeps a revision per save, so those save on request
  const auto = editable && ['draft', 'changes_requested'].includes(status);
  const showErr = (e: unknown) => setErrs(e instanceof ApiError && e.details?.length ? e.details.map((d) => (d.path && d.path !== 'rev' ? `${d.path}: ` : '') + d.message) : [e instanceof Error ? e.message : 'Something went wrong.']);

  /** Saves what is on screen. Edits made while it saves stay on screen (and are saved next). */
  async function save(quiet = false): Promise<boolean> {
    if (!c || !fRef.current) return false;
    const sent = JSON.stringify(fRef.current);
    setBusy(true); setErrs([]);
    try {
      await put(`/apply/calls/${id}`, { ...fRef.current, rev: c.rev });
      const d = await api<Loaded>(`/apply/calls/${id}`);
      if (JSON.stringify(fRef.current) === sent) fill(d); else { setC(d); setHero(d.media); }
      failed.current = null;
      if (!quiet) toast(status === 'approved' ? 'Saved. The call is back to draft and needs approval again.' : released ? 'Saved and recorded in the call’s history.' : 'Saved.');
      return true;
    } catch (e) { failed.current = sent; showErr(e); return false; } finally { setBusy(false); }
  }
  useEffect(() => {
    if (!auto || !dirty || busy || !f) return;
    if (failed.current === JSON.stringify(f)) return;
    const t = setTimeout(() => { void save(true); }, 1200);
    return () => clearTimeout(t);
  }, [f, auto, dirty, busy]);
  useEffect(() => { const k = (ev: KeyboardEvent) => { if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); if (dirty) void save(); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); });
  useEffect(() => { const k = (ev: BeforeUnloadEvent) => { if (dirty) ev.preventDefault(); }; window.addEventListener('beforeunload', k); return () => window.removeEventListener('beforeunload', k); }, [dirty]);

  if (!c || !f) return <Loading />;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF((x) => ({ ...x!, [k]: v })); setDirty(true); };
  const setTr = (lang: 'fr' | 'ar', k: keyof Tr, v: string) => set('i18n', { ...f.i18n, [lang]: { ...(f.i18n[lang] ?? {}), [k]: v } });
  const now = new Date(c.serverTime).getTime();
  const words = f.description.trim().split(/\s+/).filter(Boolean).length;
  // dates after release: a scheduled call can still move them all; an open one its deadline; a closed one none (Reopen)
  const taking = ['scheduled', 'open', 'paused'].includes(status);
  const opensHint = released && status === 'open' ? 'You can still change it. A later date closes the call until then; the change is kept in the call’s history.' : released ? 'A change is kept in the call’s history.' : undefined;
  const closesLock = released && !taking ? 'The call has closed. To take applications again, use Reopen (More) with a new deadline.' : undefined;
  const done: Record<string, boolean> = {
    basics: !!(f.title && f.summary), description: words >= 20 && f.eligibility.length > 0, when: !!(f.opensLocal && f.closesLocal),
    privacy: !!f.contactEmail && f.privacyNotice.trim().length >= 40, extras: false,
  };
  const at = STEPS5.findIndex((x) => x.id === step), cur = STEPS5[at];
  const go = (to: string) => { setSt('step', to); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const saveState = !editable ? null : busy ? <span className="ch-save" role="status">Saving…</span>
    : dirty ? <span className="ch-save dirty" role="status">{auto ? 'Saving soon…' : 'Unsaved changes'}</span>
    : <span className="ch-save" role="status"><Icon n="check" width={13} height={13} />Saved</span>;

  return <>
    <CallHeader c={c} tab="details" onChanged={load} beforeAction={async () => (dirty ? save(true) : true)} saveState={saveState}
      extra={editable && !auto && dirty ? <button className="btn btn-primary" onClick={() => save()} disabled={busy} title="Save (⌘S)">{busy ? 'Saving…' : 'Save'}</button> : null} />
    {errs.length > 0 && <div className="notice n-warn" role="alert"><div><ul style={{ margin: 0 }}>{errs.map((x) => <li key={x}>{x}</li>)}</ul></div><button className="btn btn-ghost icon-btn btn-sm" onClick={() => setErrs([])} aria-label="Dismiss"><Icon n="x" /></button></div>}
    {status === 'in_review' && <div className="notice n-info"><div>In review: read-only. {can('apply.call.manage') ? 'Use “Back to draft” (More) to edit.' : ''}</div></div>}
    {released && editable && <div className="notice n-info"><div>This call is {CALL_STATUS[status].toLowerCase()}. Changes are saved with the Save button and each save is kept as a revision. {taking ? 'Its page address is fixed; its dates can still change.' : 'Its page address and deadline are fixed; the opening date can still be corrected.'}</div></div>}
    <div className="cdt">
      <nav className="cdt-steps" aria-label="Details steps">{STEPS5.map((x, i) => <button key={x.id} type="button" className={x.id === step ? 'on' : ''} aria-current={x.id === step ? 'step' : undefined} onClick={() => go(x.id)}>
        <span className={`cdt-dot${done[x.id] ? ' ok' : ''}`}>{done[x.id] ? <Icon n="check" width={12} height={12} /> : i + 1}</span><span>{x.label}{x.optional && <small>optional</small>}</span></button>)}</nav>
      <fieldset className="cdt-main card" disabled={!editable}>
        <header className="cdt-h"><h2>{cur.label}</h2><p>{cur.desc}</p></header>
        <div className="ed-body">
          {step === 'basics' && <>
            <Field label="Title" span={3} count={[f.title.length, 160]}><input className="input input-lg" maxLength={160} value={f.title} onChange={(x) => set('title', x.target.value)} aria-label="Title" placeholder="Leadership LAB – 3rd Cohort" /></Field>
            <Field label="Short summary" span={3} count={[f.summary.length, 400]} hint="One or two sentences, shown on the list of calls."><textarea className="textarea" rows={2} maxLength={400} value={f.summary} onChange={(x) => set('summary', x.target.value.replace(/\n/g, ' '))} aria-label="Short summary" /></Field>
            <Field label="Type"><select className="select" value={f.callType} onChange={(x) => set('callType', x.target.value)} aria-label="Type">{CALL_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <Field label="Audience" span={2} hint="Who it is for, in a few words."><input className="input" maxLength={300} value={f.audience} onChange={(x) => set('audience', x.target.value)} aria-label="Audience" placeholder="Young people aged 18 to 30 in Al Haouz" /></Field>
            <div className="ed-media s3"><span className="ed-lbl">Image <em>optional</em></span>
              {f.heroMediaId && hero ? <div className="ed-media-img"><img src={hero.url} alt={hero.alt ?? ''} style={{ objectPosition: `${hero.focalX ?? 50}% ${hero.focalY ?? 50}%` }} /><button type="button" className="btn btn-sm" onClick={() => set('heroMediaId', null)}><Icon n="x" />Remove</button></div>
                : <button type="button" className="ed-drop" onClick={() => setPicker(true)}><Icon n="image" /><b>Choose an image</b><small>From the media library (public images only).</small></button>}
              <small className="ed-media-hint">Shown square (1:1) in the website popup, as in this preview. A square image works best; otherwise it is cropped around its focus point (set it in Media).</small>
            </div>
          </>}
          {step === 'description' && <>
            <Field label="Description" span={3} hint={`${words} word${words === 1 ? '' : 's'}${words < 20 ? ' · at least 20 before review' : ''} · Blank line = new paragraph`}><textarea className="textarea" style={{ minHeight: 220 }} maxLength={20000} value={f.description} onChange={(x) => set('description', x.target.value)} aria-label="Description" /></Field>
            <Field label="Who can apply" span={3} hint="One condition per line. Rules that check answers come with the application form."><ListEditor label="Who can apply" value={f.eligibility} max={15} placeholder="Aged 18 to 30" disabled={!editable} onChange={(v) => set('eligibility', v)} /></Field>
          </>}
          {step === 'when' && <>
            <Field label="Opens" hint={opensHint}><input className="input" type="datetime-local" max={f.closesLocal ?? undefined} value={f.opensLocal ?? ''} onChange={(x) => set('opensLocal', x.target.value || null)} aria-label="Opens" /></Field>
            <Field label="Deadline" hint={closesLock ?? (released ? 'Applications sent after this minute are refused. A change is kept in the call’s history.' : 'Applications sent after this minute are refused.')}><input className="input" type="datetime-local" disabled={!!closesLock} min={f.opensLocal ?? undefined} value={f.closesLocal ?? ''} onChange={(x) => set('closesLocal', x.target.value || null)} aria-label="Deadline" /></Field>
            <Field label="Time zone"><select className="select" disabled={!!closesLock} value={f.timeZone} onChange={(x) => set('timeZone', x.target.value)} aria-label="Time zone">{(ZONES.includes(f.timeZone) ? ZONES : [f.timeZone, ...ZONES]).map((z) => <option key={z}>{z}</option>)}</select></Field>
            {(c.opensAt || c.closesAt) && <div className="ap-window s3" role="status"><Icon n="calendar" width={16} height={16} />
              <span>{c.opensAt && <>Opens <b>{inZone(c.opensAt, c.timeZone)}</b>{['draft', 'changes_requested', 'in_review', 'approved', 'scheduled'].includes(status) && ` · ${relative(c.opensAt, now)}`}. </>}
                {c.closesAt && <>Deadline <b>{inZone(c.closesAt, c.timeZone)}</b>{!['closed', 'under_evaluation', 'completed', 'archived'].includes(status) && ` · ${relative(c.closesAt, now)}`}.</>}</span></div>}
            <Field label="Location" span={2}><input className="input" maxLength={160} value={f.location} onChange={(x) => set('location', x.target.value)} aria-label="Location" placeholder="Ait Ourir, or Online" /></Field>
            <Field label="Format"><select className="select" value={f.format} onChange={(x) => set('format', x.target.value)} aria-label="Format"><option value="in_person">In person</option><option value="online">Online</option><option value="hybrid">Hybrid</option></select></Field>
            <Field label="Language of the programme"><select className="select" value={f.language} onChange={(x) => set('language', x.target.value)} aria-label="Language"><option value="en">English</option><option value="fr">French</option><option value="ar">Arabic</option><option value="multi">Several languages</option></select></Field>
            <Field label="Places" hint="Empty = not stated."><input className="input" type="number" min={1} max={100000} value={f.places ?? ''} onChange={(x) => set('places', x.target.value ? Math.max(1, Math.round(Number(x.target.value))) : null)} aria-label="Places" /></Field>
          </>}
          {step === 'privacy' && <>
            <Field label="Contact email" span={3} hint="Shown to applicants for questions."><input className="input mono" maxLength={160} value={f.contactEmail} onChange={(x) => set('contactEmail', x.target.value.trim())} aria-label="Contact email" placeholder="apply@afcdteam.com" /></Field>
            <Field label="Privacy notice" span={3} hint="What personal data is collected, why, who sees it and how long it is kept."><textarea className="textarea" rows={6} maxLength={20000} value={f.privacyNotice} onChange={(x) => set('privacyNotice', x.target.value)} aria-label="Privacy notice" /></Field>
            <RetentionPicker callId={id} editable={can('apply.call.manage') && status !== 'archived'} />
            <Field label="Terms" span={3} hint="Optional: conditions of participation."><textarea className="textarea" rows={4} maxLength={20000} value={f.terms} onChange={(x) => set('terms', x.target.value)} aria-label="Terms" /></Field>
          </>}
          {step === 'extras' && <>
            <Field label="Pillar"><select className="select" value={f.pillarKey ?? ''} onChange={(x) => set('pillarKey', x.target.value || null)} aria-label="Pillar"><option value="">None</option>{pillars.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</select></Field>
            <Field label="Program (project)" span={2} hint="Calls of a program are grouped in analytics and alumni, and limit who can see them."><select className="select" value={f.projectSlug ?? ''} onChange={(x) => set('projectSlug', x.target.value || null)} aria-label="Project"><option value="">None</option>{projects.map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}</select></Field>
            <Field label="Page address" span={2} hint={released ? 'Fixed once the call is released.' : undefined}><div className="ed-slug"><span>apply-</span><input className="input mono" aria-label="Page address" disabled={released} value={f.slug} onChange={(x) => set('slug', slugify(x.target.value))} /></div></Field>
            <Field label="Visibility"><label className="ap-check"><input type="checkbox" checked={f.unlisted} onChange={(x) => set('unlisted', x.target.checked)} />Unlisted: only people with the link</label></Field>
            <Field label="Website popup" span={2} hint={f.unlisted ? 'Unlisted calls are never announced.' : 'While the call is open, visitors see a short announcement with an Apply button on the website’s pages. With several open calls, the one closing first is shown. Each visitor can close it for good.'}>
              <label className="ap-check"><input type="checkbox" checked={f.announce && !f.unlisted} disabled={f.unlisted} onChange={(x) => set('announce', x.target.checked)} />Announce with a popup</label></Field>
            <Field label="Title for search engines" span={3} count={[f.seoTitle.length, 70]}><input className="input" maxLength={70} value={f.seoTitle} onChange={(x) => set('seoTitle', x.target.value)} aria-label="SEO title" placeholder={f.title} /></Field>
            <Field label="Description for search engines" span={3} count={[f.seoDescription.length, 170]}><textarea className="textarea" rows={2} maxLength={170} value={f.seoDescription} onChange={(x) => set('seoDescription', x.target.value)} aria-label="Meta description" placeholder={f.summary} /></Field>
            {(['fr', 'ar'] as const).map((l) => <details key={l} className="s3 cdt-tr" open={!!(f.i18n[l]?.title || f.i18n[l]?.description)}><summary>{l === 'fr' ? 'French version' : 'Arabic version'} <small>empty fields show the English text</small></summary>
              <div className="ap-tr" dir={l === 'ar' ? 'rtl' : undefined} lang={l}>
                <input className="input" maxLength={160} value={f.i18n[l]?.title ?? ''} onChange={(x) => setTr(l, 'title', x.target.value)} aria-label={`Title (${l})`} placeholder={l === 'fr' ? 'Titre' : 'العنوان'} />
                <textarea className="textarea" rows={2} maxLength={400} value={f.i18n[l]?.summary ?? ''} onChange={(x) => setTr(l, 'summary', x.target.value.replace(/\n/g, ' '))} aria-label={`Summary (${l})`} placeholder={l === 'fr' ? 'Résumé' : 'ملخص'} />
                <textarea className="textarea" rows={4} maxLength={20000} value={f.i18n[l]?.description ?? ''} onChange={(x) => setTr(l, 'description', x.target.value)} aria-label={`Description (${l})`} placeholder={l === 'fr' ? 'Description' : 'الوصف'} />
              </div></details>)}
          </>}
        </div>
        <footer className="cdt-foot">
          {at > 0 ? <button type="button" className="btn" onClick={() => go(STEPS5[at - 1].id)}><Icon n="chev" width={14} height={14} style={{ transform: 'rotate(180deg)' }} />Back</button> : <span />}
          {/* calls that do not save themselves (approved or released): the Save button sits with the fields too */}
          {editable && !auto && <span className="cdt-save">{dirty
            ? <BusyButton className="btn btn-primary" busy={busy} busyLabel="Saving" onClick={() => void save()}><Icon n="check" width={14} height={14} />Save changes</BusyButton>
            : <span className="ch-save"><Icon n="check" width={13} height={13} />All changes saved</span>}</span>}
          {at < STEPS5.length - 1 ? <button type="button" className="btn" onClick={() => go(STEPS5[at + 1].id)}>Next: {STEPS5[at + 1].label}<Icon n="chev" width={14} height={14} /></button>
            : <Link className="btn" to={`/studio/apply/calls/${id}/form`}>Next: the application form<Icon n="chev" width={14} height={14} /></Link>}
        </footer>
      </fieldset>
    </div>
    {picker && <MediaPicker onClose={() => setPicker(false)} onPick={(m) => { if (m[0]) { setHero(m[0]); set('heroMediaId', m[0].id); } setPicker(false); }} />}
  </>;
}
