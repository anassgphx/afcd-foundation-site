// Readability checks for the on-page checklist, in the spirit of Yoast's and Rank Math's readability analysis, for
// the site's three languages: sentence length, linking (transition) words, passive voice, sentences that start the
// same way, text between subheadings, and a reading-ease score for French (Kandel & Moles). They only read the text
// they are given; the thresholds are the usual ones of those plugins and are advice, so a check warns, never fails.
export type Lang = 'en' | 'fr' | 'ar';
export type WritingCheck = { id: string; label: string; status: 'pass' | 'warn' | 'na'; detail: string; fix: string };

export const langOf = (l: string): Lang | null => (/^en/i.test(l) ? 'en' : /^fr/i.test(l) ? 'fr' : /^ar/i.test(l) ? 'ar' : null);
export const LANG_NAME: Record<Lang, string> = { en: 'English', fr: 'French', ar: 'Arabic' };

/** Lowercase words, without accents or Arabic vowel marks, alef forms unified, so lists match any spelling. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/ـ/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').toLowerCase().replace(/[’']/g, "'");
const tokens = (s: string) => fold(s).split(/[^\p{L}\p{N}']+/u).filter(Boolean);

/** Prose sentences: paragraphs of at least 8 words, split after . ! ? ؟ … */
export function sentencesOf(paragraphs: string[]) {
  return paragraphs.filter((p) => p.split(/\s+/).length >= 8)
    .flatMap((p) => p.split(/(?<=[.!?؟…])\s+/)).map((s) => s.trim()).filter((s) => tokens(s).length >= 3);
}

// linking words, as single words and as phrases (matched on whole words, accents ignored)
const TRANSITIONS: Record<Lang, string[]> = {
  en: ['also', 'additionally', 'furthermore', 'moreover', 'however', 'therefore', 'thus', 'because', 'consequently', 'finally', 'first', 'firstly', 'second', 'secondly', 'then', 'meanwhile', 'although', 'though', 'instead', 'similarly', 'indeed', 'besides', 'likewise', 'otherwise', 'still', 'yet', 'since', 'while', 'whereas', 'overall', 'specifically', 'especially', 'notably', 'today', 'next', 'later', 'afterwards', 'hence', 'nevertheless', 'nonetheless', 'so',
    'for example', 'for instance', 'in addition', 'as a result', 'in fact', 'so that', 'in order to', 'as well as', 'in short', 'in particular', 'on the other hand', 'at the same time', 'above all', 'such as', 'in other words', 'to this end', 'as long as', 'even though', 'after that'],
  fr: ['ainsi', 'aussi', 'cependant', 'pourtant', 'toutefois', 'donc', 'car', 'notamment', 'enfin', 'ensuite', 'puis', 'alors', 'mais', 'neanmoins', 'egalement', 'tandis', 'grace', 'bien', 'surtout', 'aujourd\'hui', 'desormais', 'finalement', 'premierement', 'deuxiemement', 'd\'abord', 'outre', 'quand', 'lorsque', 'comme', 'puisque',
    'de plus', 'en outre', 'par consequent', 'parce que', 'par exemple', 'en effet', 'de meme', 'afin de', 'pour que', 'alors que', 'bien que', 'en revanche', 'au contraire', 'en particulier', 'c\'est pourquoi', 'en fait', 'a la fois', 'd\'une part', 'd\'autre part', 'en somme', 'grace a'],
  ar: ['لذلك', 'كما', 'ايضا', 'بالاضافه', 'بالاضافة', 'علاوه', 'علاوة', 'لكن', 'ولكن', 'لان', 'مثلا', 'اولا', 'ثانيا', 'ثم', 'اخيرا', 'بينما', 'حيث', 'كذلك', 'اذ', 'بالتالي', 'وبالتالي', 'رغم', 'خاصه', 'خاصة', 'اليوم', 'فضلا', 'لهذا', 'اذن', 'عندما', 'بعدها', 'وايضا', 'وكذلك', 'وكما',
    'غير ان', 'الا ان', 'على سبيل المثال', 'بعد ذلك', 'من اجل', 'على الرغم', 'في المقابل', 'من جهة', 'من جهه', 'من ناحية', 'من ناحيه', 'بفضل', 'في حين'],
};
const transitionSets = Object.fromEntries((Object.keys(TRANSITIONS) as Lang[]).map((l) => {
  const all = TRANSITIONS[l].map(fold);
  return [l, { words: new Set(all.filter((x) => !x.includes(' '))), phrases: all.filter((x) => x.includes(' ')) }];
})) as Record<Lang, { words: Set<string>; phrases: string[] }>;
function hasTransition(lang: Lang, sentence: string) {
  const t = tokens(sentence); const set = transitionSets[lang];
  // Arabic attaches “و” (and) and “ف” (so) to the next word: “ولذلك” is “و” + “لذلك”
  if (t.some((w) => set.words.has(w) || (lang === 'ar' && /^[وف]/.test(w) && set.words.has(w.slice(1))))) return true;
  const line = ` ${t.join(' ')} `;
  return set.phrases.some((p) => line.includes(` ${p} `));
}

