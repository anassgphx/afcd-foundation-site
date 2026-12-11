// Homepage editor (Studio V2): section navigator (left), live canvas of the real page (center), inspector (right).
// Sections are the homepage's own sections (move, hide, edit their marked fields) and blocks from the section library
// (add, duplicate, move, hide, remove, edit). The canvas is composed by the same code as the published build.
// Undo/redo cover every change; autosave keeps drafts; review and publishing are unchanged.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, post, put, ApiError } from '../api.ts';
import { Icon, Modal, fmtDate, useCan, useMe, useToast } from '../ui.tsx';
import { EditorBar } from '../PageShell.tsx';
import { stateOf } from '../pageStatus.tsx';
import { MediaPicker, type MediaItem } from './Media.tsx';
import { DesignFields, FieldEditor, type BlockDef, type Design } from './Builder.tsx';
import '../live-editor.css';
import { EditorSeoPanel, SeoBadge } from './SeoOnPage.tsx';
/** Longest plain text a homepage field takes; matches TEXT_MAX in modules/home/service.ts. */
const TEXT_MAX = 800;
import { Loading } from './Dashboard.tsx';

type FieldDef = { key: string; type: 'text' | 'split' | 'rich' | 'link' | 'tail' | 'image' | 'stories' | 'href' | 'label'; section: string; sectionId: string | null; label: string; default: any };
type Entry = { kind: 'section'; id: string; hidden: boolean } | { kind: 'block'; id: string; type: string; v: number; hidden: boolean; props: Record<string, any>; design?: Design };
type PageInfo = { route?: string; file: string; label: string; noun: string; layout: boolean; blocks?: boolean };
const HOME_PAGE: PageInfo = { file: 'index.html', label: 'Homepage', noun: 'homepage', layout: true, blocks: true };
type Data = { page?: PageInfo; staleKeys?: string[]; fields: FieldDef[]; siteSections: { id: string; label: string }[]; layout: Entry[]; catalog: BlockDef[]; media: MediaItem[]; problems: string[]; issues?: Issue[];
  content: null | { id: string; status: string; values: Record<string, any>; layout: Entry[] | null; publishedRevisionId: string | null; publishedAt: string | null; updatedAt: string };
  history: { revisions: { id: string; number: number; reason: string; createdAt: string }[]; comments: { id: string; kind: string; body: string; createdAt: string }[] } };
type State = { values: Record<string, any>; layout: Entry[] };
const DEVICES = [[1280, 'monitor', 'Desktop'], [820, 'tablet', 'Tablet'], [390, 'phone', 'Mobile']] as const;
const GROUPS = ['Live', 'Text', 'Media', 'Content', 'Action', 'Structure'];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => (x % 36).toString(36)).join('') + Date.now().toString(36).slice(-4);
const SECTION_ICON: Record<string, string> = { hero: 'image', 'who-we-are': 'users', purpose: 'heart', pillars: 'layers', projects: 'folder', impact: 'dash', news: 'log', events: 'calendar', partners: 'partner', 'get-involved': 'send',
  calls: 'send', contact: 'mail' };

