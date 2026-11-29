// Shared parts of Pages: the editor header every page editor uses (builder, fixed pages, homepage), the ⋯ More menu
// and the quick preview drawer.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { post } from './api.ts';
import { Icon, navigate } from './ui.tsx';
import { PageState, liveLine, type LiveSource, type Published, type Working } from './pageStatus.tsx';
import './pages-manager.css';

export type MenuItem = { label: string; icon: string; run: () => void; hint?: string; danger?: boolean; disabled?: boolean; sep?: boolean };

/** A ⋯ button with a menu of actions. Closes on Escape, a click outside or after an action. */
export function MoreMenu({ items, label = 'More actions', className = 'btn btn-ghost icon-btn', text }: { items: MenuItem[]; label?: string; className?: string; text?: string }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null); const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!at) return;
    const off = (e: Event) => { if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setAt(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setAt(null); btn.current?.focus(); } };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', key); window.addEventListener('resize', off); window.addEventListener('scroll', off, true);
    menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', key); window.removeEventListener('resize', off); window.removeEventListener('scroll', off, true); };
  }, [at]);
  useLayoutEffect(() => {   // keep the menu on screen
    const m = menu.current; if (!m || !at) return;
    const r = m.getBoundingClientRect();
    if (r.bottom > innerHeight - 8 && btn.current) { const b = btn.current.getBoundingClientRect(); setAt({ ...at, top: Math.max(8, b.top - r.height - 6) }); }
  }, [at?.left]);
  if (!items.length) return null;
  const open = () => { const r = btn.current!.getBoundingClientRect(); setAt(at ? null : { top: r.bottom + 6, left: Math.max(8, Math.min(innerWidth - 248, r.right - 240)) }); };
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(i + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
  };
  return <>
    <button ref={btn} type="button" className={className} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={!!at} onClick={open}>{text ?? <span aria-hidden="true" className="pm-dots">⋯</span>}</button>
    {at && <div ref={menu} className="dt-menu" role="menu" style={{ top: at.top, left: at.left }} onKeyDown={move}>
      {items.map((it, i) => <div key={it.label} style={{ display: 'contents' }}>{it.sep && i > 0 && <hr />}
        <button type="button" role="menuitem" className={it.danger ? 'danger' : ''} disabled={it.disabled} onClick={() => { setAt(null); it.run(); }}>
          <Icon n={it.icon} width={15} height={15} /><span>{it.label}{it.hint && <small>{it.hint}</small>}</span></button></div>)}
    </div>}
  </>;
}

/** The header of every page editor: back to Pages, title and public address, state, save state, then the editor's
 *  own tools, Preview, Save draft, the next workflow step and More. */
export function EditorBar({ title, route, state, saveState, chips, tools, onPreview, previewBusy, save, primary, more }: {
  title: string; route: string; state: { published: Published; working: Working; live: LiveSource; publishedAt?: string | null } | null;
  saveState?: ReactNode; chips?: ReactNode; tools?: ReactNode;
  onPreview: () => void; previewBusy?: boolean;
  save?: { run: () => void; disabled?: boolean; busy?: boolean } | null;
  primary?: ReactNode; more: MenuItem[];
}) {
  return <div className="b-bar pm-bar">
    <button className="btn btn-ghost icon-btn" onClick={() => navigate('/studio/pages')} aria-label="Back to Pages" title="Back to Pages"><Icon n="chev" style={{ transform: 'rotate(180deg)' }} /></button>
    <div className="b-title"><b>{title}</b><span className="mono muted" title={state ? liveLine(state.published, state.live, state.publishedAt) : undefined}>{route}</span></div>
    {state ? <PageState published={state.published} working={state.working} compact /> : <span className="pill">Original</span>}
    {saveState && <span className="muted pm-save" role="status">{saveState}</span>}
    {chips}
    <span style={{ flex: 1 }} />
    {tools}
    <button className="btn" onClick={onPreview} disabled={previewBusy}><Icon n="eye" /><span className="pm-lbl">{previewBusy ? 'Building…' : 'Preview'}</span></button>
    {save && <button className="btn" onClick={save.run} disabled={save.disabled || save.busy} title="Save draft (⌘S)"><Icon n="save" /><span className="pm-lbl">{save.busy ? 'Saving…' : 'Save draft'}</span></button>}
    {primary}
    <MoreMenu items={more} />
  </div>;
}

