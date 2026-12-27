// AFCD Apply → participant follow-up: the figures. Pure functions over forms, people and answers, so they can be tested
// without a database. Rules:
//   - before/after counts only people who answered both forms, and compares the same question (same id);
//   - a form that hides names shows nothing under MIN answers, no breakdown when a group has fewer than MIN, and never
//     feeds the per-person list;
//   - written answers are shown only for evaluations, never for logistics (health, contacts).
import type { L10n, PFQuestion } from '../../db/schema.ts';
import { COMING, type Kind } from './pf-defaults.ts';

export const MIN = 5;
export type AForm = { id: string; kind: Kind; title: string; hideNames: boolean; status: string; pairId: string | null; questions: PFQuestion[] };
export type APerson = { id: string; name: string; seg: string; forms: string[] };           // forms: those asked of this person
export type AAnswers = Map<string, Record<string, string | number | string[]>>;             // `${form}|${person}`
export type Seg = { key: string; label: string };

export const text = (l: L10n | undefined) => l?.en || l?.fr || l?.ar || '';
const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
export const r1 = (n: number) => Math.round(n * 10) / 10;
const r1n = (n: number | null) => (n === null ? null : r1(n));
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function analyse(forms: AForm[], people: APerson[], answers: AAnswers, segs: Seg[], byLabel: string) {
  const get = (f: string, p: string) => answers.get(`${f}|${p}`);
  const asked = (f: AForm) => people.filter((p) => p.forms.includes(f.id));
  const answered = (f: AForm) => asked(f).filter((p) => get(f.id, p.id));
  const small = (f: AForm, n: number) => f.hideNames && n < MIN;
  /** whether a form's results may be broken down: with names hidden, not when any part is tiny */
  const splitOk = (f: AForm, ps: APerson[]) => !f.hideNames || segs.every((s) => { const n = ps.filter((p) => p.seg === s.key).length; return n === 0 || n >= MIN; });

  // ---------------------------------------------------------------- before and after
  const pairs = forms.filter((f) => f.pairId && forms.some((x) => x.id === f.pairId)).map((post) => {
    const pre = forms.find((x) => x.id === post.pairId)!;
    const both = people.filter((p) => get(pre.id, p.id) && get(post.id, p.id));
    const hidden = (pre.hideNames || post.hideNames) && both.length < MIN;
    const canSplit = splitOk({ ...post, hideNames: pre.hideNames || post.hideNames }, both);
    const questions = pre.questions.filter((q) => q.repeat && q.type === 'scale' && post.questions.some((x) => x.id === q.id)).map((q) => {
      const of = (ps: APerson[]) => {
        const z = ps.map((p) => [num(get(pre.id, p.id)?.[q.id]), num(get(post.id, p.id)?.[q.id])]).filter((v): v is [number, number] => v[0] !== null && v[1] !== null);
        if (!z.length) return null;
        const x = r1(avg(z.map((v) => v[0]))!), y = r1(avg(z.map((v) => v[1]))!);
        return { n: z.length, before: x, after: y, change: r1(y - x), up: z.filter((v) => v[1] > v[0]).length, same: z.filter((v) => v[1] === v[0]).length, down: z.filter((v) => v[1] < v[0]).length,
          dist: [0, 1].map((k) => [1, 2, 3, 4, 5].map((s) => z.filter((v) => v[k] === s).length)) };
      };
      return { id: q.id, label: text(q.label), all: hidden ? null : of(both), segs: segs.map((s) => ({ key: s.key, v: hidden || !canSplit ? null : of(both.filter((p) => p.seg === s.key)) })) };
    });
    return { id: post.id, before: pre.title, after: post.title, programme: post.kind === 'post', n: both.length, hidden, split: canSplit, questions };
  }).filter((p) => p.questions.length);

  // ---------------------------------------------------------------- one form's score (its own scale questions) and written answers
  const own = (f: AForm) => { const pre = forms.find((x) => x.id === f.pairId); const rep = new Set(pre?.questions.filter((q) => q.repeat).map((q) => q.id)); return f.questions.filter((q) => !rep.has(q.id)); };
  const score = (f: AForm, ps: APerson[], qs = own(f)) => avg(ps.flatMap((p) => qs.filter((q) => q.type === 'scale').map((q) => num(get(f.id, p.id)?.[q.id]))).filter((v): v is number => v !== null));
  const written = (f: AForm, ps: APerson[]) => own(f).filter((q) => q.type === 'text' || q.type === 'long').map((q) => {
    const c = new Map<string, { t: string; n: number }>();
    for (const p of ps) { const v = get(f.id, p.id)?.[q.id]; if (typeof v !== 'string' || !v.trim()) continue; const k = v.trim().toLowerCase().replace(/\s+/g, ' '); const x = c.get(k); if (x) x.n++; else c.set(k, { t: v.trim(), n: 1 }); }
    return { id: q.id, label: text(q.label), items: [...c.values()].sort((a, b) => b.n - a.n || a.t.localeCompare(b.t)).slice(0, 200) };
  }).filter((q) => q.items.length);
  const counts = (f: AForm, ps: APerson[]) => f.questions.filter((q) => ['choice', 'multi', 'yesno'].includes(q.type)).map((q) => {
    const vs = ps.map((p) => get(f.id, p.id)?.[q.id]).filter((v) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length));
    const opts = q.type === 'yesno' ? [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] : (q.options ?? []).map((x) => ({ id: x.id, label: text(x.label) }));
    return { id: q.id, label: text(q.label), n: vs.length, options: opts.map((x) => ({ label: x.label, n: vs.filter((v) => (Array.isArray(v) ? v.includes(x.id) : v === x.id)).length })) };
  });
  const evals = forms.filter((f) => f.kind === 'session' || f.kind === 'post').map((f) => {
    const ps = answered(f), hidden = small(f, ps.length), split = splitOk(f, ps);
    return { id: f.id, title: f.title, kind: f.kind, asked: asked(f).length, answered: ps.length, hidden, split, score: hidden ? null : r1n(score(f, ps)),
      segs: segs.map((s) => ({ key: s.key, score: hidden || !split ? null : r1n(score(f, ps.filter((p) => p.seg === s.key))) })),
      questions: hidden ? [] : own(f).filter((q) => q.type === 'scale').map((q) => ({ id: q.id, label: text(q.label), score: r1n(score(f, ps, [q])) })),
      counts: hidden ? [] : counts({ ...f, questions: own(f) }, ps), texts: hidden ? [] : written(f, ps) };
  });
  const logistics = forms.filter((f) => f.kind === 'logistics').map((f) => { const ps = answered(f), hidden = small(f, ps.length); return { id: f.id, title: f.title, asked: asked(f).length, answered: ps.length, hidden, counts: hidden ? [] : counts(f, ps) }; });
  const before = forms.filter((f) => f.kind === 'pre').map((f) => { const ps = answered(f), hidden = small(f, ps.length); return { id: f.id, title: f.title, answered: ps.length, hidden, counts: hidden ? [] : counts(f, ps), texts: hidden ? [] : written(f, ps) }; });

  // ---------------------------------------------------------------- people (never from a form that hides names)
  const main = forms.filter((f) => f.kind === 'post' && f.pairId).map((post) => ({ post, pre: forms.find((x) => x.id === post.pairId) })).find((x) => x.pre);
  const named = main && !main.post.hideNames && !main.pre!.hideNames ? main : null;
  const reps = (main?.pre?.questions ?? []).filter((q) => q.repeat && q.type === 'scale' && main!.post.questions.some((x) => x.id === q.id));
  const both = main ? people.map((p) => {                              // each person's average over the questions they answered twice
    const z = reps.map((q) => [num(get(main.pre!.id, p.id)?.[q.id]), num(get(main.post.id, p.id)?.[q.id])]).filter((v): v is [number, number] => v[0] !== null && v[1] !== null);
    return z.length ? { p, x: avg(z.map((v) => v[0]))!, y: avg(z.map((v) => v[1]))! } : null;
  }).filter((v) => v !== null) : [];
  const tooFew = !!main && !named && both.length < MIN;
  const live = forms.filter((f) => f.status !== 'draft');
  const list = people.map((p) => {
    const b = named ? both.find((x) => x.p.id === p.id) : undefined;
    const missing = live.filter((f) => p.forms.includes(f.id) && !get(f.id, p.id)).length;
    const s = avg(forms.filter((f) => f.kind === 'session' && !f.hideNames && get(f.id, p.id)).map((f) => score(f, [p])).filter((v): v is number => v !== null));
    const flags: string[] = [];
    if (forms.some((f) => f.kind === 'logistics' && !f.hideNames && get(f.id, p.id)?.[COMING] === 'no')) flags.push('Said they will not come');
    if (missing > 1) flags.push(`${missing} forms missing`);
    if (b && b.y <= b.x) flags.push('No progress');
    if (s !== null && s < 3) flags.push('Low session scores');
    return { id: p.id, name: p.name, seg: p.seg, before: b ? r1(b.x) : null, after: b ? r1(b.y) : null, change: b ? r1(b.y - b.x) : null, sessions: r1n(s), missing, flags };
  }).sort((a, b) => b.flags.length - a.flags.length || b.missing - a.missing || a.name.localeCompare(b.name));

  // ---------------------------------------------------------------- headline figures and what stands out
  const total = live.reduce((n, f) => n + asked(f).length, 0), done = live.reduce((n, f) => n + answered(f).length, 0);
  const satQ = main?.post ?? forms.find((f) => f.kind === 'post'), sq = satQ && own(satQ).find((q) => q.type === 'scale');
  const satP = satQ ? answered(satQ) : [];
  const overview = { asked: total, answered: done, progressed: tooFew ? null : { up: both.filter((b) => b.y > b.x).length, of: both.length },
    change: tooFew || !both.length ? null : r1(avg(both.map((b) => b.y - b.x))!), satisfaction: satQ && sq && !small(satQ, satP.length) ? { label: text(sq.label), score: r1n(score(satQ, satP, [sq])), n: satP.length } : null };
  const found: { title: string; text: string; tab: string }[] = [];
  const f1 = (n: number) => n.toFixed(1), sign = (n: number) => (n > 0 ? `+${f1(n)}` : f1(n));
  const qs = pairs.filter((p) => p.programme).flatMap((p) => p.questions).filter((q) => q.all).sort((a, b) => b.all!.change - a.all!.change);
  if (qs.length) found.push({ title: `Biggest change: “${qs[0].label}”`, text: `From ${f1(qs[0].all!.before)} to ${f1(qs[0].all!.after)} (${sign(qs[0].all!.change)}).`, tab: 'change' });
  if (qs.length > 1 && qs.at(-1)!.all!.change !== qs[0].all!.change) { const q = qs.at(-1)!; found.push({ title: `Smallest change: “${q.label}”`, text: `From ${f1(q.all!.before)} to ${f1(q.all!.after)} (${sign(q.all!.change)}).`, tab: 'change' }); }
  const ss = evals.filter((e) => e.kind === 'session' && e.score !== null).sort((a, b) => b.score! - a.score!);
  if (ss.length > 1 && ss[0].score !== ss.at(-1)!.score) found.push({ title: `Best rated: ${ss[0].title}`, text: `${f1(ss[0].score!)} out of 5. Lowest: ${ss.at(-1)!.title}, ${f1(ss.at(-1)!.score!)}.`, tab: 'sessions' });
  if (main && segs.length > 1 && !tooFew && splitOk({ ...main.post, hideNames: !named }, both.map((b) => b.p))) {
    const z = segs.map((s) => { const v = both.filter((b) => b.p.seg === s.key); return { s, n: v.length, d: v.length ? r1(avg(v.map((b) => b.y - b.x))!) : null }; }).filter((v) => v.d !== null).sort((a, b) => b.d! - a.d!);
    if (z.length > 1) { const a = z[0], b = z.at(-1)!;
      found.push(a.d === b.d ? { title: 'Everyone moved about the same', text: `${sign(a.d!)} on average, compared by ${byLabel.toLowerCase()}.`, tab: 'change' }
        : { title: `${a.s.label} moved most`, text: `${sign(a.d!)}, against ${sign(b.d!)} for ${b.s.label}.${Math.min(a.n, b.n) < 10 ? ' Few answers, so read it with care.' : ''}`, tab: 'change' }); }
  }
  const watch = list.filter((p) => p.flags.length).length;
  if (watch) found.push({ title: `${watch} ${watch === 1 ? 'person needs' : 'people need'} attention`, text: 'Missing forms, no progress, low scores or not coming.', tab: 'people' });
  const rate = live.map((f) => ({ f, a: asked(f).length, n: answered(f).length })).filter((x) => x.a).sort((a, b) => a.n / a.a - b.n / b.a)[0];
  if (rate && rate.n < rate.a) found.push({ title: `Fewest answers: ${rate.f.title}`, text: `${rate.n} of ${rate.a} people answered.`, tab: 'people' });
  return { overview, found, pairs, evals, before, logistics, people: list };
}
