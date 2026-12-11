// On-page SEO checklist (server: modules/seo/onpage.ts): every page of the website build, checked against the on-page
// checklist (target keyword, title, H1, description, URL, content, structure, links, images, structured data,
// crawling, speed, mobile, link previews). Automatic checks come from the built HTML; manual reviews are ticked by a
// person. Nothing here is estimated: keyword volume, rankings and Core Web Vitals need outside data.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { api, post, put, ApiError } from '../api.ts';
import { Icon, Link, ago, fmtDate, navigate, useCan, useToast } from '../ui.tsx';
import { Loading } from './Dashboard.tsx';
import { DataTable, EmptyState, ListToolbar, type Column } from '../DataTable.tsx';
import { editorFor, tone } from './Seo.tsx';

type Owner = { kind: string; id?: string; label: string };
type Status = 'pass' | 'warn' | 'fail' | 'info' | 'na' | 'todo' | 'done';
type Check = { id: string; group: string; label: string; status: Status; detail: string; fix: string; manual?: boolean; reviewedBy?: string | null; reviewedAt?: string | null; changed?: boolean };
type Counts = { pass: number; warn: number; fail: number; total: number };
type Scores = { content: number | null; technical: number | null };
type Langs = { fr: string; ar: string };
type Row = { file: string; url: string; title: string; keyphrase: string; intent: string; extra: string[]; langs: Langs; score: number; scores: Scores; cap: string | null; waiting: number; counts: Counts; manual: { done: number; total: number }; owner: Owner };
type List = { at: string; production: boolean; pages: Row[]; summary: { pages: number; average: number; withKeyphrase: number; failing: number; reviewed: number } };
export type View = Omit<Row, 'owner'> & { owner: Owner; versions: ('fr' | 'ar')[]; draft?: boolean; h1: string; words: number; production: boolean; builtAt: string; groups: [string, string][]; intents: string[]; checks: Check[]; serp: { title: string; url: string; description: string } };

const MARK: Record<Status, [string, string]> = { pass: ['✓', 'Passed'], warn: ['!', 'Warning'], fail: ['×', 'Failed'], info: ['i', 'Note'], na: ['–', 'Not run'], todo: ['○', 'To review'], done: ['✓', 'Reviewed'] };
const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
export const Score = ({ v, size = 'md' }: { v: number | null; size?: 'md' | 'lg' }) => <span className={`onp-score is-${size}`} style={{ ['--c' as string]: v === null ? 'var(--line-strong)' : tone(v) }}><b>{v ?? '—'}</b>{size === 'lg' && <small>/100</small>}</span>;

