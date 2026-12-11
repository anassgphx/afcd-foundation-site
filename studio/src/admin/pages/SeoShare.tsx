// Share images: how each page looks when its link is shared, the picture Studio suggests, and the approval.
// Nothing changes on the website until an administrator publishes (server: modules/seo/share.ts).
import { useCallback, useEffect, useState } from 'react';
import { api, post } from '../api.ts';
import { useSite } from '../site.ts';
import { Icon, Link, Modal, useCan, useToast } from '../ui.tsx';
import { MediaPicker, type MediaItem } from './Media.tsx';
import { Loading } from './Dashboard.tsx';
import { EmptyState, FilterTabs } from '../DataTable.tsx';
import { editorFor } from './Seo.tsx';
import './seo-share.css';

type Status = 'waiting' | 'nophoto' | 'photo' | 'general' | 'settings';
type Page = { file: string; title: string; description: string; owner: { kind: string; id?: string; label: string }; status: Status;
  mediaId: string | null; suggestion: { mediaId: string; source: string } | null; note: string | null };
type View = { pages: Page[]; images: Record<string, string> };
/** What will be published for a page: a photo, or null for the general AFCD picture. */
type Picks = Record<string, { mediaId: string | null }>;

const LABEL: Record<Status, string> = { waiting: 'Waiting for you', nophoto: 'No photo', photo: 'Approved', general: 'AFCD picture', settings: 'Approved' };
const KIND: Record<string, string> = { project: 'Project', story: 'Story', event: 'Event', publication: 'Publication', opportunity: 'Opportunity', page: 'Page', template: 'Page' };
const PAGE_SIZE = 24;
const many = (n: number) => `${n} page${n === 1 ? '' : 's'}`;

