// AFCD Apply → the one menu of the module: a button and the list it opens. The list's items are ordinary
// <button role="menuitem"> (or menuitemradio, menuitemcheckbox, a link, or role="option" with `list`).
// Keys: the arrows, Home and End move, a letter jumps to the item it starts, Enter or Space chooses, Escape and Tab
// close. Choosing closes it, unless the item has data-stay (it changes what the list shows).
import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type KeyboardEvent, type MouseEvent as ReactMouse, type ReactNode, type RefObject } from 'react';
import './menu.css';

const ITEMS = ':is([role^=menuitem], [role=option]):not(:disabled)';

export function Menu({ button, children, label, className = '', popClass = '', list = false, grid = false, start = false, float = false, onToggle }: {
  /** the list floats over the page (fixed to the window), for buttons inside a scrolling table that would cut it off */ float?: boolean;
  /** the button: its className, children, disabled, title… */ button: ButtonHTMLAttributes<HTMLButtonElement>;
  children: ReactNode;
  /** names the list when the button's own words do not */ label?: string;
  className?: string; popClass?: string;
  /** a choice of one value (role="option" items) */ list?: boolean;
  /** items sit in columns: up and down move by row */ grid?: boolean;
  /** line the list up with the start of the button, not its end */ start?: boolean;
  onToggle?: (open: boolean) => void;
}) {
  const [open, setOpenTo] = useState<false | 'first' | 'last'>(false); const [at, setAt] = useState<{ up: boolean; shift: number; max?: number; fixed?: { top?: number; bottom?: number; left?: number; right?: number } }>({ up: false, shift: 0 });
  const wrap = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 }); const id = useId();
  const setOpen = (v: false | 'first' | 'last') => { setOpenTo(v); if (!!v !== !!open) onToggle?.(!!v); };
  const items = () => [...(pop.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
  const close = (back: boolean) => { if (back) btn.current?.focus({ preventScroll: true }); setOpen(false); };

  useLayoutEffect(() => {   // kept in view: above the button when there is more room there, never taller than the room, and slid off a side edge
    if (!open || !pop.current || !btn.current) { setAt({ up: false, shift: 0 }); return; }
    const b = btn.current.getBoundingClientRect(), p = pop.current.getBoundingClientRect(), wide = document.documentElement.clientWidth;
    let top = 0, bottom = innerHeight;   // what shows: the window, less what the scrolling areas around the button hide (not for a floating list)
    if (float) {
      const below = innerHeight - b.bottom - 14, above = b.top - 14, up = p.height > below && above > below, room = up ? above : below;
      setAt({ up, shift: 0, max: p.height > room ? Math.max(180, room) : undefined,
        fixed: { ...(up ? { bottom: innerHeight - b.top + 6 } : { top: b.bottom + 6 }), ...(start ? { left: Math.max(8, b.left) } : { right: Math.max(8, wide - b.right) }) } });
      return;
    }
    for (let el = wrap.current!.parentElement; el && el !== document.body; el = el.parentElement)
      if (/auto|scroll|hidden|clip/.test(getComputedStyle(el).overflowY)) { const c = el.getBoundingClientRect(); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); }
    const below = bottom - b.bottom - 14, above = b.top - top - 14, up = p.height > below && above > below, room = up ? above : below;
    setAt({ up, max: p.height > room ? Math.max(180, room) : undefined, shift: p.left < 8 ? 8 - p.left : p.right > wide - 8 ? wide - 8 - p.right : 0 });
  }, [open]);
  useEffect(() => {         // a floating list closes when the page scrolls under it, or the window changes size
    if (!open || !float) return;
    const shut = (e: Event) => { if (!pop.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener('scroll', shut, true); addEventListener('resize', shut);
    return () => { removeEventListener('scroll', shut, true); removeEventListener('resize', shut); };
  }, [open, float]);
  useEffect(() => {         // the focus goes in on opening, and again when the items change under it
    if (!open || pop.current?.contains(document.activeElement)) return;
    const all = items();
    const to = pop.current?.querySelector<HTMLElement>('[aria-selected=true]:not(:disabled)') ?? (open === 'last' ? all.at(-1) : all[0]) ?? pop.current;
    to?.focus({ preventScroll: true });
    requestAnimationFrame(() => to?.scrollIntoView({ block: 'nearest' }));   // once the list has its final place and height
  });
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) close(false); };
    document.addEventListener('mousedown', away); return () => document.removeEventListener('mousedown', away);
  }, [open]);

  function keys(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const used = () => { e.preventDefault(); e.stopPropagation(); };
    if (!open) { if (e.target === btn.current && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { used(); setOpen(e.key === 'ArrowUp' ? 'last' : 'first'); } return; }
    if (e.key === 'Escape') { used(); close(true); return; }
    if (e.key === 'Tab') { close(true); return; }   // then the browser moves on from the button
    const all = items(), i = all.indexOf(document.activeElement as HTMLElement); if (!all.length) return;
    const go = (n: number) => { used(); all[(n + all.length) % all.length].focus(); };
    if (grid && i >= 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const now = all[i].getBoundingClientRect(), down = e.key === 'ArrowDown';
      const next = all.map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => (down ? r.top > now.bottom - 2 : r.bottom < now.top + 2))
        .sort((a, b) => Math.abs(a.r.top - now.top) - Math.abs(b.r.top - now.top) || Math.abs(a.r.left - now.left) - Math.abs(b.r.left - now.left))[0];
      used(); next?.el.focus(); return;
    }
    if (e.key === 'ArrowDown' || (grid && e.key === 'ArrowRight')) go(i + 1);
    else if (e.key === 'ArrowUp' || (grid && e.key === 'ArrowLeft')) go(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home' || e.key === 'PageUp') go(0);
    else if (e.key === 'End' || e.key === 'PageDown') go(all.length - 1);
    else if (e.key.length === 1 && /[\p{L}\p{N}]/u.test(e.key)) {
      const t = typed.current, now = Date.now(); t.text = (now - t.at > 700 ? '' : t.text) + e.key.toLowerCase(); t.at = now;
      const one = [...t.text].every((c) => c === t.text[0]), find = one ? t.text[0] : t.text;   // the same letter again: the next such item
      const from = one ? i + 1 : Math.max(0, i);
      const hit = all.map((_, n) => all[(from + n) % all.length]).find((el) => (el.textContent ?? '').replace(/^[^\p{L}\p{N}]+/u, '').toLowerCase().startsWith(find));
      used(); hit?.focus();
    }
  }
  const chosen = (e: ReactMouse) => { const it = (e.target as HTMLElement).closest(ITEMS); return !!it && !it.hasAttribute('data-stay'); };
  // The focus goes to the button BEFORE the item's own click, so a pop-up it opens gives it back there; the list only
  // closes AFTER it (closing first takes the item off the page and its click is lost).
  const before = (e: ReactMouse) => { if (chosen(e)) btn.current?.focus({ preventScroll: true }); };
  const after = (e: ReactMouse) => { if (chosen(e)) close(false); };

  return <div ref={wrap} className={`apm ${className}`} onKeyDown={keys}
    onBlur={(e) => { if (open && e.relatedTarget && !wrap.current?.contains(e.relatedTarget as Node)) close(false); }}>
    <button type="button" {...button} ref={btn} id={`${id}b`} aria-haspopup={list ? 'listbox' : 'menu'} aria-expanded={!!open} aria-controls={open ? `${id}p` : undefined} onClick={() => (open ? close(true) : setOpen('first'))} />
    {open && <div ref={pop} id={`${id}p`} className={`apm-pop${start ? ' start' : ''}${at.up ? ' up' : ''} ${popClass}`} role={list ? 'listbox' : 'menu'} tabIndex={-1}
      style={{ maxHeight: at.max, transform: at.shift ? `translateX(${at.shift}px)` : undefined, ...(at.fixed ? { position: 'fixed', ...at.fixed } : {}) }} aria-label={label} aria-labelledby={label ? undefined : `${id}b`} onClickCapture={before} onClick={after}>{children}</div>}
  </div>;
}

/** A small panel of fields under a button (not a menu): a click outside or Escape closes it, the focus goes in when it
 *  opens and back to the button when it closes. Panel and button share a parent; the button has aria-expanded. */
export function usePanel(ref: RefObject<HTMLElement | null>, onClose: () => void) {
  const shut = useRef(onClose); shut.current = onClose;
  useLayoutEffect(() => {
    const el = ref.current!, box = el.parentElement!, btn = box.querySelector<HTMLElement>('[aria-expanded]');
    if (!el.contains(document.activeElement)) { el.tabIndex = -1; el.style.outline = 'none'; el.focus({ preventScroll: true }); }   // not on its first button: that may delete
    const away = (e: MouseEvent) => { if (!box.contains(e.target as Node)) shut.current(); };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !(box.contains(document.activeElement) || document.activeElement === document.body)) return;
      e.preventDefault(); btn?.focus({ preventScroll: true }); shut.current();
    };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key);
      if (el.contains(document.activeElement)) btn?.focus({ preventScroll: true });
    };
  }, []);
}

/** The same, as an element. */
export function Panel({ onClose, ...rest }: { onClose: () => void } & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null); usePanel(ref, onClose);
  return <div role="dialog" {...rest} ref={ref} />;
}