/** `path` is the page's API ('/home', '/page-text/contact.html'); pages without a layout only edit their marked text. */
export function HomeEditor({ path = '/home' }: { path?: string }) {
  const can = useCan(); const me = useMe(); const toast = useToast();
  const [d, setD] = useState<Data | null>(null);
  const [st, setSt] = useState<State>({ values: {}, layout: [] });
  const [past, setPast] = useState<State[]>([]); const [future, setFuture] = useState<State[]>([]);
  const [sel, setSel] = useState<string | null>('hero');
  const [tab, setTab] = useState<'content' | 'design'>('content');
  const [device, setDevice] = useState(1280);
  const [save, setSave] = useState<'saved' | 'saving' | 'unsaved' | 'failed'>('saved');
  const [busy, setBusy] = useState(''); const [errs, setErrs] = useState<string[]>([]);
  const [media, setMedia] = useState<Record<string, MediaItem>>({});
  const [links, setLinks] = useState<string[]>([]);
  const [dialog, setDialog] = useState<null | { kind: 'image'; key: string; story?: number } | { kind: 'library'; at?: number } | { kind: 'preview' | 'publish' | 'unpublish' | 'changes' | 'history' }>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);   // ⋯ actions menu of a section
  const [url, setUrl] = useState(''); const [comment, setComment] = useState('');
  const [html, setHtml] = useState('');
  const base = useRef<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [focusKey, setFocusKey] = useState<{ key: string; n: number } | null>(null);   // field clicked in the canvas
  const [issuesOpen, setIssuesOpen] = useState(false);
  const scrollY = useRef(0);
  const fromCanvas = useRef(false);
  const actionsRef = useRef<(id: string) => Act[]>(() => []); const runActRef = useRef<(id: string, a: string) => void>(() => {});
  const labelRef = useRef<(id: string) => string>((id) => id); const scaleRef = useRef(1);   // canvas scroll, kept across reloads so typing never jumps the page back to the top
  const box = useRef<HTMLDivElement>(null);
  // live editor: the panel shows the library or the section list when nothing is selected
  const [panel, setPanel] = useState<'add' | 'sections' | 'seo'>('add');
  const [seoScore, setSeoScore] = useState<number | null>(null);
  const [addAt, setAddAt] = useState<number | undefined>(undefined);
  const [find, setFind] = useState(''); const [screens, setScreens] = useState(false);
  // typing straight on the page: the canvas is not reloaded while a text is being typed (it already shows it)
  const typing = useRef<null | { key: string; pushed: boolean; stale: boolean }>(null);
  const [tick, setTick] = useState(0);
  const stRef = useRef(st); stRef.current = st;
  const moveRef = useRef<(from: number, to: number) => void>(() => {});
  const justDragged = useRef(false);
  const [size, setSize] = useState({ w: 900, h: 700 });
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height })); ro.observe(el); return () => ro.disconnect(); });

  const load = useCallback(async () => {
    const [x, cat] = await Promise.all([api<Data>(path), api<{ links: string[] }>('/pages/catalog').catch(() => ({ links: [] }))]);
    setD(x); setLinks(cat.links); setSt({ values: x.content?.values ?? {}, layout: x.layout }); setPast([]); setFuture([]);
    setMedia(Object.fromEntries(x.media.map((m) => [m.id, m]))); base.current = x.content?.updatedAt ?? null;
    // edits of texts that are no longer on the page: the draft is saved once without them (autosave), which clears them
    const stale = x.staleKeys ?? [];
    const canClean = stale.length > 0 && can('page.update') && ['draft', 'changes_requested'].includes(x.content?.status ?? '');
    setSave(canClean ? 'unsaved' : 'saved');
    if (canClean) toast(`${stale.length} edited text${stale.length === 1 ? ' is' : 's are'} no longer on the page (${stale.join(', ')}). The draft is saved without ${stale.length === 1 ? 'it' : 'them'}.`);
  }, [path]);
  useEffect(() => { load().catch((e) => toast(e.message, true)); }, [load]);

  const P = d?.page ?? HOME_PAGE; const layoutOn = P.layout; const addOn = layoutOn && P.blocks !== false;   // pages without blocks only show, hide and reorder
  const status = d?.content?.status ?? 'draft'; const live = !!d?.content?.publishedRevisionId;
  const editable = !!d && can('page.update') && status !== 'in_review';
  const defs = useMemo(() => new Map((d?.catalog ?? []).map((b) => [b.type, b])), [d]);
  const label = (e: Entry) => (e.kind === 'section' ? d?.siteSections.find((s) => s.id === e.id)?.label ?? e.id : defs.get(e.type)?.label ?? e.type);

  // ---- every change goes through here: undo history + unsaved state
  const change = (next: State) => { setPast((p) => [...p.slice(-80), st]); setFuture([]); setSt(next); setSave('unsaved'); };
  const undo = () => { if (!past.length) return; setFuture((f) => [st, ...f]); setSt(past[past.length - 1]); setPast((p) => p.slice(0, -1)); setSave('unsaved'); };
  const redo = () => { if (!future.length) return; setPast((p) => [...p, st]); setSt(future[0]); setFuture((f) => f.slice(1)); setSave('unsaved'); };
  const setLayout = (layout: Entry[]) => change({ ...st, layout });
  const move = (from: number, to: number) => { if (to < 0 || to >= st.layout.length || from === to) return; const l = [...st.layout]; const [x] = l.splice(from, 1); l.splice(to, 0, x); setLayout(l); };
  const toggle = (id: string) => setLayout(st.layout.map((e) => (e.id === id ? { ...e, hidden: !e.hidden } : e)));
  const duplicate = (id: string) => { const i = st.layout.findIndex((e) => e.id === id); const e = st.layout[i]; if (e.kind !== 'block') return; const copy = { ...structuredClone(e), id: rid() }; const l = [...st.layout]; l.splice(i + 1, 0, copy); setLayout(l); setSel(copy.id); };
  const remove = (id: string) => { setLayout(st.layout.filter((e) => e.id !== id)); if (sel === id) setSel(null); toast('Section deleted from the draft. ⌘Z brings it back.'); };
  const addBlock = (type: string, at?: number) => {
    const def = defs.get(type)!; const nb: Entry = { kind: 'block', id: rid(), type, v: def.version, hidden: false, props: structuredClone(def.defaults) };
    const i = sel ? st.layout.findIndex((e) => e.id === sel) : -1; const l = [...st.layout]; l.splice(at ?? (i >= 0 ? i + 1 : l.length), 0, nb);
    setLayout(l); setSel(nb.id); setDialog(null);
  };
  /** Every action a section offers, in one place: the ⋯ menu, the canvas toolbar and the keyboard use the same list.
   *  Site sections come from the page code: they can be hidden and restored, not deleted or copied. Nothing here
   *  publishes; every action edits the draft. */
  const actionsFor = (id: string): Act[] => {
    const i = st.layout.findIndex((e) => e.id === id); const e = st.layout[i]; if (!e) return [];
    const site = e.kind === 'section'; const off = !editable ? `Read-only: this version is in review or you cannot edit the ${P.noun}.` : undefined;
    const editAct: Act = { id: 'edit', label: 'Edit', icon: 'edit', kbd: '↵', run: () => { setSel(id); setTimeout(() => document.querySelector<HTMLElement>('.b-right input, .b-right textarea, .b-right select')?.focus(), 80); } };
    if (!layoutOn) return [editAct];   // this page's sections stay as written: only their text is edited
    return [
      editAct,
      ...(addOn ? [
        { id: 'above', label: 'Add section above', icon: 'plus', off, run: () => setDialog({ kind: 'library', at: i }) },
        { id: 'below', label: 'Add section below', icon: 'plus', off, run: () => setDialog({ kind: 'library', at: i + 1 }) },
        { id: 'dup', label: 'Duplicate', icon: 'copy', kbd: '⌘D', off: off ?? (site ? 'Site sections are built from the page code and cannot be copied. Add a section from the library instead.' : undefined), run: () => duplicate(id) },
      ] as Act[] : []),
      { id: 'up', label: 'Move up', icon: 'up', kbd: '⌥↑', off: off ?? (i === 0 ? 'Already first.' : undefined), run: () => move(i, i - 1) },
      { id: 'down', label: 'Move down', icon: 'down', kbd: '⌥↓', off: off ?? (i === st.layout.length - 1 ? 'Already last.' : undefined), run: () => move(i, i + 1) },
      { id: 'hide', label: e.hidden ? (site ? `Restore on the ${P.noun}` : `Show on the ${P.noun}`) : `Hide from the ${P.noun}`, icon: e.hidden ? 'eye' : 'eyeoff', kbd: 'H', off, run: () => { toggle(id); toast(e.hidden ? `${label(e)} is back on the ${P.noun} draft` : `${label(e)} hidden in the draft. ⌘Z undoes it.`); } },
      site
        ? { id: 'del', label: e.hidden ? 'Already hidden' : 'Delete (hides it)', icon: 'trash', kbd: '⌫', danger: true, off: off ?? (e.hidden ? 'Site sections cannot be deleted; this one is already hidden. Use Restore to bring it back.' : undefined), run: () => { toggle(id); toast(`Site sections cannot be deleted, so ${label(e)} is hidden instead. Restore brings it back.`); } }
        : { id: 'del', label: 'Delete', icon: 'trash', kbd: '⌫', danger: true, off, run: () => remove(id) },
    ];
  };
  const runAct = (id: string, act: string) => { const a = actionsFor(id).find((x) => x.id === act); if (a && !a.off) a.run(); else if (a?.off) toast(a.off, true); };
  const setField = (f: FieldDef, v: any) => { const n = { ...st.values }; if (v === null || same(v, f.default)) delete n[f.key]; else n[f.key] = v; change({ ...st, values: n }); };
  const setProps = (id: string, props: Record<string, any>) => setLayout(st.layout.map((e) => (e.id === id && e.kind === 'block' ? { ...e, props } : e)));

  // ---- live canvas: the real page with the unsaved working copy (debounced)
  useEffect(() => {
    if (!d) return;
    if (typing.current) { typing.current.stale = true; return; }
    const t = setTimeout(() => { post<{ html: string }>(`${path}/canvas`, { values: st.values, layout: st.layout }).then((r) => setHtml(r.html)).catch((e) => setErrs([e.message])); }, 250);
    return () => clearTimeout(t);
  }, [st, d, tick]);
  /** A text typed on the page: one undo step per typing session, unsaved until autosave. */
  const typeValue = (key: string, v: string) => {
    const f = d?.fields.find((x) => x.key === key); if (!f || !v) return;
    const t = typing.current; if (t && !t.pushed) { t.pushed = true; setPast((p) => [...p.slice(-80), stRef.current]); setFuture([]); }
    if (t) t.stale = true;
    setSt((s) => { const n = { ...s.values }; if (same(v, f.default)) delete n[key]; else n[key] = v; return { ...s, values: n }; });
    setSave('unsaved');
  };
  const startTyping = (el: HTMLElement, e: MouseEvent) => {
    const doc = el.ownerDocument; const key = el.dataset.sf!;
    const head = key.match(/\.head\.(num|label|meta)$/)?.[1]; const max = head ? HEAD_MAX[head] : key.endsWith('.value') ? 24 : TEXT_MAX;
    typing.current = { key, pushed: false, stale: false };
    el.setAttribute('contenteditable', 'plaintext-only'); el.focus({ preventScroll: true });
    const r = (doc as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(e.clientX, e.clientY);
    if (r && el.contains(r.startContainer)) { const s = doc.getSelection(); s?.removeAllRanges(); s?.addRange(r); }
    el.oninput = () => {
      let v = el.innerText.replace(/\s*\n\s*/g, ' ');
      if (v.length > max) { v = v.slice(0, max); el.innerText = v; }
      doc.querySelectorAll<HTMLElement>(`[data-sf="${CSS.escape(key)}"]`).forEach((o) => { if (o !== el) o.textContent = v; });   // copies of this text on the page
      typeValue(key, v.trim());
    };
    el.onkeydown = (ev) => {
      if (ev.key === 'Enter' || ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); el.blur(); }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'a') { ev.preventDefault(); const s = doc.getSelection(); const r = doc.createRange(); r.selectNodeContents(el); s?.removeAllRanges(); s?.addRange(r); }
    };
    el.onblur = () => {
      el.removeAttribute('contenteditable'); el.oninput = null; el.onkeydown = null; el.onblur = null;
      if (!el.innerText.trim()) el.innerText = String(stRef.current.values[key] ?? d?.fields.find((x) => x.key === key)?.default ?? '');   // a text is never left empty
      const t = typing.current; typing.current = null; if (t?.stale) setTick((x) => x + 1);
    };
  };
  /** Drag a section by its handle on the page; a blue line shows where it goes. */
  const startSectionDrag = (ev: PointerEvent, id: string) => {
    const fr = frame.current; const doc = fr?.contentDocument; const win = fr?.contentWindow; if (!doc || !win) return;
    ev.preventDefault(); ev.stopPropagation();
    const R = doc.documentElement; const line = doc.createElement('div'); line.className = 'le-line'; doc.body.append(line); doc.body.classList.add('le-dragging');
    let y = ev.clientY; let to: number | null = null;
    const place = () => {
      const l = [...doc.querySelectorAll<HTMLElement>('main > [data-block-id]')]; if (!l.length) return;
      let i = l.findIndex((w) => { const r = w.getBoundingClientRect(); return y < r.top + r.height / 2; }); if (i < 0) i = l.length;
      to = i; const ref = l[Math.min(i, l.length - 1)].getBoundingClientRect();
      line.style.top = `${(i < l.length ? ref.top : ref.bottom) + win.scrollY - 3}px`;
    };
    const tm = setInterval(() => { if (y < 90) win.scrollBy(0, -24); else if (y > win.innerHeight - 90) win.scrollBy(0, 24); place(); }, 40);
    const mv = (m: PointerEvent) => { y = m.clientY; place(); };
    const done = (ok: boolean) => {
      clearInterval(tm); R.removeEventListener('pointermove', mv); R.removeEventListener('pointerup', up); R.removeEventListener('pointercancel', no);
      line.remove(); doc.body.classList.remove('le-dragging');
      const from = stRef.current.layout.findIndex((x) => x.id === id);
      if (ok && to !== null && from >= 0) { const t = to > from ? to - 1 : to; if (t !== from) { moveRef.current(from, t); toast('Section moved. Undo brings it back.'); } }
    };
    const up = () => done(true); const no = () => done(false);
    R.addEventListener('pointermove', mv); R.addEventListener('pointerup', up); R.addEventListener('pointercancel', no);
    try { R.setPointerCapture(ev.pointerId); } catch { /* the pointer already left */ }
    place();
  };
  /** Drag a section from the library onto the page. */
  const startLibraryDrag = (e: React.PointerEvent<HTMLButtonElement>, type: string, name: string) => {
    if (e.button !== 0 || e.pointerType === 'touch' || !editable) return;
    const b = e.currentTarget; const x0 = e.clientX, y0 = e.clientY; let live = false; let to: number | null = null; let cy = 0;
    const fr = frame.current; const doc = fr?.contentDocument; const win = fr?.contentWindow; if (!fr || !doc || !win) return;
    const ghost = document.createElement('div'); ghost.className = 'le-ghost'; ghost.textContent = name;
    const line = doc.createElement('div'); line.className = 'le-line';
    let tm = 0;
    const place = () => {
      const l = [...doc.querySelectorAll<HTMLElement>('main > [data-block-id]')]; if (!l.length) return;
      let i = l.findIndex((w) => { const r = w.getBoundingClientRect(); return cy < r.top + r.height / 2; }); if (i < 0) i = l.length;
      to = i; const ref = l[Math.min(i, l.length - 1)].getBoundingClientRect();
      line.style.top = `${(i < l.length ? ref.top : ref.bottom) + win.scrollY - 3}px`;
    };
    b.setPointerCapture(e.pointerId);
    b.onpointermove = (m) => {
      if (!live && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
      if (!live) { live = true; document.body.append(ghost); tm = window.setInterval(() => { if (to === null) return; if (cy < 90) win.scrollBy(0, -24); else if (cy > win.innerHeight - 90) win.scrollBy(0, 24); place(); }, 40); }
      ghost.style.left = `${m.clientX + 14}px`; ghost.style.top = `${m.clientY + 10}px`;
      const r = fr.getBoundingClientRect(); const inside = m.clientX >= r.left && m.clientX <= r.right && m.clientY >= r.top && m.clientY <= r.bottom;
      if (!inside) { to = null; line.remove(); return; }
      cy = (m.clientY - r.top) / scaleRef.current; if (!line.isConnected) doc.body.append(line); place();
    };
    const off = () => { b.onpointermove = null; b.onpointerup = null; b.onpointercancel = null; clearInterval(tm); ghost.remove(); line.remove(); };
    b.onpointerup = () => { off(); if (!live) return; justDragged.current = true; setTimeout(() => { justDragged.current = false; }, 60); if (to !== null) { addBlock(type, to); setAddAt(undefined); } };
    b.onpointercancel = off;
  };
  const wire = useCallback(() => {
    const doc = frame.current?.contentDocument; if (!doc) return;
    if (!doc.getElementById('le-css')) { const css = doc.createElement('style'); css.id = 'le-css'; css.textContent = LE_CANVAS_CSS; doc.head.append(css); }
    const fieldOf = new Map((d?.fields ?? []).map((f) => [f.key, f]));
    doc.querySelectorAll<HTMLElement>('[data-block-id]').forEach((el) => {
      el.classList.toggle('is-selected', el.dataset.blockId === sel);
      el.onclick = (e) => {
        const t = e.target as HTMLElement;
        if (t.closest('[contenteditable]')) return;   // typing: the click only moves the caret
        e.preventDefault(); e.stopPropagation();
        if (t.closest('.le-ui')) return;
        // a click on a text or photo of the page opens that exact field; a plain text can be typed right there
        const f = t.closest<HTMLElement>('[data-sf]');
        if (el.dataset.blockId !== sel) fromCanvas.current = true; setSel(el.dataset.blockId!); setTab('content');
        if (f && el.contains(f)) { setFocusKey((x) => ({ key: f.dataset.sf!, n: (x?.n ?? 0) + 1 })); if (f.classList.contains('le-type')) startTyping(f, e); }
      };
    });
    doc.querySelectorAll<HTMLElement>('[data-sf]').forEach((el) => { const f = fieldOf.get(el.dataset.sf!);
      el.classList.toggle('le-type', !!(editable && f && f.type === 'text' && !el.children.length && el.tagName !== 'IMG' && !el.closest('[data-hidden]'))); });
    // the blue tool bar on the selected section, and "Add here" below it (same actions as the ⋯ menu)
    doc.querySelectorAll('.sx-bar,.le-ui').forEach((x) => x.remove());
    const host = sel ? doc.querySelector<HTMLElement>(`[data-block-id="${sel}"]`) : null;
    if (host && layoutOn) {
      const z = String(1 / scaleRef.current);
      const top = doc.createElement('div'); top.className = 'le-ui le-wrap le-top';
      const bar = doc.createElement('div'); bar.className = 'le-bar'; bar.style.zoom = z; top.append(bar);
      const tool = (ic: string, text: string, off?: string) => { const b = doc.createElement('button'); b.type = 'button'; b.innerHTML = `${LE_ICON[ic] ?? ''}<span>${text}</span>`; b.title = off ?? text; b.setAttribute('aria-label', text); if (off) b.setAttribute('aria-disabled', 'true'); bar.append(b); return b; };
      if (editable) { const g = tool('drag', 'Drag'); g.classList.add('le-grip'); g.onpointerdown = (ev) => startSectionDrag(ev, sel!); g.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); }; }
      for (const a of actionsRef.current(sel!)) {
        const text = ({ up: 'Up', down: 'Down', dup: 'Copy', hide: a.label.startsWith('Hide') ? 'Hide' : 'Show', del: 'Remove' } as Record<string, string>)[a.id]; if (!text) continue;
        if ((a.id === 'del' || a.id === 'dup') && st.layout.find((x) => x.id === sel)?.kind === 'section') continue;   // the website's own sections are hidden, not removed or copied
        const b = tool(a.id === 'hide' && text === 'Show' ? 'eye' : a.id, text, a.off);
        b.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); runActRef.current(sel!, a.id); };
      }
      host.append(top);
      if (editable && addOn) {
        const bot = doc.createElement('div'); bot.className = 'le-ui le-wrap le-bot';
        const add = doc.createElement('button'); add.type = 'button'; add.className = 'le-add'; add.style.zoom = z; add.innerHTML = `${LE_ICON.plus}<span>Add here</span>`;
        add.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); const i = stRef.current.layout.findIndex((x) => x.id === sel); setAddAt(i + 1); setSel(null); setPanel('add'); toast(`Choose a section. It goes below “${labelRef.current(sel!)}”.`); };
        bot.append(add); host.append(bot);
      }
    }
    doc.onkeydown = (ev) => { if ((ev.target as HTMLElement)?.isContentEditable) return; keysRef.current(ev, /INPUT|TEXTAREA|SELECT/.test((ev.target as HTMLElement)?.tagName ?? '')); };
    doc.querySelectorAll<HTMLElement>('[data-sf]').forEach((el) => el.classList.toggle('sf-on', el.dataset.sf === focusKey?.key && !!el.closest(`[data-block-id="${sel}"]`)));
    const win = frame.current?.contentWindow; if (win) win.onscroll = () => { scrollY.current = win.scrollY; };
  }, [sel, focusKey, st.layout, editable, d]);
  const pending = useRef(false);   // a section picked before the canvas finished loading
  const reveal = useCallback(() => {
    const el = frame.current?.contentDocument?.querySelector<HTMLElement>(`[data-block-id="${sel}"]`); const win = frame.current?.contentWindow;
    if (!el || !win) { pending.current = true; return; }
    const top = Math.max(0, Math.round(el.getBoundingClientRect().top + win.scrollY));
    win.scrollTo({ top, behavior: 'instant' as ScrollBehavior }); scrollY.current = top;   // smooth scrolling stalls inside the scaled canvas
  }, [sel]);
  useEffect(() => { wire(); }, [wire]);
  useEffect(() => { const t = setTimeout(wire, 0); return () => clearTimeout(t); }, [size.w, size.h, device]);   // the page's tool bar keeps its size when the canvas is scaled
  // scroll to a section picked in the list; a click on the page itself leaves the view where it is
  useEffect(() => { if (fromCanvas.current) fromCanvas.current = false; else reveal(); }, [sel]);
  const onFrameLoad = useCallback(() => { const w = frame.current?.contentWindow; const y = scrollY.current;
    const put = () => w?.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior });
    put(); requestAnimationFrame(put); wire();
    if (pending.current) { pending.current = false; reveal(); } }, [wire, reveal]);
  // focus and flash the inspector field that matches the clicked text or photo
  useEffect(() => {
    if (!focusKey) return;
    const t = setTimeout(() => {
      const box = document.querySelector<HTMLElement>(`[data-field="${CSS.escape(focusKey.key)}"]`); if (!box) return;
      box.closest('details')?.setAttribute('open', '');
      box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      if (!typing.current) box.querySelector<HTMLElement>('input,textarea,button')?.focus({ preventScroll: true });
      box.classList.remove('hp-flash'); void box.offsetWidth; box.classList.add('hp-flash');
    }, 60);
    return () => clearTimeout(t);
  }, [focusKey]);

  // ---- saving: explicit, and automatic 3 s after the last change (never over newer work, never while approved)
  const showErr = (e: unknown) => setErrs(e instanceof ApiError && e.details?.length ? (e.details as { path: string; message: string }[]).map((x) => x.message) : [e instanceof Error ? e.message : 'Something went wrong.']);
  const doSave = useCallback(async (quiet = false): Promise<boolean> => {
    setSave('saving'); setErrs([]);
    try {
      const r = await put<{ updatedAt: string; problems: string[] }>(path, { values: st.values, layout: st.layout, baseUpdatedAt: base.current });
      base.current = r.updatedAt; setSave('saved');
      const fresh = await api<Data>(path); setD(fresh); base.current = fresh.content?.updatedAt ?? null;
      if (!quiet) toast(live ? `Draft saved. The live ${P.noun} is unchanged until you publish.` : 'Draft saved. Submit it for review when it is ready.');
      return true;
    } catch (e) { setSave('failed'); showErr(e); return false; }
  }, [st, live, path, P.noun]);
  useEffect(() => {
    if (save !== 'unsaved' || !editable || status === 'approved') return;
    const t = setTimeout(() => { doSave(true); }, 3000);
    return () => clearTimeout(t);
  }, [st, save, editable, status, doSave]);
  // section shortcuts (also inside the canvas): ⌥↑ ⌥↓ move, ⌘D duplicate, H hide, ⌫ delete, ↵ edit
  const sectionKeys = (e: KeyboardEvent, typing: boolean) => {
    if (typing || !sel || dialog) return; const mod = e.metaKey || e.ctrlKey; const k = e.key;
    const act = e.altKey && k === 'ArrowUp' ? 'up' : e.altKey && k === 'ArrowDown' ? 'down' : mod && k.toLowerCase() === 'd' ? 'dup'
      : !mod && !e.altKey && k.toLowerCase() === 'h' ? 'hide' : !mod && (k === 'Delete' || k === 'Backspace') ? 'del' : null;
    if (act) { e.preventDefault(); runAct(sel, act); }
  };
  const keysRef = useRef(sectionKeys); keysRef.current = sectionKeys;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey; const typing = /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement)?.tagName ?? '');
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); if (save !== 'saved' && editable) doSave(); }
      if (mod && e.key.toLowerCase() === 'z' && !typing && editable) { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      sectionKeys(e, typing);
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  });
  useEffect(() => { const k = (e: BeforeUnloadEvent) => { if (save === 'unsaved' || save === 'saving') e.preventDefault(); }; window.addEventListener('beforeunload', k); return () => window.removeEventListener('beforeunload', k); }, [save]);

  async function act(action: string, extra: Record<string, unknown> = {}) {
    if (save !== 'saved' && !(await doSave(true))) return;
    setBusy(action); setErrs([]);
    try { await post(`${path}/transition`, { action, ...extra }); await load(); setDialog(null); setComment(''); toast({ submit: 'Sent for review. Reviewers are notified; it can be published once approved.', approve: 'Approved. It is ready to publish.', request_changes: 'Sent back to the author with your note.', withdraw: 'Back to draft. You can edit it again.' }[action] ?? 'Done'); }
    catch (e) { setDialog(null); showErr(e); } finally { setBusy(''); }
  }
  async function deliver(kind: 'publish' | 'unpublish') {
    setBusy(kind); try { await post(`${path}/${kind}`); await load(); setDialog(null); toast(kind === 'publish' ? `Published and verified on the ${P.noun}` : `The ${P.noun} shows its original version again`); }
    catch (e) { setDialog(null); showErr(e); } finally { setBusy(''); }
  }
  async function preview() { if (save !== 'saved' && !(await doSave(true))) return; setBusy('preview'); try { const r = await post<{ url: string }>(`${path}/preview`); setUrl(r.url); setDialog({ kind: 'preview' }); } catch (e) { showErr(e); } finally { setBusy(''); } }

  actionsRef.current = actionsFor; runActRef.current = runAct; moveRef.current = move; labelRef.current = (id) => { const e = st.layout.find((x) => x.id === id); return e ? label(e) : id; };
  if (!d) return <Loading />;
  // one quiet status chip in the header instead of a banner; banners are kept for things that need action
  const reviewable = d.content && ['draft', 'changes_requested'].includes(status);
  const nothing = d.problems.length === 1 && /nothing is changed/i.test(d.problems[0]);
  const chip: { text: string; tone: 'muted' | 'ok' | 'warn' | 'info'; tip?: string } | null =
    status === 'in_review' ? { text: 'In review · read-only', tone: 'info', tip: 'Withdraw it to edit.' }
    : status === 'approved' ? { text: 'Approved · ready to publish', tone: 'ok' }
    : !reviewable || save !== 'saved' ? null
    : nothing || !d.content ? { text: 'No changes', tone: 'muted', tip: 'Edit a section to start a draft.' }
    : d.problems.length ? { text: `${d.problems.length} to fix before review`, tone: 'warn' }
    : { text: 'Ready for review', tone: 'ok' };
  const scale = Math.min(1, Math.max(0.1, (size.w - 8) / device)); const canvasH = Math.max(400, size.h - 28); scaleRef.current = scale;
  const selEntry = st.layout.find((e) => e.id === sel) ?? null;
  // problems from the last save, each with its place: shown on the chip, as dots on the sections, and as a list
  const issues = chip?.tone === 'warn' ? (d.issues ?? d.problems.map((message) => ({ message, section: null, field: null }))) : [];
  const issuesIn = (id: string) => issues.filter((i) => i.section === id).length;
  const where = (i: Issue) => {
    const e = i.section ? st.layout.find((x) => x.id === i.section) : null;
    if (!e) return 'Whole page';
    const f = i.field ? d.fields.find((x) => x.key === i.field) : null;
    const prop = !f && i.field && e.kind === 'block' ? defs.get(e.type)?.fields.find((x) => x.key === i.field)?.label : null;
    const slide = f?.section.match(/^hero\.(\d+)$/)?.[1];
    return [label(e), slide && `Slide ${slide}`, f?.label ?? prop, i.item !== undefined && `item ${i.item + 1}`].filter(Boolean).join(' · ');
  };
  const goTo = (i: Issue) => {
    setIssuesOpen(false); if (!i.section) return;
    if (sel !== i.section) setSel(i.section); else reveal();
    setTab('content');
    if (i.field) setFocusKey((x) => ({ key: i.field!, n: (x?.n ?? 0) + 1 }));
  };
  const nChanges = Object.keys(st.values).length + (!layoutOn || same(st.layout, d.siteSections.map((s) => ({ kind: 'section', id: s.id, hidden: false }))) ? 0 : 1);
  const saveLabel = { saved: 'All changes saved', saving: 'Saving…', unsaved: 'Unsaved changes', failed: 'Save failed' }[save];

  const tiles = (d.catalog ?? []).filter((b) => !find || `${b.label} ${b.description}`.toLowerCase().includes(find.toLowerCase()));
  const pick = (type: string) => { if (justDragged.current) return; addBlock(type, addAt); setAddAt(undefined); };
  const panelTitle = selEntry ? label(selEntry) : panel === 'seo' ? 'SEO' : panel === 'sections' ? 'Sections on this page' : addOn ? 'Add to the page' : 'Edit this page';
  return <div className="builder le">
    <EditorBar title={P.label.replace(/ page$/, '')} route={(P.route ?? '/')} state={{ ...stateOf(status, live, { alwaysOnSite: true, hasDraft: !!d.content }), publishedAt: d.content?.publishedAt }}
      saveState={<span className={`hp-save is-${save}`}>{saveLabel}</span>}
      chips={<>{can('seo.read') && <button className="le-seo-chip" onClick={() => { setSel(null); setPanel('seo'); }} title="Open the SEO panel">{seoScore !== null ? <SeoBadge score={seoScore} /> : <SeoBadge file={P.file} />}<span>SEO</span></button>}{chip && (chip.tone === 'warn'
        ? <span className="b-issues"><button className="b-chip is-warn" aria-expanded={issuesOpen} aria-haspopup="dialog" onClick={() => setIssuesOpen(!issuesOpen)}><Icon n="alert" width={13} height={13} />{chip.text}</button>
          {issuesOpen && <IssueList issues={issues} where={where} onGo={goTo} onClose={() => setIssuesOpen(false)} />}</span>
        : <span className={`b-chip is-${chip.tone}`} title={chip.tip}>{chip.text}</span>)}</>}
      onPreview={preview} previewBusy={busy === 'preview'}
      save={editable ? { run: () => { void doSave(); }, disabled: save === 'saved', busy: save === 'saving' } : null}
      primary={<>
        {d.content && ['draft', 'changes_requested'].includes(status) && can('page.update') && <button className="btn btn-primary" onClick={() => act('submit')} disabled={!!busy || (save === 'saved' && d.problems.length > 0)} title={save === 'saved' && d.problems.length ? d.problems.join(' · ') : undefined}><Icon n="send" /><span className="pm-lbl">Submit for review</span></button>}
        {status === 'in_review' && can('page.approve') && <><button className="btn" onClick={() => setDialog({ kind: 'changes' })}>Request changes</button><button className="btn btn-ok" onClick={() => act('approve')} disabled={!!busy}><Icon n="check" />Approve</button></>}
        {status === 'approved' && can('page.publish') && <button className="btn btn-primary" onClick={() => setDialog({ kind: 'publish' })}><Icon n="rocket" />Publish</button>}
      </>}
      more={[
        ...(me.siteUrl ? [{ label: 'View on the website', icon: 'ext', run: () => window.open(me.siteUrl.replace(/\/$/, '') + (P.route ?? '/'), '_blank', 'noopener') }] : []),
        { label: 'History', hint: 'Earlier versions and review notes.', icon: 'clock', run: () => setDialog({ kind: 'history' }) },
        ...(d.content && ['in_review', 'approved'].includes(status) && can('page.update') ? [{ label: 'Withdraw to draft', icon: 'undo', run: () => act('withdraw') }] : []),
        ...(live && can('page.publish') ? [{ label: `Show the original ${P.noun}`, hint: 'The website shows the text written in its source again; your changes stay here as a draft.', icon: 'eyeoff', danger: true, sep: true, run: () => setDialog({ kind: 'unpublish' }) }] : []),
      ]} />
    {errs.length > 0 && <div className="notice n-warn b-notice" role="alert"><div><ul style={{ margin: 0 }}>{errs.map((x) => <li key={x}>{x}</li>)}</ul></div><button className="btn btn-ghost icon-btn btn-sm" onClick={() => setErrs([])} aria-label="Dismiss"><Icon n="x" /></button></div>}
    {status === 'changes_requested' && <div className="notice n-warn b-notice" role="status"><div><b>Changes requested.</b> Update the {P.noun}, then submit it for review again.{d.history.comments.filter((x) => x.kind === 'request_changes' && x.body).slice(-1).map((x) => <q key={x.id} style={{ marginLeft: 6 }}>{x.body}</q>)}</div></div>}

    <div className="le-body">
      <aside className="le-panel" aria-label="Editing panel">
        <div className="le-ph">
          {(selEntry || panel !== 'add') && <button className="le-ic" onClick={() => { setSel(null); setPanel('add'); }} aria-label="Back"><Icon n="chev" width={20} height={20} style={{ transform: 'rotate(180deg)' }} /></button>}
          <h2>{panelTitle}</h2>
        </div>
        {selEntry && <div className="le-tabs" role="tablist">{([['content', 'Content', 'edit'], ['design', 'Style', 'spark']] as const).map(([t, l, ic]) =>
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}><Icon n={ic} width={20} height={20} />{l}</button>)}</div>}
        {!selEntry && panel === 'add' && <div className="le-pb">
          {addOn ? <>
            <label className="sr-only" htmlFor="le-find">Search sections</label>
            <input id="le-find" className="le-search" type="search" placeholder="Search" value={find} onChange={(e) => setFind(e.target.value)} />
            {GROUPS.map((g) => { const l = tiles.filter((b) => b.group === g); return l.length ? <Fragment key={g}><h3 className="le-g">{GROUP_NAME[g] ?? g}</h3>
              <ul className="le-lib">{l.map((b) => <li key={b.type}><button className="le-tile" disabled={!editable} title={b.description}
                onPointerDown={(e) => startLibraryDrag(e, b.type, b.label)} onClick={() => pick(b.type)}><Icon n={GROUP_ICON[b.group] ?? 'plus'} />{b.label}</button></li>)}</ul></Fragment> : null; })}
            {!tiles.length && <p className="le-hint" style={{ marginTop: 16 }}>Nothing found. Try another word.</p>}
            <p className="le-hint" style={{ marginTop: 18 }}>Drag a section onto the page, or click it to add it {addAt !== undefined ? 'where you chose' : 'below the selected section'}.</p>
          </> : <div className="le-note"><b>Click anything on the page to change it</b>This page keeps its own sections. You can type in them, change photos, and {layoutOn ? 'move or hide them.' : 'edit their text in this panel.'}</div>}
        </div>}
        {!selEntry && panel === 'sections' && <div className="le-pb">
          <p className="le-hint">Click one to go to it{editable && layoutOn ? ', or drag to reorder' : ''}.</p>
          <ol className="b-layers" aria-label={`${P.label} sections`}>{st.layout.map((e, i) => (
            <li key={e.id} className={`b-layer${sel === e.id ? ' on' : ''}${e.hidden ? ' off' : ''}`} draggable={editable && layoutOn}
              onDragStart={(ev) => { ev.dataTransfer.setData('text/plain', String(i)); ev.dataTransfer.effectAllowed = 'move'; }}
              onDragOver={(ev) => { if (editable && layoutOn) { ev.preventDefault(); ev.currentTarget.classList.add('drop'); } }} onDragLeave={(ev) => ev.currentTarget.classList.remove('drop')}
              onDrop={(ev) => { ev.preventDefault(); ev.currentTarget.classList.remove('drop'); move(Number(ev.dataTransfer.getData('text/plain')), i); }}>
              {issuesIn(e.id) > 0 && <i className="b-warn" title={`${issuesIn(e.id)} to fix in this section`} aria-label={`${issuesIn(e.id)} to fix`} />}
              <button className="b-layer-main" onClick={() => setSel(e.id)}>
                <span className="b-grip" aria-hidden="true">⋮⋮</span>
                <Icon n={e.kind === 'section' ? SECTION_ICON[e.id] ?? 'layers' : 'plus'} width={17} height={17} />
                <span className="min-w-0"><b>{label(e)}</b><small>{e.kind === 'section' ? 'From the website' : 'Added section'}{e.hidden ? ' · hidden' : ''}{e.kind === 'section' && d.fields.some((f) => f.sectionId === e.id && f.key in st.values) ? ' · edited' : ''}</small></span>
              </button>
              {layoutOn && <span className="b-layer-act">
                <button className="b-more" aria-label={`More actions for ${label(e)}`} aria-haspopup="menu" aria-expanded={menu?.id === e.id}
                  onClick={(ev) => { const r = ev.currentTarget.getBoundingClientRect(); setMenu(menu?.id === e.id ? null : { id: e.id, x: r.right + 250, y: r.bottom + 4 }); }}>⋯</button>
              </span>}
            </li>))}
          </ol>
        </div>}
        {!selEntry && panel === 'seo' && <div className="le-pb">
          <EditorSeoPanel file={P.file} path={path} values={st.values} layout={st.layout} onScore={setSeoScore} />
        </div>}
        {selEntry && <fieldset className="le-pb stack" disabled={!editable}>
          {tab === 'design'
            ? selEntry.kind === 'block'
              ? <DesignFields value={selEntry.design} onChange={(x) => setLayout(st.layout.map((y) => (y.id === selEntry.id && y.kind === 'block' ? { ...y, design: x } : y)))} />
              : <div className="le-note"><b>This section follows the website’s design</b>Its colours and spacing come from the website, so they stay consistent on every page. You can move it, hide it and change its text and photos.</div>
            : <>
              {selEntry.kind === 'block' && <p className="le-hint" style={{ margin: 0 }}>{defs.get(selEntry.type)?.description}</p>}
              {layoutOn && <label className="check"><input type="checkbox" checked={!selEntry.hidden} onChange={() => toggle(selEntry.id)} /><span>Show on the {P.noun}</span></label>}
              {selEntry.kind === 'section'
                ? <>{d.fields.some((f) => f.sectionId === selEntry.id && f.type === 'text') && <p className="le-hint" style={{ margin: 0 }}>Tip: click a text on the page and type. Press Enter when you are done.</p>}
                  <SectionFields fields={d.fields.filter((f) => f.sectionId === selEntry.id)} values={st.values} media={media} editable={editable} onChange={setField} onPickImage={(key, story) => setDialog({ kind: 'image', key, story })} /></>
                : (defs.get(selEntry.type)?.fields ?? []).map((f) => <div key={f.key} data-field={f.key}><FieldEditor f={f} value={selEntry.props[f.key]} links={links} onChange={(v) => setProps(selEntry.id, { ...selEntry.props, [f.key]: v })} /></div>)}
            </>}
        </fieldset>}
        <footer className="le-foot">
          {screens && <div className="le-dev" role="group" aria-label="Screen size">{DEVICES.map(([w, ic, l]) => <button key={w} aria-pressed={device === w} onClick={() => setDevice(w)}><Icon n={ic} />{l === 'Desktop' ? 'Computer' : l === 'Mobile' ? 'Phone' : l}</button>)}</div>}
          <div className="le-bb">
            <button aria-pressed={!selEntry && panel === 'sections'} onClick={() => { setSel(null); setPanel(panel === 'sections' && !selEntry ? 'add' : 'sections'); }}><Icon n="layers" />Sections</button>
            <button onClick={undo} disabled={!past.length || !editable} title="Undo (⌘Z)"><Icon n="undo" />Undo</button>
            <button onClick={redo} disabled={!future.length || !editable} title="Redo (⇧⌘Z)"><Icon n="undo" style={{ transform: 'scaleX(-1)' }} />Redo</button>
            <button aria-expanded={screens} onClick={() => setScreens(!screens)}><Icon n={device === 390 ? 'phone' : device === 820 ? 'tablet' : 'monitor'} />Screen</button>
            {can('seo.read') && <button aria-pressed={!selEntry && panel === 'seo'} onClick={() => { setSel(null); setPanel(panel === 'seo' && !selEntry ? 'add' : 'seo'); }}>
              <span className="le-seo-ic"><Icon n="search" />{seoScore !== null && <SeoBadge score={seoScore} />}</span>SEO</button>}
            <button onClick={preview} disabled={busy === 'preview'}><Icon n="eye" />Preview</button>
          </div>
        </footer>
      </aside>

      <div className="b-canvas le-canvas" ref={box} onClick={() => setSel(null)}>
        <div className="b-device" style={{ width: device * scale, height: canvasH }} onClick={(ev) => ev.stopPropagation()}>
          <iframe ref={frame} title={`${P.label} canvas`} srcDoc={html} onLoad={onFrameLoad} style={{ width: device, height: canvasH / scale, zoom: scale }} />
        </div>
      </div>
    </div>

    {dialog?.kind === 'library' && <SectionLibrary catalog={d.catalog} onPick={(t) => addBlock(t, dialog.at)} onClose={() => setDialog(null)} />}
    {menu && <ActionMenu x={menu.x} y={menu.y} acts={actionsFor(menu.id)} onRun={(a) => { setMenu(null); runAct(menu.id, a); }} onClose={() => setMenu(null)} />}
    {dialog?.kind === 'image' && <MediaPicker onClose={() => setDialog(null)} onPick={(m) => { const f = d.fields.find((x) => x.key === dialog.key)!; if (m[0]) { setMedia((x) => ({ ...x, [m[0].id]: m[0] }));
      // a participant story's photo, or a whole image field
      if (dialog.story !== undefined) { const list = [...(st.values[f.key] ?? f.default)]; list[dialog.story] = { ...list[dialog.story], image: { mediaId: m[0].id } }; setField(f, list); }
      else setField(f, { mediaId: m[0].id }); } setDialog(null); }} />}
    {dialog?.kind === 'preview' && <Modal wide title="Preview · built by the real website build" onClose={() => setDialog(null)}><div className="preview-wrap"><iframe title={`${P.label} preview`} src={url} style={{ width: Math.min(device, window.innerWidth - 80) }} /></div></Modal>}
    {dialog?.kind === 'history' && <Modal title={`${P.label} history`} onClose={() => setDialog(null)}><div className="modal-b">
      {!d.content ? <p className="muted">No versions yet.</p> : <ol className="timeline">{d.history.revisions.map((r) => <li key={r.id}><b>Revision {r.number} · {r.reason}{r.id === d.content!.publishedRevisionId ? ' · live' : ''}</b><small>{fmtDate(r.createdAt)}</small>
        {editable && <button className="btn btn-sm btn-ghost" style={{ padding: 0, height: 'auto' }} onClick={async () => { if (confirm(`Copy revision ${r.number} into a new draft? The live ${P.noun} does not change.`)) { try { await post(`${path}/revisions/${r.id}/restore`); await load(); setDialog(null); toast('Revision restored as a draft'); } catch (e) { showErr(e); } } }}>Restore as a new draft</button>}</li>)}
        {d.history.comments.filter((x) => x.body).map((x) => <li key={x.id}><b>{x.kind.replace('_', ' ')}</b><q>{x.body}</q><small>{fmtDate(x.createdAt)}</small></li>)}</ol>}</div></Modal>}
    {dialog?.kind === 'changes' && <Modal size="sm" title="Request changes" onClose={() => setDialog(null)} footer={<><button className="btn" onClick={() => setDialog(null)}>Cancel</button><button className="btn btn-primary" disabled={!comment.trim()} onClick={() => act('request_changes', { comment })}>Send to author</button></>}><div className="modal-b"><textarea className="textarea" autoFocus aria-label="What needs to change" value={comment} onChange={(e) => setComment(e.target.value)} /></div></Modal>}
    {dialog?.kind === 'publish' && <Modal size="sm" title={`Publish the ${P.noun}?`} onClose={() => !busy && setDialog(null)} footer={<><button className="btn" disabled={!!busy} onClick={() => setDialog(null)}>Cancel</button><button className="btn btn-ok" disabled={!!busy} onClick={() => deliver('publish')}><Icon n="rocket" />{busy ? 'Publishing and checking…' : 'Publish'}</button></>}><div className="modal-b"><p style={{ margin: 0 }}>Rebuilds <span className="mono">{P.file}</span> with the approved version and checks the result. Pushing to the hosted site is a separate, authorized step.</p></div></Modal>}
    {dialog?.kind === 'unpublish' && <Modal size="sm" title={`Show the original ${P.noun}?`} onClose={() => !busy && setDialog(null)} footer={<><button className="btn" disabled={!!busy} onClick={() => setDialog(null)}>Cancel</button><button className="btn btn-primary" disabled={!!busy} onClick={() => deliver('unpublish')}>{busy ? 'Rebuilding…' : 'Show original'}</button></>}><div className="modal-b"><p style={{ margin: 0 }}>The {P.noun} is rebuilt exactly as written in the website. Your changes stay here as a draft.</p></div></Modal>}
  </div>;
}

