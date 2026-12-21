// One question as applicants will see it. Used by the builder canvas (edit and test modes); the public form (phase 3)
// renders the same structure in plain HTML. Texts are React text nodes, so nothing an editor types is ever run as HTML.
import type { Answer, Field, FileRef, Lang } from '../../server/modules/apply/engine.ts';
import { FILE_TYPES, gridPair, otherOptionOf, scaleRange, t, teamLimits } from '../../server/modules/apply/engine.ts';

export type Lng = 'en' | 'fr' | 'ar';
const YES: Record<Lng, [string, string]> = { en: ['Yes', 'No'], fr: ['Oui', 'Non'], ar: ['نعم', 'لا'] };
const SELECT: Record<Lng, string> = { en: 'Choose…', fr: 'Choisir…', ar: 'اختر…' };
const OTHER: Record<Lng, string> = { en: 'Other', fr: 'Autre', ar: 'أخرى' };
const SPECIFY: Record<Lng, string> = { en: 'Please specify', fr: 'Précisez', ar: 'يرجى التحديد' };
const OPTIONAL: Record<Lng, string> = { en: 'optional', fr: 'facultatif', ar: 'اختياري' };

export function FieldView({ f, value, set, lang, error, required, value2, onLabel, selected }: {
  f: Field; value: Answer | undefined; set?: (v: Answer) => void; lang: Lng; error?: Lang | null; required: boolean;
  value2?: string | number | null;               // calculated value to show
  onLabel?: (v: string) => void;                 // inline editing of the label (builder, selected question)
  selected?: boolean;
}) {
  const c = f.config ?? {}, a = f.appearance ?? {};
  const id = `fv-${f.id}`, ro = !set;
  const ph = t(a.placeholder, lang);
  const label = onLabel && selected
    ? <input className="fv-label-edit" value={f.label[lang] ?? ''} placeholder={lang === 'en' ? 'Question' : t(f.label, 'en')} onChange={(e) => onLabel(e.target.value)} aria-label="Question label" onClick={(e) => e.stopPropagation()} />
    : <span>{t(f.label, lang) || <i className="fv-empty">Untitled question</i>}</span>;
  const head = f.type === 'statement' ? null : <label className="fv-label" htmlFor={id} id={`${id}-l`}>{label}{required ? <b className="fv-req" aria-hidden="true"> *</b> : f.type !== 'calculated' && <small className="fv-opt"> ({OPTIONAL[lang]})</small>}</label>;
  const help = f.help && t(f.help, lang) ? <p className="fv-help" id={`${id}-help`}>{t(f.help, lang)}</p> : null;
  const err = error ? <p className="fv-err" id={`${id}-err`} role="alert">{t(error, lang)}</p> : null;
  const desc = [help ? `${id}-help` : '', err ? `${id}-err` : ''].filter(Boolean).join(' ') || undefined;
  const common = { id, disabled: ro, 'aria-describedby': desc, 'aria-invalid': !!error || undefined, 'aria-required': required || undefined };
  let control: React.ReactNode = null;
  switch (f.type) {
    case 'short_text': case 'email': case 'phone': case 'url':
      control = <input className="input" {...common} type={f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : f.type === 'url' ? 'url' : 'text'} maxLength={c.maxLength} placeholder={ph}
        value={typeof value === 'string' ? value : ''} onChange={(e) => set?.(e.target.value)} autoComplete={f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : 'off'} />; break;
    case 'long_text':
      control = <textarea className="textarea" {...common} rows={a.rows ?? 4} maxLength={c.maxLength} placeholder={ph} value={typeof value === 'string' ? value : ''} onChange={(e) => set?.(e.target.value)} />; break;
    case 'number':
      control = <input className="input fv-num" {...common} type="number" inputMode="decimal" min={c.min} max={c.max} step={c.step ?? 'any'} placeholder={ph}
        value={typeof value === 'number' || typeof value === 'string' ? value : ''} onChange={(e) => set?.(e.target.value === '' ? null : Number(e.target.value))} />; break;
    case 'time':
      control = <input className="input fv-date" {...common} type="time" value={typeof value === 'string' ? value : ''} onChange={(e) => set?.(e.target.value || null)} />; break;
    case 'grid': {
      const cur = Array.isArray(value) ? (value as string[]) : [];
      const pick = (row: string, col: string) => set?.([...cur.filter((x) => !x.startsWith(`${row}:`)), gridPair(row, col)]);
      control = <div className="fv-gridwrap"><table className="fv-grid" aria-describedby={desc}><thead><tr><td />{(c.options ?? []).map((o) => <th key={o.value} scope="col">{t(o.label, lang)}</th>)}</tr></thead>
        <tbody>{(c.rows ?? []).map((r) => <tr key={r.value} role="radiogroup" aria-label={t(r.label, lang)}><th scope="row">{t(r.label, lang)}</th>
          {(c.options ?? []).map((o) => <td key={o.value}><input type="radio" name={`${id}-${r.value}`} disabled={ro} checked={cur.includes(gridPair(r.value, o.value))} onChange={() => pick(r.value, o.value)} aria-label={`${t(r.label, lang)}: ${t(o.label, lang)}`} /></td>)}</tr>)}</tbody></table></div>;
      break;
    }
    case 'team': {
      // one row per team member: name and email, phone and age as the question asks
      type Row = { name: string; email: string; phone?: string; age?: string };
      const rows = Array.isArray(value) ? (value as Row[]) : [];
      const [, hi] = teamLimits(f);
      const shown = rows.length ? rows : [{ name: '', email: '' }];
      const put = (i: number, k: keyof Row, v: string) => set?.(shown.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
      control = <div className="fv-team" aria-describedby={desc}>{shown.map((r, i) => <fieldset key={i} className="fv-team-row"><legend>{lang === 'fr' ? `Membre ${i + 2}` : lang === 'ar' ? `العضو ${i + 2}` : `Team member ${i + 2}`}</legend>
        <input className="input" disabled={ro} placeholder={lang === 'fr' ? 'Nom complet' : lang === 'ar' ? 'الاسم الكامل' : 'Full name'} value={r.name} onChange={(e) => put(i, 'name', e.target.value)} />
        <input className="input" disabled={ro} type="email" placeholder={lang === 'fr' ? 'E-mail' : lang === 'ar' ? 'البريد الإلكتروني' : 'Email'} value={r.email} onChange={(e) => put(i, 'email', e.target.value)} />
        {c.askPhone && c.askPhone !== 'off' && <input className="input" disabled={ro} type="tel" placeholder={lang === 'fr' ? 'Téléphone' : lang === 'ar' ? 'الهاتف' : 'Phone'} value={r.phone ?? ''} onChange={(e) => put(i, 'phone', e.target.value)} />}
        {c.askAge && <input className="input" disabled={ro} placeholder={lang === 'fr' ? 'Âge' : lang === 'ar' ? 'العمر' : 'Age'} value={r.age ?? ''} onChange={(e) => put(i, 'age', e.target.value)} />}
      </fieldset>)}
        {!ro && shown.length < hi && <button type="button" className="btn btn-sm" onClick={() => set?.([...shown, { name: '', email: '' }])}>{lang === 'fr' ? '+ Ajouter un membre' : lang === 'ar' ? '+ إضافة عضو' : '+ Add a team member'}</button>}</div>;
      break;
    }
    case 'linear_scale': case 'rating': {
      const [lo, hi] = scaleRange(f), n = typeof value === 'number' ? value : null;
      const nums = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
      control = <div className={`fv-scale${f.type === 'rating' ? ' fv-stars' : ''}`} role="radiogroup" aria-labelledby={`${id}-l`} aria-describedby={desc}>
        {f.type === 'linear_scale' && t(c.minLabel, lang) && <span className="fv-scale-end">{t(c.minLabel, lang)}</span>}
        {nums.map((x) => <label key={x} className={f.type === 'rating' ? (n !== null && x <= n ? 'on' : '') : n === x ? 'on' : ''} title={String(x)}>
          <input type="radio" name={id} disabled={ro} checked={n === x} onChange={() => set?.(x)} aria-label={String(x)} /><span>{f.type === 'rating' ? '★' : x}</span></label>)}
        {f.type === 'linear_scale' && t(c.maxLabel, lang) && <span className="fv-scale-end">{t(c.maxLabel, lang)}</span>}</div>;
      break;
    }
    case 'date':
      control = <input className="input fv-date" {...common} type="date" min={c.minDate} max={c.maxDate} value={typeof value === 'string' ? value : ''} onChange={(e) => set?.(e.target.value || null)} />; break;
    case 'single_choice': {
      // "Other" (built in, or an option labelled "Other") opens a box for the applicant's own answer
      const oo = otherOptionOf(f), opts = (c.options ?? []).filter((o) => o.value !== oo), hasOther = !!c.allowOther || !!oo;
      const otherText = oo ? t(c.options!.find((o) => o.value === oo)!.label, lang) : OTHER[lang];
      if (a.display === 'dropdown') { const own = typeof value === 'string' && !opts.some((o) => o.value === value) ? (value === oo ? ' ' : value) : null;
        const sel = <select className="select" {...common} value={own !== null ? '__other' : typeof value === 'string' ? value : ''} onChange={(e) => set?.(e.target.value === '__other' ? ' ' : e.target.value || null)}>
          <option value="">{SELECT[lang]}</option>{opts.map((o) => <option key={o.value} value={o.value}>{t(o.label, lang)}</option>)}{hasOther && <option value="__other">{oo ? otherText : `${OTHER[lang]}…`}</option>}</select>;
        control = own !== null ? <div className="fv-other-wrap">{sel}<input className="input" type="text" maxLength={200} disabled={ro} placeholder={SPECIFY[lang]} aria-label={SPECIFY[lang]} value={own.trim() ? own : ''} onChange={(e) => set?.(e.target.value || ' ')} /></div> : sel; }
      else { const own = typeof value === 'string' && !opts.some((o) => o.value === value) ? (value === oo ? ' ' : value) : null;
        control = <div className={`fv-choices${a.display === 'buttons' ? ' fv-buttons' : ''}`} role="radiogroup" aria-labelledby={`${id}-l`} aria-describedby={desc}>
        {opts.map((o) => <label key={o.value} className={value === o.value ? 'on' : ''}><input type="radio" name={id} disabled={ro} checked={value === o.value} onChange={() => set?.(o.value)} /><span>{t(o.label, lang)}</span></label>)}
        {hasOther && <label className={`fv-other${own !== null ? ' on' : ''}`}><input type="radio" name={id} disabled={ro} checked={own !== null} onChange={() => set?.(own ?? ' ')} /><span>{otherText}{own !== null ? ':' : ''}</span>
          {own !== null && <input className="input" type="text" maxLength={200} disabled={ro} placeholder={SPECIFY[lang]} aria-label={SPECIFY[lang]} value={own.trim() ? own : ''} onChange={(e) => set?.(e.target.value || ' ')} />}</label>}</div>; }
      break;
    }
    case 'multi_choice': {
      const cur = Array.isArray(value) ? (value as string[]) : typeof value === 'string' && value ? [value] : [];
      const oo = otherOptionOf(f), hasOther = !!c.allowOther || !!oo, otherText = oo ? t(c.options!.find((o) => o.value === oo)!.label, lang) : OTHER[lang];
      control = <div className="fv-choices" role="group" aria-describedby={desc}>
        {(c.options ?? []).filter((o) => o.value !== oo).map((o) => <label key={o.value} className={cur.includes(o.value) ? 'on' : ''}><input type="checkbox" disabled={ro} checked={cur.includes(o.value)}
          onChange={(e) => set?.(e.target.checked ? [...cur, o.value] : cur.filter((x) => x !== o.value))} /><span>{t(o.label, lang)}</span></label>)}
        {hasOther && (() => { const opts = (c.options ?? []).filter((o) => o.value !== oo); const own = cur.find((x) => !opts.some((o) => o.value === x)); const rest = cur.filter((x) => x !== own);
          return <label className={`fv-other${own !== undefined ? ' on' : ''}`}><input type="checkbox" disabled={ro} checked={own !== undefined} onChange={(e) => set?.(e.target.checked ? [...rest, ' '] : rest)} /><span>{otherText}{own !== undefined ? ':' : ''}</span>
            {own !== undefined && <input className="input" type="text" maxLength={200} disabled={ro} placeholder={SPECIFY[lang]} aria-label={SPECIFY[lang]} value={own.trim() && own !== oo ? own : ''} onChange={(e) => set?.([...rest, e.target.value || ' '])} />}</label>; })()}</div>;
      break;
    }
    case 'yes_no':
      control = <div className="fv-choices fv-buttons" role="radiogroup" aria-describedby={desc}>
        {([true, false] as const).map((b, i) => <label key={String(b)} className={value === b ? 'on' : ''}><input type="radio" name={id} disabled={ro} checked={value === b} onChange={() => set?.(b)} /><span>{YES[lang][i]}</span></label>)}</div>;
      break;
    case 'consent':
      return <div className={`fv fv-consent${selected ? ' sel' : ''}`}>
        <label className="fv-check"><input type="checkbox" id={id} disabled={ro} checked={value === true} onChange={(e) => set?.(e.target.checked)} aria-describedby={desc} aria-required={required || undefined} />
          <span>{label}{required && <b className="fv-req" aria-hidden="true"> *</b>}</span></label>
        {c.text && t(c.text, lang) && <p className="fv-help">{t(c.text, lang)}</p>}{help}{err}</div>;
    case 'file': {
      const files = Array.isArray(value) ? (value as FileRef[]) : [];
      const kinds = (c.accept?.length ? c.accept : ['pdf']).map((k) => FILE_TYPES[k]?.label).join(', ');
      control = <div className="fv-file"><input type="file" {...common} disabled /><small>{kinds} · up to {c.maxMb ?? 10} MB{(c.maxFiles ?? 1) > 1 ? ` · ${c.maxFiles} files` : ''}</small>
        {files.map((x) => <span key={x.id} className="pill">{x.name}</span>)}<small className="fv-note">Uploads work on the public form.</small></div>;
      break;
    }
    case 'statement':
      return <div className={`fv fv-statement${selected ? ' sel' : ''}`}>{t(f.label, lang) && <h3>{onLabel && selected ? label : t(f.label, lang)}</h3>}{c.text && <p>{t(c.text, lang)}</p>}{!t(f.label, lang) && !c.text && <p className="fv-empty">Text block</p>}</div>;
    case 'calculated':
      control = <output className="fv-calc" id={id} aria-live="polite">{value2 === null || value2 === undefined ? '—' : `${Number(value2).toLocaleString(lang === 'ar' ? 'ar-MA' : lang === 'fr' ? 'fr-FR' : 'en-GB', { maximumFractionDigits: c.decimals ?? 2 })}${c.unit ? ` ${c.unit}` : ''}`}</output>;
      break;
  }
  return <div className={`fv fv-${f.type}${(a.width ?? 'full') === 'half' ? ' half' : ''}${selected ? ' sel' : ''}${error ? ' bad' : ''}`}>{head}{help}{control}{err}</div>;
}
