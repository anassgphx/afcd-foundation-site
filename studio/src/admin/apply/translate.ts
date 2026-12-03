// AFCD Apply → translating a form. Lists every text an applicant can read (titles, questions, help, choices, placeholders,
// consent text, messages, the button and the thank-you line) with where it sits, so the Translate view can show the
// English beside each other language. Only text changes here: question IDs, option values and answers are never touched.
import type { FormDef, Lang } from '../../server/modules/apply/engine.ts';

export type TrLang = 'fr' | 'ar';
export type TrPath = (string | number)[];
export type TrEntry = { key: string; group: string; what: string; path: TrPath; long?: boolean };

const en = (l: Lang | undefined) => (l?.en ?? '').trim();
const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Every text of the form, in reading order, grouped by section. Texts with no English are left out (nothing to translate). */
export function entries(d: FormDef): TrEntry[] {
  const out: TrEntry[] = [];
  const add = (group: string, what: string, path: TrPath, l: Lang | undefined, long = false) => { if (en(l)) out.push({ key: path.join('.'), group, what, path, long }); };
  d.pages.forEach((p, pi) => {
    const g = `Section ${pi + 1}${en(p.title) ? ` · ${short(en(p.title), 40)}` : ''}`;
    add(g, 'Section title', ['pages', pi, 'title'], p.title);
    add(g, 'Section description', ['pages', pi, 'description'], p.description, true);
    p.fields.forEach((f, fi) => {
      const fp: TrPath = ['pages', pi, 'fields', fi];
      const name = f.type === 'statement' ? 'Text block' : 'Question';
      add(g, f.type === 'statement' ? 'Heading' : 'Question', [...fp, 'label'], f.label);
      const q = short(en(f.label) || name, 40);
      add(g, `Help · ${q}`, [...fp, 'help'], f.help, true);
      add(g, `Placeholder · ${q}`, [...fp, 'appearance', 'placeholder'], f.appearance?.placeholder);
      add(g, f.type === 'consent' ? `Consent text · ${q}` : `Text · ${q}`, [...fp, 'config', 'text'], f.config?.text, true);
      add(g, `Scale start · ${q}`, [...fp, 'config', 'minLabel'], f.config?.minLabel);
      add(g, `Scale end · ${q}`, [...fp, 'config', 'maxLabel'], f.config?.maxLabel);
      f.config?.rows?.forEach((o, oi) => add(g, `Row · ${q}`, [...fp, 'config', 'rows', oi, 'label'], o.label));
      f.config?.options?.forEach((o, oi) => add(g, `${f.type === 'grid' ? 'Column' : 'Choice'} · ${q}`, [...fp, 'config', 'options', oi, 'label'], o.label));
    });
  });
  d.rules.forEach((r, ri) => r.then.forEach((a, ai) => {
    if (a.type === 'message') add('Messages from rules', `Message · ${r.name || r.id}`, ['rules', ri, 'then', ai, 'message'], a.message, true);
    if (a.type === 'eligibility') add('Messages from rules', `Eligibility reason · ${r.name || r.id}`, ['rules', ri, 'then', ai, 'reason'], a.reason, true);
  }));
  add('End of the form', 'Submit button', ['settings', 'submitLabel'], d.settings.submitLabel);
  add('End of the form', 'Thank-you message', ['settings', 'confirmation'], d.settings.confirmation, true);
  return out;
}

export function getLang(d: FormDef, path: TrPath): Lang | undefined {
  let x: unknown = d;
  for (const k of path) { if (x == null || typeof x !== 'object') return undefined; x = (x as Record<string | number, unknown>)[k]; }
  return x as Lang | undefined;
}

/** Set one language of one text (empty clears it). The English and everything else stay as they are. */
export function setText(d: FormDef, path: TrPath, lang: TrLang | 'en', value: string): void {
  const l = getLang(d, path); if (!l) return;
  if (value.trim() || lang === 'en') l[lang] = value; else delete l[lang];
}

export const missing = (d: FormDef, lang: TrLang, list = entries(d)) => list.filter((e) => !(getLang(d, e.path)?.[lang] ?? '').trim());

const AR = /[؀-ۿ]/, LATIN = /[A-Za-z]/;
const arOnly = (s: string) => AR.test(s) && !LATIN.test(s.replace(/PUM|AFCD/g, ''));
/** "Why are you applying? / لماذا تتقدم؟" → { en: 'Why are you applying?', ar: 'لماذا تتقدم؟' }. The same separators the public
 *  form reads (' / ', ' · ', ' | ', ' – ', ' - '); null when the text is not one Latin part and one Arabic part. */
export function splitBilingual(text: string): { en: string; ar: string } | null {
  for (const sep of [' / ', ' · ', ' | ', ' – ', ' - ']) {
    const i = text.lastIndexOf(sep); if (i < 0) continue;
    const left = text.slice(0, i).trim(), right = text.slice(i + sep.length).trim();
    if (!left || !right) continue;
    if (LATIN.test(left) && !AR.test(left) && arOnly(right)) return { en: left, ar: right };
    if (LATIN.test(right) && !AR.test(right) && arOnly(left)) return { en: right, ar: left };
  }
  return null;
}

/** Texts written as "English / Arabic" in the English box, with no Arabic of their own yet. */
export const splittable = (d: FormDef, list = entries(d)) => list.filter((e) => { const l = getLang(d, e.path); return !!l && !(l.ar ?? '').trim() && !!splitBilingual(l.en); });

/** Move the Arabic half of each "English / Arabic" text into its Arabic field, keep the English, and offer Arabic on the form.
 *  Returns how many texts were split. */
export function splitAll(d: FormDef): number {
  const list = splittable(d);
  for (const e of list) { const l = getLang(d, e.path)!; const s = splitBilingual(l.en)!; l.en = s.en; l.ar = s.ar; }
  if (list.length && !d.settings.languages.includes('ar')) d.settings.languages.push('ar');
  return list.length;
}