/** Library groups as the panel names them, and their icons. */
const GROUP_NAME: Record<string, string> = { Live: 'Live from Studio', Text: 'Text', Media: 'Photos', Content: 'Content', Action: 'Buttons and calls to action', Structure: 'Layout' };
const GROUP_ICON: Record<string, string> = { Live: 'spark', Text: 'edit', Media: 'image', Content: 'folder', Action: 'send', Structure: 'layers' };
/** Icons drawn inside the page (the canvas has no React). */
const svgI = (d: string) => `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${d}"/></svg>`;
const LE_ICON: Record<string, string> = {
  drag: svgI('M8 5h.01M12 5h.01M8 10h.01M12 10h.01M8 15h.01M12 15h.01'), up: svgI('M10 16V5M5.5 9.5 10 5l4.5 4.5'), down: svgI('M10 4v11M5.5 10.5 10 15l4.5-4.5'),
  dup: svgI('M7 7h9v9H7zM4 13V4h9'), hide: svgI('M3 3l14 14M8 5.3A8 8 0 0 1 18 10a14 14 0 0 1-2 2.6M12 14.7A8 8 0 0 1 2 10a14 14 0 0 1 3-3.4'),
  eye: svgI('M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5zM10 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4'), del: svgI('M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6'), plus: svgI('M10 4v12M4 10h12'),
};
/** Styles of the editing tools inside the page: the blue section bar, "Add here", typing and the drop line. */
const LE_CANVAS_CSS = `.sx-bar{display:none!important}
[data-block-id]:hover{outline:2px dashed rgba(37,99,235,.55)}
[data-block-id].is-selected{outline:3px solid #2563EB!important;outline-offset:-3px}
.le-wrap{position:absolute;left:0;right:0;z-index:70;display:flex;justify-content:center;pointer-events:none}
.le-top{top:10px}.le-bot{bottom:0;height:0;align-items:center}
.le-bar{display:flex;padding:3px;border-radius:10px;background:#2563EB;box-shadow:0 8px 24px -8px rgba(0,0,0,.55);font:500 12.5px/1.1 Inter,system-ui,sans-serif}
[data-block-id] .le-bar button,[data-block-id] .le-add{pointer-events:auto!important}
.le-bar button{display:grid;justify-items:center;align-content:center;gap:3px;min-width:58px;height:52px;padding:0 6px;border:0;border-radius:8px;background:none;color:#fff;font:inherit;cursor:pointer}
.le-bar button:hover{background:rgba(255,255,255,.18)}.le-bar button[aria-disabled]{opacity:.45;cursor:not-allowed}.le-bar .le-grip{cursor:grab;touch-action:none}
.le-ui svg{width:21px;height:21px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.le-add{display:flex;align-items:center;gap:6px;height:42px;padding:0 18px;border:0;border-radius:99px;background:#2563EB;color:#fff;font:600 13.5px/1 Inter,system-ui,sans-serif;cursor:pointer;box-shadow:0 6px 18px -6px rgba(0,0,0,.5)}
.le-add:hover{background:#1D4ED8}
.le-type{cursor:text!important}.le-type:hover{outline:1.5px dashed #2563EB;outline-offset:3px}
[contenteditable]{outline:2px solid #2563EB!important;outline-offset:3px;background:rgba(37,99,235,.07);cursor:text!important}
.le-line{position:absolute;left:0;right:0;height:6px;border-radius:3px;background:#2563EB;z-index:99999;pointer-events:none}
.le-dragging,.le-dragging *{user-select:none!important;cursor:grabbing!important}`;

