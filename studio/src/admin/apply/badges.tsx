// AFCD Apply status badges: one component, three independent meanings that are never merged:
// the application's stage, its eligibility, and its final decision; plus the delivery state of an email.
// Colour is a hint only: every badge carries its label (and a shape), and the colours live in tokens (badges.css).
import './badges.css';
import { DECISIONS, ELIGIBILITY_STATES, STAGES, stageLabel, type StageDef, type Tone } from '../../server/modules/apply/stages.ts';

type Def = StageDef;

export const STAGE: Record<string, Def> = STAGES;
export const ELIGIBILITY: Record<string, Def> = ELIGIBILITY_STATES;
export const DECISION: Record<string, Def> = DECISIONS;
// "sent" means the email server accepted it: we have no delivery receipts, so nothing is ever shown as "Delivered"
export const EMAIL: Record<string, Def> = {
  queued: { label: 'Queued', tone: 'blue', icon: 'clock' },
  sending: { label: 'Sending', tone: 'violet', icon: 'send' },
  sent: { label: 'Accepted by the email server', tone: 'blue', icon: 'send' },
  failed: { label: 'Failed', tone: 'red', icon: 'alert' },
  cancelled: { label: 'Cancelled', tone: 'neutral', icon: 'x' },
};
const SETS = { stage: STAGE, eligibility: ELIGIBILITY, decision: DECISION, email: EMAIL };
const ICON: Record<StageDef['icon'], string> = {
  dot: '', check: 'm5 12 4 4 10-10', x: 'M7 7l10 10M17 7 7 17', clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  pause: 'M9 7v10M15 7v10', send: 'M4 12 20 4l-8 16-2-6-6-2z', alert: 'M12 8v5M12 16.5v.5M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
};

export function StatusBadge({ category, status, size = 'md', showIcon = true, title, label }: { category: keyof typeof SETS; status: string; size?: 'sm' | 'md'; showIcon?: boolean; title?: string; label?: string }) {
  const d = SETS[category][status] ?? { label: status, tone: 'neutral' as Tone, icon: 'dot' as const } as Def;
  const kind = { stage: 'Stage', eligibility: 'Eligibility', decision: 'Decision', email: 'Email' }[category];
  return <span className={`stb stb-${d.tone} stb-${size}`} title={title ?? `${kind}: ${d.label}`} /* title="": no hover label, e.g. in a menu where it covers the next row */>
    {showIcon && (d.icon === 'dot' ? <i className="stb-dot" aria-hidden="true" /> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON[d.icon]} /></svg>)}
    <span>{label ?? d.label}</span></span>;
}
export { stageLabel };