// ---------------------------------------------------------------- Every page
export function OnPageList() {
  const toast = useToast();
  const [d, setD] = useState<List | null>(null); const [f, setF] = useState('all'); const [q, setQ] = useState('');
  useEffect(() => { api<List>('/seo/onpage').then(setD).catch((e) => toast(e.message, true)); }, []);
  if (!d) return <Loading />;
  const pages = d.pages.filter((p) => p.file !== '404.html');
  const pick = (p: Row) => f === 'all' || (f === 'fix' ? p.counts.fail > 0 : f === 'nokw' ? !p.keyphrase : p.manual.total > 0 && p.manual.done === p.manual.total);
  const rows = pages.filter((p) => pick(p) && (!q || `${p.title} ${p.file} ${p.keyphrase}`.toLowerCase().includes(q.toLowerCase())));
  const cols: Column<Row>[] = [
    { key: 'score', header: 'Score', width: '84px', sort: (p) => p.score, csv: (p) => String(p.score), render: (p) => <Score v={p.score} /> },
    { key: 'page', header: 'Page', sort: (p) => p.title || p.file, csv: (p) => p.file, render: (p) => <div className="min-w-0"><b className="title">{p.title || p.file}</b><div className="sub mono">{p.file}</div></div> },
    { key: 'kw', header: 'Focus keyphrase', sort: (p) => p.keyphrase || '~', csv: (p) => p.keyphrase, render: (p) => p.keyphrase ? <span>{p.keyphrase}</span> : <span className="onp-missing">Not set</span> },
    { key: 'checks', header: 'Checks', sort: (p) => -(p.counts.fail * 100 + p.counts.warn), csv: (p) => `${p.counts.pass}/${p.counts.total}`, hideBelow: 760,
      render: (p) => <span className="onp-mini" title={`${p.counts.pass} passed, ${p.counts.warn} warnings, ${p.counts.fail} failed`}>
        <span className="onp-bar"><i className="is-pass" style={{ flex: p.counts.pass }} /><i className="is-warn" style={{ flex: p.counts.warn }} /><i className="is-fail" style={{ flex: p.counts.fail }} /></span>
        <small>{p.counts.fail ? `${p.counts.fail} failed` : p.counts.warn ? n(p.counts.warn, 'warning') : 'All passed'}</small></span> },
    { key: 'reviews', header: 'Reviews', align: 'right', hideBelow: 900, sort: (p) => p.manual.done, csv: (p) => `${p.manual.done}/${p.manual.total}`, render: (p) => <span className={p.manual.done === p.manual.total ? '' : 'sub'}>{p.manual.done}/{p.manual.total}</span> },
  ];
  return <div className="stack" style={{ gap: 16 }}>
    <div className="onp-summary">
      <div><small>Average on-page score</small><b style={{ color: tone(d.summary.average) }}>{d.summary.average}</b><span>across {n(d.summary.pages, 'page')}</span></div>
      <div><small>Focus keyphrase set</small><b>{d.summary.withKeyphrase}<em>/{d.summary.pages}</em></b><span>each page needs its own</span></div>
      <div><small>Pages with a failed check</small><b style={d.summary.failing ? { color: 'var(--bad)' } : undefined}>{d.summary.failing}</b><span>fix these first</span></div>
      <div><small>Fully reviewed</small><b>{d.summary.reviewed}<em>/{d.summary.pages}</em></b><span>intent, accuracy, originality, phone</span></div>
    </div>
    <section className="card">
      <ListToolbar tabs={[['all', 'All pages', pages.length], ['fix', 'Failed checks', pages.filter((p) => p.counts.fail).length], ['nokw', 'No keyphrase', pages.filter((p) => !p.keyphrase).length], ['reviewed', 'Reviewed', pages.filter((p) => p.manual.total && p.manual.done === p.manual.total).length]]}
        value={f} onChange={setF} q={q} setQ={setQ} placeholder="Search pages or keyphrases" />
      <DataTable id="seo-onpage" rows={rows} total={pages.length} rowKey={(p) => p.file} columns={cols} csvName="afcd-onpage-checklist" initialSort={{ key: 'score', dir: 'asc' }}
        onOpen={(p) => navigate(`/studio/seo/onpage/${p.file}`)} empty={<EmptyState icon="check" text="No pages here" />} />
      <p className="muted onp-foot">Checked live against the website build ({d.production ? 'production' : 'preview'} build, {ago(d.at)}). Keyword volume, rankings and Core Web Vitals need outside data and are not estimated here.</p>
    </section>
  </div>;
}