// panel sub-group headings (fields.ts gives these sections sub-groups)
const GROUP_LABEL: Record<string, string> = { purpose: 'Section header', 'purpose.mission': 'Our mission', 'purpose.vision': 'Our vision', 'purpose.values': 'Our values' };

// same limits as the server (modules/home/service.ts HEAD_MAX) for the numbered section headers
const HEAD_MAX: Record<string, number> = { num: 4, label: 60, meta: 60 };

function SectionFields({ fields, values, media, editable, onChange, onPickImage }: { fields: FieldDef[]; values: Record<string, any>; media: Record<string, MediaItem>; editable: boolean; onChange: (f: FieldDef, v: any) => void; onPickImage: (key: string, story?: number) => void }) {
  if (!fields.length) return <p className="muted" style={{ fontSize: 13 }}>This section’s content comes from Studio records or the website’s design, so there is nothing to type here. You can move or hide it.</p>;
  // the hero has several slides: show each slide's fields together, under its own heading
  const groups = [...new Set(fields.map((f) => f.section))];
  if (groups.length > 1) return <>{groups.map((g) => <details key={g} className="hp-group" open={g === groups[0]}><summary>{GROUP_LABEL[g] ?? g.replace(/^hero\.(\d+)$/, 'Slide $1')}</summary>
    <div className="stack"><SectionFields fields={fields.filter((f) => f.section === g)} values={values} media={media} editable={editable} onChange={onChange} onPickImage={onPickImage} /></div></details>)}</>;
  return <>{fields.map((f) => {
    const v = f.key in values ? values[f.key] : f.default; const changed = f.key in values;
    let control: React.ReactNode;
    if (f.type === 'split') control = <><input className="input" maxLength={90} value={v.main} onChange={(e) => onChange(f, { ...v, main: e.target.value })} aria-label={`${f.label}, main part`} /><input className="input" maxLength={90} value={v.soft} onChange={(e) => onChange(f, { ...v, soft: e.target.value })} aria-label={`${f.label}, lighter part`} placeholder="Lighter second part (optional)" /></>;
    else if (f.type === 'link') control = <><input className="input" maxLength={40} value={v.label} onChange={(e) => onChange(f, { ...v, label: e.target.value })} aria-label={`${f.label} text`} /><input className="input mono" maxLength={300} value={v.href} onChange={(e) => onChange(f, { ...v, href: e.target.value.trim() })} aria-label={`${f.label} link`} /></>;
    else if (f.type === 'href') control = <input className="input mono" maxLength={300} value={v} onChange={(e) => onChange(f, e.target.value.trim())} aria-label={f.label} />;
    else if (f.type === 'image') { const m = v?.mediaId ? media[v.mediaId] : null; const src = m ? m.url : v?.src ? '/studio/site/' + v.src : null;   // a placeholder tile has no photo yet
      control = <>{src ? <div className="thumb" style={{ width: '100%' }}><img src={src} alt={m ? m.alt : v.alt} /></div>
        : <div className="thumb" style={{ width: '100%', aspectRatio: '4 / 3', display: 'grid', placeItems: 'center', color: 'var(--muted, #78716C)', fontSize: 13 }}>No photo yet</div>}
      <button type="button" className="btn btn-sm" style={{ justifySelf: 'start' }} disabled={!editable} onClick={() => onPickImage(f.key)}><Icon n="image" />Choose photo</button></>; }
    else if (f.type === 'stories') control = <StoriesField value={v} media={media} editable={editable} onChange={(x) => onChange(f, x)} onPickImage={(i) => onPickImage(f.key, i)} />;
    else if (f.type === 'rich' || String(v).length > 60) control = <><textarea className="textarea" rows={Math.min(10, Math.max(3, Math.ceil(String(v).length / 45)))} maxLength={f.type === 'rich' ? 700 : TEXT_MAX} value={v} onChange={(e) => onChange(f, e.target.value.replace(/\n/g, ' '))} aria-label={f.label} />
      <small className="muted" style={{ justifySelf: 'end' }}>{String(v).length}/{f.type === 'rich' ? 700 : TEXT_MAX}{f.type !== 'rich' && String(v).length > 180 ? ' · long text is shown smaller on the page' : ''}</small></>;
    else control = <input className="input" maxLength={HEAD_MAX[f.key.match(/\.head\.(num|label|meta)$/)?.[1] ?? ''] ?? (f.key.endsWith('.value') ? 24 : TEXT_MAX)} value={v} onChange={(e) => onChange(f, e.target.value)} aria-label={f.label} />;
    return <div key={f.key} data-field={f.key} className={`field${changed ? ' hp-changed' : ''}`}><span>{f.label}{changed && <em className="hp-dot">edited</em>}</span>{control}
      {f.type === 'rich' && <small>**Double stars** highlight words, as on the page.</small>}
      {changed && f.type !== 'image' && f.type !== 'stories' && <small>The French and Arabic pages show this English text until it is translated on the Translations page.</small>}
      {changed && editable && <button type="button" className="btn btn-ghost btn-sm" style={{ padding: 0, height: 'auto', justifySelf: 'start' }} onClick={() => onChange(f, null)}>Reset to the original</button>}</div>;
  })}</>;
}

