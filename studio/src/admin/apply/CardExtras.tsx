// AFCD Apply → extras on each question card of a call's Analytics: copy or download the chart as an image (drawn from the
// numbers, so it is crisp in slides and reports), split the answers by another question (stacked bars), and read the
// written answers to a text question in a side panel (for people who may read applications; newest first, searchable).
import { useEffect, useRef, useState } from 'react';
import { post, ApiError } from '../api.ts';
import { Icon, Link, useToast } from '../ui.tsx';
import { colourOf } from './Pie.tsx';

type Leaf = { key: string; op: string; value?: unknown; value2?: unknown };
export type ChartType = 'bars' | 'pie' | 'numbers';
const TYPE: Record<ChartType, string> = { bars: 'Bars', pie: 'Pie', numbers: 'Numbers only' };
export type Filter = { all: Leaf[] };
type Bucket = { value: string; label: string; n: number };
export type CardQ = { key: string; label: string; kind: string; type?: string; answered: number; missing: number; chart: string;
  buckets?: Bucket[]; multi?: boolean; top?: { value: string; n: number }[]; bins?: { from: number; to: number; n: number }[]; months?: { month: string; n: number }[] };
const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 1000) / 10}%` : '');

// ---------------------------------------------------------------- the chart as a PNG
function rowsOf(q: CardQ): { label: string; n: number }[] {
  if (q.chart === 'bars') return (q.buckets ?? []).map((b) => ({ label: b.label, n: b.n }));
  if (q.chart === 'top') return (q.top ?? []).map((t) => ({ label: t.value, n: t.n }));
  if (q.chart === 'histogram') return (q.bins ?? []).map((b) => ({ label: b.from === b.to ? String(b.from) : `${b.from}–${b.to}`, n: b.n }));
  if (q.chart === 'months') return (q.months ?? []).map((m) => ({ label: new Date(`${m.month}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }), n: m.n }));
  return [];
}
export const imageable = (q: CardQ) => rowsOf(q).length > 0;

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number) {
  const words = text.split(/\s+/), lines: string[] = []; let cur = '';
  for (const w of words) { const t = cur ? `${cur} ${w}` : w; if (ctx.measureText(t).width > max && cur) { lines.push(cur); cur = w; } else cur = t; }
  if (cur) lines.push(cur);
  return lines.slice(0, 3);
}
/** Draws the card's chart on a canvas: title, number of answers, then a pie with its legend or one bar per value. */
export async function chartPng(q: CardQ, mode: 'pie' | 'bars', subtitle: string): Promise<Blob> {
  const rows = rowsOf(q), W = 1200, PAD = 56, S = 2;
  const pie = mode === 'pie' && q.chart === 'bars' && !q.multi;
  const of = q.chart === 'bars' || q.chart === 'top' ? q.answered : rows.reduce((s, r) => s + r.n, 0);
  const c = document.createElement('canvas'), ctx = c.getContext('2d')!;
  ctx.font = '600 34px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
  const title = wrap(ctx, q.label, W - PAD * 2);
  const head = PAD + title.length * 44 + 44;
  const body = pie ? Math.max(420, rows.length * 48 + 40) : rows.length * 54 + 20;
  const H = head + body + PAD + 30;
  c.width = W * S; c.height = H * S; ctx.scale(S, S);
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#1c1917'; ctx.font = '600 34px -apple-system, "Segoe UI", Roboto, Arial, sans-serif'; ctx.textBaseline = 'top';
  title.forEach((l, i) => ctx.fillText(l, PAD, PAD + i * 44));
  ctx.fillStyle = '#57534e'; ctx.font = '22px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
  ctx.fillText(`${q.answered.toLocaleString('en-GB')} answer${q.answered === 1 ? '' : 's'}${subtitle ? ` · ${subtitle}` : ''}`, PAD, PAD + title.length * 44 + 6);
  const top = head + 10;
  if (pie) {
    const total = rows.reduce((s, r) => s + r.n, 0) || 1, cx = PAD + 190, cy = top + 200, R = 190; let a = -Math.PI / 2;
    rows.forEach((r, i) => { if (!r.n) return; const a1 = a + (r.n / total) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a, a1); ctx.closePath(); ctx.fillStyle = colourOf(i); ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
      const share = r.n / total; if (share >= 0.06) { const m = (a + a1) / 2; ctx.fillStyle = '#fff'; ctx.font = '600 22px -apple-system, "Segoe UI", Roboto, Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(pct(r.n, total), cx + Math.cos(m) * R * 0.62, cy + Math.sin(m) * R * 0.62); ctx.textAlign = 'left'; ctx.textBaseline = 'top'; }
      a = a1; });
    const lx = PAD + 440;
    rows.forEach((r, i) => { const y = top + 20 + i * 48; ctx.fillStyle = colourOf(i); ctx.beginPath(); ctx.arc(lx + 10, y + 14, 10, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#1c1917'; ctx.font = '24px -apple-system, "Segoe UI", Roboto, Arial, sans-serif'; ctx.fillText(r.label.length > 40 ? `${r.label.slice(0, 39)}…` : r.label, lx + 32, y);
      ctx.textAlign = 'right'; ctx.font = '600 24px -apple-system, "Segoe UI", Roboto, Arial, sans-serif'; ctx.fillText(String(r.n), W - PAD - 100, y); ctx.fillStyle = '#78716c'; ctx.font = '22px -apple-system, "Segoe UI", Roboto, Arial, sans-serif'; ctx.fillText(pct(r.n, of), W - PAD, y + 1); ctx.textAlign = 'left'; });
  } else {
    const max = Math.max(1, ...rows.map((r) => r.n)), lw = 330, bx = PAD + lw + 16, bw = W - PAD * 2 - lw - 16 - 170;
    rows.forEach((r, i) => { const y = top + i * 54;
      ctx.fillStyle = '#1c1917'; ctx.font = '24px -apple-system, "Segoe UI", Roboto, Arial, sans-serif'; ctx.fillText(r.label.length > 26 ? `${r.label.slice(0, 25)}…` : r.label, PAD, y + 6);
      ctx.fillStyle = '#f0efed'; ctx.beginPath(); ctx.roundRect(bx, y + 8, bw, 22, 11); ctx.fill();
      ctx.fillStyle = q.chart === 'histogram' || q.chart === 'months' ? '#3B6FD4' : colourOf(i); ctx.beginPath(); ctx.roundRect(bx, y + 8, Math.max(4, (r.n / max) * bw), 22, 11); ctx.fill();
      ctx.textAlign = 'right'; ctx.fillStyle = '#1c1917'; ctx.font = '600 24px -apple-system, "Segoe UI", Roboto, Arial, sans-serif'; ctx.fillText(String(r.n), W - PAD - 90, y + 6);
      ctx.fillStyle = '#78716c'; ctx.font = '22px -apple-system, "Segoe UI", Roboto, Arial, sans-serif'; ctx.fillText(pct(r.n, of), W - PAD, y + 7); ctx.textAlign = 'left'; });
  }
  ctx.fillStyle = '#a8a29e'; ctx.font = '18px -apple-system, "Segoe UI", Roboto, Arial, sans-serif'; ctx.fillText(`AFCD Studio · ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`, PAD, H - PAD + 4);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not draw the chart.'))), 'image/png'));
}

// ---------------------------------------------------------------- the card's menu
export function CardMenu({ q, mode, subtitle, splitOptions, split, onSplit, onRead, types = [], type, onType }: {
  q: CardQ; mode: 'pie' | 'bars'; subtitle: string; splitOptions: { key: string; label: string }[]; split: string | null; onSplit: (key: string | null) => void; onRead?: () => void;
  /** the chart types this card can take, and which one it has */ types?: ChartType[]; type?: ChartType; onType?: (t: ChartType) => void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false); const [pick, setPick] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const m = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) { setOpen(false); setPick(false); } }; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); setPick(false); } };
    document.addEventListener('mousedown', m); document.addEventListener('keydown', k); return () => { document.removeEventListener('mousedown', m); document.removeEventListener('keydown', k); }; }, [open]);
  const name = `${q.label.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'chart'}.png`;
  async function copy() {
    setOpen(false);
    try { const blob = await chartPng(q, mode, subtitle); await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); toast('Chart copied. Paste it into a document or slides.'); }
    catch { toast('Your browser did not allow copying images: use Download instead.', true); }
  }
  async function download() {
    setOpen(false);
    try { const blob = await chartPng(q, mode, subtitle); const u = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = u; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); }
    catch (e) { toast(errText(e), true); }
  }
  const canImg = imageable(q);
  if (!canImg && !splitOptions.length && !onRead && !types.length) return null;
  return <div className="cx-menu" ref={ref}>
    <button type="button" className="cx-dots" aria-label={`More for ${q.label}`} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen((v) => !v); setPick(false); }}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg></button>
    {open && <div className="cx-pop" role="menu">
      {!pick ? <>
        {canImg && types.map((t) => <button key={t} type="button" role="menuitemradio" aria-checked={type === t} className={type === t ? 'on' : ''} onClick={() => { onType?.(t); setOpen(false); }}>{TYPE[t]}{type === t && <Icon n="check" width={14} height={14} />}</button>)}
        {canImg && types.length > 0 && <hr />}
        {canImg && <button type="button" role="menuitem" onClick={copy}><Icon n="layers" width={15} height={15} />Copy chart as image</button>}
        {canImg && <button type="button" role="menuitem" onClick={download}><Icon n="upload" width={15} height={15} style={{ transform: 'rotate(180deg)' }} />Download PNG</button>}
        {splitOptions.length > 0 && (split ? <button type="button" role="menuitem" onClick={() => { onSplit(null); setOpen(false); }}><Icon n="x" width={15} height={15} />Stop splitting</button>
          : <button type="button" role="menuitem" onClick={() => setPick(true)}><Icon n="dash" width={15} height={15} />Split by another question…</button>)}
        {onRead && <button type="button" role="menuitem" onClick={() => { setOpen(false); onRead(); }}><Icon n="eye" width={15} height={15} />Read the answers</button>}
      </> : <><div className="cx-pick-h">Split “{q.label}” by</div>
        {splitOptions.map((o) => <button key={o.key} type="button" role="menuitem" onClick={() => { onSplit(o.key); setOpen(false); setPick(false); }}>{o.label}</button>)}</>}
    </div>}
  </div>;
}

