// AFCD Apply → the Export screen of a call's Applicants tab. Left: which applications (quick filters with live counts, then
// conditions on any question of the form). Right: the file (Excel, PDF list or PDF with every application in full), its
// columns, and a live preview of its first rows. It starts from the stage and search the person was looking at.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, post, postDownload } from '../api.ts';
import { Icon, Modal, useToast } from '../ui.tsx';
import { defaultView, errText, GroupEditor, kids, leaves, prune, type Col, type FNode, type Group, type Kind, type Saved } from './Responses.tsx';
import { STAGES as PIPELINE } from './Applicants.tsx';
import { BAR, ELIGIBILITY_STATES, STAGES, type StageDef } from '../../server/modules/apply/stages.ts';
import { StatusBadge } from './badges.tsx';
import { printExport, type PdfData } from './exportPdf.ts';
import './export-studio.css';

type Format = 'xlsx' | 'list' | 'full';
type Preview = { total: number; everyone: number; people: number; status: Record<string, number>; eligibility: Record<string, number>; lang: Record<string, number>; team: { team: number; individual: number };
  groups: { label: string; n: number }[]; columns: { key: string; label: string }[]; rows: { id: string; status: string; eligibility: string; cells: string[] }[] };
type Quick = { statuses: string[]; eligibility: string[]; langs: string[]; team: '' | 'individual' | 'team'; period: 'all' | '7' | '30' | 'dates'; from: string; to: string; min: string; max: string; q: string };

const FORMATS: { k: Format; label: string; help: string; go: string; icon: string }[] = [
  { k: 'xlsx', label: 'Excel workbook', help: 'Summary with charts, then every application', go: 'Download Excel', icon: 'xls' },
  { k: 'list', label: 'PDF list', help: 'One line per application, to print or share', go: 'Create PDF', icon: 'pdf' },
  { k: 'full', label: 'PDF in full', help: 'A page for each application and its answers', go: 'Create PDF', icon: 'pdf' },
];
const LANGS = { en: 'English', fr: 'French', ar: 'Arabic' };
const EMPTY: Quick = { statuses: [], eligibility: [], langs: [], team: '', period: 'all', from: '', to: '', min: '', max: '', q: '' };
const SORTS = [['$submitted:desc', 'Newest first'], ['$submitted:asc', 'Oldest first'], ['$name:asc', 'Name, A to Z'], ['$score:desc', 'Highest score first'], ['$reference:asc', 'Reference']] as const;
const LIST_MAX = 12, PDF_CAP = { list: 2000, full: 300 };
const TEAM: Col = { key: '$team', label: 'Type', kind: 'choice', system: true };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const shift = (n: number, from = new Date()) => { const d = new Date(from); d.setDate(d.getDate() + n); return iso(d); };
const num = (n: number) => n.toLocaleString('en-GB');
const plural = (n: number, w: string) => `${num(n)} ${w}${n === 1 ? '' : 's'}`;

/** The quick filters and the person's own conditions as one filter for the server. */
export function buildFilter(k: Quick, own: Group): { all: FNode[] } {
  const all: FNode[] = [];
  const any = (key: string, v: string[]) => { if (v.length) all.push({ key, op: 'is_any', value: v }); };
  any('$status', k.statuses); any('$eligibility', k.eligibility); any('$lang', k.langs);
  const from = k.period === 'dates' ? k.from : k.period === 'all' ? '' : shift(1 - +k.period), to = k.period === 'dates' ? k.to : '';
  if (from && to) all.push({ key: '$submitted', op: 'between', value: from, value2: to });
  else if (from) all.push({ key: '$submitted', op: 'between', value: from, value2: iso(new Date()) });
  else if (to) all.push({ key: '$submitted', op: 'before', value: shift(1, new Date(`${to}T12:00:00`)) });
  if (k.min !== '') all.push({ key: '$score', op: 'gte', value: Number(k.min) });
  if (k.max !== '') all.push({ key: '$score', op: 'lte', value: Number(k.max) });
  const mine = prune(own);
  if (mine) { if ('all' in mine) all.push(...mine.all); else all.push(mine); }
  return { all };
}

