// Pages: every website page Studio edits in one list (the homepage, the website's fixed pages and custom pages built
// from blocks), searched, filtered and sorted by the server (/pages/index). Opening a page goes to its own editor.
import { SeoBadge } from './SeoOnPage.tsx';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, post, ApiError } from '../api.ts';
import { Icon, Modal, ago, fmtDate, navigate, useCan, useMe, useToast } from '../ui.tsx';
import { useUrlState } from '../DataTable.tsx';
import { MoreMenu, PreviewDrawer, type MenuItem, type PreviewKind } from '../PageShell.tsx';
import { PageState, liveLine, type LiveSource, type Published, type Working } from '../pageStatus.tsx';

type Action = 'open' | 'edit' | 'preview' | 'submit' | 'withdraw' | 'approve' | 'publish' | 'unpublish' | 'archive' | 'restore' | 'import';
export type PageItem = {
  id: string; title: string; file: string; route: string; type: 'homepage' | 'site' | 'custom'; typeLabel: string;
  editor: 'homepage' | 'page-text' | 'structured' | 'builder'; editorHref: string; api: string;
  published: Published; live: LiveSource; working: Working; updatedAt: string | null; publishedAt: string | null; note: string | null; actions: Action[];
};
type Index = { rows: PageItem[]; total: number; counts: Record<string, number>; query: { q: string; status: string; type: string; sort: string } };

const STATUS_OPTS: [string, string][] = [['all', 'All pages'], ['published', 'Published'], ['unpublished', 'Unpublished'], ['changes', 'Unpublished changes'], ['in_review', 'In review'], ['approved', 'Approved'], ['archived', 'Archived']];
const TYPE_OPTS: [string, string][] = [['all', 'All types'], ['homepage', 'Homepage'], ['site', 'Website pages'], ['custom', 'Custom pages']];
const SORT_OPTS: [string, string][] = [['updated', 'Last updated'], ['title', 'Title A–Z'], ['route', 'Address']];
const TYPE_ICON: Record<PageItem['type'], string> = { homepage: 'home', site: 'book', custom: 'layers' };
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

/** What a quick preview shows for this page (the server previews the saved working copy). */
const previewKind = (r: PageItem): PreviewKind => (r.working !== 'none' ? 'draft' : r.live === 'original' ? 'original' : r.published === 'published' ? 'live' : 'draft');

