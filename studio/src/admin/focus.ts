// Keyboard support shared by every pop-up and choice row in Studio.
import { useEffect, useState, type KeyboardEvent as ReactKey, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), iframe, summary, [contenteditable=true], [tabindex]';
const open: HTMLElement[] = [];                                   // the pop-ups on screen, the last one on top

/** Everything Tab can reach inside `el`, in order; of a set of radio inputs, only the one Tab would stop at. */
function stops(el: HTMLElement) {
  const all = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.tabIndex >= 0 && x.getClientRects().length > 0);
  return all.filter((x) => {
    if (!(x instanceof HTMLInputElement) || x.type !== 'radio' || !x.name) return true;
    const set = all.filter((y): y is HTMLInputElement => y instanceof HTMLInputElement && y.type === 'radio' && y.name === x.name);
    const on = set.find((y) => y.checked);
    return on ? on === x : set[0] === x || set.at(-1) === x;
  });
}

/** Is this pop-up the one on top? Only that one should answer Escape. */
export const isTopDialog = (el: HTMLElement | null) => !!el && open.at(-1) === el;

/** A pop-up's focus: it moves in when the pop-up opens (unless a field in it already has it), Tab stays inside the one
 *  on top, and it goes back to where it was on closing. The element needs tabIndex={-1}. */
export function useDialogFocus(ref: RefObject<HTMLElement | null>) {
  // taken while drawing, before an autoFocus field inside takes the focus
  const [back] = useState(() => (typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null));
  useEffect(() => {
    const el = ref.current; if (!el) return;
    open.push(el);
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented || open.at(-1) !== el) return;
      const f = stops(el), at = document.activeElement as HTMLElement | null;
      if (!f.length) { e.preventDefault(); el.focus(); return; }
      const first = f[0], last = f[f.length - 1];
      if (!at || !el.contains(at)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      else if (e.shiftKey && (at === first || at === el)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key); open.splice(open.lastIndexOf(el), 1);
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, []);
}

/** The arrow keys, Home and End in a row of role="radio" buttons: each move chooses. `focusOnly` just moves (Space or
 *  Enter then chooses), for a choice that is saved at once. Put on the role="radiogroup" element. */
export function radioKeys(e: ReactKey<HTMLElement>, focusOnly = false) {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=radio]:not(:disabled)')], i = all.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % all.length : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i + all.length - 1) % all.length
    : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
  if (to < 0) return;
  e.preventDefault(); all[to].focus(); if (!focusOnly && to !== i) all[to].click();
}
export const radioKeysFocusOnly = (e: ReactKey<HTMLElement>) => radioKeys(e, true);
/** Tab stops once in a row of choices: at the chosen one. */
export const radioTab = (on: boolean) => (on ? 0 : -1);
