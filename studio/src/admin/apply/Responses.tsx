// AFCD Apply → a call's applications as a spreadsheet. Every question of the call's form is a column (from all its
// published versions, by stable question ID); filters are nested AND/OR groups run on the server, with operators chosen
// by the question's type; columns can be shown, hidden, reordered (drag a header), resized (drag its edge) and frozen.
// A view (filter, columns, sort, stage, density) can be saved for oneself or shared. Rows load as the table scrolls and
// only the visible ones are drawn, so a call with thousands of applications stays fast. Bulk actions, the composer and
// the application drawer work on what is shown here; nothing in this file changes an application by itself.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, del, post, postDownload, put, ApiError } from '../api.ts';
import { radioKeys, radioTab } from '../focus.ts';
import { Icon, useCan, useToast } from '../ui.tsx';
import { StatusBadge } from './badges.tsx';
import { BulkBar, type BulkRow } from './Bulk.tsx';
import { ApplicationDrawer } from './Drawer.tsx';
import { STAGES } from './Applicants.tsx';
import './responses.css';
import { SheetPanel } from './Sheets.tsx';

type Kind = 'text' | 'number' | 'date' | 'choice' | 'multi' | 'bool' | 'file';
type Col = { key: string; label: string; kind: Kind; system: boolean; type?: string; options?: { value: string; label: string }[]; page?: string; sensitive?: boolean; removed?: boolean };
type Leaf = { key: string; op: string; value?: string | number | string[]; value2?: string | number };
type Group = { all: FNode[] } | { any: FNode[] };
type FNode = Leaf | Group;
type View = { filter: Group; stage: string; density: 'comfortable' | 'compact'; columns: { order: string[]; hidden: string[]; widths: Record<string, number>; frozen: number }; sort: { key: string; dir: 'asc' | 'desc' } | null };
type Saved = { id: string; name: string; shared: boolean; mine: boolean; config: View };
type Row = { id: string; reference: string; name: string; email: string; status: string; eligibility: string; scoreBp: number | null; submittedAt: string; lang: string; answers: Record<string, unknown>; past?: boolean };

const OP_LABEL: Record<string, string> = {
  is: 'is', is_not: 'is not', contains: 'contains', not_contains: 'does not contain', starts: 'starts with', ends: 'ends with', empty: 'is empty', not_empty: 'is not empty',
  eq: '=', neq: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤', between: 'between', on: 'on', before: 'before', after: 'after',
  is_any: 'is any of', is_none: 'is none of', includes_any: 'includes any of', includes_all: 'includes all of', includes_none: 'includes none of', is_true: 'is Yes', is_false: 'is No',
};
const NO_VALUE = new Set(['empty', 'not_empty', 'is_true', 'is_false']);
const MANY = new Set(['is_any', 'is_none', 'includes_any', 'includes_all', 'includes_none']);
const PAGE = 200;
const errText = (e: unknown) => (e instanceof ApiError && e.details?.length ? `${e.message} ${e.details.map((d) => d.message).join(' ')}` : (e as Error).message);
const isGroup = (n: FNode): n is Group => 'all' in n || 'any' in n;
const kids = (g: Group) => ('all' in g ? g.all : g.any);
const withKids = (g: Group, k: FNode[]): Group => ('all' in g ? { all: k } : { any: k });
/** Only complete conditions are sent, so the table follows the filter while it is being written. */
function prune(n: FNode): FNode | null {
  if (isGroup(n)) { const k = kids(n).map(prune).filter(Boolean) as FNode[]; return k.length ? withKids(n, k) : null; }
  if (!n.key || !n.op) return null;
  if (NO_VALUE.has(n.op)) return n;
  if (MANY.has(n.op)) return Array.isArray(n.value) && n.value.length ? n : null;
  if (n.value === undefined || n.value === '' || (n.op === 'between' && (n.value2 === undefined || n.value2 === ''))) return null;
  return n;
}
/** JSON with sorted keys, to compare a view with its saved copy whatever order the server keeps the keys in. */
const stable = (v: unknown): string => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v ?? null));
const leaves = (n: FNode): number => (isGroup(n) ? kids(n).reduce((s, k) => s + leaves(k), 0) : 1);
const defaultWidth = (c: Col) => (c.key === '$reference' ? 150 : c.key === '$name' ? 200 : c.key === '$email' ? 220 : c.key === '$status' || c.key === '$eligibility' ? 150 : c.key === '$submitted' ? 140
  : c.key === '$score' || c.key === '$lang' ? 100 : c.type === 'long_text' ? 280 : c.kind === 'multi' ? 240 : c.kind === 'number' || c.kind === 'bool' ? 110 : 180);
function defaultView(cols: Col[]): View {
  return { filter: { all: [] }, stage: 'all', density: 'comfortable', sort: null,
    columns: { order: cols.map((c) => c.key), hidden: cols.filter((c) => ['$email', '$lang', '$score'].includes(c.key) || c.sensitive || c.removed || c.type === 'consent'
      // the applicant's name and email answers repeat the Applicant and Email columns
      || c.type === 'email' || /(^|_)(full_name|name|contact_name)$/.test(c.key)).map((c) => c.key), widths: {}, frozen: 2 } };
}
const ICO = {
  filter: <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 5h13M6 10h8M8.5 15h3" /></svg>,
  cols: <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="2" /><path d="M8 4v12M12.5 4v12" /></svg>,
  search: <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.5" /><path d="m13.2 13.2 3.8 3.8" /></svg>,
  views: <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5.5h12M4 10h12M4 14.5h7" /></svg>,
};