export function PagesList() {
  const can = useCan(); const me = useMe(); const toast = useToast();
  const [st, set] = useUrlState({ status: 'all', type: 'all', q: '', sort: 'updated' });
  const [data, setData] = useState<Index | null>(null); const [err, setErr] = useState('');
  const [q, setQ] = useState(st.q);
  const [creating, setCreating] = useState(false);
  const [preview, setPreview] = useState<PageItem | null>(null);
  const [confirm, setConfirm] = useState<{ row: PageItem; action: 'publish' | 'unpublish' | 'archive' } | null>(null);
  const [busy, setBusy] = useState('');
  const seq = useRef(0);
  const load = () => {
    const n = ++seq.current;
    const p = new URLSearchParams({ q: st.q, status: st.status, type: st.type, sort: st.sort });
    return api<Index>(`/pages/index?${p}`).then((d) => { if (n === seq.current) { setData(d); setErr(''); } }).catch((e) => setErr((e as Error).message));
  };
  useEffect(() => { load(); }, [st.q, st.status, st.type, st.sort]);
  useEffect(() => { const t = setTimeout(() => { if (q !== st.q) set('q', q); }, 250); return () => clearTimeout(t); }, [q]);

  const siteUrl = (me.siteUrl ?? '').replace(/\/$/, '');
  const liveUrl = (r: PageItem) => (siteUrl && r.published === 'published' ? `${siteUrl}${r.route}` : null);
  async function run(r: PageItem, action: Action, label: string) {
    setBusy(r.id);
    try {
      if (action === 'import') { const x = await post<{ imported: number }>('/about/import'); toast(`Imported ${x.imported} page${x.imported === 1 ? '' : 's'} from the current website`); }
      else if (action === 'publish' || action === 'unpublish') await post(`${r.api}/${action}`);
      else await post(`${r.api}/transition`, { action });
      toast(`${r.title}: ${label}`);
      await load();
    } catch (e) { toast(e instanceof ApiError && e.details?.length ? `${e.message} ${e.details.map((d) => d.message).join(' ')}` : (e as Error).message, true); }
    finally { setBusy(''); }
  }
  const menu = (r: PageItem): MenuItem[] => {
    const has = (a: Action) => r.actions.includes(a);
    const out: MenuItem[] = [];
    const l = liveUrl(r);
    if (l) out.push({ label: 'View on the website', icon: 'ext', run: () => window.open(l, '_blank', 'noopener') });
    if (has('preview')) out.push({ label: 'Quick preview', icon: 'eye', run: () => setPreview(r) });
    out.push({ label: 'Copy the address', icon: 'globe', hint: r.route, run: () => { navigator.clipboard?.writeText(l ?? r.route).then(() => toast('Address copied'), () => toast(r.route)); } });
    const wf: MenuItem[] = [];
    if (has('submit')) wf.push({ label: 'Submit for review', icon: 'send', run: () => run(r, 'submit', 'submitted for review') });
    if (has('approve')) wf.push({ label: 'Approve', icon: 'check', hint: 'Someone other than the author approves.', run: () => run(r, 'approve', 'approved') });
    if (has('publish')) wf.push({ label: 'Publish', icon: 'rocket', run: () => setConfirm({ row: r, action: 'publish' }) });
    if (has('withdraw')) wf.push({ label: 'Withdraw from review', icon: 'undo', run: () => run(r, 'withdraw', 'back to draft') });
    if (has('import')) wf.push({ label: 'Import the current content', icon: 'upload', hint: 'Brings the website’s text into Studio so it can be edited.', run: () => run(r, 'import', 'imported') });
    if (has('restore')) wf.push({ label: 'Restore', icon: 'undo', run: () => run(r, 'restore', 'restored as a draft') });
    const danger: MenuItem[] = [];
    if (has('unpublish')) danger.push({ label: r.type === 'custom' ? 'Unpublish' : 'Restore the original text', icon: 'eyeoff', danger: true, hint: r.type === 'custom' ? 'Takes the page off the website.' : 'The website shows the text written in its source again.', run: () => setConfirm({ row: r, action: 'unpublish' }) });
    if (has('archive')) danger.push({ label: 'Archive', icon: 'archive', danger: true, run: () => setConfirm({ row: r, action: 'archive' }) });
    return [...out, ...wf.map((x, i) => ({ ...x, sep: i === 0 })), ...danger.map((x, i) => ({ ...x, sep: i === 0 }))];
  };
  const open = (r: PageItem) => navigate(r.editorHref);
  const filtered = st.q || st.status !== 'all' || st.type !== 'all';
  const clear = () => { setQ(''); set('q', ''); set('status', 'all'); set('type', 'all'); };

  return <>
    <div className="page-h">
      <div><h1>Pages</h1><p>Manage your website pages in one place.</p></div>
      {can('page.create') && <button className="btn btn-primary" onClick={() => setCreating(true)}><Icon n="plus" />New Page</button>}
    </div>
    <section className="card pm">
      <div className="pm-tools" role="search">
        <label className="pm-search"><Icon n="search" width={15} height={15} aria-hidden="true" />
          <input className="input" type="search" placeholder="Search by title or address" aria-label="Search pages" value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} /></label>
        <select className="select" aria-label="Status" value={st.status} onChange={(e) => set('status', e.target.value)}>
          {STATUS_OPTS.map(([v, l]) => <option key={v} value={v}>{l}{data && v !== 'all' ? ` (${data.counts[v] ?? 0})` : ''}</option>)}</select>
        <select className="select" aria-label="Type" value={st.type} onChange={(e) => set('type', e.target.value)}>
          {TYPE_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <select className="select pm-sort" aria-label="Sort by" value={st.sort} onChange={(e) => set('sort', e.target.value)}>
          {SORT_OPTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </div>
      {err && <div className="notice n-bad" role="alert" style={{ margin: 12 }}>{err}</div>}
      {!data ? <div className="pm-wait">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="pm-skel"><span className="skeleton" /><span className="skeleton" /></div>)}</div>
        : data.rows.length === 0 ? <div className="pm-empty"><Icon n="search" /><b>{filtered ? 'No pages match these filters' : 'No pages yet'}</b>{filtered && <button className="btn btn-sm" onClick={clear}>Clear filters</button>}</div>
        : <table className="pm-table">
          <thead><tr><th>Page</th><th className="pm-c-url">Address</th><th>Status</th>{can('seo.read') && <th className="pm-c-seo">SEO</th>}<th className="pm-c-when">Updated</th><th className="pm-c-act"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{data.rows.map((r) => <tr key={r.id} className={busy === r.id ? 'is-busy' : ''} onDoubleClick={() => open(r)}>
            <td className="pm-c-page">
              <span className="pm-ico" aria-hidden="true"><Icon n={TYPE_ICON[r.type]} width={16} height={16} /></span>
              <span className="min-w-0"><a className="pm-title" href={r.editorHref} onClick={(e) => { e.preventDefault(); open(r); }}>{r.title}</a>
                <span className="pm-sub">{r.typeLabel}<span className="pm-sub-url"> · <span className="mono">{r.route}</span></span></span>
                {r.note && <span className="pm-note">{r.note}</span>}</span>
            </td>
            <td className="pm-c-url"><span className="mono">{r.route}</span></td>
            <td className="pm-c-state"><PageState published={r.published} working={r.working} /><span className="pm-live">{liveLine(r.published, r.live, r.publishedAt)}</span></td>
            {can('seo.read') && <td className="pm-c-seo">{r.published ? <SeoBadge file={r.file} /> : <span className="muted">—</span>}</td>}
            <td className="pm-c-when">{r.updatedAt ? <span title={fmtDate(r.updatedAt)}>{ago(r.updatedAt)}</span> : <span className="muted" title="Not edited in Studio yet">—</span>}</td>
            <td className="pm-c-act"><span className="pm-acts">
              {r.actions.includes('preview') && <button className="btn btn-sm btn-ghost pm-wide" onClick={() => setPreview(r)}><Icon n="eye" />Preview</button>}
              <button className="btn btn-sm pm-wide" onClick={() => open(r)}><Icon n={r.actions.includes('edit') ? 'edit' : 'chev'} />{r.actions.includes('edit') ? 'Edit' : 'Open'}</button>
              <MoreMenu label={`More actions for ${r.title}`} items={[{ label: r.actions.includes('edit') ? 'Edit' : 'Open', icon: 'edit', run: () => open(r) }, ...menu(r)]} />
            </span></td>
          </tr>)}</tbody>
        </table>}
      {data && data.rows.length > 0 && <div className="pm-foot muted">{data.rows.length === data.total ? `${data.total} page${data.total === 1 ? '' : 's'}` : `${data.rows.length} of ${data.total} pages`}</div>}
    </section>
    {preview && <PreviewDrawer title={preview.title} api={preview.api} kind={previewKind(preview)} liveUrl={liveUrl(preview)} onClose={() => setPreview(null)} />}
    {confirm && <ConfirmDialog {...confirm} busy={busy === confirm.row.id} onClose={() => setConfirm(null)}
      onConfirm={async () => { const { row, action } = confirm; await run(row, action, { publish: 'published', unpublish: row.type === 'custom' ? 'unpublished' : 'original text restored', archive: 'archived' }[action]); setConfirm(null); }} />}
    {creating && <NewPage onClose={() => setCreating(false)} />}
  </>;
}