type StoryImage = { mediaId: string } | { src: string; alt: string; w: number; h: number; fx: number; fy: number };
type Story = { quote: string; name: string; role: string; caption: string; image?: StoryImage; sample?: boolean };
const STORIES_MAX = 8;   // same limit as the server (modules/home/service.ts)
/** Participant stories: one card per story, in carousel order. Add, edit, move and delete; at least one stays. */
function StoriesField({ value, media, editable, onChange, onPickImage }: { value: Story[]; media: Record<string, MediaItem>; editable: boolean; onChange: (v: Story[]) => void; onPickImage: (i: number) => void }) {
  const set = (i: number, patch: Partial<Story>) => onChange(value.map((s, j) => {
    if (j !== i) return s;
    const n = { ...s, ...patch };
    if ('quote' in patch || 'name' in patch) delete n.sample;   // writing a real quote or name makes it a real story
    return n;
  }));
  const move = (i: number, d: number) => { const l = [...value]; const [x] = l.splice(i, 1); l.splice(i + d, 0, x); onChange(l); };
  const del = (i: number) => { if (confirm(`Delete story ${i + 1}${value[i].name ? ` (${value[i].name})` : ''} from the draft? Undo (⌘Z) brings it back.`)) onChange(value.filter((_s, j) => j !== i)); };
  return <div className="stack" style={{ gap: 10 }}>
    <small className="muted">The carousel shows these stories in this order. Its progress bars and the “01 / {String(value.length).padStart(2, '0')}” counter follow the list.</small>
    {value.map((s, i) => <div key={i} className="card" style={{ padding: 10, display: 'grid', gap: 6 }}>
      <div className="between"><b style={{ fontSize: 13 }}>Story {i + 1}{s.sample && <em className="hp-dot" style={{ marginLeft: 6 }}>sample</em>}</b>
        <span style={{ display: 'flex', gap: 2 }}>
          <button type="button" className="btn btn-ghost icon-btn btn-sm" disabled={!editable || i === 0} onClick={() => move(i, -1)} aria-label={`Move story ${i + 1} up`} title="Move up">↑</button>
          <button type="button" className="btn btn-ghost icon-btn btn-sm" disabled={!editable || i === value.length - 1} onClick={() => move(i, 1)} aria-label={`Move story ${i + 1} down`} title="Move down">↓</button>
          <button type="button" className="btn btn-ghost btn-sm btn-danger" disabled={!editable || value.length <= 1} onClick={() => del(i)} aria-label={`Delete story ${i + 1}`} title={value.length <= 1 ? 'Keep at least one story' : 'Delete'}>Delete</button>
        </span></div>
      {s.sample && <small className="muted">Sample text: replace it with a real participant’s words or delete this story before review.</small>}
      <textarea className="textarea" maxLength={300} value={s.quote} onChange={(e) => set(i, { quote: e.target.value.replace(/\n/g, ' ') })} aria-label={`Story ${i + 1} quote`} placeholder="Quote" />
      <input className="input" maxLength={80} value={s.name} onChange={(e) => set(i, { name: e.target.value })} aria-label={`Story ${i + 1} name`} placeholder="Name" />
      <input className="input" maxLength={120} value={s.role} onChange={(e) => set(i, { role: e.target.value })} aria-label={`Story ${i + 1} programme and date`} placeholder="Programme · date (optional)" />
      <StoryPhoto story={s} i={i} media={media} editable={editable} onPick={() => onPickImage(i)} onRemove={() => { const n = { ...s }; delete n.image; onChange(value.map((x, j) => (j === i ? n : x))); }} />
      {!s.image && <input className="input" maxLength={80} value={s.caption} onChange={(e) => set(i, { caption: e.target.value })} aria-label={`Story ${i + 1} photo note`} placeholder="Photo note on the placeholder (optional)" />}
    </div>)}
    <button type="button" className="btn btn-sm" style={{ justifySelf: 'start' }} disabled={!editable || value.length >= STORIES_MAX} title={value.length >= STORIES_MAX ? `At most ${STORIES_MAX} stories` : undefined}
      onClick={() => onChange([...value, { quote: '', name: '', role: '', caption: '' }])}><Icon n="plus" />Add story</button>
  </div>;
}