export function ResponsesTable({ callId, callTitle }: { callId: string; callTitle: string }) {
  const can = useCan(); const toast = useToast();
  const [cols, setCols] = useState<Col[] | null>(null); const [ops, setOps] = useState<Record<Kind, string[]>>({} as Record<Kind, string[]>);
  const [view, setView] = useState<View | null>(null); const [saved, setSaved] = useState<Saved[]>([]); const [current, setCurrent] = useState<string>('');
  const [q, setQ] = useState(''); const [qLive, setQLive] = useState('');
  const [rows, setRows] = useState<Row[]>([]); const [total, setTotal] = useState<number | null>(null); const [byStatus, setByStatus] = useState<Record<string, number>>({});
  const [tz, setTz] = useState('Africa/Casablanca'); const [loading, setLoading] = useState(false); const [err, setErr] = useState('');
  const [panel, setPanel] = useState<'' | 'filter' | 'columns' | 'views' | 'export'>('');
  const [sel, setSel] = useState<Map<string, BulkRow>>(new Map()); const [allMatching, setAllMatching] = useState(false);
  const [app, setApp] = useState(''); const [gen, setGen] = useState(0);
  const seq = useRef(0); const scroller = useRef<HTMLDivElement>(null); const [scroll, setScroll] = useState({ top: 0, h: 600 });

  // ------------------------------------------------------------ load columns and saved views
  const loadViews = useCallback(() => api<Saved[]>(`/apply/calls/${callId}/views`).then(setSaved).catch(() => {}), [callId]);
  useEffect(() => {
    api<{ columns: Col[]; ops: Record<Kind, string[]> }>(`/apply/calls/${callId}/responses/columns`).then((r) => {
      setCols(r.columns); setOps(r.ops);
      let v = defaultView(r.columns);
      try { const s = localStorage.getItem(`afcd-responses:${callId}`); if (s) v = { ...v, ...JSON.parse(s) }; } catch { /* no storage: start from the default */ }
      // columns added to the form since the view was kept appear at the end
      const known = new Set(v.columns.order); v.columns.order = [...v.columns.order.filter((k) => r.columns.some((c) => c.key === k)), ...r.columns.filter((c) => !known.has(c.key)).map((c) => c.key)];
      setView(v);
    }).catch((e) => setErr(errText(e)));
    void loadViews();
  }, [callId]);
  useEffect(() => { if (view) try { localStorage.setItem(`afcd-responses:${callId}`, JSON.stringify(view)); } catch { /* ignore */ } }, [view]);
  useEffect(() => { const h = setTimeout(() => setQLive(q.trim()), 300); return () => clearTimeout(h); }, [q]);

  const byKey = useMemo(() => new Map((cols ?? []).map((c) => [c.key, c])), [cols]);
  const shown = useMemo(() => (view && cols ? view.columns.order.filter((k) => byKey.has(k) && !view.columns.hidden.includes(k)).map((k) => byKey.get(k)!) : []), [view, cols, byKey]);
  const width = (c: Col) => view?.columns.widths[c.key] ?? defaultWidth(c);
  const stage = STAGES.find((s) => s.key === view?.stage) ?? STAGES[0];
  const sent = useMemo(() => (view ? (prune(view.filter) ?? { all: [] }) : { all: [] }), [view?.filter]);
  const sentKey = JSON.stringify(sent);
  const body = (offset: number) => ({ filter: sent, q: qLive, statuses: stage.statuses, sort: view?.sort ?? null, offset, limit: PAGE,
    keys: shown.filter((c) => !c.system).map((c) => c.key) });

  // ------------------------------------------------------------ rows (first page, then more as the table scrolls)
  useEffect(() => {
    if (!view || !cols) return;
    const n = ++seq.current; setLoading(true);
    const h = setTimeout(() => {
      post<{ rows: Row[]; total: number; byStatus: Record<string, number>; timeZone: string }>(`/apply/calls/${callId}/responses`, body(0))
        .then((r) => { if (n !== seq.current) return; setRows(r.rows); setTotal(r.total); setByStatus(r.byStatus); setTz(r.timeZone); setErr(''); setLoading(false); scroller.current?.scrollTo({ top: 0 }); })
        .catch((e) => { if (n === seq.current) { setErr(errText(e)); setLoading(false); } });
    }, 220);
    return () => clearTimeout(h);
  }, [callId, sentKey, qLive, stage.key, JSON.stringify(view?.sort), shown.map((c) => c.key).join(','), gen, !!cols]);
  useEffect(() => { setSel(new Map()); setAllMatching(false); }, [sentKey, qLive, stage.key]);
  const more = useRef(false);
  const loadMore = useCallback(() => {
    if (more.current || total === null || rows.length >= total) return;
    more.current = true; const n = seq.current;
    post<{ rows: Row[] }>(`/apply/calls/${callId}/responses`, body(rows.length)).then((r) => { if (n === seq.current) setRows((x) => [...x, ...r.rows]); })
      .catch((e) => toast(errText(e), true)).finally(() => { more.current = false; });
  }, [rows.length, total, sentKey, qLive, stage.key, view?.sort]);

  // ------------------------------------------------------------ windowing: draw only the rows in view
  const rowH = view?.density === 'compact' ? 34 : 44;
  const onScroll = () => {
    const el = scroller.current; if (!el) return;
    setScroll({ top: el.scrollTop, h: el.clientHeight });
    if (el.scrollTop + el.clientHeight > el.scrollHeight - rowH * 20) loadMore();
  };
  useEffect(() => { const el = scroller.current; if (el) setScroll({ top: el.scrollTop, h: el.clientHeight }); }, [rows.length, !!view]);
  const first = Math.max(0, Math.floor(scroll.top / rowH) - 10), last = Math.min(rows.length, Math.ceil((scroll.top + scroll.h) / rowH) + 10);

  // ------------------------------------------------------------ editing the view
  const set = (patch: Partial<View>) => setView((v) => (v ? { ...v, ...patch } : v));
  const setColumns = (patch: Partial<View['columns']>) => setView((v) => (v ? { ...v, columns: { ...v.columns, ...patch } } : v));
  const sortBy = (k: string) => set({ sort: view?.sort?.key !== k ? { key: k, dir: 'asc' } : view.sort.dir === 'asc' ? { key: k, dir: 'desc' } : null });
  const drag = useRef<string>('');
  const dropOn = (k: string) => { const from = drag.current; drag.current = ''; if (!view || !from || from === k) return; const o = view.columns.order.filter((x) => x !== from); o.splice(o.indexOf(k), 0, from); setColumns({ order: o }); };
  const resize = (k: string, e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation(); const x0 = e.clientX, w0 = width(byKey.get(k)!);
    const mv = (ev: PointerEvent) => setColumns({ widths: { ...(view?.columns.widths ?? {}), [k]: Math.max(70, Math.min(800, Math.round(w0 + ev.clientX - x0))) } });
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  };
  // frozen columns stick to the left; each one's offset is the widths before it (after the checkbox column)
  const lefts = useMemo(() => { const out: number[] = []; let x = 40; shown.forEach((c, i) => { out.push(x); if (i < (view?.columns.frozen ?? 0)) x += width(c); }); return out; }, [shown, view]);

  // ------------------------------------------------------------ selection
  const asBulk = (r: { id: string; reference: string; status: string; eligibility: string; name?: string; applicantName?: string; email?: string; applicantEmail?: string }): BulkRow =>
    ({ id: r.id, reference: r.reference, applicantName: r.name ?? r.applicantName ?? '', applicantEmail: r.email ?? r.applicantEmail ?? '', status: r.status, eligibility: r.eligibility, callId, callTitle });
  const toggle = (r: Row) => setSel((m) => { const x = new Map(m); if (x.has(r.id)) x.delete(r.id); else x.set(r.id, asBulk(r)); return x; });
  const pageAll = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const selectAllMatching = async () => {
    try { const r = await post<{ rows: { id: string; reference: string; applicantName: string; applicantEmail: string; status: string; eligibility: string }[] }>(`/apply/calls/${callId}/responses/ids`, { filter: sent, q: qLive, statuses: stage.statuses });
      setSel(new Map(r.rows.map((x) => [x.id, asBulk(x)]))); setAllMatching(true); } catch (e) { toast(errText(e), true); }
  };

  // ------------------------------------------------------------ saved views
  const savedNow = saved.find((s) => s.id === current);
  const dirty = !!savedNow && stable(savedNow.config) !== stable(view);
  async function saveAs(name: string, shared: boolean) {
    try { const v = await post<Saved>(`/apply/calls/${callId}/views`, { name, shared, config: view }); await loadViews(); setCurrent(v.id); toast(shared ? 'View saved and shared with the team' : 'View saved'); }
    catch (e) { toast(errText(e), true); }
  }
  async function update() {
    if (!savedNow) return;
    try { await put(`/apply/calls/${callId}/views/${savedNow.id}`, { name: savedNow.name, shared: savedNow.shared, config: view }); await loadViews(); toast('View updated'); } catch (e) { toast(errText(e), true); }
  }
  async function remove(s: Saved) {
    try { await del(`/apply/calls/${callId}/views/${s.id}`); if (current === s.id) setCurrent(''); await loadViews(); toast('View deleted'); } catch (e) { toast(errText(e), true); }
  }
  const openView = (s: Saved | null) => {
    if (!cols) return;
    const base = defaultView(cols);
    if (!s) { setView(base); setCurrent(''); setPanel(''); return; }
    const known = new Set(s.config.columns.order);
    setView({ ...base, ...s.config, columns: { ...s.config.columns, order: [...s.config.columns.order.filter((k) => byKey.has(k)), ...cols.filter((c) => !known.has(c.key)).map((c) => c.key)] } });
    setCurrent(s.id); setPanel('');
  };

  if (err && !cols) return <section className="card rs-card"><div className="notice n-warn"><div>{err}</div></div></section>;
  if (!cols || !view) return <section className="card rs-card"><div className="rs-skel"><div className="skeleton" style={{ height: 36 }} /><div className="skeleton" style={{ height: 320 }} /></div></section>;
  const nFilters = leaves(sent);
  // the cell whose text is a button, so an application also opens from the keyboard
  const openCol = ['$reference', '$name'].find((k) => shown.some((c) => c.key === k)) ?? shown[0]?.key;
  const cellText = (c: Col, r: Row): ReactNode => {
    if (c.key === '$reference') return <span className="mono">{r.reference}</span>;
    if (c.key === '$name') return <><b className="rs-name">{r.name || '—'}</b>{r.past && <span className="sb-alum" title="Selected in another call">Past participant</span>}</>;
    if (c.key === '$email') return r.email;
    if (c.key === '$status') return <StatusBadge category="stage" status={r.status} size="sm" />;
    if (c.key === '$eligibility') return <StatusBadge category="eligibility" status={r.eligibility} size="sm" />;
    if (c.key === '$score') return r.scoreBp === null ? <span className="rs-none">—</span> : (r.scoreBp / 100).toFixed(1);
    if (c.key === '$submitted') return new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(r.submittedAt));
    if (c.key === '$lang') return r.lang.toUpperCase();
    const v = r.answers[c.key];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return <span className="rs-none">—</span>;
    const opt = (x: string) => c.options?.find((o) => o.value === x)?.label.replace(/ \(old option\)$/, '') ?? x;
    if (c.kind === 'bool') return v ? 'Yes' : 'No';
    if (c.kind === 'multi') return <span className="rs-chips">{(Array.isArray(v) ? v as string[] : [String(v)]).map((x) => <span key={x}>{opt(x)}</span>)}</span>;
    if (c.kind === 'choice') return opt(String(v));
    if (c.kind === 'file') return (v as string[]).join(', ');
    return String(v);
  };

  return <section className="card rs-card">
    {/* toolbar */}
    <div className="rs-bar">
      <div className="rs-menu">
        <button type="button" className={`btn btn-sm${panel === 'views' ? ' on' : ''}`} aria-expanded={panel === 'views'} onClick={() => setPanel(panel === 'views' ? '' : 'views')}>{ICO.views}<span className="rs-vname">{savedNow?.name ?? 'All responses'}</span>{dirty && <i className="rs-dot" title="Changed since saved" />}<Icon n="chev" width={12} height={12} style={{ transform: 'rotate(90deg)' }} /></button>
        {panel === 'views' && <ViewsMenu saved={saved} current={current} canShare={can('apply.submission.manage')} dirty={dirty} onOpen={openView} onSaveAs={saveAs} onUpdate={update} onDelete={remove} onClose={() => setPanel('')} />}
      </div>
      <label className="rs-search">{ICO.search}<input type="search" placeholder="Search names, references and answers" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the applications" /></label>
      <button type="button" className={`btn btn-sm${panel === 'filter' || nFilters ? ' on' : ''}`} aria-expanded={panel === 'filter'} onClick={() => setPanel(panel === 'filter' ? '' : 'filter')}>{ICO.filter}Filter{nFilters ? <em className="rs-n">{nFilters}</em> : null}</button>
      <div className="rs-menu">
        <button type="button" className={`btn btn-sm${panel === 'columns' ? ' on' : ''}`} aria-expanded={panel === 'columns'} onClick={() => setPanel(panel === 'columns' ? '' : 'columns')}>{ICO.cols}Columns<em className="rs-n">{shown.length}</em></button>
        {panel === 'columns' && <ColumnsMenu cols={cols} view={view} onColumns={setColumns} onDensity={(d) => set({ density: d })} onReset={() => { setColumns(defaultView(cols).columns); }} onClose={() => setPanel('')} />}
      </div>
      <span className="rs-sp" />
      {can('apply.export') && <div className="rs-menu">
        <button type="button" className={`btn btn-sm${panel === 'export' ? ' on' : ''}`} aria-expanded={panel === 'export'} disabled={!total} onClick={() => setPanel(panel === 'export' ? '' : 'export')}><Icon n="upload" style={{ transform: 'rotate(180deg)' }} />Export</button>
        {panel === 'export' && <ExportMenu callId={callId} count={sel.size || total || 0} chosen={sel.size > 0} columns={shown.filter((c) => !c.sensitive).length} sensitive={shown.some((c) => c.sensitive)}
          onExport={async (format) => {
            try {
              const name = await postDownload(`/apply/calls/${callId}/responses/export`, { format, keys: shown.map((c) => c.key), sort: view.sort,
                ...(sel.size ? { ids: [...sel.keys()] } : { filter: sent, q: qLive, statuses: stage.statuses }) });
              toast(`${name} downloaded. It holds personal data: keep it private.`); setPanel('');
            } catch (e) { toast(errText(e), true); }
          }} onClose={() => setPanel('')} />}
      </div>}
      <span className="rs-total" aria-live="polite">{total === null ? '…' : <><b>{total.toLocaleString('en-GB')}</b> {total === 1 ? 'application' : 'applications'}{loading && <i className="rs-spin" aria-hidden="true" />}</>}</span>
    </div>
    {panel === 'filter' && <FilterPanel cols={cols} ops={ops} filter={view.filter} total={total} onChange={(f) => set({ filter: f })} onClose={() => setPanel('')} />}
    {nFilters > 0 && panel !== 'filter' && <FilterSummary filter={sent} cols={cols} onEdit={() => setPanel('filter')} onClear={() => set({ filter: { all: [] } })} />}
    {/* quick views: one per stage, counts follow the filter */}
    <nav className="rs-stages" aria-label="Stages">{STAGES.map((s) => { const n = s.statuses.length ? s.statuses.reduce((x, k) => x + (byStatus[k] ?? 0), 0) : Object.values(byStatus).reduce((x, y) => x + y, 0);
      return <button key={s.key} type="button" className={stage.key === s.key ? 'on' : ''} aria-pressed={stage.key === s.key} onClick={() => set({ stage: s.key })}>{s.label}<em>{n}</em></button>; })}</nav>
    {sel.size > 0 && <div className="rs-selbar">
      <span>{allMatching ? <>All <b>{sel.size}</b> matching applications selected.</> : <><b>{sel.size}</b> selected.</>}</span>
      {!allMatching && total !== null && total > sel.size && pageAll && <button type="button" className="rs-link" onClick={selectAllMatching}>Select all {total.toLocaleString('en-GB')} matching</button>}
      <button type="button" className="rs-link" onClick={() => { setSel(new Map()); setAllMatching(false); }}>Clear selection</button>
    </div>}
    {sel.size > 0 && can('apply.submission.manage') && <BulkBar rows={[...sel.values()]} onClear={() => { setSel(new Map()); setAllMatching(false); }} onDone={() => { setGen((g) => g + 1); }} />}
    {err && <div className="notice n-warn rs-err" role="alert"><div>{err}</div></div>}
    {/* the grid */}
    <div className={`rs-grid d-${view.density}`} ref={scroller} onScroll={onScroll} role="region" aria-label="Applications" tabIndex={0}>
      <table style={{ width: 40 + shown.reduce((s, c) => s + width(c), 0) }}>
        <colgroup><col style={{ width: 40 }} />{shown.map((c) => <col key={c.key} style={{ width: width(c) }} />)}</colgroup>
        <thead><tr>
          <th className="rs-ck rs-frozen" style={{ left: 0 }}><input type="checkbox" aria-label="Select the loaded applications" checked={pageAll} onChange={() => setSel(pageAll ? new Map() : new Map(rows.map((r) => [r.id, asBulk(r)])))} /></th>
          {shown.map((c, i) => { const fz = i < view.columns.frozen; const s = view.sort?.key === c.key ? view.sort.dir : null;
            return <th key={c.key} className={`${fz ? 'rs-frozen' : ''}${i === view.columns.frozen - 1 ? ' rs-edge' : ''}${c.kind === 'number' ? ' r' : ''}`} style={fz ? { left: lefts[i] } : undefined}
              draggable onDragStart={() => { drag.current = c.key; }} onDragOver={(e) => e.preventDefault()} onDrop={() => dropOn(c.key)} aria-sort={s === 'asc' ? 'ascending' : s === 'desc' ? 'descending' : 'none'}>
              <button type="button" className="rs-h" onClick={() => sortBy(c.key)} title={`${c.label}${c.page ? ` · ${c.page}` : ''}${c.removed ? ' · removed from the current form' : ''}\nClick to sort, drag to move`}>
                <span>{c.label}</span>{c.removed && <small className="rs-tag">removed</small>}{c.sensitive && <small className="rs-tag">sensitive</small>}<i className={`rs-sort${s ? ` ${s}` : ''}`} aria-hidden="true" /></button>
              <span className="rs-resize" onPointerDown={(e) => resize(c.key, e)} aria-hidden="true" />
            </th>; })}
        </tr></thead>
        <tbody>
          {first > 0 && <tr style={{ height: first * rowH }} aria-hidden="true"><td colSpan={shown.length + 1} /></tr>}
          {rows.slice(first, last).map((r) => <tr key={r.id} className={sel.has(r.id) ? 'sel' : ''} style={{ height: rowH }} onClick={(e) => { if (!(e.target as HTMLElement).closest('input,button,a')) setApp(r.id); }}>
            <td className="rs-ck rs-frozen" style={{ left: 0 }}><input type="checkbox" aria-label={`Select ${r.reference}`} checked={sel.has(r.id)} onChange={() => toggle(r)} /></td>
            {shown.map((c, i) => { const fz = i < view.columns.frozen;
              return <td key={c.key} className={`${fz ? 'rs-frozen' : ''}${i === view.columns.frozen - 1 ? ' rs-edge' : ''}${c.kind === 'number' ? ' r' : ''}`} style={fz ? { left: lefts[i] } : undefined}>
                <div className="rs-cell" title={typeof r.answers[c.key] === 'string' ? String(r.answers[c.key]) : undefined}>{c.key === openCol
                  ? <button type="button" className="rs-open" aria-label={`Open application ${r.reference}${r.name ? `, ${r.name}` : ''}`} onClick={() => setApp(r.id)}>{cellText(c, r)}</button> : cellText(c, r)}</div></td>; })}
          </tr>)}
          {last < rows.length && <tr style={{ height: (rows.length - last) * rowH }} aria-hidden="true"><td colSpan={shown.length + 1} /></tr>}
        </tbody>
      </table>
      {total === 0 && !loading && <div className="rs-empty"><b>No application matches</b><span>{nFilters || qLive ? 'Change or clear the filter and the search.' : 'Applications appear here as people apply.'}</span>
        {(nFilters > 0 || qLive) && <button type="button" className="btn btn-sm" onClick={() => { set({ filter: { all: [] } }); setQ(''); }}>Clear the filter and search</button>}</div>}
    </div>
    <p className="rs-foot">{total !== null && total > 0 && <>Showing {Math.min(rows.length, total).toLocaleString('en-GB')} of {total.toLocaleString('en-GB')}{rows.length < total ? ' · more load as you scroll' : ''} · </>}Click a row to open the application. Drag a header to move a column, drag its edge to resize.</p>
    {app && <ApplicationDrawer key="drawer" id={app} ids={rows.map((r) => r.id)} onClose={() => setApp('')} onNav={setApp} onChanged={() => setGen((g) => g + 1)} />}
  </section>;
}

