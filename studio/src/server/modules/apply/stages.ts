// AFCD Apply: the one definition of an application's stage, eligibility and decision names and colours.
// Studio (badges, tables, analytics), the server (filters, audit lines) and the Excel export all read it from here.
// Names are Studio's, also used in emails already sent; colours follow the brief: In review blue, Shortlisted
// purple, Selected green, Waitlisted amber, Not selected red, Withdrawn dark grey.

/** A colour family. Badges use a tinted background with dark text of the same hue; charts use `BAR`. */
export type Tone = 'neutral' | 'teal' | 'blue' | 'violet' | 'amber' | 'green' | 'red' | 'dark';
export type Icon = 'dot' | 'check' | 'x' | 'clock' | 'pause' | 'send' | 'alert';
export type StageDef = { label: string; tone: Tone; icon: Icon };

/** In pipeline order. */
export const STAGES = {
  submitted: { label: 'New', tone: 'neutral', icon: 'dot' },
  eligibility_review: { label: 'Eligibility screening', tone: 'teal', icon: 'clock' },
  under_evaluation: { label: 'In review', tone: 'blue', icon: 'clock' },
  shortlisted: { label: 'Shortlisted', tone: 'violet', icon: 'dot' },
  interview: { label: 'Interview', tone: 'violet', icon: 'dot' },
  selected: { label: 'Selected', tone: 'green', icon: 'check' },
  waitlisted: { label: 'Waitlisted', tone: 'amber', icon: 'pause' },
  not_selected: { label: 'Not selected', tone: 'red', icon: 'x' },
  withdrawn: { label: 'Withdrawn', tone: 'dark', icon: 'x' },
} as const satisfies Record<string, StageDef>;
export type StageKey = keyof typeof STAGES;
export const STAGE_KEYS = Object.keys(STAGES) as StageKey[];

export const ELIGIBILITY_STATES = {
  eligible: { label: 'Eligible', tone: 'green', icon: 'check' },
  needs_review: { label: 'Needs review', tone: 'amber', icon: 'alert' },
  ineligible: { label: 'Ineligible', tone: 'red', icon: 'x' },
  not_assessed: { label: 'Not assessed', tone: 'neutral', icon: 'dot' },
} as const satisfies Record<string, StageDef>;

/** Final outcomes: a decision someone proposed and someone else approved. */
export const OUTCOMES = {
  selected: STAGES.selected,
  waitlisted: STAGES.waitlisted,
  not_selected: STAGES.not_selected,
} as const satisfies Record<string, StageDef>;
export type Outcome = keyof typeof OUTCOMES;

/** The decision column: an outcome, or where the decision stands. */
export const DECISIONS = {
  pending: { label: 'No decision yet', tone: 'neutral', icon: 'dot' },
  proposed: { label: 'Waiting for approval', tone: 'amber', icon: 'clock' },
  ...OUTCOMES,
} as const satisfies Record<string, StageDef>;

/** Solid colours for chart bars and segments (the badge text colour of each tone, readable on white and dark). */
export const BAR: Record<Tone, string> = {
  neutral: '#A1A1AA', teal: '#0D9488', blue: '#2563EB', violet: '#7C3AED', amber: '#D97706', green: '#16A34A', red: '#DC2626', dark: '#3F3F46',
};

const label = (set: Record<string, StageDef>) => (k: string) => set[k]?.label ?? k;
export const stageLabel = label(STAGES);
export const eligibilityLabel = label(ELIGIBILITY_STATES);
export const outcomeLabel = label(OUTCOMES);