/** A story's photo: a Media Library pick (its alt text and focal point are edited there, once, for every page that uses
 *  it) or the photo written in the page. Without one the slide shows the grey placeholder. */
function StoryPhoto({ story, i, media, editable, onPick, onRemove }: { story: Story; i: number; media: Record<string, MediaItem>; editable: boolean; onPick: () => void; onRemove: () => void }) {
  const im = story.image;
  const m = im && 'mediaId' in im ? media[im.mediaId] : null;
  const src = m ? m.url : im && 'src' in im ? '/studio/site/' + im.src : null;
  const alt = m ? m.alt : im && 'alt' in im ? im.alt : '';
  const pos = m ? [m.focalX, m.focalY] : im && 'fx' in im ? [im.fx, im.fy] : [50, 50];
  return <div style={{ display: 'grid', gap: 6 }}>
    {src ? <>
      <div className="thumb" style={{ width: '100%', aspectRatio: '4 / 3', overflow: 'hidden' }}><img src={src} alt={alt} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: `${pos[0]}% ${pos[1]}%` }} /></div>
      <small className="muted">{alt ? <>Alt text: “{alt}”</> : <b>No alt text yet.</b>} · Focus {Math.round(pos[0])}% {Math.round(pos[1])}%{m ? ' · edit both in the Media Library' : ' · photo from the website'}</small>
    </> : <small className="muted">No photo: the slide shows a grey placeholder.</small>}
    <span style={{ display: 'flex', gap: 6 }}>
      <button type="button" className="btn btn-sm" disabled={!editable} onClick={onPick} aria-label={`Choose a photo for story ${i + 1}`}><Icon n="image" />{src ? 'Change photo' : 'Choose photo'}</button>
      {src && <button type="button" className="btn btn-ghost btn-sm" disabled={!editable} onClick={onRemove} aria-label={`Remove the photo of story ${i + 1}`}>Remove photo</button>}
    </span>
  </div>;
}