// ---------------------------------------------------------------- filter
function FilterPanel({ cols, ops, filter, total, onChange, onClose }: { cols: Col[]; ops: Record<Kind, string[]>; filter: Group; total: number | null; onChange: (f: Group) => void; onClose: () => void }) {
  return <div className="rs-panel" role="group" aria-label="Filter">
    <div className="rs-panel-h"><b>Show applications where</b><span className="rs-sp" /><span className="rs-live">{total === null ? '…' : `${total.toLocaleString('en-GB')} match`}</span>
      {kids(filter).length > 0 && <button type="button" className="rs-link" onClick={() => onChange({ all: [] })}>Clear all</button>}
      <button type="button" className="btn btn-sm" onClick={onClose}>Done</button></div>
    <GroupEditor cols={cols} ops={ops} group={filter} depth={1} onChange={(g) => onChange(g)} />
  </div>;
}
function GroupEditor({ cols, ops, group, depth, onChange, onRemove }: { cols: Col[]; ops: Record<Kind, string[]>; group: Group; depth: number; onChange: (g: Group) => void; onRemove?: () => void }) {
  const list = kids(group), any = 'any' in group;
  const setAt = (i: number, n: FNode | null) => onChange(withKids(group, n ? list.map((x, j) => (j === i ? n : x)) : list.filter((_, j) => j !== i)));
  const first = cols.find((c) => !c.system) ?? cols[0];
  const add = (n: FNode) => onChange(withKids(group, [...list, n]));
  return <div className={`rs-group d${depth}`}>
    {list.length === 0 && <p className="rs-hint">No condition yet. Add one to filter by any question of the form.</p>}
    {list.map((n, i) => <div key={i} className="rs-line">
      <span className="rs-join">{i === 0 ? 'Where' : <button type="button" className="rs-andor" onClick={() => onChange(any ? { all: list } : { any: list })} title="Switch between AND and OR">{any ? 'or' : 'and'}</button>}</span>
      {isGroup(n) ? <GroupEditor cols={cols} ops={ops} group={n} depth={depth + 1} onChange={(g) => setAt(i, g)} onRemove={() => setAt(i, null)} />
        : <LeafEditor cols={cols} ops={ops} leaf={n} onChange={(l) => setAt(i, l)} onRemove={() => setAt(i, null)} />}
    </div>)}
    <div className="rs-adds">
      <button type="button" className="rs-link" onClick={() => add({ key: first.key, op: ops[first.kind]?.[0] ?? 'is' })}>+ Add a condition</button>
      {depth < 3 && <button type="button" className="rs-link" onClick={() => add({ any: [{ key: first.key, op: ops[first.kind]?.[0] ?? 'is' }] })}>+ Add a group</button>}
      {onRemove && <button type="button" className="rs-link rs-del" onClick={onRemove}>Remove this group</button>}
    </div>
  </div>;
}
function LeafEditor({ cols, ops, leaf, onChange, onRemove }: { cols: Col[]; ops: Record<Kind, string[]>; leaf: Leaf; onChange: (l: Leaf) => void; onRemove: () => void }) {
  const c = cols.find((x) => x.key === leaf.key) ?? cols[0];
  const list = ops[c.kind] ?? [];
  const pages = useMemo(() => { const m = new Map<string, Col[]>(); for (const x of cols) { const g = x.system ? 'Application' : x.removed ? 'Removed from the form' : x.page || 'Form'; m.set(g, [...(m.get(g) ?? []), x]); } return [...m]; }, [cols]);
  const pickCol = (k: string) => { const n = cols.find((x) => x.key === k)!; onChange({ key: k, op: (ops[n.kind] ?? [])[0] ?? 'is' }); };
  const inputType = c.kind === 'number' ? 'number' : c.kind === 'date' ? 'date' : 'text';
  const val = (v: string) => (c.kind === 'number' ? (v === '' ? '' : Number(v)) : v);
  return <div className="rs-leaf">
    <select className="select rs-col" value={c.key} onChange={(e) => pickCol(e.target.value)} aria-label="Question">
      {pages.map(([g, xs]) => <optgroup key={g} label={g}>{xs.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</optgroup>)}</select>
    <select className="select rs-op" value={leaf.op} onChange={(e) => onChange({ key: leaf.key, op: e.target.value, ...(MANY.has(e.target.value) === MANY.has(leaf.op) ? { value: leaf.value, value2: leaf.value2 } : {}) })} aria-label="Condition">
      {list.map((o) => <option key={o} value={o}>{OP_LABEL[o] ?? o}</option>)}</select>
    {NO_VALUE.has(leaf.op) ? null : MANY.has(leaf.op) ? <Picker options={c.options ?? []} value={Array.isArray(leaf.value) ? leaf.value : []} onChange={(v) => onChange({ ...leaf, value: v })} />
      : <><input className="input rs-val" type={inputType} value={leaf.value === undefined ? '' : String(leaf.value)} onChange={(e) => onChange({ ...leaf, value: val(e.target.value) })} placeholder={c.kind === 'text' ? 'Value' : ''} aria-label="Value" />
        {leaf.op === 'between' && <><span className="rs-and">and</span><input className="input rs-val" type={inputType} value={leaf.value2 === undefined ? '' : String(leaf.value2)} onChange={(e) => onChange({ ...leaf, value2: val(e.target.value) })} aria-label="Second value" /></>}</>}
    <button type="button" className="rs-x" onClick={onRemove} aria-label="Remove this condition" title="Remove"><Icon n="x" /></button>
  </div>;
}
function Picker({ options, value, onChange }: { options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return <div className="rs-pick" role="group" aria-label="Values">{options.map((o) => { const on = value.includes(o.value);
    return <button key={o.value} type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value])}>{o.label}</button>; })}
    {!options.length && <span className="rs-hint">No options to choose from.</span>}</div>;
}
function FilterSummary({ filter, cols, onEdit, onClear }: { filter: FNode; cols: Col[]; onEdit: () => void; onClear: () => void }) {
  const say = (n: FNode): string => {
    if (isGroup(n)) { const parts = kids(n).map(say); return parts.length > 1 ? `(${parts.join('all' in n ? ' and ' : ' or ')})` : parts[0] ?? ''; }
    const c = cols.find((x) => x.key === n.key); const lab = (v: string) => c?.options?.find((o) => o.value === v)?.label.replace(/ \(old option\)$/, '') ?? v;
    const v = Array.isArray(n.value) ? n.value.map(lab).join(', ') : n.value === undefined ? '' : String(n.value);
    return `${c?.label ?? n.key} ${OP_LABEL[n.op] ?? n.op}${v ? ` ${v}` : ''}${n.op === 'between' ? ` and ${n.value2}` : ''}`;
  };
  const text = say(filter).replace(/^\((.*)\)$/, '$1');
  return <div className="rs-summary"><span className="rs-fico">{ICO.filter}</span><button type="button" className="rs-sumtext" onClick={onEdit} title="Edit the filter">{text}</button><button type="button" className="rs-link" onClick={onClear}>Clear</button></div>;
}