function ConfirmDialog({ row, action, busy, onClose, onConfirm }: { row: PageItem; action: 'publish' | 'unpublish' | 'archive'; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  const text = {
    publish: [`Publish “${row.title}”?`, `The approved version goes live at ${row.route}. The website is rebuilt, which takes a moment.`, 'Publish'],
    unpublish: row.type === 'custom'
      ? [`Unpublish “${row.title}”?`, `${row.route} is taken off the website. The page and its history stay in Studio as a draft.`, 'Unpublish']
      : [`Restore the original text of “${row.title}”?`, 'The website shows the text written in its source again. The Studio version stays as a draft and its history is kept.', 'Restore original'],
    archive: [`Archive “${row.title}”?`, 'The page is not on the website. Archived pages are listed under the Archived filter and can be restored.', 'Archive'],
  }[action];
  return <Modal size="sm" title={text[0]} onClose={onClose}>
    <div className="modal-b"><p style={{ margin: 0 }}>{text[1]}</p></div>
    <div className="modal-f"><button className="btn" onClick={onClose}>Cancel</button><button className={`btn ${action === 'publish' ? 'btn-primary' : 'btn-danger'}`} disabled={busy} onClick={onConfirm}>{busy ? 'Working…' : text[2]}</button></div>
  </Modal>;
}

/** New Page: choose what to start from, then a title and an address; the address is checked as you type. Only custom
 *  pages are created here: the homepage and the website's fixed pages already exist and are in the list. */
function NewPage({ onClose }: { onClose: () => void }) {
  const [templates, setTemplates] = useState<{ id: string; label: string; description: string }[]>([]);
  const [f, setF] = useState({ title: '', slug: '', template: 'content' }); const [touched, setTouched] = useState(false);
  const [check, setCheck] = useState<{ ok: boolean; message?: string; route?: string } | null>(null);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { api<{ templates: { id: string; label: string; description: string }[] }>('/pages/catalog').then((c) => setTemplates(c.templates)).catch((e) => setErr((e as Error).message)); }, []);
  useEffect(() => {
    if (!f.slug) { setCheck(null); return; }
    const t = setTimeout(() => { api<{ ok: boolean; message?: string; route?: string }>(`/pages/route-check?slug=${encodeURIComponent(f.slug)}`).then(setCheck).catch(() => setCheck(null)); }, 250);
    return () => clearTimeout(t);
  }, [f.slug]);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try { const p = await post<{ id: string }>('/pages', f); navigate(`/studio/pages/${p.id}`); }
    catch (x) { setErr(x instanceof ApiError ? (x.details?.[0]?.message ?? x.message) : 'Could not create the page.'); setBusy(false); }
  }
  return <Modal title="New Page" onClose={onClose}><form onSubmit={submit}>
    <div className="modal-b stack">
      <div className="field"><span>1. Start from</span><div className="choice-grid">{templates.map((t) => (
        <label key={t.id} className={`choice${f.template === t.id ? ' on' : ''}`}><input type="radio" name="tpl" checked={f.template === t.id} onChange={() => setF({ ...f, template: t.id })} /><span><b>{t.label}</b><small>{t.description}</small></span></label>))}</div>
        <small>A custom page is built from AFCD’s approved blocks. The homepage and pages such as Our Story or Contact already exist: find them in the list.</small></div>
      <div className="row">
        <label className="field"><span>2. Page title</span><input className="input" autoFocus value={f.title} maxLength={80} onChange={(e) => setF({ ...f, title: e.target.value, slug: touched ? f.slug : slugify(e.target.value) })} required /></label>
        <label className="field"><span>Address</span><div className="pm-slug"><span className="mono muted">/</span><input className="input mono" aria-label="Address" aria-invalid={check?.ok === false} aria-describedby="pm-slug-msg" value={f.slug} onChange={(e) => { setTouched(true); setF({ ...f, slug: slugify(e.target.value) }); }} required /></div>
          <small id="pm-slug-msg" className={check?.ok === false ? 'pm-bad' : ''}>{!f.slug ? 'Made from the title. Lower-case letters, numbers and hyphens.' : check?.ok === false ? check.message : check?.route ? `The page will be at ${check.route}` : 'Checking…'}</small></label>
      </div>
      {err && <div className="notice n-bad">{err}</div>}
    </div>
    <div className="modal-f"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !f.title || !f.slug || check?.ok === false}>{busy ? 'Creating…' : 'Create and open the editor'}</button></div>
  </form></Modal>;
}