type Issue = { message: string; section: string | null; field: string | null; item?: number };

/** What to fix before review: each problem with its place; a click opens that section and its field. */
function IssueList({ issues, where, onGo, onClose }: { issues: Issue[]; where: (i: Issue) => string; onGo: (i: Issue) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const out = (e: MouseEvent) => { const t = e.target as Element; if (!ref.current?.contains(t) && !t.closest?.('.b-issues')) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('mousedown', out); document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', key, true); };
  }, []);
  return <div ref={ref} className="b-issue-list" role="dialog" aria-label="To fix before review">
    <b className="b-issue-h">To fix before review</b>
    <ul>{issues.map((i, n) => <li key={n}>
      {i.section ? <button onClick={() => onGo(i)}><small>{where(i)}</small><span>{i.message}</span><Icon n="chev" width={13} height={13} /></button>
        : <div className="b-issue-page"><small>{where(i)}</small><span>{i.message}</span></div>}
    </li>)}</ul>
  </div>;
}

type Act = { id: string; label: string; icon: string; kbd?: string; danger?: boolean; off?: string; run: () => void };
const SX_GLYPH: Record<string, string> = { above: '+↑', below: '+↓', dup: '⧉', up: '↑', down: '↓', hide: '◉', del: '🗑' };

/** The ⋯ menu of a section: every action, its shortcut, and why an action is unavailable. */
function ActionMenu({ x, y, acts, onRun, onClose }: { x: number; y: number; acts: Act[]; onRun: (id: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button:not([aria-disabled])')?.focus();
    const out = (e: MouseEvent) => { const t = e.target as Element; if (!ref.current?.contains(t) && !t.closest?.('.b-more')) onClose(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const b = [...ref.current!.querySelectorAll<HTMLElement>('button')]; const i = b.indexOf(document.activeElement as HTMLElement); b[(i + (e.key === 'ArrowDown' ? 1 : b.length - 1)) % b.length]?.focus(); }
    };
    setTimeout(() => document.addEventListener('mousedown', out)); document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', key, true); };
  }, []);
  const top = Math.min(y, window.innerHeight - 340), left = Math.max(8, x - 240);
  return <div ref={ref} className="b-menu" role="menu" style={{ top, left }}>
    {acts.map((a, i) => <Fragment key={a.id}>
      {(a.id === 'above' || a.id === 'dup' || a.id === 'hide') && i > 0 && <hr />}
      <button role="menuitem" className={a.danger ? 'danger' : ''} aria-disabled={a.off ? true : undefined} title={a.off} onClick={() => (a.off ? undefined : onRun(a.id))}>
        <span>{a.label}</span>{a.kbd && <kbd>{a.kbd}</kbd>}
      </button>
      {a.off && (a.id === 'dup' || a.id === 'del') && <small className="b-menu-why">{a.off}</small>}
    </Fragment>)}
  </div>;
}

