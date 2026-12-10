// Studio sidebar: workspace header, "Find a page", permission-filtered navigation with real counts, pinned footer.
// One group is open at a time (the current page's group to start with); a closed group shows the sum of its counts.
// Collapsed, it is a bar of icons and each group opens as a panel beside it.
// Counts come from the server only: the review queue (items waiting on this user) and the Inbox unread total.
import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { Link, navigate, useCan, useMe } from './ui.tsx';
import { NavIcon } from './navIcons.tsx';
import './sidebar.css';

import { settingsArea } from './pages/settingsArea.ts';
const SETTINGS_WEBSITE = (p: string) => p.startsWith('/studio/settings') && settingsArea(p) === 'website';
const SETTINGS_SYSTEM = (p: string) => p.startsWith('/studio/settings') && settingsArea(p) === 'system';
export type NavItem = { to: string; label: string; icon: string; perm: string; match?: RegExp | ((path: string) => boolean); key?: string };
// `key`: the second key of a "g then key" shortcut (listed in the Keyboard shortcuts dialog)
// Groups follow the jobs people do (audit 27 Nov 2026): Publishing joins the approval queue and the delivery history,
// the Contact page is listed under Pages, and Settings is split into what changes the website and what runs Studio.
// Every item keeps the permission check it had, so no role gains or loses access; old addresses still open.
export const NAV: { group: string; icon?: string; items: NavItem[] }[] = [
  { group: 'Overview', items: [
    { to: '/studio/', label: 'Dashboard', icon: 'dash', perm: 'dashboard.read', match: /^\/studio\/?$/, key: 'd' },
    { to: '/studio/approvals', label: 'Publishing', icon: 'rocket', perm: 'dashboard.read', match: /^\/studio\/(approvals|publishing)/, key: 'a' },
  ] },
  { group: 'Website', icon: 'globe', items: [
    { to: '/studio/home', label: 'Homepage', icon: 'home', perm: 'page.read', match: /^\/studio\/home/, key: 'h' },
    { to: '/studio/pages', label: 'Pages', icon: 'layers', perm: 'page.read', match: /^\/studio\/(pages|about|contact)/ },
    { to: '/studio/menus', label: 'Menus', icon: 'menu', perm: 'page.read', match: /^\/studio\/menus/ },
    { to: '/studio/translations', label: 'Translations', icon: 'languages', perm: 'translation.read', match: /^\/studio\/translations/, key: 't' },
    { to: '/studio/seo', label: 'SEO', icon: 'search', perm: 'seo.read', match: /^\/studio\/seo/, key: 's' },
  ] },
  { group: 'Content', icon: 'folder', items: [
    { to: '/studio/projects', label: 'Projects', icon: 'folder', perm: 'project.read', match: /^\/studio\/projects/, key: 'p' },
    { to: '/studio/news', label: 'News & stories', icon: 'log', perm: 'news.read', match: /^\/studio\/news/, key: 'n' },
    { to: '/studio/events', label: 'Events', icon: 'calendar', perm: 'event.read', match: /^\/studio\/events/, key: 'e' },
    { to: '/studio/publications', label: 'Publications', icon: 'book', perm: 'publication.read', match: /^\/studio\/publications/ },
    { to: '/studio/pillars', label: 'Pillars', icon: 'pillars', perm: 'pillar.read', match: /^\/studio\/pillars/ },
    { to: '/studio/team', label: 'Team', icon: 'team', perm: 'team.read', match: /^\/studio\/team/ },
    { to: '/studio/partners', label: 'Partners', icon: 'partner', perm: 'partner.read', match: /^\/studio\/partners/ },
    { to: '/studio/media', label: 'Media library', icon: 'image', perm: 'media.read', match: /^\/studio\/media/, key: 'm' },
  ] },
  { group: 'Applications', icon: 'clipboard', items: [
    { to: '/studio/apply', label: 'Overview', icon: 'gauge', perm: 'apply.submission.read', match: /^\/studio\/apply\/?$/ },
    { to: '/studio/apply/calls', label: 'Calls', icon: 'megaphone', perm: 'apply.read', match: /^\/studio\/apply\/calls/ },
    { to: '/studio/apply/applicants', label: 'Applicants', icon: 'idcard', perm: 'apply.submission.read', match: /^\/studio\/apply\/applicants/ },
    { to: '/studio/apply/analytics', label: 'Analytics', icon: 'chart', perm: 'apply.submission.read', match: /^\/studio\/apply\/analytics/ },
    { to: '/studio/apply/alumni', label: 'Alumni', icon: 'users', perm: 'apply.submission.read', match: /^\/studio\/apply\/alumni/ },
    { to: '/studio/apply/reviews', label: 'My reviews', icon: 'clipboard', perm: 'apply.review', match: /^\/studio\/apply\/reviews/ },
    { to: '/studio/apply/messages', label: 'Messages', icon: 'send', perm: 'apply.message', match: /^\/studio\/apply\/messages/ },
  ] },
  { group: 'Engagement', icon: 'mail', items: [
    { to: '/studio/inbox', label: 'Inbox', icon: 'inbox', perm: 'forms.read', match: /^\/studio\/(inbox|forms)/, key: 'i' },
    { to: '/studio/mailing', label: 'Mailing list', icon: 'mail', perm: 'mailing.read', match: /^\/studio\/mailing/ },
    { to: '/studio/opportunities', label: 'Opportunities', icon: 'spark', perm: 'opportunity.read', match: /^\/studio\/opportunities/, key: 'o' },
  ] },
  { group: 'Administration', icon: 'settings', items: [
    { to: '/studio/users', label: 'Users & roles', icon: 'users', perm: 'users.read', match: /^\/studio\/users/ },
    { to: '/studio/activity', label: 'Activity log', icon: 'history', perm: 'audit.read', match: /^\/studio\/activity/ },
    { to: '/studio/settings', label: 'Website settings', icon: 'globe', perm: 'settings.read', match: SETTINGS_WEBSITE },
    { to: '/studio/settings/email', label: 'System', icon: 'settings', perm: 'settings.read', match: SETTINGS_SYSTEM },
  ] },
];

