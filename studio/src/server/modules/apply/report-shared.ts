// AFCD Apply → pieces of a call's report shared by the server (Excel) and Studio (PDF, Word): no database, no DOM.
import type { QuestionStats } from './analytics.ts';
import type { Depth, Split } from './depth.ts';

/** Chart colours for categories, validated for colour-blind separation; single-series charts use the first. */
export const REPORT_SERIES = ['#257DE0', '#F47230', '#00B894', '#F2A600', '#EE7FAC', '#008A17', '#6A4CE2', '#EC4647'];
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const QUESTION_KIND: Record<string, string> = { bars: 'Choice', histogram: 'Number', months: 'Date', top: 'Short answer', count: 'Written / file' };
/** The rows a question's chart is drawn from: label, count, share. */
export function questionRows(q: QuestionStats): { label: string; n: number }[] {
  if (q.chart === 'bars') return [...q.buckets.map((b) => ({ label: b.label, n: b.n })), ...(q.other ? [{ label: 'Other answers', n: q.other }] : [])];
  if (q.chart === 'histogram') return q.bins.map((b) => ({ label: b.from === b.to ? String(b.from) : `${+b.from.toFixed(1)} to ${+b.to.toFixed(1)}`, n: b.n }));
  if (q.chart === 'months') return q.months.map((m) => ({ label: new Date(`${m.month}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }), n: m.n }));
  if (q.chart === 'top') return q.top.map((t) => ({ label: t.value, n: t.n }));
  return [];
}
/** Every day from the first application to the last, days without one included (so a chart shows the gaps). */
export function everyDay(days: { day: string; n: number }[]) {
  if (!days.length) return [];
  const by = new Map(days.map((x) => [x.day, x.n])); const out: { day: string; n: number }[] = [];
  const end = Date.parse(`${days[days.length - 1].day}T12:00:00Z`);
  for (let t = Date.parse(`${days[0].day}T12:00:00Z`), i = 0; t <= end && i < 800; t += 864e5, i++) { const k = new Date(t).toISOString().slice(0, 10); out.push({ day: k, n: by.get(k) ?? 0 }); }
  return out;
}


// ---------------------------------------------------------------- who applied
export type Profile = 'gender' | 'age' | 'region' | 'town' | 'education' | 'situation';
const PROFILE: [Profile, RegExp][] = [
  ['gender', /\bgender\b|\bsex\b|\bgenre\b|\bsexe\b|الجنس|النوع/i],
  ['age', /\bage\b|\bâge\b|date of birth|birth ?date|date de naissance|العمر|السن(?!و)|تاريخ (الميلاد|الازدياد)/i],
  ['region', /\bprovince\b|\bregion\b|\brégion\b|\bprefecture\b|\bpréfecture\b|الإقليم|الجهة|العمالة/i],
  ['town', /\b(city|town|commune|ville|village)\b|المدينة|الجماعة/i],
  ['education', /\beducation|\bdegree\b|\bdiploma|level of study|niveau (d['’]études|scolaire)|diplôme|المستوى (الدراسي|التعليمي)|الشهادة/i],
  ['situation', /current (situation|status|occupation)|\boccupation\b|\bprofession\b|employment|situation (actuelle|professionnelle)|الوضعية|المهنة/i],
];
/** Someone else's details (a second participant, a referee), not the applicant's. */
export const OTHER_PERSON = /second|team ?mate|other participant|participant[’']s|member|referee|guardian|parent|deuxi[eè]me|co[ée]quipi|tuteur|الثاني|عضو|ولي/i;
/** What a question says about the applicant (gender, age, province…), read from its wording; null for any other question. */
export function profileOf(label: string, key = ''): Profile | null {
  if (OTHER_PERSON.test(label)) return null;
  return PROFILE.find(([, r]) => r.test(label) || r.test(key.replace(/_/g, ' ')))?.[0] ?? null;
}

// ---------------------------------------------------------------- what the figures say
export type Finding = { key: string; title: string; text: string };
export type Reading = {
  total: number; everyone: number; byEligibility: Record<string, number>; byLang: Record<string, number>;
  intake: { target: number | null; open: boolean };
  funnel: { started: number; drafts: number; submitted: number; steps: { label: string; here: number; reached: number }[] };
  depth: Depth;
};
const n = (x: number) => x.toLocaleString('en-GB');
const share = (x: number, of: number) => (of ? Math.round((x / of) * 100) : 0);
const LANGUAGE: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
/** Groups of fewer applicants than this are never singled out: one person more or less would change the picture. */
const MIN_GROUP = 10, MIN_SELECTED = 10;
/** Whether applied and selected can be compared: some were selected, and some were not. */
export const comparable = (d: Pick<Depth, 'total' | 'selected'>) => d.selected > 0 && d.selected < d.total;
/** The groups whose share among the selected differs most from their share among applicants, in points. */
export function gaps(d: Depth) {
  if (!comparable(d) || d.selected < MIN_SELECTED) return [];
  return d.splits.flatMap((s) => s.rows.filter((r) => r.value !== '$other' && r.applied >= MIN_GROUP && r.applied <= s.applied - MIN_GROUP)
    .map((r) => ({ split: s, row: r, applied: share(r.applied, s.applied), selected: share(r.selected, s.selected) }))
    .map((x) => ({ ...x, gap: x.selected - x.applied }))).filter((x) => Math.abs(x.gap) >= 10).sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap));
}
/** The form step where most unfinished applications stopped, when it stands out. */
const worstStep = (f: Reading['funnel']) => { const w = f.steps.map((s, i) => ({ ...s, i: i + 1 })).sort((a, b) => b.here - a.here)[0]; return w && f.drafts >= 10 && w.here >= f.drafts * 0.25 ? w : null; };
const top = (s: Split | undefined) => (s ? [...s.rows].filter((r) => r.value !== '$other').sort((a, b) => b.applied - a.applied) : []);

/** The main facts of a call in plain sentences, most useful first. Every number is one the report shows elsewhere. */
export function findings(r: Reading): Finding[] {
  const d = r.depth, out: Finding[] = []; if (!r.total) return out;
  const say = (key: string, title: string, text: string) => out.push({ key, title, text });
  const whole = r.total === r.everyone, by = (p: Profile) => d.splits.find((s) => s.profile === p);
  // a place is for a person: a team takes one for each of its members
  const who = d.people.selected;
  if (d.places && whole) say('places', who ? `${n(who)} ${who === 1 ? 'person' : 'people'} selected for ${n(d.places)} places` : `${(d.people.all / d.places).toFixed(1).replace(/\.0$/, '')} people for each place`,
    `${n(d.people.all)} people applied, in ${n(r.total)} applications${who ? `: ${(d.people.all / d.places).toFixed(1).replace(/\.0$/, '')} for each place` : ''}.${who > d.selected ? ` The ${n(who)} selected are in ${n(d.selected)} applications.` : ''}`);
  const g = by('gender'), g1 = top(g)[0];
  if (g && g1 && g.applied >= MIN_GROUP) { const both = comparable(d) && g.selected >= MIN_SELECTED;
    say('gender', `${g1.label}: ${share(g1.applied, g.applied)}% of applicants${both ? `, ${share(g1.selected, g.selected)}% of the selected` : ''}`, `Applicants: ${top(g).map((x) => `${x.label} ${n(x.applied)}`).join(', ')}.${both ? ` Selected: ${top(g).map((x) => `${x.label} ${n(x.selected)}`).join(', ')}.` : ''}`); }
  const place = by('region') ?? by('town'), p = top(place);
  if (place && p[0] && place.applied >= MIN_GROUP) { const some = p.filter((x) => x.applied).length;
    say('place', `${share(p[0].applied, place.applied)}% come from ${p[0].label}`, `${some === p.length ? `All ${n(p.length)}` : `${n(some)} of the ${n(p.length)}`} places listed in the form sent applications${p[1]?.applied ? `; next is ${p[1].label} with ${share(p[1].applied, place.applied)}%` : ''}.`); }
  const e = r.byEligibility.eligible ?? 0, no = r.byEligibility.ineligible ?? 0;
  if (e + no >= MIN_GROUP) say('eligible', `${share(e, r.total)}% met the conditions`, `${n(e)} eligible, ${n(no)} not eligible${r.total - e - no ? `, ${n(r.total - e - no)} still to check` : ''}.`);
  const x = gaps(d).find((y) => y.split.profile !== 'gender');
  if (x) say('gap', `${x.row.label}: ${x.applied}% of applicants, ${x.selected}% of the selected`, `The widest difference between the two groups, on “${x.split.label.trim()}”.`);
  const s = d.scores;
  if (s.selected !== null && s.others !== null && s.reviewed >= MIN_GROUP) say('score', `Selected applicants scored ${s.selected.toFixed(1)} on average`, `The other reviewed applications averaged ${s.others.toFixed(1)}, out of 100.`);
  if (whole && r.funnel.drafts) { const w = worstStep(r.funnel);
    say('finish', `${share(r.funnel.submitted, r.funnel.started)}% of people who started finished`, `${n(r.funnel.started)} started the form and ${n(r.funnel.submitted)} sent it${w ? `. Most of the others stopped on “${w.label}” (${n(w.here)})` : ''}.`); }
  if (d.when.lastDays !== null && r.total >= MIN_GROUP) say('late', `${share(d.when.lastDays, r.total)}% arrived in the last three days`, `${n(d.when.lastDays)} of ${n(r.total)} applications were sent in the 72 hours before the deadline.`);
  const l = Object.entries(r.byLang).sort((a, b) => b[1] - a[1])[0];
  if (l && r.total >= MIN_GROUP) say('lang', `${share(l[1], r.total)}% used the form in ${LANGUAGE[l[0]] ?? l[0]}`, `${Object.entries(r.byLang).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${LANGUAGE[k] ?? k} ${n(v)}`).join(', ')}.`);
  return out;
}

/** Points to discuss before the next call. Each comes from a fixed rule on the figures, and gives the figure it rests on. */
export function advice(r: Reading): Finding[] {
  const d = r.depth, out: Finding[] = []; if (r.total < MIN_GROUP) return out;
  const say = (key: string, title: string, text: string) => out.push({ key, title, text });
  const w = worstStep(r.funnel), started = r.funnel.started;
  if (w) say('step', `Look again at the form step “${w.label}”`, `${n(w.here)} of the ${n(r.funnel.drafts)} unfinished applications stopped there. Shorter questions, or saying beforehand what to prepare, may help.`);
  if (started >= 20 && r.funnel.submitted < started * 0.5) say('remind', 'Remind people who started the form', `${n(r.funnel.drafts)} people began and did not send it: more than half of those who started.`);
  const no = r.byEligibility.ineligible ?? 0;
  if (no >= r.total * 0.2) say('conditions', 'Make the conditions clearer before people apply', `${share(no, r.total)}% of applications were not eligible (${n(no)}). The conditions could come first on the call’s page and in its posts.`);
  if (d.when.lastDays !== null && d.when.lastDays >= r.total * 0.4) say('late', 'Expect a rush at the end', `${share(d.when.lastDays, r.total)}% arrived in the last three days. Plan reminders a week earlier, and keep someone available to answer questions on the last days.`);
  const region = d.splits.find((s) => s.profile === 'region');
  if (region && region.applied >= 30) { const few = region.rows.filter((x) => x.value !== '$other' && x.applied < region.applied * 0.05);
    if (few.length) say('reach', `Reach out more in ${few.length > 5 ? `${few.length} places` : few.map((x) => x.label).join(', ').replace(/, ([^,]*)$/, ' and $1')}`, `Each sent fewer than 5% of applications. Local associations, schools and town halls there could share the next call.`); }
  if (r.intake.target && !r.intake.open && r.everyone < r.intake.target) say('target', 'Review the target or the promotion', `The call received ${n(r.everyone)} of the ${n(r.intake.target)} applications aimed for (${share(r.everyone, r.intake.target)}%).`);
  if (d.scores.reviewed >= MIN_GROUP && d.scores.disagreement >= d.scores.reviewed * 0.15) say('agree', 'Agree on the scoring before reviews start', `Reviewers’ scores were far apart on ${n(d.scores.disagreement)} of ${n(d.scores.reviewed)} reviewed applications.`);
  return out;
}