// ---------------------------------------------------------------- split by another question
type Cross = { a: { key: string; label: string; values: { value: string; label: string }[] }; b: { key: string; label: string; values: { value: string; label: string }[] }; cells: { a: string; b: string; n: number }[] };
export function CrossView({ callId, filter, a, b }: { callId: string; filter: Filter; a: string; b: string }) {
  const [d, setD] = useState<Cross | null>(null); const [err, setErr] = useState('');
  useEffect(() => { setErr(''); post<Cross>(`/apply/calls/${callId}/analytics/cross`, { filter, a, b }).then(setD).catch((e) => setErr(errText(e))); }, [callId, a, b, JSON.stringify(filter)]);
  if (err) return <p className="notice n-warn" style={{ margin: 0 }}>{err}</p>;
  if (!d) return <div className="skeleton" style={{ height: 120 }} />;
  const n = (x: string, y: string) => d.cells.find((c) => c.a === x && c.b === y)?.n ?? 0;
  const rows = d.a.values.map((x) => ({ ...x, total: d.b.values.reduce((s, y) => s + n(x.value, y.value), 0) })).filter((r) => r.total > 0);
  return <div className="cx">
    <p className="cx-sub">Split by <b>{d.b.label}</b>. Each bar is 100% of the people who gave that answer.</p>
    {!rows.length ? <p className="muted">No application answers both questions.</p> : <ul className="cx-rows">{rows.map((r) => <li key={r.value}>
      <span className="cx-l">{r.label}<small>{r.total}</small></span>
      <span className="cx-bar" role="img" aria-label={`${r.label}: ${d.b.values.map((y) => `${y.label} ${n(r.value, y.value)}`).join(', ')}`}>
        {d.b.values.map((y, i) => { const k = n(r.value, y.value); return k ? <i key={y.value} style={{ flexGrow: k, background: colourOf(i) }} title={`${y.label}: ${k} (${pct(k, r.total)})`}>{k / r.total >= 0.12 ? pct(k, r.total) : ''}</i> : null; })}</span></li>)}</ul>}
    <ul className="pie-legend cx-legend">{d.b.values.map((y, i) => <li key={y.value}><span><i style={{ background: colourOf(i) }} aria-hidden="true" />{y.label}</span></li>)}</ul>
  </div>;
}