const IRREGULAR = 'built|done|made|given|known|seen|taken|held|led|run|shown|written|chosen|brought|found|kept|left|paid|sent|set|spent|taught|told|thought|won|begun|grown|drawn|met|heard|understood|put|cut|hit|read|said|sold|bought|caught|fed|felt|forgotten|hidden|lost|meant|shut|spoken|stolen|struck|sung|torn|thrown|woken|worn';
const PASSIVE: Partial<Record<Lang, RegExp>> = {
  en: new RegExp(`\\b(?:am|is|are|was|were|be|been|being)\\s+(?:\\w+ly\\s+)?(?:\\w+ed|${IRREGULAR})\\b`, 'i'),
  fr: /(?:^|\s)(?:est|sont|était|étaient|été|être|sera|seront|serait|seraient|fut|furent)\s+(?:\p{L}+ment\s+)?\p{L}{2,}(?:é|ée|és|ées|is|ise|ises|it|ite|its|ites|u|ue|us|ues|ert|erte|erts|ertes)(?=$|[\s.,;:!?])/iu,
};

const vowelGroups = (w: string, re: RegExp) => Math.max(1, (w.match(re) ?? []).length);
/** Reading ease for French (Kandel & Moles' version of Flesch): 60 and above reads easily. */
export function kandelMoles(sentences: string[]) {
  const ws = sentences.flatMap((s) => s.match(/\p{L}+/gu) ?? []);
  if (ws.length < 80 || !sentences.length) return null;
  const syl = ws.reduce((n, w) => n + vowelGroups(w.toLowerCase().replace(/e$/, ''), /[aeiouyàâäéèêëîïôöùûüÿœæ]+/g), 0);
  return Math.max(0, Math.min(100, Math.round(207 - 1.015 * (ws.length / sentences.length) - 73.6 * (syl / ws.length))));
}

const pct = (n: number, d: number) => Math.round((n / Math.max(1, d)) * 100);
const LONG: Record<Lang, number> = { en: 20, fr: 25, ar: 25 };
const MIN_SENTENCES = 5;