// ---------------------------------------------------------------- export
function ExportMenu({ count, chosen, columns, sensitive, onExport, onClose, callId }: { count: number; chosen: boolean; columns: number; sensitive: boolean; onExport: (f: 'csv' | 'xlsx') => Promise<void>; onClose: () => void; callId?: string }) {
  const [busy, setBusy] = useState<'' | 'csv' | 'xlsx'>(''); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const m = (e: MouseEvent) => { if (!ref.current?.contains(e.target as globalThis.Node) && !(e.target as HTMLElement).closest('.rs-menu')) onClose(); }; document.addEventListener('mousedown', m); return () => document.removeEventListener('mousedown', m); }, []);
  const go = async (f: 'csv' | 'xlsx') => { setBusy(f); await onExport(f); setBusy(''); };
  return <div className="rs-pop rs-export" ref={ref} role="dialog" aria-label="Export">
    <p className="rs-exp-what"><b>{count.toLocaleString('en-GB')} {chosen ? 'chosen' : 'matching'} application{count === 1 ? '' : 's'}</b> · {columns} column{columns === 1 ? '' : 's'}, in the table’s order{count > 5000 ? '. Narrow the filter: at most 5,000 at a time.' : ''}</p>
    <button type="button" className="rs-exp-btn" disabled={!!busy || count > 5000} onClick={() => go('xlsx')}><b>Excel (.xlsx)</b><small>Formatted, coloured stages, ready to print</small>{busy === 'xlsx' && <i className="rs-spin" />}</button>
    <button type="button" className="rs-exp-btn" disabled={!!busy || count > 5000} onClick={() => go('csv')}><b>CSV (.csv)</b><small>Plain values for any spreadsheet or tool</small>{busy === 'csv' && <i className="rs-spin" />}</button>
    <p className="rs-hint">{sensitive ? 'Sensitive answers are left out. ' : ''}The export is recorded in the activity log. Keep the file private and delete it when you no longer need it.</p>
    {callId && <SheetPanel callId={callId} />}
  </div>;
}