export function ShareImages() {
  const toast = useToast(); const can = useCan(); const site = useSite();
  const [d, setD] = useState<View | null>(null); const [failed, setFailed] = useState('');
  const [tab, setTab] = useState('waiting'); const [q, setQ] = useState(''); const [shown, setShown] = useState(PAGE_SIZE);
  const [picks, setPicks] = useState<Picks>({}); const [picking, setPicking] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false); const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setD(await api<View>('/seo/share')); setFailed(''); } catch (e) { setFailed((e as Error).message); } }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setShown(PAGE_SIZE); }, [tab, q]);
  if (!d) return failed ? <section className="card"><div className="dt-empty"><Icon n="search" /><b>Share images could not load</b><small>{failed}</small><button className="btn" onClick={load}>Try again</button></div></section> : <Loading />;

  const mayPublish = can('seo.publish');
  const is: Record<string, (p: Page) => boolean> = { waiting: (p) => p.status === 'waiting', nophoto: (p) => p.status === 'nophoto', photo: (p) => p.status === 'photo' || p.status === 'settings', general: (p) => p.status === 'general', all: () => true };
  const count = (k: string) => d.pages.filter(is[k]).length;
  const list = d.pages.filter((p) => is[tab](p) && (!q || `${p.title} ${p.file}`.toLowerCase().includes(q.toLowerCase())));
  const visible = list.slice(0, shown);
  const suggested = list.filter((p) => p.status === 'waiting' && p.suggestion);
  const chosen = Object.keys(picks).length;
  const allOn = suggested.length > 0 && suggested.every((p) => picks[p.file]);

  const pick = (file: string, mediaId: string | null) => setPicks((s) => ({ ...s, [file]: { mediaId } }));
  const drop = (file: string) => setPicks((s) => { const n = { ...s }; delete n[file]; return n; });
  const selectAll = () => setPicks((s) => {
    const n = { ...s };
    for (const p of suggested) { if (allOn) delete n[p.file]; else n[p.file] ??= { mediaId: p.suggestion!.mediaId }; }
    return n;
  });
  function choose(file: string, m: MediaItem) {
    if (!m.rightsConfirmed) return toast('Confirm this photo’s usage rights in the Media Library first.', true);
    if (m.width < 600 || m.height < 315) return toast('This photo is too small. Choose one that is at least 600 × 315.', true);
    pick(file, m.id);
  }
  async function publish() {
    setBusy(true);
    try {
      const r = await post<{ pages: number; changed: number }>('/seo/share/publish', { pages: picks });
      toast(r.changed ? `Share images published for ${many(r.pages)}` : `Saved for ${many(r.pages)}`);
      setPicks({}); await load();
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); setConfirm(false); }
  }
  const src = (id: string | null) => (id ? `/studio/api/seo/share/image/${id}?v=${d.images[id] ?? ''}` : '/studio/api/seo/share/image/general');

  return <>
    <section className="card ssh-top">
      <p className="muted">This is what people see when a page’s link is shared on WhatsApp, Facebook or LinkedIn. {mayPublish ? 'Choose the pictures you like, then publish them together.' : 'An administrator approves the pictures.'}</p>
      <div className="ssh-tools">
        <FilterTabs value={tab} onChange={setTab} tabs={[['waiting', 'Waiting for you', count('waiting')], ['nophoto', 'No photo', count('nophoto')], ['photo', 'Approved', count('photo')], ['general', 'AFCD picture', count('general')], ['all', 'All', count('all')]]} />
        <label className="search"><Icon n="search" /><span className="sr-only">Search pages</span><input className="input" placeholder="Search pages" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      </div>
      {mayPublish && suggested.length > 0 && <button className="btn" onClick={selectAll}>{allOn ? 'Clear these' : `Choose all ${suggested.length} suggested`}</button>}
    </section>

    {list.length === 0 ? <section className="card"><EmptyState icon="image" text={q ? 'No pages match' : tab === 'waiting' ? 'Nothing is waiting' : 'No pages here'}
      sub={q ? 'Try another word.' : tab === 'waiting' ? 'New pages with a photo will appear here.' : tab === 'nophoto' ? 'Every page has a photo to use.' : 'Pages you approve will appear here.'} /></section>
      : <ul className="ssh-grid">{visible.map((p) => {
        const on = picks[p.file]; const photo = on ? on.mediaId : p.status === 'waiting' ? p.suggestion?.mediaId ?? null : p.mediaId;
        const locked = p.status === 'settings' || !mayPublish;
        const from = on ? (on.mediaId ? (on.mediaId === p.suggestion?.mediaId ? p.suggestion.source : 'Your choice') : 'General AFCD picture')
          : p.status === 'waiting' ? `Suggested: ${p.suggestion?.source.toLowerCase()}` : p.status === 'nophoto' ? 'General AFCD picture now' : p.status === 'photo' ? 'On the website' : p.status === 'settings' ? 'Set in Page settings' : 'General AFCD picture';
        const edit = editorFor(p.owner, p.file);
        return <li key={p.file} className={`ssh-card${on ? ' on' : ''}`}>
          <div className="ssh-head"><span className="ssh-kind">{KIND[p.owner.kind] ?? 'Page'}</span><span className={`ssh-st is-${p.status}`}>{on ? 'Chosen' : LABEL[p.status]}</span></div>
          <div className="ssh-prev">
            <img src={src(photo)} alt="" width={1200} height={630} loading="lazy" decoding="async" />
            <div><small>{site.host}</small><b>{p.title}</b><p>{p.description}</p></div>
          </div>
          <p className="ssh-from">{from}</p>
          {p.note && <p className="ssh-note">{p.note}</p>}
          <div className="ssh-acts">
            {locked ? (p.status === 'settings' && <Link className="btn btn-sm" to={`/studio/seo/pages/${p.file}`}>Open Page settings</Link>)
              : on ? <button className="btn btn-sm" aria-label={`Undo the choice for ${p.title}`} onClick={() => drop(p.file)}>Undo</button>
              : p.status === 'waiting' && p.suggestion ? <button className="btn btn-sm btn-primary" aria-label={`Use this picture for ${p.title}`} onClick={() => pick(p.file, p.suggestion!.mediaId)}>Use this</button> : null}
            {!locked && <button className="btn btn-sm" aria-label={`Pick a photo for ${p.title}`} onClick={() => setPicking(p.file)}>{p.status === 'nophoto' && !on ? 'Pick a photo' : 'Change photo'}</button>}
            {!locked && !on && p.status === 'waiting' && p.mediaId && <button className="btn btn-sm" aria-label={`Keep the current picture for ${p.title}`} onClick={() => pick(p.file, p.mediaId)}>Keep current</button>}
            {!locked && !(on ? on.mediaId === null : p.status === 'general') && <button className="btn btn-sm btn-ghost" aria-label={`Keep the AFCD picture for ${p.title}`} onClick={() => pick(p.file, null)}>Keep AFCD picture</button>}
            {locked && p.status !== 'settings' && edit && <Link className="btn btn-sm btn-ghost" to={edit}>Open editor</Link>}
          </div>
        </li>;
      })}</ul>}
    {list.length > shown && <div className="ssh-more"><button className="btn" onClick={() => setShown((n) => n + PAGE_SIZE)}>Show more ({list.length - shown} left)</button></div>}

    {chosen > 0 && <div className="ssh-bar" role="region" aria-label="Chosen pictures"><b aria-live="polite">{many(chosen)} chosen</b><span />
      <button className="btn btn-ghost" onClick={() => setPicks({})} disabled={busy}>Clear</button><button className="btn btn-primary" onClick={() => setConfirm(true)} disabled={busy}>Publish…</button></div>}
    {picking && <MediaPicker onClose={() => setPicking(null)} onPick={(m) => { if (m[0]) choose(picking, m[0]); setPicking(null); }} />}
    {confirm && <Modal title={`Publish share images for ${many(chosen)}?`} size="sm" onClose={() => { if (!busy) setConfirm(false); }}
      footer={<><button className="btn" onClick={() => setConfirm(false)} disabled={busy}>Cancel</button><button className="btn btn-primary" onClick={publish} disabled={busy}>{busy ? 'Publishing…' : 'Publish'}</button></>}>
      <div className="modal-b"><p>The new pictures go on the website now. Links already shared may keep their old picture for a while.</p></div></Modal>}
  </>;
}