/** `sections`: words of text between one subheading and the next, in page order. */
export function writingChecks(lang: Lang, paragraphs: string[], sections: number[], prefix = 'w', labelPrefix = ''): WritingCheck[] {
  const s = sentencesOf(paragraphs); const few = s.length < MIN_SENTENCES;
  const tooFew = `Too little running text to measure (${s.length} sentence${s.length === 1 ? '' : 's'}).`;
  const out: WritingCheck[] = [];
  const L = (x: string) => `${labelPrefix}${x}`;

  const limit = LONG[lang]; const long = s.filter((x) => tokens(x).length > limit).length; const longPct = pct(long, s.length);
  out.push({ id: `${prefix}.sentences`, label: L('Short sentences'), status: few ? 'na' : longPct <= 25 ? 'pass' : 'warn',
    detail: few ? tooFew : `${longPct}% of the sentences are over ${limit} words (${long} of ${s.length})${longPct > 25 ? '; aim for 25% or fewer' : ''}.`,
    fix: 'Split long sentences in two. One idea per sentence is easier to read, especially on a phone.' });

  const linked = s.filter((x) => hasTransition(lang, x)).length; const linkPct = pct(linked, s.length);
  out.push({ id: `${prefix}.transitions`, label: L('Linking words'), status: few ? 'na' : linkPct >= 30 ? 'pass' : 'warn',
    detail: few ? tooFew : `${linkPct}% of the sentences use a linking word${linkPct < 30 ? '; aim for 30% or more' : ''}.`,
    fix: lang === 'fr' ? 'Relie les idées avec des mots comme « ainsi », « de plus », « par exemple », « cependant ».' : lang === 'ar' ? 'اربط الأفكار بكلمات مثل «لذلك» و«بالإضافة إلى ذلك» و«على سبيل المثال» و«لكن».' : 'Connect ideas with words like “also”, “for example”, “however”, “as a result”.' });

  const re = PASSIVE[lang];
  if (re) { const passive = s.filter((x) => re.test(x)).length; const pPct = pct(passive, s.length);
    out.push({ id: `${prefix}.passive`, label: L('Active voice'), status: few ? 'na' : pPct <= 10 ? 'pass' : 'warn',
      detail: few ? tooFew : `${pPct}% of the sentences look passive (${passive} of ${s.length})${pPct > 10 ? '; aim for 10% or fewer' : ''}.`,
      fix: 'Say who does what: “AFCD trained 40 women” rather than “40 women were trained”.' }); }

  let run = 1, worst = 1, word = '', worstWord = '';
  s.forEach((x, i) => { const w = tokens(x)[0] ?? ''; if (i && w && w === word) { run++; if (run > worst) { worst = run; worstWord = w; } } else run = 1; word = w; });
  out.push({ id: `${prefix}.starts`, label: L('Sentences start in different ways'), status: few ? 'na' : worst >= 3 ? 'warn' : 'pass',
    detail: few ? tooFew : worst >= 3 ? `${worst} sentences in a row start with “${worstWord}”.` : 'No three sentences in a row start with the same word.',
    fix: 'Vary how sentences begin, so the text does not sound repetitive.' });

  const longest = sections.length ? Math.max(...sections) : 0;
  out.push({ id: `${prefix}.subheads`, label: L('Subheadings spread through the text'), status: longest > 300 ? 'warn' : 'pass',
    detail: longest > 300 ? `One stretch has ${longest} words without a subheading.` : 'No stretch of more than 300 words without a subheading.',
    fix: 'Add an H2 or H3 every 300 words or so, saying what the next part is about.' });

  if (lang === 'fr') { const km = few ? null : kandelMoles(s);
    out.push({ id: `${prefix}.read`, label: L('Easy to read'), status: km === null ? 'na' : km >= 50 ? 'pass' : 'warn',
      detail: km === null ? 'Too little text to measure.' : `Lisibilité ${km} sur 100 (Kandel et Moles)${km < 50 ? ' : difficile à lire' : ''}.`,
      fix: 'Phrases plus courtes, mots du quotidien, termes techniques expliqués.' }); }
  return out;
}

/** Words of text between subheadings (H2 to H6), in order, from a page's main HTML. */
export function sectionWords(html: string, toText: (h: string) => string) {
  return html.split(/<h[2-6]\b[^>]*>[\s\S]*?<\/h[2-6]>/i).map((x) => toText(x).split(/\s+/).filter(Boolean).length);
}
