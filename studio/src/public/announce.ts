// The website popup announcing an open call (markup: studio/src/server/modules/apply/announce.ts, built into every page but
// the application pages). Built to ../assets/announce.js (vite.announce.config.ts). It shows only between the call's
// opening and its deadline on the visitor's clock, a few seconds after the page loads or once the visitor scrolls, and
// never again for that call once closed (×, Esc, the backdrop, or "Apply now"). A dialog: focus moves in, Tab stays in,
// focus returns where it was; the page behind does not scroll. Dates and "x days left" follow the page's language.
import { daysLeftText, type Lng } from './days-left.ts';

export const DELAY_MS = 4000, SCROLL_PX = 480;
const KEY = 'afcd-announce:';

/** Should the popup show now? Between opening and deadline, not dismissed for this call. */
export function shouldShow(el: { opens: string; closes: string; id: string }, now: Date, dismissed: (k: string) => boolean) {
  const opens = el.opens ? Date.parse(el.opens) : NaN, closes = Date.parse(el.closes);
  if (!Number.isFinite(closes) || now.getTime() >= closes) return false;
  if (Number.isFinite(opens) && now.getTime() < opens) return false;
  return !dismissed(KEY + el.id);
}

export const langOf = (l: string | null | undefined): Lng => (l === 'fr' || l === 'ar' ? l : 'en');

/** "15 January 2027" in the page's language, in the call's time zone. */
export function dateText(iso: string, tz: string, lang: Lng) {
  const loc = lang === 'fr' ? 'fr-FR' : lang === 'ar' ? 'ar-MA' : 'en-GB';
  try { return new Intl.DateTimeFormat(loc, { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric', ...(lang === 'ar' ? { numberingSystem: 'latn' } : {}) }).format(new Date(iso)); }
  catch { return new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso)); }
}

/** Is another dialog on screen? A closed one left in the page (the photo viewer's hidden box) does not count. */
export const dialogOpen = (els: Iterable<Element>) => [...els].some((e) => !e.closest('[hidden]'));

function store() {
  try { const s = window.localStorage; const t = '__acp'; s.setItem(t, '1'); s.removeItem(t); return s; } catch { return null; }
}

function init() {
  const root = document.getElementById('acp');
  if (!root || /^apply(-|\.html|$)/.test(location.pathname.split('/').pop() ?? '')) return;
  const panel = root.querySelector<HTMLElement>('.acp-panel')!;
  const lang = langOf(document.documentElement.lang);
  const ls = store();
  const info = { id: root.dataset.acp ?? '', opens: root.dataset.acpOpens ?? '', closes: root.dataset.acpCloses ?? '' };
  if (!shouldShow(info, new Date(), (k) => !!ls?.getItem(k))) return;

  // the call's own French / Arabic title and summary, when the editor wrote them
  try {
    const tr = JSON.parse(document.getElementById('acp-i18n')?.textContent || '{}')[lang] as { title?: string; summary?: string } | undefined;
    if (tr?.title) root.querySelector('#acp-title')!.textContent = tr.title;
    if (tr?.summary) { const s = root.querySelector<HTMLElement>('#acp-sum')!; s.textContent = tr.summary; s.hidden = false; }
  } catch { /* keep the page's text */ }
  const tz = root.dataset.acpTz || 'Africa/Casablanca';
  const time = root.querySelector<HTMLTimeElement>('[data-acp-date]');
  if (time) time.textContent = dateText(info.closes, tz, lang);
  const left = root.querySelector<HTMLElement>('[data-acp-left]');
  const tick = () => { if (left) left.textContent = daysLeftText(new Date(info.closes), new Date(), lang); };
  tick();

  let shown = false, back: Element | null = null, timer = 0;
  const focusables = () => [...panel.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')].filter((x) => x.offsetParent !== null || x === document.activeElement);
  const remember = () => { try { ls?.setItem(KEY + info.id, String(Date.now())); } catch { /* private mode */ } };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key !== 'Tab') return;
    const f = focusables(); if (!f.length) return;
    const first = f[0], last = f[f.length - 1], at = document.activeElement;
    if (e.shiftKey && (at === first || at === panel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  };
  function open() {
    if (shown || !shouldShow(info, new Date(), (k) => !!ls?.getItem(k))) return;
    if (dialogOpen(document.querySelectorAll('dialog[open], [aria-modal="true"]:not(#acp *)'))) return;   // another dialog is open: not now
    shown = true; window.clearTimeout(timer); window.removeEventListener('scroll', onScroll);
    tick(); back = document.activeElement;
    root!.hidden = false; document.documentElement.classList.add('acp-lock');
    requestAnimationFrame(() => requestAnimationFrame(() => root!.classList.add('is-on')));
    panel.focus({ preventScroll: true });
    document.addEventListener('keydown', onKey);
  }
  function close() {
    if (!shown) return;
    remember(); shown = false;
    root!.classList.remove('is-on'); document.documentElement.classList.remove('acp-lock');
    document.removeEventListener('keydown', onKey);
    const done = () => { root!.hidden = true; };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) done(); else window.setTimeout(done, 260);
    if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  }
  root.querySelectorAll('[data-acp-close]').forEach((b) => b.addEventListener('click', close));
  root.querySelector('[data-acp-go]')?.addEventListener('click', remember);   // going to apply: not shown again
  root.querySelector('.acp-more')?.addEventListener('click', remember);
  const onScroll = () => { if (window.scrollY > SCROLL_PX) open(); };
  timer = window.setTimeout(open, DELAY_MS);
  window.addEventListener('scroll', onScroll, { passive: true });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
}