// ---------------------------------------------------------------- written answers
type Answers = { key: string; label: string; total: number; offset: number; rows: { id: string; reference: string; lang: string; text: string; submittedAt: string }[] };
const LANGS: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
/** "AFCD-2026-002-0015" → "Application 15". */
const nth = (ref: string) => { const m = /(\d+)$/.exec(ref); return m ? `Application ${Number(m[1])}` : ref; };
/** The written answers to one question, with the previous and next questions a click away. */
export function AnswersPanel({ callId, filter, filtered, list, at, onAt, onClose }: { callId: string; filter: Filter; filtered: boolean; list: { key: string; label: string }[]; at: string; onAt: (key: string) => void; onClose: () => void }) {
  const [rows, setRows] = useState<Answers['rows']>([]); const [total, setTotal] = useState<number | null>(null);
  const [search, setSearch] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const seq = useRef(0), end = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null);
  const i = list.findIndex((q) => q.key === at), q = list[i];
  const load = (offset: number) => {
    const n = ++seq.current; setBusy(true); setErr('');
    post<Answers>(`/apply/calls/${callId}/analytics/answers`, { filter, key: at, offset, search }).then((r) => {
      if (n !== seq.current) return;
      setTotal(r.total); setBusy(false);
      setRows((x) => (offset ? [...x, ...r.rows.filter((y) => !x.some((z) => z.id === y.id))] : r.rows));
    }).catch((e) => { if (n === seq.current) { setErr(errText(e)); setBusy(false); } });
  };
  useEffect(() => { seq.current++; setBusy(true); const t = setTimeout(() => { box.current?.scrollTo(0, 0); load(0); }, rows.length ? 200 : 0); return () => clearTimeout(t); }, [at, search]);
  const go = (d: number) => { setRows([]); setTotal(null); setSearch(''); onAt(list[(i + d + list.length) % list.length].key); };
  // more answers load as the end comes into view
  useEffect(() => {
    const el = end.current; if (!el || busy || err || total === null || rows.length >= total) return;
    const io = new IntersectionObserver((x) => { if (x[0].isIntersecting) load(rows.length); }, { root: box.current, rootMargin: '300px' });
    io.observe(el); return () => io.disconnect();
  }, [rows.length, total, busy, err]);
  // keyboard: Escape closes, Tab stays inside, focus goes back where it was; the page behind stays still
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null, flow = document.body.style.overflow;
    panel.current?.focus(); document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = flow; back?.focus?.(); };
  }, []);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab') return;
    const f = [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input')]; const first = f[0], last = f.at(-1);
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { e.preventDefault(); last?.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
  };
  if (!q) return null;
  return <>
    <div className="cax-veil" onMouseDown={onClose} aria-hidden="true" />
    <section ref={panel} className="cax-panel" role="dialog" aria-modal="true" aria-label={`Answers: ${q.label}`} tabIndex={-1} onKeyDown={onKey}>
      <header>
        <div className="cax-ph"><div><h2 dir="auto">{q.label}</h2><p aria-live="polite">{total === null ? ' ' : `${total.toLocaleString('en-GB')} answer${total === 1 ? '' : 's'}${search ? ' found' : ''}${filtered ? ', filtered' : ''}`}</p></div>
          <button type="button" className="btn icon-btn" aria-label="Close" onClick={onClose}><Icon n="x" /></button></div>
        <div className="cax-pt"><label className="search"><Icon n="search" /><span className="sr-only">Search these answers</span><input className="input" type="search" dir="auto" placeholder="Search answers" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
          {list.length > 1 && <><button type="button" className="btn icon-btn" aria-label="Previous question" onClick={() => go(-1)}><Icon n="chev" style={{ transform: 'rotate(180deg)' }} /></button><span>{i + 1} of {list.length}</span><button type="button" className="btn icon-btn" aria-label="Next question" onClick={() => go(1)}><Icon n="chev" /></button></>}</div>
      </header>
      <div className="cax-pb" ref={box}>
        {err && <div className="notice n-warn" role="alert" style={{ marginTop: 16 }}><div>{err}</div></div>}
        {rows.map((r) => <article key={r.id}><div><span><b>{nth(r.reference)}</b> · {LANGS[r.lang] ?? r.lang}</span><Link to={`/studio/apply/calls/${callId}/applicants?view=pipeline&app=${r.id}`}>Open application</Link></div><p dir="auto">{r.text}</p></article>)}
        {busy ? <div className="skeleton" style={{ height: 80, marginTop: 18 }} /> : !rows.length && !err && <p>{search ? 'No answer matches.' : 'No answer yet.'}</p>}
        <div ref={end} />
      </div>
    </section></>;
}