// ---------------------------------------------------------------- columns and views
function ColumnsMenu({ cols, view, onColumns, onDensity, onReset, onClose }: { cols: Col[]; view: View; onColumns: (p: Partial<View['columns']>) => void; onDensity: (d: View['density']) => void; onReset: () => void; onClose: () => void }) {
  const [find, setFind] = useState(''); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const m = (e: MouseEvent) => { if (!ref.current?.contains(e.target as globalThis.Node) && !(e.target as HTMLElement).closest('.rs-menu')) onClose(); }; document.addEventListener('mousedown', m); return () => document.removeEventListener('mousedown', m); }, []);
  const byKey = new Map(cols.map((c) => [c.key, c]));
  const list = view.columns.order.map((k) => byKey.get(k)).filter(Boolean).filter((c) => !find || c!.label.toLowerCase().includes(find.toLowerCase())) as Col[];
  const hidden = new Set(view.columns.hidden);
  const shownCount = view.columns.order.filter((k) => byKey.has(k) && !hidden.has(k)).length;
  return <div className="rs-pop rs-cols" ref={ref} role="dialog" aria-label="Columns">
    <input className="input" type="search" placeholder="Find a column" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find a column" autoFocus />
    <div className="rs-cols-tools">
      <button type="button" className="rs-link" onClick={() => onColumns({ hidden: [] })}>Show all</button>
      <button type="button" className="rs-link" onClick={() => onColumns({ hidden: cols.filter((c) => c.key !== '$reference' && c.key !== '$name').map((c) => c.key) })}>Hide all</button>
      <button type="button" className="rs-link" onClick={onReset}>Reset</button>
    </div>
    <ul>{list.map((c) => <li key={c.key}><label className="ap-check"><input type="checkbox" checked={!hidden.has(c.key)} disabled={!hidden.has(c.key) && shownCount <= 1}
      onChange={(e) => onColumns({ hidden: e.target.checked ? view.columns.hidden.filter((k) => k !== c.key) : [...view.columns.hidden, c.key] })} />
      <span>{c.label}{c.removed && <small className="rs-tag">removed</small>}{c.sensitive && <small className="rs-tag">sensitive</small>}</span></label></li>)}</ul>
    <div className="rs-cols-f">
      <label>Freeze <select className="select" value={view.columns.frozen} onChange={(e) => onColumns({ frozen: Number(e.target.value) })} aria-label="Frozen columns">{[0, 1, 2, 3, 4].map((n) => <option key={n} value={n}>{n === 0 ? 'no column' : `${n} column${n > 1 ? 's' : ''}`}</option>)}</select></label>
      <div className="rs-seg" role="radiogroup" aria-label="Row height" onKeyDown={radioKeys}>{(['comfortable', 'compact'] as const).map((d) => <button key={d} type="button" role="radio" aria-checked={view.density === d} tabIndex={radioTab(view.density === d)} className={view.density === d ? 'on' : ''} onClick={() => onDensity(d)}>{d === 'comfortable' ? 'Comfortable' : 'Compact'}</button>)}</div>
    </div>
  </div>;
}
function ViewsMenu({ saved, current, canShare, dirty, onOpen, onSaveAs, onUpdate, onDelete, onClose }: { saved: Saved[]; current: string; canShare: boolean; dirty: boolean;
  onOpen: (s: Saved | null) => void; onSaveAs: (name: string, shared: boolean) => void; onUpdate: () => void; onDelete: (s: Saved) => void; onClose: () => void }) {
  const [name, setName] = useState(''); const [shared, setShared] = useState(false); const [sure, setSure] = useState(''); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const m = (e: MouseEvent) => { if (!ref.current?.contains(e.target as globalThis.Node) && !(e.target as HTMLElement).closest('.rs-menu')) onClose(); }; document.addEventListener('mousedown', m); return () => document.removeEventListener('mousedown', m); }, []);
  const cur = saved.find((s) => s.id === current);
  return <div className="rs-pop rs-views" ref={ref} role="dialog" aria-label="Views">
    <ul>
      <li><button type="button" className={!current ? 'on' : ''} onClick={() => onOpen(null)}>All responses<small>Default columns, no filter</small></button></li>
      {saved.map((s) => <li key={s.id}><button type="button" className={current === s.id ? 'on' : ''} onClick={() => onOpen(s)}>{s.name}<small>{s.shared ? (s.mine ? 'Shared by you' : 'Shared with the team') : 'Only you'}</small></button>
        {(s.mine || (s.shared && canShare)) && (sure === s.id ? <button type="button" className="rs-link rs-del" onClick={() => onDelete(s)}>Delete?</button>
          : <button type="button" className="rs-x" onClick={() => setSure(s.id)} aria-label={`Delete the view ${s.name}`}><Icon n="x" /></button>)}</li>)}
    </ul>
    {cur && dirty && (cur.mine || (cur.shared && canShare)) && <button type="button" className="btn btn-sm btn-primary rs-upd" onClick={onUpdate}>Save changes to “{cur.name}”</button>}
    <form className="rs-saveas" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onSaveAs(name.trim(), shared); setName(''); } }}>
      <label className="rs-lab" htmlFor="rs-view-name">Save the current filter and columns as a view</label>
      <div className="rs-saveas-row"><input id="rs-view-name" className="input" maxLength={60} placeholder="e.g. Marrakech, 18 to 30" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn btn-sm" disabled={!name.trim()}>Save</button></div>
      {canShare && <label className="ap-check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />Share with everyone who can read these applications</label>}
    </form>
  </div>;
}