export function ExportStudio({ callId, title, start, onClose }: { callId: string; title: string; start?: { statuses: string[]; eligibility: string; q: string }; onClose: () => void }) {
  const toast = useToast();
  const [cols, setCols] = useState<Col[] | null>(null); const [ops, setOps] = useState<Record<Kind, string[]>>({} as Record<Kind, string[]>);
  const [views, setViews] = useState<Saved[]>([]);
  const [k, setK] = useState<Quick>({ ...EMPTY, statuses: start?.statuses ?? [], eligibility: start?.eligibility ? [start.eligibility] : [], q: start?.q ?? '' });
  const [own, setOwn] = useState<Group>({ all: [] });
  const [format, setFormat] = useState<Format>('xlsx'); const [keysBy, setKeysBy] = useState<Record<Format, string[]>>({ xlsx: [], list: [], full: [] });
  const [split, setSplit] = useState(''); const [sort, setSort] = useState<string>('$submitted:desc'); const [members, setMembers] = useState(true);
  const [tab, setTab] = useState<'preview' | 'columns'>('preview');
  const [data, setData] = useState<Preview | null>(null); const [loading, setLoading] = useState(true); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const seq = useRef(0), store = `afcd-export:${callId}`;
  const quick = (p: Partial<Quick>) => setK((x) => ({ ...x, ...p }));

  useEffect(() => {
    api<{ columns: Col[]; ops: Record<Kind, string[]> }>(`/apply/calls/${callId}/responses/columns`).then((r) => {
      const at = r.columns.findIndex((c) => c.key === '$status'), list = [...r.columns.slice(0, at), TEAM, ...r.columns.slice(at)].filter((c) => !c.sensitive);
      const hidden = new Set(defaultView(r.columns).columns.hidden.filter((x) => !['$email', '$score', '$lang'].includes(x)));
      const every = list.filter((c) => !hidden.has(c.key)).map((c) => c.key);
      const brief = [...list.filter((c) => c.system && !['$lang', '$score'].includes(c.key)).map((c) => c.key), ...list.filter((c) => !c.system && !hidden.has(c.key) && (c.type === 'phone' || c.kind === 'choice' || c.kind === 'number')).slice(0, 3).map((c) => c.key)];
      let by: Record<Format, string[]> = { xlsx: every, list: brief, full: every };
      try { const s = JSON.parse(localStorage.getItem(store) ?? 'null') as { keysBy?: Record<Format, string[]>; format?: Format } | null;
        const ok = new Set(list.map((c) => c.key));
        if (s?.keysBy) by = Object.fromEntries((['xlsx', 'list', 'full'] as Format[]).map((f) => { const v = (s.keysBy![f] ?? []).filter((x) => ok.has(x)); return [f, v.length ? v : by[f]]; })) as Record<Format, string[]>;
        if (s?.format && FORMATS.some((f) => f.k === s.format)) setFormat(s.format);
      } catch { /* no storage: start from the defaults */ }
      setOps(r.ops); setKeysBy(by); setCols(list);
    }).catch((e) => { setErr(errText(e)); setLoading(false); });
    api<Saved[]>(`/apply/calls/${callId}/views`).then(setViews).catch(() => {});
  }, [callId]);

  const keys = keysBy[format];
  const setKeys = (v: string[]) => { const order = (cols ?? []).map((c) => c.key); const next = { ...keysBy, [format]: order.filter((x) => v.includes(x)) }; setKeysBy(next); try { localStorage.setItem(store, JSON.stringify({ keysBy: next, format })); } catch { /* ignore */ } };
  const pickFormat = (f: Format) => { setFormat(f); try { localStorage.setItem(store, JSON.stringify({ keysBy, format: f })); } catch { /* ignore */ } };

  const badDates = k.period === 'dates' && !!k.from && !!k.to && k.from > k.to, badScore = k.min !== '' && k.max !== '' && +k.min > +k.max;
  const filter = useMemo(() => buildFilter(k, own), [k, own]);
  const [sKey, sDir] = sort.split(':');
  const body = { filter, q: k.q.trim(), team: k.team, sort: { key: sKey, dir: sDir }, keys, split, members, format: format === 'xlsx' ? 'xlsx' : 'pdf', layout: format === 'full' ? 'full' : 'list' };
  const sent = JSON.stringify(body);
  useEffect(() => {
    if (!cols || !keys.length || badDates || badScore) return;
    const n = ++seq.current; setLoading(true);
    const h = setTimeout(() => post<Preview>(`/apply/calls/${callId}/export/preview`, body)
      .then((r) => { if (n === seq.current) { setData(r); setErr(''); setLoading(false); } })
      .catch((e) => { if (n === seq.current) { setErr(errText(e)); setLoading(false); } }), 260);
    return () => clearTimeout(h);
  }, [sent, !!cols, badDates, badScore]);

  const f = FORMATS.find((x) => x.k === format)!, total = data?.total ?? 0;
  const cap = format === 'xlsx' ? 5000 : PDF_CAP[format], over = total > cap;
  const ready = !!data && !loading && !err && total > 0 && !over && keys.length > 0 && !badDates && !badScore && !busy;
  const active = [k.statuses.length, k.eligibility.length, k.langs.length, k.team, k.period !== 'all', k.min !== '' || k.max !== '', k.q.trim()].filter(Boolean).length + (prune(own) ? leaves(prune(own)!) : 0);
  const clear = () => { setK(EMPTY); setOwn({ all: [] }); };
  const useView = (id: string) => { const v = views.find((x) => x.id === id); if (!v || !cols) return;
    setK({ ...EMPTY, statuses: PIPELINE.find((s) => s.key === v.config.stage)?.statuses ?? [] }); setOwn(v.config.filter);
    const hide = new Set(v.config.columns.hidden); const shown = v.config.columns.order.filter((x) => !hide.has(x) && cols.some((c) => c.key === x)); if (shown.length) setKeys(shown); };

  async function go() {
    setBusy(true); setErr('');
    try {
      if (format === 'xlsx') { const name = await postDownload(`/apply/calls/${callId}/export`, body); toast(`${name} downloaded: ${plural(total, 'application')}. Keep it private.`); }
      else { const d = await post<PdfData>(`/apply/calls/${callId}/export`, body); await printExport(d); toast('In the print window, choose “Save as PDF”.'); }
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }

  const splits = (cols ?? []).filter((c) => (c.kind === 'choice' || c.kind === 'bool') && c.type !== 'consent');
  const more = Math.max(0, total - (data?.rows.length ?? 0));
  return <Modal wide title={<>Export applications<span className="exs-call" dir="auto">{title}</span></>} onClose={() => !busy && onClose()} footer={<>
    <p className="exs-sum" aria-live="polite">{data ? <><b>{plural(total, 'application')}</b>{total !== data.everyone && ` of ${num(data.everyone)}`} · {plural(keys.length, 'column')}{data.groups.length > 1 && ` · ${data.groups.length} ${format === 'xlsx' ? 'extra sheets' : 'sections'}`}</> : ' '}
      <small>{over ? `${format === 'xlsx' ? 'Excel takes' : 'This PDF takes'} at most ${num(cap)}. Narrow the filter${format === 'xlsx' ? '' : ' or choose Excel'}.` : 'Personal data: keep the file private. This export is recorded in the activity log.'}</small></p>
    <button type="button" className="btn" onClick={onClose} disabled={busy}>Close</button>
    <button type="button" className="btn btn-primary exs-go" onClick={go} disabled={!ready} aria-busy={busy}>{busy ? <><i className="exs-spin" aria-hidden="true" />Preparing…</> : <><Icon n="download" />{f.go}</>}</button></>}>
    <div className="exs">
      <aside className="exs-side" aria-label="Which applications">
        <div className="exs-side-h"><b>Which applications</b>{active > 0 && <button type="button" className="rs-link" onClick={clear}>Clear {active === 1 ? 'filter' : `all ${active}`}</button>}</div>
        <label className="exs-search"><Icon n="search" width={16} height={16} /><input className="input" type="search" value={k.q} onChange={(e) => quick({ q: e.target.value })} placeholder="Search names, emails and answers" aria-label="Search names, emails and answers" /></label>
        {views.length > 0 && <select className="select" value="" onChange={(e) => useView(e.target.value)} aria-label="Start from a saved view"><option value="">Start from a saved view</option>{views.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>}
        <Chips label="Stage" value={k.statuses} onChange={(v) => quick({ statuses: v })} counts={data?.status} options={Object.entries(STAGES as Record<string, StageDef>).map(([key, s]) => [key, s.label, BAR[s.tone]])} />
        <Chips label="Eligibility" value={k.eligibility} onChange={(v) => quick({ eligibility: v })} counts={data?.eligibility} options={Object.entries(ELIGIBILITY_STATES as Record<string, StageDef>).map(([key, s]) => [key, s.label, BAR[s.tone]])} />
        <Chips label="Individuals or teams" value={k.team ? [k.team] : []} onChange={(v) => quick({ team: (v[v.length - 1] ?? '') as Quick['team'] })} counts={data?.team} options={[['individual', 'Individuals'], ['team', 'Teams']]} />
        <Chips label="Language of the form" value={k.langs} onChange={(v) => quick({ langs: v })} counts={data?.lang} options={Object.entries(LANGS)} />
        <fieldset><legend>Submitted</legend>
          <div className="exs-seg">{([['all', 'Any time'], ['7', '7 days'], ['30', '30 days'], ['dates', 'Dates']] as const).map(([v, l]) => <label key={v}><input type="radio" name="exs-period" checked={k.period === v} onChange={() => quick({ period: v })} /><span>{l}</span></label>)}</div>
          {k.period === 'dates' && <div className="exs-two"><label><span>From</span><input className="input" type="date" value={k.from} max={k.to || undefined} onChange={(e) => quick({ from: e.target.value })} /></label><label><span>To</span><input className="input" type="date" value={k.to} min={k.from || undefined} onChange={(e) => quick({ to: e.target.value })} /></label></div>}
          {badDates && <p className="exs-bad" role="alert">The start date is after the end date.</p>}</fieldset>
        <fieldset><legend>Score out of 100</legend>
          <div className="exs-two"><label><span>At least</span><input className="input" type="number" min={0} max={100} value={k.min} onChange={(e) => quick({ min: e.target.value })} /></label><label><span>At most</span><input className="input" type="number" min={0} max={100} value={k.max} onChange={(e) => quick({ max: e.target.value })} /></label></div>
          {badScore && <p className="exs-bad" role="alert">The lowest score is above the highest.</p>}</fieldset>
        <fieldset className="exs-own"><legend>Answers in the form</legend>
          {cols && (kids(own).length ? <GroupEditor cols={cols.filter((c) => c.key !== '$team')} ops={ops} group={own} depth={1} onChange={setOwn} />
            : <button type="button" className="btn exs-add" onClick={() => { const c = cols.find((x) => !x.system) ?? cols[0]; setOwn({ all: [{ key: c.key, op: ops[c.kind]?.[0] ?? 'is' }] }); }}><Icon n="plus" />Filter by a question</button>)}</fieldset>
      </aside>

      <section className="exs-main" aria-label="The file">
        <div className="exs-formats" role="radiogroup" aria-label="File">{FORMATS.map((x) => <label key={x.k} className="exs-format"><input type="radio" name="exs-format" checked={format === x.k} onChange={() => pickFormat(x.k)} /><FileMark kind={x.icon} full={x.k === 'full'} /><span><b>{x.label}</b><small>{x.help}</small></span></label>)}</div>
        <div className="exs-opts">
          <label><span>Order</span><select className="select" value={sort} onChange={(e) => setSort(e.target.value)}>{SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label><span>{format === 'xlsx' ? 'Add a sheet for each' : 'Group by'}</span><select className="select" value={split} onChange={(e) => setSplit(e.target.value)}><option value="">{format === 'xlsx' ? 'No extra sheets' : 'No groups'}</option>{splits.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
          {(data?.people ?? 0) > total && format !== 'list' && <label className="exs-check"><input type="checkbox" checked={members} onChange={(e) => setMembers(e.target.checked)} /><span>Include team members</span></label>}
        </div>
        <div className="exs-tabs"><div className="rs-switch" role="group" aria-label="Show">{([['preview', 'Preview'], ['columns', `Columns (${keys.length})`]] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={tab === v} className={tab === v ? 'on' : ''} onClick={() => setTab(v)}>{l}</button>)}</div>
          {format === 'list' && keys.length > LIST_MAX && <span className="exs-tip">{keys.length} columns print very small. {LIST_MAX} or fewer read best.</span>}</div>
        {tab === 'columns' && cols ? <Columns cols={cols} value={keys} onChange={setKeys} />
          : <div className={`exs-prev${loading ? ' busy' : ''}`} aria-busy={loading}>
            {err ? <p className="exs-empty" role="alert">{err}</p> : !keys.length ? <p className="exs-empty">Choose at least one column.</p> : data && !total ? <div className="exs-empty"><b>No application matches</b>{active > 0 && <button type="button" className="btn" onClick={clear}>Clear the filter</button>}</div>
              : data && <><table><thead><tr>{data.columns.map((c) => <th key={c.key} dir="auto">{c.label}</th>)}</tr></thead>
                <tbody>{data.rows.map((r) => <tr key={r.id}>{data.columns.map((c, i) => <td key={c.key} dir="auto" className={c.key === '$name' ? 'nm' : undefined}>{c.key === '$status' ? <StatusBadge category="stage" status={r.status} title="" /> : c.key === '$eligibility' ? <StatusBadge category="eligibility" status={r.eligibility} title="" /> : <span className="tx">{r.cells[i]}</span>}</td>)}</tr>)}</tbody></table>
                {more > 0 && <p className="exs-more">and {num(more)} more in the file</p>}</>}
          </div>}
      </section>
    </div>
  </Modal>;
}

/** One quick filter: a chip per choice, with how many applications it gives. */
function Chips({ label, options, value, counts, onChange }: { label: string; options: (readonly [string, string, string?])[]; value: string[]; counts?: Record<string, number>; onChange: (v: string[]) => void }) {
  return <fieldset><legend>{label}</legend><div className="exs-chips">{options.map(([key, l, colour]) => { const on = value.includes(key), n = counts?.[key] ?? 0;
    return <button key={key} type="button" aria-pressed={on} className={`${on ? 'on' : ''}${counts && !n ? ' none' : ''}`} onClick={() => onChange(on ? value.filter((x) => x !== key) : [...value, key])}>{colour && <i style={{ background: colour }} aria-hidden="true" />}{l}<em>{counts ? num(n) : ''}</em></button>; })}</div></fieldset>;
}

function Columns({ cols, value, onChange }: { cols: Col[]; value: string[]; onChange: (v: string[]) => void }) {
  const on = new Set(value);
  const pages = useMemo(() => { const m = new Map<string, Col[]>(); for (const c of cols) { const g = c.system ? 'Application' : c.removed ? 'Removed from the form' : c.page || 'Form'; m.set(g, [...(m.get(g) ?? []), c]); } return [...m]; }, [cols]);
  const sys = cols.filter((c) => c.system).map((c) => c.key);
  const sets: [string, string[]][] = [['Everything', cols.map((c) => c.key)], ['Essentials', sys], ['Contact list', ['$reference', '$name', '$email', ...cols.filter((c) => c.type === 'phone').map((c) => c.key)]]];
  const row = (head: ReactNode, xs: Col[], g: string) => <fieldset key={g}><legend>{head}</legend>{xs.map((c) => <label key={c.key} className="exs-col"><input type="checkbox" checked={on.has(c.key)} onChange={(e) => onChange(e.target.checked ? [...value, c.key] : value.filter((x) => x !== c.key))} /><span dir="auto">{c.label}</span></label>)}</fieldset>;
  return <div className="exs-cols"><div className="exs-sets"><span>Quick choice</span>{sets.map(([l, v]) => <button key={l} type="button" className="btn btn-sm" onClick={() => onChange(v)}>{l}</button>)}</div>
    <div className="exs-pages">{pages.map(([g, xs]) => { const all = xs.every((c) => on.has(c.key)), ks = xs.map((c) => c.key);
      return row(<><span dir="auto">{g}</span><button type="button" className="rs-link" onClick={() => onChange(all ? value.filter((x) => !ks.includes(x)) : [...new Set([...value, ...ks])])}>{all ? 'None' : 'All'}</button></>, xs, g); })}</div>
    <p className="rs-hint">Questions marked sensitive in the form are never exported.</p></div>;
}

function FileMark({ kind, full }: { kind: string; full: boolean }) {
  return <svg className={`exs-mark ${kind}`} width="28" height="34" viewBox="0 0 30 36" aria-hidden="true"><path d="M4 0h15l11 11v21a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4Z" fill="currentColor" /><path d="M19 0l11 11h-8a3 3 0 0 1-3-3V0Z" fill="#fff" opacity=".4" />
    <path d={kind === 'xls' ? 'M8 17h14v11H8zM8 22.5h14M15 17v11' : full ? 'M8 17h7M8 22h14M8 27h14' : 'M8 18h14M8 23h14M8 28h14'} fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" /></svg>;
}