// ---------------------------------------------------------------- One page
export function OnPagePage({ file }: { file: string }) {
  const can = useCan(); const toast = useToast();
  const [v, setV] = useState<View | null>(null); const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [show, setShow] = useState<'todo' | 'all'>('todo');
  const take = useCallback((x: View) => { setV(x); }, []);
  useEffect(() => { api<View>(`/seo/onpage/${file}`).then(take).catch((e) => setErr(e.message)); }, [file]);
  if (err) return <section className="card"><div className="dt-empty"><Icon n="search" /><b>{err}</b><Link to="/studio/seo/onpage" className="btn btn-sm">All pages</Link></div></section>;
  if (!v) return <Loading />;
  async function review(c: Check, done: boolean) { setBusy(c.id); try { take(await post<View>(`/seo/onpage/${file}/review`, { id: c.id, done })); toast(done ? 'Marked as reviewed.' : 'Review removed.'); } catch (x) { toast((x as Error).message, true); } finally { setBusy(''); } }
  const edit = editorFor(v.owner, file);
  const titleCut = v.serp.title.length > 60 ? `${v.serp.title.slice(0, 59)}…` : v.serp.title;
  const descCut = v.serp.description.length > 160 ? `${v.serp.description.slice(0, 159)}…` : v.serp.description;
  return <div className="onp">
    <div className="onp-head">
      <Link to="/studio/seo/onpage" className="btn btn-sm btn-ghost"><Icon n="chev" style={{ transform: 'rotate(180deg)' }} width={14} height={14} />All pages</Link>
      <div className="min-w-0"><h2>{v.title || file}</h2><div className="sub mono">{v.url}</div></div>
      <div className="pills">{edit && <Link to={edit} className="btn btn-sm">{v.owner.kind === 'template' ? 'SEO settings' : `Open the ${v.owner.kind} editor`}</Link>}
        <a className="btn btn-sm btn-ghost" href={v.url} target="_blank" rel="noreferrer">View page<span className="sr-only"> (opens in a new tab)</span></a></div>
    </div>

    <div className="onp-layout">
      <aside className="onp-rail">
        <section className="card onp-card">
          <div className="onp-scorebox"><Score v={v.score} size="lg" /><div>
            <b>On-page score</b>
            <dl className="onp-halves"><div><dt>Keyword &amp; content</dt><dd style={{ color: v.scores.content === null ? undefined : tone(v.scores.content) }}>{v.scores.content ?? '—'}</dd></div>
              <div><dt>Technical</dt><dd style={{ color: v.scores.technical === null ? undefined : tone(v.scores.technical) }}>{v.scores.technical ?? '—'}</dd></div></dl></div></div>
          {v.cap && <p className="onp-cap">{v.cap}</p>}
          <div className="onp-tally"><span className="is-pass">{v.counts.pass} passed</span><span className="is-warn">{n(v.counts.warn, 'warning')}</span><span className="is-fail">{v.counts.fail} failed</span><span>{v.manual.done}/{v.manual.total} reviewed</span></div>
          <small className="muted">Studio’s checks of the built page ({v.production ? 'production' : 'preview'} build, {ago(v.builtAt)}). Not a Google ranking.</small>
        </section>

        <KeyphraseForm className="card onp-card" file={file} v={v} onSaved={take} />

        <section className="card onp-card">
          <h3>Search result preview</h3>
          <div className="onp-serp" aria-label="How the page may look in Google">
            <span className="onp-serp-url">{v.serp.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span>
            <span className="onp-serp-title">{titleCut || 'No title'}</span>
            <span className="onp-serp-desc">{descCut || 'No description: Google will pick text from the page.'}</span>
          </div>
          <small className="muted">From the page’s own title and description, cut where search results usually cut them. Google may still rewrite either.</small>
        </section>
      </aside>

      <div className="onp-main">
        <CheckGroups v={v} show={show} setShow={setShow} busy={busy} review={can('seo.update') ? review : undefined} />
        <p className="muted onp-foot">Not measured here: keyword volume and difficulty, rankings, and Core Web Vitals (they need Google or PageSpeed data). Connect Search Console in Integrations for clicks and positions.</p>
      </div>
    </div>
  </div>;
}

/** Overview card: the site's on-page state at a glance. */
export function OnPageCard() {
  const [d, setD] = useState<List | null>(null);
  useEffect(() => { api<List>('/seo/onpage').then(setD).catch(() => setD(null)); }, []);
  return <section className="card sp-mini"><h3>On-page checklist</h3>
    {!d ? <p className="muted">Loading…</p> : <ul className="sp-facts">
      <li><span>Average score</span><b style={{ color: tone(d.summary.average) }}>{d.summary.average}</b></li>
      <li><span>Focus keyphrase set</span><b>{d.summary.withKeyphrase}/{d.summary.pages}</b></li>
      <li><span>Pages with a failed check</span><b>{d.summary.failing}</b></li></ul>}
    <Link to="/studio/seo/onpage" className="btn btn-sm btn-ghost">Open the checklist</Link></section>;
}

const open = (c: Check) => !['pass', 'done', 'na'].includes(c.status);
const LANG_NAME = { fr: 'French', ar: 'Arabic' } as const;

/** Focus keyphrase, search intent, up to 4 extra keyphrases (synonyms, related searches) and the keyphrase of the
 *  French and Arabic versions. Used on the checklist page and in the page editor's SEO tab. */
export function KeyphraseForm({ file, v, onSaved, className = '' }: { file: string; v: View; onSaved: (x: View) => void; className?: string }) {
  const can = useCan(); const toast = useToast(); const edit = can('seo.update');
  const [kp, setKp] = useState(v.keyphrase); const [intent, setIntent] = useState(v.intent);
  const [extra, setExtra] = useState<string[]>(v.extra ?? []); const [langs, setLangs] = useState<Langs>(v.langs ?? { fr: '', ar: '' }); const [busy, setBusy] = useState(false);
  useEffect(() => { setKp(v.keyphrase); setIntent(v.intent); setExtra(v.extra ?? []); setLangs(v.langs ?? { fr: '', ar: '' }); }, [v.keyphrase, v.intent, (v.extra ?? []).join('|'), v.langs?.fr, v.langs?.ar]);
  const clean = extra.map((x) => x.trim()).filter(Boolean);
  const dirty = kp.trim() !== v.keyphrase || intent !== v.intent || clean.join('|') !== (v.extra ?? []).join('|') || langs.fr.trim() !== (v.langs?.fr ?? '') || langs.ar.trim() !== (v.langs?.ar ?? '');
  async function save(e?: React.FormEvent) {
    e?.preventDefault(); setBusy(true);
    try { onSaved(await put<View>(`/seo/onpage/${file}`, { keyphrase: kp.trim(), intent, extra: clean, langs: { fr: langs.fr.trim(), ar: langs.ar.trim() } })); refreshSeoScores(); toast(kp.trim() ? 'Keyphrases saved. The checks now use them.' : 'Keyphrase cleared.'); }
    catch (x) { toast(x instanceof ApiError && x.details?.length ? x.details[0].message : (x as Error).message, true); } finally { setBusy(false); }
  }
  return <form className={`onp-kw ${className}`} onSubmit={save}>
    <h3>Focus keyphrase</h3>
    <label className="field"><span className="sr-only">Focus keyphrase</span>
      <input className="input" value={kp} maxLength={80} disabled={!edit} placeholder="e.g. youth leadership programme Morocco" onChange={(e) => setKp(e.target.value)} /></label>
    <div className="field"><span className="onp-lbl">Extra keyphrases <small className="muted">(synonyms or related searches, up to 4)</small></span>
      {extra.map((x, i) => <div key={i} className="onp-extra">
        <input className="input" value={x} maxLength={80} disabled={!edit} aria-label={`Extra keyphrase ${i + 1}`} onChange={(e) => setExtra(extra.map((y, j) => (j === i ? e.target.value : y)))} />
        {edit && <button type="button" className="btn btn-sm btn-ghost" aria-label={`Remove extra keyphrase ${i + 1}`} onClick={() => setExtra(extra.filter((_, j) => j !== i))}><Icon n="x" width={14} height={14} /></button>}</div>)}
      {edit && extra.length < 4 && <button type="button" className="btn btn-sm btn-ghost onp-add" onClick={() => setExtra([...extra, ''])}><Icon n="plus" width={14} height={14} />Add a keyphrase</button>}</div>
    <label className="field"><span className="onp-lbl">Search intent</span>
      <select className="select" value={intent} disabled={!edit} onChange={(e) => setIntent(e.target.value)}>
        <option value="">Not chosen</option>{v.intents.map((i) => <option key={i} value={i}>{i[0].toUpperCase() + i.slice(1)}{i === 'informational' ? ' (learn something)' : i === 'navigational' ? ' (find AFCD or a page)' : i === 'commercial' ? ' (compare options)' : ' (act: apply, donate, register)'}</option>)}</select></label>
    {(v.versions ?? []).length > 0 && <div className="field"><span className="onp-lbl">Other languages</span>
      {(v.versions ?? []).map((l) => <label key={l} className="onp-extra"><span className="onp-lang">{LANG_NAME[l]}</span>
        <input className="input" dir={l === 'ar' ? 'rtl' : undefined} lang={l} value={langs[l]} maxLength={80} disabled={!edit} placeholder={l === 'fr' ? 'ex. programme de leadership des jeunes' : 'مثال: برنامج قيادة الشباب'} onChange={(e) => setLangs({ ...langs, [l]: e.target.value })} /></label>)}</div>}
    {edit ? <button className="btn btn-primary btn-sm" disabled={!dirty || busy}>{busy ? 'Saving…' : 'Save keyphrases'}</button> : <small className="muted">SEO editors set the keyphrases.</small>}
    <small className="muted">The search phrase this page should be found for. One per page; Studio warns when two pages compete.</small>
  </form>;
}

/** The checks, grouped, with a “needs attention / all” switch and the manual reviews. */
export function CheckGroups({ v, show, setShow, busy = '', review }: { v: View; show: 'todo' | 'all'; setShow: (x: 'todo' | 'all') => void; busy?: string; review?: (c: Check, done: boolean) => void }) {
  return <>
    <div className="between onp-filter"><b>{show === 'todo' ? `${v.checks.filter(open).length} to look at` : `${v.checks.length} checks`}</b>
      <div className="seg" role="group" aria-label="Show">{([['todo', 'Needs attention'], ['all', 'All checks']] as const).map(([k, l]) => <button key={k} type="button" className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => setShow(k)}>{l}</button>)}</div></div>
    {v.groups.map(([g, title], i) => {
      const all = v.checks.filter((c) => c.group === g); if (!all.length) return null;
      const list = show === 'all' ? all : all.filter(open);
      const f = all.filter((c) => c.status === 'fail').length, w = all.filter((c) => c.status === 'warn').length, todo = all.filter((c) => c.status === 'todo').length;
      return <section key={g} className={`card onp-group${list.length ? '' : ' is-clear'}`}>
        <div className="onp-group-h"><span className="onp-num">{String(i + 1).padStart(2, '0')}</span><h3>{title}</h3>
          {f + w + todo === 0 ? <span className="onp-badge is-pass">✓ All good</span> : <span className={`onp-badge is-${f ? 'fail' : w ? 'warn' : 'todo'}`}>{[f && `${f} failed`, w && n(w, 'warning'), todo && `${todo} to review`].filter(Boolean).join(' · ')}</span>}</div>
        {list.length > 0 && <ul>{list.map((c) => <li key={c.id} className={`onp-item is-${c.status}`}>
          <span className="onp-mark" role="img" aria-label={MARK[c.status][1]}>{MARK[c.status][0]}</span>
          <div className="min-w-0">
            <b>{c.label}{c.manual && <span className="onp-tag">Manual</span>}</b>
            <small>{c.detail}{c.manual && c.status === 'done' && c.reviewedAt ? ` ${fmtDate(c.reviewedAt)}.` : ''}</small>
            {c.fix && (c.status !== 'pass' && c.status !== 'done') && <details className="onp-fix"><summary>How to fix</summary><p>{c.fix}</p></details>}
          </div>
          {c.manual && review && <button type="button" className={`btn btn-sm${c.status === 'done' ? ' btn-ghost' : ''}`} disabled={busy === c.id} onClick={() => review(c, c.status !== 'done')}>{c.status === 'done' ? 'Undo' : c.changed ? 'Check again' : 'Mark as checked'}</button>}
        </li>)}</ul>}
      </section>;
    })}
  </>;
}

