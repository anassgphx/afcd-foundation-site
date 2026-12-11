// AFCD Apply design kit: the coloured stat cards, icon chips and empty states every Applications page shares
// (first drawn for the Overview). Styles in kit.css.
import type { ReactNode } from 'react';
import { Icon, Link } from '../ui.tsx';
import './kit.css';

/** Colour families: tinted background + same-hue text, all AA on their tint and on white. */
export type Tone = 'info' | 'warn' | 'violet' | 'ok' | 'bad' | 'teal' | 'neutral';
/** The tone of each call status, as on the Overview. */
export const CALL_TONE: Record<string, Tone> = {
  draft: 'neutral', in_review: 'info', changes_requested: 'warn', approved: 'violet', scheduled: 'violet', open: 'ok', paused: 'warn',
  closed: 'teal', under_evaluation: 'teal', completed: 'neutral', archived: 'neutral',
};

export type StatProps = {
  label: string; n: ReactNode; sub?: ReactNode; tone: Tone; icon: string;
  /** a link, or a button (with `on` for the selected filter) */
  to?: string; onClick?: () => void; on?: boolean;
  /** 0–100: a thin bar under the number */
  meter?: number;
};

/** One stat card: tone bar on top, icon chip and label, the number, an optional meter and a line of context. */
export function Stat({ label, n, sub, tone, icon, to, onClick, on, meter }: StatProps) {
  const zero = n === 0 || n === '0';
  const cls = `apo-kpi apo-t-${tone}${on ? ' on' : ''}${zero ? ' is-zero' : ''}`;
  const body = <>
    <span className="apo-kpi-top"><span className="apo-ico"><Icon n={icon} /></span><span className="apo-kpi-l">{label}</span></span>
    <b>{n}</b>
    {meter !== undefined && <span className="apo-meter" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, meter))}%` }} /></span>}
    {sub !== undefined && sub !== '' && <small>{sub}</small>}
  </>;
  if (to) return <Link to={to} className={cls}>{body}</Link>;
  if (onClick) return <button type="button" className={cls} aria-pressed={on} onClick={onClick}>{body}</button>;
  return <div className={cls}>{body}</div>;
}

/** A row of stat cards that reflows without leaving a half-empty row (4 → 2 × 2, 5 → 2 + 3). */
export function Stats({ items, label }: { items: (StatProps & { key?: string })[]; label?: string }) {
  return <div className="apk-stats-w"><ul className="apk-stats" data-n={items.length} style={{ '--n': items.length } as React.CSSProperties} aria-label={label}>
    {items.map((s) => <li key={s.key ?? s.label}><Stat {...s} /></li>)}</ul></div>;
}

/** An empty state with a tinted icon chip. */
export function Empty({ icon, tone = 'neutral', title, children, action }: { icon: string; tone?: Tone; title: string; children?: ReactNode; action?: ReactNode }) {
  return <section className="card apk-empty"><span className={`apo-ico apo-t-${tone}`}><Icon n={icon} /></span><div><b>{title}</b>{children && <p>{children}</p>}</div>{action}</section>;
}

/** The one thing that needs attention on a page: a tinted strip with an icon, a line in bold, a sentence, one action. */
export function Attention({ tone, icon, title, children, action }: { tone: Tone; icon: string; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return <div className={`cw-next apo-t-${tone}`} role="status">
    <span className="cw-next-i" aria-hidden="true"><Icon n={icon} /></span>
    <span className="cw-next-t"><b>{title}</b>{children && <span>{children}</span>}</span>
    {action}
  </div>;
}

/** A status badge's colour (stages.ts) as a kit tone. */
const BADGE_TONE: Record<string, Tone> = { blue: 'info', amber: 'warn', green: 'ok', red: 'bad', teal: 'teal', violet: 'violet', neutral: 'neutral', dark: 'neutral' };
export const toneOf = (badgeTone: string | undefined): Tone => BADGE_TONE[badgeTone ?? ''] ?? 'neutral';

/** A card title with a tinted icon chip in front. */
export function ChipTitle({ icon, tone, children, as: H = 'h3' }: { icon: string; tone: Tone; children: ReactNode; as?: 'h2' | 'h3' }) {
  return <H className="apk-ct"><span className={`apo-ico sm apo-t-${tone}`}><Icon n={icon} /></span>{children}</H>;
}

/** The small square in front of a call's title when it has no picture: tinted by the call's status. */
export const thumbTone = (status: string) => `apk-thumb apo-t-${CALL_TONE[status] ?? 'neutral'}`;