/** Quick preview of a page's saved draft at desktop or phone width, built by the server like a real publish.
 *  `kind` says honestly what the preview shows. */
export type PreviewKind = 'draft' | 'live' | 'original';
export const PREVIEW_NOTE: Record<PreviewKind, string> = {
  draft: 'Preview of the saved draft. Edits not saved yet are not included. Visitors still see the live version.',
  live: 'No edits are waiting, so this is the version visitors see now.',
  original: 'No edits in Studio yet, so this is the page as written in the website source, the version visitors see now.',
};
export function PreviewDrawer({ title, api, kind, liveUrl, onClose }: { title: string; api: string; kind: PreviewKind; liveUrl?: string | null; onClose: () => void }) {
  const [url, setUrl] = useState(''); const [err, setErr] = useState(''); const [device, setDevice] = useState<'desktop' | 'phone'>(() => (innerWidth < 760 ? 'phone' : 'desktop'));
  const box = useRef<HTMLDivElement>(null); const [w, setW] = useState(800);
  useEffect(() => { post<{ url: string }>(`${api}/preview`).then((r) => setUrl(r.url)).catch((e) => setErr((e as Error).message)); }, [api]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width)); ro.observe(el); return () => ro.disconnect();
  }, []);
  const width = device === 'desktop' ? 1280 : 390;
  const scale = Math.min(1, (w - 2) / width);
  return <div className="pm-drawer-wrap" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <aside className="pm-drawer" role="dialog" aria-modal="true" aria-label={`Preview of ${title}`}>
      <div className="pm-drawer-h">
        <div className="min-w-0"><b>{title}</b><small>{kind === 'draft' ? 'Saved draft' : 'Live version'}</small></div>
        <div className="seg" role="group" aria-label="Device">
          <button className={device === 'desktop' ? 'on' : ''} onClick={() => setDevice('desktop')} aria-label="Desktop" title="Desktop"><Icon n="monitor" width={15} height={15} style={{ verticalAlign: -3 }} /></button>
          <button className={device === 'phone' ? 'on' : ''} onClick={() => setDevice('phone')} aria-label="Mobile" title="Mobile"><Icon n="phone" width={15} height={15} style={{ verticalAlign: -3 }} /></button>
        </div>
        {url && <a className="btn btn-ghost icon-btn" href={url} target="_blank" rel="noopener" aria-label="Open the preview in a new tab" title="Open in a new tab"><Icon n="ext" /></a>}
        <button className="btn btn-ghost icon-btn" onClick={onClose} aria-label="Close the preview" autoFocus><Icon n="x" /></button>
      </div>
      <p className={`pm-drawer-note${kind === 'draft' ? ' is-draft' : ''}`}>{PREVIEW_NOTE[kind]}{liveUrl && kind === 'draft' && <> <a href={liveUrl} target="_blank" rel="noopener">See the live page</a>.</>}</p>
      <div className="pm-drawer-b" ref={box}>
        {err ? <div className="notice n-bad" role="alert">{err}</div>
          : !url ? <div className="pm-drawer-wait"><span className="skeleton" style={{ width: 16, height: 16, borderRadius: 8 }} />Building the preview…</div>
          : <div className="pm-frame" style={{ width: width * scale, height: '100%' }}><iframe title={`Preview of ${title}`} src={url} style={{ width, height: `${100 / scale}%`, transform: `scale(${scale})` }} /></div>}
      </div>
    </aside>
  </div>;
}