function SectionLibrary({ catalog, onPick, onClose }: { catalog: BlockDef[]; onPick: (type: string) => void; onClose: () => void }) {
  const [q, setQ] = useState(''); const [g, setG] = useState('All');
  const shown = catalog.filter((b) => (g === 'All' || b.group === g) && (!q || `${b.label} ${b.description}`.toLowerCase().includes(q.toLowerCase())));
  return <Modal wide title="Add a section" onClose={onClose}><div className="modal-b stack">
    <div className="between" style={{ gap: 12, flexWrap: 'wrap' }}>
      <div className="seg" role="group" aria-label="Category">{['All', ...GROUPS].map((x) => <button key={x} className={g === x ? 'on' : ''} onClick={() => setG(x)}>{x}</button>)}</div>
      <label className="search"><Icon n="search" /><span className="sr-only">Search sections</span><input className="input" autoFocus placeholder="Search sections" value={q} onChange={(e) => setQ(e.target.value)} /></label>
    </div>
    <ul className="hp-lib">{shown.map((b) => <li key={b.type}><button className="hp-lib-card" onClick={() => onPick(b.type)}>
      <span className="hp-lib-thumb" aria-hidden="true"><i /><i /><i /></span><b>{b.label}</b><small className="muted">{b.description}</small><span className="hp-lib-tag">{b.group}</span></button></li>)}
      {shown.length === 0 && <li className="muted">No section matches.</li>}</ul>
    <p className="muted" style={{ fontSize: 12, margin: 0 }}>Sections use AFCD’s approved designs and the site’s own styles. Custom HTML, CSS and scripts are not possible. The new section is added after the selected one.</p>
  </div></Modal>;
}