// ---------------------------------------------------------------- Score badges (lists, editor bar)
// One request per visit for every page's score; people without SEO access simply see no badge.
type ScoreMap = Record<string, { score: number; keyphrase: string }>;
let scoreMap: ScoreMap | null = null; let loading = false; const subs = new Set<() => void>();
function loadScores(force = false) {
  if (loading || (scoreMap && !force)) return; loading = true;
  api<{ scores: ScoreMap }>('/seo/onpage/scores').then((r) => { scoreMap = r.scores; }).catch(() => { scoreMap = scoreMap ?? {}; }).finally(() => { loading = false; subs.forEach((f) => f()); });
}
/** Re-reads the scores (after a keyphrase is saved or a page published). */
export const refreshSeoScores = () => loadScores(true);
export function useSeoScores(on = true) {
  const can = useCan(); const ok = on && can('seo.read');
  useEffect(() => { if (ok) loadScores(); }, [ok]);
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => (ok ? scoreMap : null));
}
/** A small coloured SEO score, Rank Math style: green from 90, orange from 70, red below. */
export function SeoBadge({ file, score }: { file?: string; score?: number | null }) {
  const m = useSeoScores(score === undefined);
  const v = score !== undefined ? score : file ? m?.[file] : undefined;
  const n = typeof v === 'number' ? v : v?.score; if (n === undefined || n === null) return null;
  const kw = typeof v === 'object' && v ? v.keyphrase : '';
  return <span className="seo-badge" style={{ ['--c' as string]: tone(n) }} title={`SEO score ${n}/100${kw ? ` · focus “${kw}”` : ' · no focus keyphrase yet'}`} aria-label={`SEO score ${n} out of 100`}><i aria-hidden="true" />{n}</span>;
}