const LOCAL = typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const typing = (t: EventTarget | null) => { const el = t as HTMLElement | null; return !!el && (/INPUT|TEXTAREA|SELECT/.test(el.tagName) || el.isContentEditable); };

type QueueItem = { status: string; canApprove: boolean; canPublish: boolean };

export function Sidebar({ path, collapsed, onToggle, unread, onCloseMobile }: { path: string; collapsed: boolean; onToggle: () => void; unread: number; onCloseMobile: () => void }) {
  const me = useMe(); const can = useCan();
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => can(i.perm)) })).filter((g) => g.items.length);
  const isOn = (i: NavItem) => (typeof i.match === 'function' ? i.match(path) : i.match ? i.match.test(path) : path.startsWith(i.to));

  // review queue: what is waiting on this user (to review, or approved and theirs to publish)
  const [queue, setQueue] = useState(0);
  useEffect(() => {
    if (!can('project.read')) return;
    api<QueueItem[]>('/review-queue').then((r) => setQueue(r.filter((x) => (x.status === 'in_review' && x.canApprove) || (x.status === 'approved' && x.canPublish)).length)).catch(() => {});
  }, [path]);

  // Applications: new applications nobody has looked at, and reviews assigned to this user that are not final yet
  const [fresh, setFresh] = useState(0); const [toReview, setToReview] = useState(0);
  useEffect(() => {
    if (can('apply.submission.read')) api<{ status: Record<string, number> }>('/apply/submissions/counts').then((r) => setFresh(r.status.submitted ?? 0)).catch(() => {});
    if (can('apply.review')) api<{ status: string }[]>('/apply/my-reviews').then((r) => setToReview(r.filter((x) => !['final', 'conflict'].includes(x.status)).length)).catch(() => {});
  }, [path]);

  // "g" then a letter jumps to a section (only sections this role can open)
  useEffect(() => {
    let armed = 0;
    const k = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (armed && Date.now() - armed < 1200) {
        armed = 0;
        const hit = groups.flatMap((g) => g.items).find((i) => i.key === e.key.toLowerCase());
        if (hit) { e.preventDefault(); navigate(hit.to); }
        return;
      }
      if (e.key === 'g') armed = Date.now();
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [groups.map((g) => g.items.length).join()]);

  // the current page's group is open; opening another closes it, and moving to a page opens that page's group
  const here = groups.find((g) => g.items.some(isOn))?.group ?? null;
  const phone = useMedia('(max-width: 860px)');
  const rail = collapsed && !phone;   // phones always get the full, labelled menu
  const [open, setOpen] = useState<string | null>(rail ? null : here);
  const [flyTop, setFlyTop] = useState(0);
  const [q, setQ] = useState('');
  useEffect(() => { setQ(''); setOpen(rail ? null : here); }, [path, here, rail]);

  // collapsed: the panel beside the icons closes with Escape or a click anywhere else
  const asideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!rail || !open) return;
    const away = (e: PointerEvent) => { if (!asideRef.current?.contains(e.target as Node)) setOpen(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(null); asideRef.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus(); } };
    const shut = () => setOpen(null);
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', esc); addEventListener('resize', shut);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); removeEventListener('resize', shut); };
  }, [rail, open]);

  const count = (i: NavItem) => i.to === '/studio/apply/applicants' ? { n: fresh, what: 'new' } : i.to === '/studio/apply/reviews' ? { n: toReview, what: 'to finish' }
    : i.to === '/studio/approvals' ? { n: queue, what: 'waiting for you' } : i.to === '/studio/inbox' ? { n: unread, what: 'unread' } : { n: 0, what: '' };
  const bubble = (n: number, what: string) => n > 0 ? <em className="sb-count"><span aria-hidden="true">{n > 99 ? '99+' : n}</span><span className="sr-only"> {n} {what}</span></em> : null;
  const badge = (i: NavItem) => { const c = count(i); return bubble(c.n, c.what); };

  const line = (i: NavItem, cls: string, icon?: string, tip?: boolean) => { const on = isOn(i); return <Link key={i.to} to={i.to} className={`${cls}${on ? ' on' : ''}`} aria-current={on ? 'page' : undefined} aria-label={tip ? i.label : undefined} title={tip ? i.label : undefined} onClickCapture={() => { setQ(''); if (rail) setOpen(null); }}>
    {icon && <NavIcon n={icon} />}{!tip && <span className="sb-text">{i.label}</span>}{badge(i) ?? (i.key && !tip && <kbd className="sb-kbd" aria-hidden="true" title={`Shortcut: G then ${i.key.toUpperCase()}`}>G {i.key.toUpperCase()}</kbd>)}
  </Link>; };

  const group = (g: (typeof groups)[number]) => {
    // the first two pages, and a group this role sees only one page of, are plain lines
    if (!g.icon) return g.items.map((i) => line(i, 'sb-row', i.icon, rail));
    if (g.items.length === 1) return line(g.items[0], 'sb-row', g.items[0].icon, rail);
    const isOpen = open === g.group; const id = `sb-${g.group}`; const sum = g.items.reduce((n, i) => n + count(i).n, 0);
    return <div className="sb-group" key={g.group}>
      <button type="button" className={`sb-row${g.group === here ? ' has' : ''}`} aria-expanded={isOpen} aria-controls={id} aria-label={rail ? g.group : undefined} title={rail ? g.group : undefined}
        onClick={(e) => { if (rail) setFlyTop(Math.max(8, Math.min(e.currentTarget.getBoundingClientRect().top - 8, innerHeight - (g.items.length * 37 + 64)))); setOpen(isOpen ? null : g.group); }}>
        <NavIcon n={g.icon} />{!rail && <span className="sb-text">{g.group}</span>}{(rail || !isOpen) && bubble(sum, 'waiting')}{!rail && <NavIcon n="chevRight" className="sb-chev" />}
      </button>
      <div id={id} hidden={!isOpen} className={rail ? 'sb-fly' : 'sb-sub'} style={rail ? { top: flyTop } : undefined} role="group" aria-label={g.group}>
        {rail && <b className="sb-fly-h" aria-hidden="true">{g.group}</b>}
        {isOpen && g.items.map((i) => line(i, 'sb-item'))}
      </div>
    </div>;
  };

  const term = q.trim().toLowerCase();
  const found = term ? groups.flatMap((g) => g.items.filter((i) => `${i.label} ${g.group}`.toLowerCase().includes(term)).map((i) => ({ i, group: g.icon ? g.group : '' }))) : [];

  return <><div className="sb-scrim" aria-hidden="true" onClick={onCloseMobile} />
  <aside className={`side sb${rail ? ' sb-rail' : ''}`} ref={asideRef} aria-label="Studio navigation">
    <div className="sb-head">
      <Link to="/studio/" className="brand sb-brand" aria-label="AFCD Studio, dashboard">
        <img className="brand-logo" src="/studio/brand/afcd-logo.png" alt="" width="640" height="133" />
        <img className="brand-sym" src="/studio/brand/afcd-mark.png" alt="" width="30" height="30" />
      </Link>
      <div className="sb-ws"><span className="sb-ws-name">Studio</span><span className="sb-ws-role" title="Your role">{me.user.roleLabel}</span>{LOCAL && <span className="sb-env" title="Studio is running on this computer">Local</span>}</div>
    </div>

    {!rail && <form className="sb-find" role="search" onSubmit={(e) => { e.preventDefault(); if (found[0]) { setQ(''); navigate(found[0].i.to); } }}>
      <NavIcon n="find" />
      <input type="search" value={q} placeholder="Find a page" aria-label="Find a page" autoComplete="off" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } }} />
    </form>}

    <nav className="sb-nav" aria-label="Sections">
      {term && !rail ? <>
        {found.map(({ i, group: where }) => <Link key={i.to} to={i.to} className="sb-row sb-hit" onClickCapture={() => setQ('')}><NavIcon n={i.icon} /><span className="sb-text">{i.label}</span>{where && <small>{where}</small>}</Link>)}
        <p className={found.length ? 'sr-only' : 'sb-none'} role="status">{found.length ? `${found.length} found` : 'No page with that name.'}</p>
      </> : groups.map(group)}
    </nav>

    <div className="side-foot sb-foot">
      <a href={me.siteUrl} target="_blank" rel="noopener" className="sb-foot-btn" title={collapsed ? 'View website (opens in a new tab)' : undefined}>
        <NavIcon n="globe" /><span className="nav-text">View website</span><NavIcon n="ext" className="sb-ext" /><span className="sr-only"> (opens in a new tab)</span>
      </a>
      <button type="button" className="sb-toggle" onClick={onToggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={collapsed}>
        <NavIcon n={collapsed ? 'sideOpen' : 'side'} />
      </button>
    </div>
  </aside></>;
}

function useMedia(query: string) {
  const [hit, setHit] = useState(() => matchMedia(query).matches);
  useEffect(() => { const m = matchMedia(query); const f = () => setHit(m.matches); f(); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, [query]);
  return hit;
}

/** The "g then key" shortcuts, for the Keyboard shortcuts dialog. */
export const NAV_SHORTCUTS = NAV.flatMap((g) => g.items.filter((i) => i.key).map((i) => ({ key: i.key!, label: i.label, perm: i.perm })));
