// AFCD Apply → a pie chart for one question (yes/no, one choice), like Google Forms: coloured slices with their share
// and a legend with counts. The legend rows are the buttons (keyboard and screen readers); the slices answer the mouse
// too. Picking a value filters every chart; the other slices fade.
import { useState } from 'react';
import { radioKeys, radioTab } from '../focus.ts';

/** Distinct colours that read on white and in print, in the order Google Forms uses (blue, red, orange, green, purple…). */
export const SERIES = ['#3B6FD4', '#D2492A', '#E8951C', '#2F9E44', '#8E3FB3', '#1597B5', '#D6457E', '#7A9A1E', '#B85C1C', '#5A5FD6', '#0F8A7E', '#9A7B12'];
export const colourOf = (i: number) => SERIES[i % SERIES.length];

type Slice = { value: string; label: string; n: number };
const pct = (n: number, of: number) => (of ? `${(Math.round((n / of) * 1000) / 10).toLocaleString('en-GB')}%` : '—');

function arc(cx: number, cy: number, r: number, a0: number, a1: number) {
  const p = (a: number) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const [x0, y0] = p(a0), [x1, y1] = p(a1);
  return `M${cx},${cy} L${x0.toFixed(2)},${y0.toFixed(2)} A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)} Z`;
}

export function Pie({ rows, of, on, pick, title }: { rows: Slice[]; of: number; on: (v: string) => boolean; pick: (v: string) => void; title: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const total = rows.reduce((s, r) => s + r.n, 0);
  if (!total) return <p className="muted">No answer yet.</p>;
  const any = rows.some((r) => on(r.value));
  let a = 0;
  const slices = rows.map((r, i) => { const a0 = a; a += (r.n / total) * Math.PI * 2; return { ...r, i, a0, a1: a }; }).filter((s) => s.n > 0);
  const dim = (v: string) => (hover ? hover !== v : any && !on(v));
  return <div className="pie">
    <svg viewBox="0 0 200 200" className="pie-svg" role="img" aria-label={`${title}: ${rows.filter((r) => r.n).map((r) => `${r.label} ${pct(r.n, of)}`).join(', ')}`}>
      {slices.map((s) => {
        const mid = (s.a0 + s.a1) / 2, share = s.n / total;
        return <g key={s.value} className={`pie-s${dim(s.value) ? ' dim' : ''}${on(s.value) ? ' on' : ''}`} onClick={() => pick(s.value)} onMouseEnter={() => setHover(s.value)} onMouseLeave={() => setHover(null)}>
          {slices.length === 1 ? <circle cx="100" cy="100" r="92" fill={colourOf(s.i)} /> : <path d={arc(100, 100, 92, s.a0, s.a1)} fill={colourOf(s.i)} />}
          {share >= 0.06 && <text x={100 + 58 * Math.sin(mid)} y={100 - 58 * Math.cos(mid)} dy="0.35em" textAnchor="middle">{pct(s.n, total)}</text>}
          <title>{`${s.label}: ${s.n} (${pct(s.n, of)})`}</title>
        </g>;
      })}
    </svg>
    <ul className="pie-legend">{rows.map((r, i) => <li key={r.value}>
      <button type="button" className={`${on(r.value) ? 'on' : ''}${dim(r.value) ? ' dim' : ''}`} aria-pressed={on(r.value)} onClick={() => pick(r.value)}
        onMouseEnter={() => setHover(r.value)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(r.value)} onBlur={() => setHover(null)} title={`Filter by “${r.label}”`}>
        <i style={{ background: colourOf(i) }} aria-hidden="true" /><span>{r.label}</span><b>{r.n}</b><small>{pct(r.n, of)}</small></button></li>)}</ul>
  </div>;
}

/** Pie or bars, for one card. */
export function ChartSwitch({ mode, set, label }: { mode: 'pie' | 'bars'; set: (m: 'pie' | 'bars') => void; label: string }) {
  return <div className="pie-switch" role="radiogroup" aria-label={`Chart for ${label}`} onKeyDown={radioKeys}>
    {(['pie', 'bars'] as const).map((m) => <button key={m} type="button" role="radio" aria-checked={mode === m} tabIndex={radioTab(mode === m)} className={mode === m ? 'on' : ''} onClick={() => set(m)} title={m === 'pie' ? 'Pie chart' : 'Bar chart'}>
      {m === 'pie' ? <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5A6.5 6.5 0 1 0 14.5 8H8z" /><path d="M9.5 0.8v5.7h5.7A6.5 6.5 0 0 0 9.5.8z" /></svg>
        : <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="11" height="2.6" rx="1" /><rect x="1.5" y="6.7" width="7" height="2.6" rx="1" /><rect x="1.5" y="10.9" width="13" height="2.6" rx="1" /></svg>}
      <span className="sr-only">{m === 'pie' ? 'Pie' : 'Bars'}</span></button>)}
  </div>;
}