// ---------------------------------------------------------------- The page editor's SEO tab
type SeoDetail = { defaults: { title: string; description: string; noindex: boolean } | null; override: { id: string; title: string; description: string; noindex: boolean; imageMediaId: string | null; status: string } | null };
const meter = (len: number, lo: number, hi: number) => (len === 0 ? 'is-fail' : len >= lo && len <= hi ? 'is-pass' : 'is-warn');

/** Rank Math / Yoast style SEO panel for a page being edited: the checklist runs on the unsaved draft as you work,
 *  with the focus keyphrases and the Google preview, whose title and description can be edited here. */
export function EditorSeoPanel({ file, path, values, layout, onScore }: { file: string; path: string; values: unknown; layout: unknown; onScore: (n: number | null) => void }) {
  const can = useCan(); const toast = useToast();
  const [v, setV] = useState<View | null>(null); const [err, setErr] = useState(''); const [checking, setChecking] = useState(false);
  const [show, setShow] = useState<'todo' | 'all'>('todo'); const [tick, setTick] = useState(0);
  const [sd, setSd] = useState<SeoDetail | null>(null); const [title, setTitle] = useState(''); const [desc, setDesc] = useState(''); const [busy, setBusy] = useState(false);
  const loadSeo = useCallback(() => api<SeoDetail>(`/seo/pages/${file}`).then((x) => { setSd(x); setTitle(x.override?.title || x.defaults?.title || ''); setDesc(x.override?.description || x.defaults?.description || ''); }).catch(() => setSd(null)), [file]);
  useEffect(() => { loadSeo(); }, [loadSeo]);
  // the live check: a moment after the last change, on the draft as it is now
  useEffect(() => {
    const t = setTimeout(() => { setChecking(true);
      post<View>(`${path}/seo`, { values, layout, title, description: desc }).then((x) => { setV(x); setErr(''); onScore(x.score); }).catch((e) => setErr(e.message)).finally(() => setChecking(false)); }, v ? 1200 : 0);
    return () => clearTimeout(t);
  }, [values, layout, title, desc, tick]);
  if (err && !v) return <p className="le-hint">{err}</p>;
  if (!v) return <p className="le-hint">Checking the page…</p>;
  const shown: View = { ...v, checks: v.checks.filter((c) => !c.manual) };
  const locked = sd?.override?.status === 'in_review';
  const own = { title: sd?.override?.title || sd?.defaults?.title || '', desc: sd?.override?.description || sd?.defaults?.description || '' };
  const seoDirty = !!sd && (title.trim() !== own.title || desc.trim() !== own.desc);
  async function saveSeo() {
    if (!sd) return; setBusy(true);
    try {
      await put(`/seo/pages/${file}`, { title: title.trim() === sd.defaults?.title ? '' : title.trim(), description: desc.trim() === sd.defaults?.description ? '' : desc.trim(),
        noindex: sd.override?.noindex ?? false, imageMediaId: sd.override?.imageMediaId ?? null });
      await loadSeo(); toast('Title and description saved as a draft. Send them for review in SEO → Page settings.');
    } catch (x) { toast(x instanceof ApiError && x.details?.length ? x.details[0].message : (x as Error).message, true); } finally { setBusy(false); }
  }
  const tCut = title.length > 60 ? `${title.slice(0, 59)}…` : title; const dCut = desc.length > 160 ? `${desc.slice(0, 159)}…` : desc;
  return <div className="le-seo stack">
    <div className="onp-scorebox"><Score v={v.score} size="lg" /><div>
      <b>SEO score {checking && <small className="muted">· checking…</small>}</b>
      <div className="onp-tally"><span className="is-pass">{v.counts.pass} passed</span><span className="is-warn">{n(v.counts.warn, 'warning')}</span><span className="is-fail">{v.counts.fail} failed</span></div>
      <small className="muted">Checked on your unsaved draft. Studio’s checks, not a Google ranking.</small></div></div>
    {v.cap && <p className="onp-cap">{v.cap}</p>}

    <KeyphraseForm file={file} v={v} onSaved={() => setTick((x) => x + 1)} />

    <section className="le-serp">
      <h3>Google preview</h3>
      <div className="onp-serp" aria-label="How the page may look in Google">
        <span className="onp-serp-url">{v.serp.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span>
        <span className="onp-serp-title">{tCut || 'No title'}</span>
        <span className="onp-serp-desc">{dCut || 'No description: Google will pick text from the page.'}</span>
      </div>
      {sd ? <fieldset disabled={!can('seo.update') || locked} className="stack" style={{ gap: 10 }}>
        <label className="field"><span className="onp-lbl">SEO title</span><input className="input" value={title} maxLength={70} onChange={(e) => setTitle(e.target.value)} />
          <span className={`le-meter ${meter(title.length, 30, 60)}`}><i style={{ width: `${Math.min(100, (title.length / 60) * 100)}%` }} /></span><small className="muted">{title.length} / 60 characters</small></label>
        <label className="field"><span className="onp-lbl">Meta description</span><textarea className="input" rows={3} value={desc} maxLength={170} onChange={(e) => setDesc(e.target.value)} />
          <span className={`le-meter ${meter(desc.length, 70, 160)}`}><i style={{ width: `${Math.min(100, (desc.length / 160) * 100)}%` }} /></span><small className="muted">{desc.length} / 160 characters</small></label>
        {locked ? <small className="muted">These settings are in review. Withdraw them in SEO → Page settings to edit.</small>
          : can('seo.update') && <button type="button" className="btn btn-sm btn-primary" disabled={!seoDirty || busy} onClick={saveSeo}>{busy ? 'Saving…' : 'Save title and description'}</button>}
        {sd.override && <small className="muted">Status: {sd.override.status.replace('_', ' ')}. <Link to={`/studio/seo/pages/${file}`}>Open in SEO → Page settings</Link></small>}
      </fieldset> : <small className="muted">The title and description of this page are set in its own settings.</small>}
    </section>

    <CheckGroups v={shown} show={show} setShow={setShow} />
    <small className="muted">Manual reviews (search intent, accuracy, originality, phone) are in <Link to={`/studio/seo/onpage/${file}`}>SEO → On-page</Link>.</small>
  </div>;
}

/** The “SEO” column of a content list: the score of the item's live page (none until it is live). */
export function seoColumn<R>(fileOf: (r: R) => string | null): Column<R> {
  return { key: 'seo', header: 'SEO', width: '76px', hideBelow: 900, render: (r) => { const f = fileOf(r); return f ? <SeoBadge file={f} /> : <span className="sub">—</span>; } };
}
