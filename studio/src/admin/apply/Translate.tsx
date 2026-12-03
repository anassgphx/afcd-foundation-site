// AFCD Apply → Translate view of the form builder: every text of the form with its English beside a box for French or
// Arabic. Edits go through the builder's change(), so they save as the working form and reach applicants on Publish.
// Nothing is translated automatically: an empty box means the applicant reads the English.
import { useMemo, useState } from 'react';
import { Icon } from '../ui.tsx';
import type { FormDef } from '../../server/modules/apply/engine.ts';
import { entries, getLang, setText, splitAll, splittable, type TrLang } from './translate.ts';
import './translate.css';

const NAME: Record<TrLang, string> = { fr: 'French', ar: 'Arabic' };

export function Translate({ d, change, lang, setLang }: { d: FormDef; change: (fn: (x: FormDef) => void, key?: string) => void; lang: 'en' | TrLang; setLang: (l: 'en' | TrLang) => void }) {
  const list = useMemo(() => entries(d), [d]);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const split = useMemo(() => splittable(d, list), [d, list]);
  const miss = (l: TrLang) => list.filter((e) => !(getLang(d, e.path)?.[l] ?? '').trim()).length;
  const target: TrLang | null = lang === 'en' ? null : lang;
  const on = (l: TrLang) => d.settings.languages.includes(l);

  const rows = target ? list.filter((e) => !onlyMissing || !(getLang(d, e.path)?.[target] ?? '').trim()) : [];
  const groups = [...new Set(rows.map((e) => e.group))];

  return <div className="xl">
    <div className="xl-head">
      <div><h2>Translate the form</h2><p>Write each English text in the other language in the box beside it. An empty box shows the English to applicants. Changes save with the form and reach applicants when you publish.</p></div>
      <div className="xl-langs" role="group" aria-label="Language to translate into">
        {(['ar', 'fr'] as TrLang[]).map((l) => { const m = miss(l); return <button key={l} type="button" className={`xl-lang${lang === l ? ' on' : ''}`} aria-pressed={lang === l} onClick={() => setLang(l)}>
          <b>{NAME[l]}</b><small>{m ? `${m} of ${list.length} to translate` : 'All translated'}</small>{!on(l) && <em>Not offered yet</em>}</button>; })}
      </div>
    </div>

    {split.length > 0 && <div className="xl-split">
      <Icon n="globe" width={18} height={18} />
      <div><b>{split.length} text{split.length === 1 ? ' is' : 's are'} written in English and Arabic in one line</b>
        <span>For example “{getLang(d, split[0].path)?.en}”. Split them: the English stays in English, the Arabic moves to the Arabic box{on('ar') ? '' : ', and Arabic is offered on the form'}. Questions and answers are not changed.</span></div>
      <button type="button" className="btn btn-sm" onClick={() => { change((x) => { splitAll(x); }); setLang('ar'); }}>Split {split.length === 1 ? 'it' : `all ${split.length}`}</button>
    </div>}

    {!target ? <p className="xl-pick">Choose Arabic or French above to start.</p> : <>
      {!on(target) && <div className="xl-off"><span>{NAME[target]} is not offered on this form yet: applicants won’t see these translations until you turn it on.</span>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => change((x) => { if (!x.settings.languages.includes(target)) x.settings.languages.push(target); })}>Offer {NAME[target]}</button></div>}
      <div className="xl-bar">
        <label className="in-check"><input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /><span>Only texts still to translate</span></label>
        <span className="xl-count">{miss(target) ? `${miss(target)} to translate` : <><Icon n="check" width={13} height={13} />Everything is translated</>}</span>
      </div>
      {groups.map((g) => <section key={g} className="xl-group"><h3>{g}</h3>
        {rows.filter((e) => e.group === g).map((e) => { const l = getLang(d, e.path)!; const v = l[target] ?? ''; const id = `xl-${e.key}-${target}`; const Tag = e.long ? 'textarea' : 'input';
          return <div key={e.key} className={`xl-row${v.trim() ? '' : ' todo'}`}>
            <div className="xl-src"><label htmlFor={id}>{e.what}</label><p lang="en" dir="auto">{l.en}</p></div>
            <Tag id={id} className={e.long ? 'textarea' : 'input'} dir={target === 'ar' ? 'rtl' : 'ltr'} lang={target} value={v} rows={e.long ? 3 : undefined}
              placeholder={`${NAME[target]}…`} onChange={(ev: { target: { value: string } }) => { const s = ev.target.value; change((x) => setText(x, e.path, target, s), `xl:${e.key}:${target}`); }} />
          </div>; })}
      </section>)}
      {!rows.length && <p className="xl-pick">{onlyMissing ? 'Nothing left to translate.' : 'This form has no text yet.'}</p>}
      <p className="xl-note">“Other, please specify”, “Optional”, the Next and Back buttons and error messages are already translated by AFCD Apply.</p>
    </>}
  </div>;
}
