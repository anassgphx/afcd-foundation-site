// Inbox: messages sent through the website's contact form, and the newsletter sign-up list.
// A full-screen mail client: folder rail · list · reading pane, collapsing to one pane at a time on a phone. Personal data: the page
// is for forms.read; changing anything needs forms.manage. Studio sends no email: "Reply by email" opens a mail app.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import '../inbox.css';
import '../email-templates.css';
import { api, del, patch, post, put } from '../api.ts';
import { Icon, Link, Modal, ago, fmtDate, initials, useCan, useMe, useToast } from '../ui.tsx';
import { DataTable, EmptyState, ListToolbar, useUrlState, type Column } from '../DataTable.tsx';
import { Field } from '../Editor.tsx';
import { Loading } from './Dashboard.tsx';
import { EmailEditor, type EmailEditorHandle } from '../apply/EmailEditor.tsx';
import { literal, plain, refs } from '../../server/modules/settings/email-markup.ts';

type Status = 'new' | 'in_progress' | 'replied' | 'closed';
type View = 'all' | 'unread' | 'mine' | 'starred' | 'spam' | 'archived' | 'newsletter';
type Counts = { total: number; unread: number };
type FormInfo = { key: 'contact' | 'newsletter'; label: string; site: string; settings: { enabled: boolean; retentionDays: number; closedRetentionMonths: number | null } };
type Summary = { views: Record<Exclude<View, 'newsletter'>, Counts>; topics: { topic: string; total: number; unread: number }[]; statuses: Record<Status, number>; subscribers: number; forms: FormInfo[] };
type Row = { id: string; topic: string; name: string; email: string; status: Status; page: string; createdAt: string; preview: string; unread: boolean; starred: boolean; spam: boolean; spamReason: string | null; archived: boolean; assignedTo: string | null; assigneeName: string | null };
type Ev = { id: string; kind: string; body: string; meta: Record<string, any> | null; at: string; actorId: string | null; actorName: string | null };
type Msg = Omit<Row, 'preview'> & { phone: string; org: string; message: string; consentAt: string | null; archivedAt: string | null; closedAt: string | null; events: Ev[] };
type Person = { id: string; name: string };
type MailInfo = { ready: boolean; fromEmail: string; fromName: string };
type MailSettings = { enabled: boolean; host: string; port: number; security: 'starttls' | 'tls' | 'none'; user: string; fromName: string; fromEmail: string; replyTo: string; hasPassword: boolean; ready: boolean; updatedAt: string | null; updatedBy: string | null; keySource: 'env' | 'data-folder' };

export const STATUSES: [Status, string][] = [['new', 'New'], ['in_progress', 'In progress'], ['replied', 'Replied'], ['closed', 'Closed']];
const SLABEL = Object.fromEntries(STATUSES) as Record<Status, string>;
const SPAM_WHY: Record<string, string> = {
  honeypot: 'It filled in the hidden anti-bot field.', too_fast: 'It was sent faster than a person can type.',
  rate_limit: 'Many messages came from the same connection within 10 minutes.', manual: 'A teammate marked it as spam.', legacy: 'It was in spam before the Inbox update.',
};
/** The automatic "we received your message" email (Settings → Email templates → Contact form confirmation). */
const ACK_LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const ACK_SKIP: Record<string, string> = {
  spam: 'the message is in Spam', address: 'this address already got one in the last 24 hours', connection: 'too many messages from one connection in the last hour',
  hourly: 'the hourly limit for confirmations was reached', no_email: 'there is no valid email address', mail_off: 'confirmations were switched off before it was sent',
  too_old: 'it could not be sent within a day', deleted: 'the message was deleted',
};
const SORTS: [string, string][] = [['newest', 'Newest first'], ['oldest', 'Oldest first'], ['unread', 'Unread first'], ['sender', 'Sender A–Z']];
const PAGE = 50;

/** Signals the sidebar badge to refresh after a change here. */
const pingBadge = () => window.dispatchEvent(new Event('studio:inbox'));

// Small glyphs the shared icon set doesn't have (stroke, 20px grid, like ui.tsx).
const G: Record<string, string> = {
  star: 'M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8.1l5-.7L10 2.8Z',
  reply: 'M8 5 3 10l5 5M3 10h9a5 5 0 0 1 5 5v1',
  shield: 'M10 2.5 4 5v4.5c0 3.6 2.6 6.6 6 7.5 3.4-.9 6-3.9 6-7.5V5l-6-2.5ZM7.5 10l2 2 3.5-4',
  dot: 'M10 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z', back: 'M12 5 7 10l5 5', tag: 'M3 3h7l7 7-7 7-7-7V3ZM7 7h.01',
  user: 'M10 10a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4ZM4 17c.6-3.2 3-5 6-5s5.4 1.8 6 5',
  note: 'M4 3h9l3 3v11H4V3ZM7 8h6M7 11h6M7 14h3',
  rail: 'M3 4h14v12H3zM8 4v12', rows2: 'M3 5h14M3 10h14M3 15h14', rows3: 'M3 4h14M3 8h14M3 12h14M3 16h14',
  kbd: 'M2.5 5.5h15v9h-15zM5.5 8.5h.01M8.5 8.5h.01M11.5 8.5h.01M14.5 8.5h.01M6.5 11.5h7', open: 'M3 8l7-4.5L17 8v8.5H3V8ZM3 8l7 5 7-5',
  refresh: 'M16 10a6 6 0 1 1-1.8-4.3M16 3.5v3.7h-3.7', prev: 'M5 12l5-5 5 5', next: 'M5 8l5 5 5-5', filter: 'M3 4h14l-5.5 6.5V16l-3-1.5v-4L3 4Z', gear: 'M10 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4',
};
const Glyph = ({ n, solid, ...p }: { n: string; solid?: boolean } & Omit<React.SVGProps<SVGSVGElement>, "fill">) => (G[n]
  ? <svg viewBox="0 0 20 20" fill={solid ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}><path d={G[n]} /></svg>
  : <Icon n={n} {...p} />);

const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? '';
const replySubject = (m: Msg) => `Re: ${m.topic || 'Your message'} · AFCD Foundation`;
function replyBody(m: Msg, max = 800) {
  const quoted = m.message.slice(0, max).split('\n').map((l) => `> ${l}`).join('\n');
  return `Hello ${firstName(m.name)},\n\nThank you for contacting AFCD Foundation.\n\n\n\nBest regards,\nAFCD Foundation\n\n---\nOn ${fmtDate(m.createdAt)}, ${m.name} wrote:\n${quoted}`;
}
function mailto(m: Msg) {
  return `mailto:${encodeURIComponent(m.email).replace('%40', '@')}?subject=${encodeURIComponent(replySubject(m))}&body=${encodeURIComponent(replyBody(m))}`;
}

// ================================================================ Page: a full-screen mail client
// Slim toolbar (folders toggle, search with filter chips, density, shortcuts, export, settings), then three panes: a
// collapsible folder rail, the message list and the reading pane, each scrolling on its own. The list/reader border can
// be dragged (or moved with the arrow keys). Rail, density and list width are remembered in this browser only.
const pref = (k: string, d: string) => { try { return localStorage.getItem(`studio.inbox.${k}`) ?? d; } catch { return d; } };
/** A soft colour per sender, the same every time (from their email or name), so people are easy to tell apart. */
const HUES = 8;
function hue(key: string) { let h = 0; for (const c of key.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0; return `h${h % HUES}`; }
/** The day heading a message sits under: Today, Yesterday, a weekday this week, then the date. */
function dayLabel(iso: string, now = new Date()) {
  const d = new Date(iso); const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 864e5);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString('en-GB', { weekday: 'long' });
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function usePref(k: string, d: string): [string, (v: string) => void] {
  const [v, setV] = useState(() => pref(k, d));
  return [v, (x: string) => { setV(x); try { localStorage.setItem(`studio.inbox.${k}`, x); } catch { /* private mode */ } }];
}
const VIEW_LABEL: Record<View, string> = { all: 'All messages', unread: 'Unread', mine: 'Assigned to me', starred: 'Starred', spam: 'Spam', archived: 'Archived', newsletter: 'Subscribers' };
/** Closes a small menu on a click outside `sel` or on Escape. */
function useDismiss(open: boolean, sel: string, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(sel)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('mousedown', down); document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key, true); };
  }, [open]);
}
const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('input,textarea,select,[contenteditable],.modal,[role="dialog"]');

export function InboxPage() {
  const can = useCan(); const toast = useToast();
  const [st, set] = useUrlState({ view: 'all', topic: '', status: '', q: '', sort: 'newest', m: '' });
  // a link to one message while the Inbox is already open (the reminder pop-up's "Answer now")
  useEffect(() => {
    const f = () => { const m = new URLSearchParams(location.search).get('m'); if (m && location.pathname.startsWith('/studio/inbox')) set('m', m); };
    window.addEventListener('studio:nav', f); return () => window.removeEventListener('studio:nav', f);
  }, []);
  const view = st.view as View;
  const [sum, setSum] = useState<Summary | null>(null);
  const [settings, setSettings] = useState(false);
  const [help, setHelp] = useState(false);
  const [rail, setRail] = usePref('rail', 'open');
  const [drawer, setDrawer] = useState(false);              // phone: the folder rail as a drawer
  const [density, setDensity] = usePref('density', 'comfortable');
  const [listW, setListW] = usePref('list', '400');
  const loadSum = useCallback(() => api<Summary>('/inbox/summary').then(setSum).catch((e) => toast(e.message, true)), []);
  const [mail, setMail] = useState<MailInfo>({ ready: false, fromEmail: '', fromName: '' });
  const loadMail = useCallback(() => api<MailInfo>('/inbox/mail').then(setMail).catch(() => undefined), []);
  useEffect(() => { loadSum(); loadMail(); }, [loadSum, loadMail]);
  // new mail arrives while the page is open: refresh when the tab comes back into view
  useEffect(() => { const f = () => { if (document.visibilityState === 'visible') { loadSum(); window.dispatchEvent(new Event('studio:inbox-refresh')); } }; document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f); }, [loadSum]);
  // ? shows the shortcuts, [ folds the folder rail
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (e.key === '?') { e.preventDefault(); setHelp(true); }
      if (e.key === '[') { e.preventDefault(); setRail(rail === 'open' ? 'closed' : 'open'); } };
    document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k);
  }, [rail]);
  const changed = useCallback(() => { loadSum(); pingBadge(); }, [loadSum]);
  if (!sum) return <div className="ix-app"><div className="ix-bar"><h1>Inbox</h1></div><div className="ix-loading"><Loading /></div></div>;
  const contact = sum.forms.find((f) => f.key === 'contact')!;
  const choose = (patch: Record<string, string>) => { for (const [k, v] of Object.entries({ ...patch, m: '' })) set(k, v); setDrawer(false); };
  const w = Math.min(640, Math.max(300, Number(listW) || 400));

  return <div className={`ix-app d-${density === 'compact' ? 'compact' : 'comfortable'}${rail === 'closed' ? ' rail-closed' : ''}${drawer ? ' drawer-open' : ''}${st.m ? ' ix-reading' : ''}${view === 'newsletter' ? ' ix-subs' : ''}`}
    style={{ ['--ix-list' as string]: `${w}px` }}>
    <header className="ix-bar">
      <button className="btn btn-ghost icon-btn ix-railbtn" onClick={() => (window.matchMedia('(max-width: 760px)').matches ? setDrawer(!drawer) : setRail(rail === 'open' ? 'closed' : 'open'))}
        aria-label={rail === 'open' ? 'Hide folders' : 'Show folders'} aria-expanded={rail === 'open'} title="Folders ( [ )"><Glyph n="rail" /></button>
      <h1>Inbox{sum.views.unread.total > 0 && <span className="ix-bar-n" title="Unread messages">{sum.views.unread.total}</span>}</h1>
      {view !== 'newsletter' && <SearchBar st={st} sum={sum} choose={choose} />}
      <div className="ix-bar-tools">
        <span className="seg ix-density" role="group" aria-label="List density">
          <button type="button" className={density !== 'compact' ? 'on' : ''} aria-pressed={density !== 'compact'} title="Comfortable list" onClick={() => setDensity('comfortable')}><Glyph n="rows2" /><span className="sr-only">Comfortable</span></button>
          <button type="button" className={density === 'compact' ? 'on' : ''} aria-pressed={density === 'compact'} title="Compact list" onClick={() => setDensity('compact')}><Glyph n="rows3" /><span className="sr-only">Compact</span></button>
        </span>
        <button className="btn btn-ghost icon-btn" onClick={() => setHelp(true)} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)"><Glyph n="kbd" /></button>
        {can('forms.manage') && view !== 'newsletter' && <a className="btn btn-ghost btn-sm ix-bar-txt" href={`/studio/api/inbox/export.csv?${new URLSearchParams({ view, topic: st.topic, status: st.status, q: st.q, sort: st.sort })}`} download onClick={() => setTimeout(loadSum, 800)} title="Export these messages as CSV (logged)"><Icon n="upload" style={{ transform: 'rotate(180deg)' }} /><span>Export</span></a>}
        {can('forms.manage') && <button className="btn btn-ghost btn-sm ix-bar-txt" onClick={() => setSettings(true)} title="Inbox settings: email sending, retention"><Glyph n="gear" /><span>Settings</span></button>}
      </div>
    </header>
    {!contact.settings.enabled && <div className="notice n-warn ix-notice"><div>The contact form is paused: the website asks people to email contact@afcdteam.com instead.</div></div>}

    <div className="ix">
      <Filters sum={sum} st={st} choose={choose} collapsed={rail === 'closed'} onClose={() => setDrawer(false)} />
      {drawer && <button className="ix-scrim" aria-label="Close folders" onClick={() => setDrawer(false)} />}
      {view === 'newsletter'
        ? <Subscribers onChange={changed} />
        : <Mail st={st} set={set} sum={sum} onChange={changed} mail={mail} onSetupMail={() => setSettings(true)} density={density} listW={w} setListW={(n) => setListW(String(n))} />}
    </div>
    {help && <Shortcuts onClose={() => setHelp(false)} />}
    {settings && <SettingsDialog forms={sum.forms} onClose={() => setSettings(false)} onSaved={() => { setSettings(false); loadSum(); loadMail(); toast('Settings saved'); }} />}
  </div>;
}

// ================================================================ Search with filter chips
// The active folder, type, status and text appear as removable chips. Typed filters work too:
// is:unread / is:starred / is:mine / is:spam / is:archived, topic:press, status:replied.
function SearchBar({ st, sum, choose }: { st: Record<string, string>; sum: Summary; choose: (p: Record<string, string>) => void }) {
  const [q, setQ] = useState(st.q);
  const [menu, setMenu] = useState(false);
  useDismiss(menu, '.ix-search-w', () => setMenu(false));
  useEffect(() => { setQ(st.q); }, [st.q]);
  useEffect(() => { const t = setTimeout(() => { if (q.trim() !== st.q && !/\b(is|topic|status):\S*$/i.test(q)) choose({ q: q.trim() }); }, 300); return () => clearTimeout(t); }, [q]);
  const topics = sum.topics.filter((t) => t.total > 0);
  function commit() {
    const p: Record<string, string> = {};
    const rest = q.replace(/\b(is|topic|status):("[^"]*"|\S+)/gi, (all, k: string, v: string) => {
      const val = v.replace(/^"|"$/g, '').toLowerCase();
      if (k.toLowerCase() === 'is' && ['unread', 'starred', 'mine', 'spam', 'archived', 'all'].includes(val)) { p.view = val; return ''; }
      if (k.toLowerCase() === 'topic') { const t = topics.find((x) => x.topic.toLowerCase().startsWith(val)); if (t) { p.topic = t.topic; return ''; } }
      if (k.toLowerCase() === 'status') { const s = STATUSES.find(([key, l]) => key.startsWith(val.replace(/\s/g, '_')) || l.toLowerCase().startsWith(val)); if (s) { p.status = s[0]; return ''; } }
      return all;
    }).replace(/\s+/g, ' ').trim();
    setQ(rest); choose({ ...p, q: rest });
  }
  const chips: { label: string; clear: Record<string, string> }[] = [
    ...(st.view !== 'all' ? [{ label: VIEW_LABEL[st.view as View], clear: { view: 'all' } }] : []),
    ...(st.topic ? [{ label: `Type: ${st.topic}`, clear: { topic: '' } }] : []),
    ...(st.status ? [{ label: `Status: ${SLABEL[st.status as Status] ?? st.status}`, clear: { status: '' } }] : []),
    ...(st.q ? [{ label: `“${st.q}”`, clear: { q: '' } }] : []),
  ];
  return <div className="ix-search-w">
    <div className="ix-search" role="search">
      <Icon n="search" />
      {chips.map((c) => <span key={c.label} className="ix-fchip">{c.label}<button type="button" aria-label={`Remove filter ${c.label}`} onClick={() => { if ('q' in c.clear) setQ(''); choose(c.clear); }}>×</button></span>)}
      <input id="ix-q" className="ix-search-in" placeholder={chips.length ? 'Add to the search…' : 'Search name, email or text   ( / )'} value={q} aria-label="Search messages"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit(); }
          if (e.key === 'Escape') { if (q) setQ(''); else (e.target as HTMLInputElement).blur(); }
          if (e.key === 'Backspace' && !q && chips.length) choose(chips[chips.length - 1].clear);
        }} />
      {chips.length > 0 && <button type="button" className="ix-search-x" onClick={() => { setQ(''); choose({ view: 'all', topic: '', status: '', q: '' }); }} aria-label="Clear all filters" title="Clear all filters">Clear</button>}
      <button type="button" className={`ix-search-f${menu ? ' on' : ''}`} onClick={() => setMenu(!menu)} aria-expanded={menu} aria-label="Filters" title="Filter by type and status"><Glyph n="filter" /></button>
    </div>
    {menu && <div className="ix-fmenu" role="dialog" aria-label="Filters">
      <div><span className="ix-flabel">Type</span>
        {topics.length ? topics.map((t) => <button key={t.topic} type="button" className={st.topic === t.topic ? 'on' : ''} aria-pressed={st.topic === t.topic} onClick={() => { choose({ topic: st.topic === t.topic ? '' : t.topic }); setMenu(false); }}><Glyph n="tag" />{t.topic}<em>{t.total}</em></button>)
          : <small className="muted">No messages yet</small>}</div>
      <div><span className="ix-flabel">Status</span>
        {STATUSES.map(([k, l]) => <button key={k} type="button" className={st.status === k ? 'on' : ''} aria-pressed={st.status === k} onClick={() => { choose({ status: st.status === k ? '' : k }); setMenu(false); }}><span className={`ix-sdot s-${k}`} aria-hidden="true" />{l}<em>{sum.statuses[k] || ''}</em></button>)}</div>
      <p className="muted">Tip: type <kbd>is:unread</kbd>, <kbd>topic:press</kbd> or <kbd>status:replied</kbd> and press Enter.</p>
    </div>}
  </div>;
}

// ================================================================ Folder rail
function Filters({ sum, st, choose, collapsed, onClose }: { sum: Summary; st: Record<string, string>; choose: (p: Record<string, string>) => void; collapsed: boolean; onClose: () => void }) {
  const item = (v: View, label: string, icon: string, c: Counts | number, unreadBadge = false) => {
    const on = st.view === v && (v === 'newsletter' || (!st.topic && !st.status));
    const n = typeof c === 'number' ? c : unreadBadge ? c.unread : c.total;
    return <button key={v} className={`ix-f${on ? ' on' : ''}`} aria-current={on ? 'true' : undefined} title={collapsed ? `${label}${n ? ` (${n})` : ''}` : undefined}
      onClick={() => choose({ view: v, topic: '', status: '' })}>
      <Glyph n={icon} /><span className="ix-f-l">{label}</span>{n > 0 && <em className={unreadBadge ? 'ix-badge' : ''}>{n}</em>}</button>;
  };
  const topics = sum.topics.filter((t) => t.total > 0);
  return <nav className={`ix-filters${collapsed ? ' collapsed' : ''}`} aria-label="Inbox folders">
    <div className="ix-rail-h"><b>Folders</b><button className="btn btn-ghost icon-btn" onClick={onClose} aria-label="Close folders"><Icon n="x" /></button></div>
    <div className="ix-fgroup">
      {item('all', 'All messages', 'inbox', sum.views.all, true)}
      {item('unread', 'Unread', 'dot', sum.views.unread.total)}
      {item('mine', 'Assigned to me', 'user', sum.views.mine, true)}
      {item('starred', 'Starred', 'star', sum.views.starred.total)}
    </div>
    <div className="ix-fgroup ix-fg-type"><span className="ix-flabel">Type</span>
      {topics.length === 0 && <small className="muted ix-fnone">No messages yet</small>}
      {topics.map((t) => { const on = st.topic === t.topic; return <button key={t.topic} className={`ix-f${on ? ' on' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => choose({ view: 'all', status: '', topic: on ? '' : t.topic })}>
        <Glyph n="tag" /><span className="ix-f-l">{t.topic}</span><em className={t.unread ? 'ix-badge' : ''}>{t.unread || t.total}</em></button>; })}
    </div>
    <div className="ix-fgroup ix-fg-status"><span className="ix-flabel">Status</span>
      {STATUSES.map(([k, l]) => { const on = st.status === k; return <button key={k} className={`ix-f${on ? ' on' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => choose({ view: 'all', topic: '', status: on ? '' : k })}>
        <span className={`ix-sdot s-${k}`} aria-hidden="true" /><span className="ix-f-l">{l}</span>{sum.statuses[k] > 0 && <em>{sum.statuses[k]}</em>}</button>; })}
    </div>
    <div className="ix-fgroup">
      {item('spam', 'Spam', 'shield', sum.views.spam)}
      {item('archived', 'Archived', 'archive', sum.views.archived)}
    </div>
    <div className="ix-fgroup"><span className="ix-flabel">Newsletter</span>
      {item('newsletter', 'Subscribers', 'mail', sum.subscribers)}
    </div>
  </nav>;
}

// ================================================================ List + reading pane
function Mail({ st, set, sum, onChange, mail, onSetupMail, density, listW, setListW }: { st: Record<string, string>; set: (k: string, v: string) => void; sum: Summary; onChange: () => void; mail: MailInfo; onSetupMail: () => void; density: string; listW: number; setListW: (n: number) => void }) {
  const can = useCan(); const toast = useToast(); const me = useMe();
  const manage = can('forms.manage');
  const [data, setData] = useState<{ total: number; rows: Row[] } | null>(null);
  const [more, setMore] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [confirmDel, setConfirmDel] = useState<string[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [assignFor, setAssignFor] = useState<string | null>(null);
  const [cursor, setCursor] = useState('');
  const [leaving, setLeaving] = useState<Set<string>>(new Set());   // rows folding away after archive or spam
  useDismiss(!!assignFor, '.ix-assign', () => setAssignFor(null));                 // keyboard focus in the list (x selects it)
  const listRef = useRef<HTMLUListElement>(null);
  const params = useMemo(() => new URLSearchParams({ view: st.view, topic: st.topic, status: st.status, q: st.q, sort: st.sort }).toString(), [st.view, st.topic, st.status, st.q, st.sort]);
  const load = useCallback(async (keep = 0) => {
    const r = await api<{ total: number; rows: Row[] }>(`/inbox/messages?${params}&limit=${Math.max(PAGE, keep)}`);
    setData(r);
  }, [params]);
  useEffect(() => { setData(null); setSel(new Set()); load().catch((e) => toast(e.message, true)); }, [load]);
  useEffect(() => { const f = () => { load(data?.rows.length ?? 0).catch(() => undefined); }; window.addEventListener('studio:inbox-refresh', f); return () => window.removeEventListener('studio:inbox-refresh', f); }, [load, data?.rows.length]);
  useEffect(() => { api<Person[]>('/inbox/people').then(setPeople).catch(() => undefined); }, []);
  const rows = data?.rows ?? [];
  const reload = useCallback(async () => { await load(rows.length); onChange(); }, [load, rows.length, onChange]);
  const patchRow = (id: string, p: Partial<Row>) => setData((d) => d && { ...d, rows: d.rows.map((r) => (r.id === id ? { ...r, ...p } : r)) });

  async function loadMore() {
    setMore(true);
    try { const r = await api<{ total: number; rows: Row[] }>(`/inbox/messages?${params}&limit=${PAGE}&offset=${rows.length}`); setData((d) => d && { total: r.total, rows: [...d.rows, ...r.rows] }); }
    catch (e) { toast((e as Error).message, true); } finally { setMore(false); }
  }
  async function bulk(flag: string, ids: string[], done: string) {
    try { const r = await post<{ changed: number }>('/inbox/flag', { ids, flag }); setSel(new Set());
      // rows that leave this folder fold away first, then the list reloads
      if (['archive', 'unarchive', 'spam', 'not_spam'].includes(flag) && !reduceMotion()) { setLeaving(new Set(ids)); await new Promise((res) => setTimeout(res, 240)); }
      await reload(); setLeaving(new Set()); toast(`${r.changed} ${r.changed === 1 ? 'message' : 'messages'} ${done}`); if (ids.includes(st.m) && ['archive', 'unarchive', 'spam', 'not_spam'].includes(flag)) step(1, true); }
    catch (e) { setLeaving(new Set()); toast((e as Error).message, true); }
  }
  async function remove(ids: string[]) {
    try { const r = await post<{ deleted: number }>('/inbox/delete', { ids }); setConfirmDel(null); setSel(new Set()); if (ids.includes(st.m)) set('m', ''); await reload(); toast(`${r.deleted} deleted permanently`); }
    catch (e) { toast((e as Error).message, true); }
  }
  async function star(r: Row) {
    patchRow(r.id, { starred: !r.starred });
    try { await post(`/inbox/messages/${r.id}/star`, { starred: !r.starred }); onChange(); } catch (e) { patchRow(r.id, { starred: r.starred }); toast((e as Error).message, true); }
  }
  async function assign(r: Row, to: Person | null) {
    setAssignFor(null);
    try { await patch(`/inbox/messages/${r.id}`, { assignedTo: to?.id ?? null }); patchRow(r.id, { assignedTo: to?.id ?? null, assigneeName: to?.name ?? null }); await reload(); toast(to ? `Assigned to ${to.id === me.user.id ? 'you' : to.name}` : 'Unassigned'); if (r.id === st.m) window.dispatchEvent(new Event('studio:inbox-reader')); }
    catch (e) { toast((e as Error).message, true); }
  }
  const open = (id: string) => { set('m', id); setCursor(id); patchRow(id, { unread: false }); };
  const scrollTo = (id: string) => listRef.current?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
  /** Next (1) or previous (-1) message; after archiving, the next one opens (or the reader closes at the end). */
  function step(d: 1 | -1, afterRemove = false) {
    const i = rows.findIndex((r) => r.id === (st.m || cursor));
    const n = rows[i < 0 ? 0 : i + d];
    if (n && n.id !== st.m) { open(n.id); scrollTo(n.id); } else if (afterRemove) set('m', '');
  }

  // keyboard: j/k or ↓/↑ move, Enter/o open, x select, s star, e archive, u unread, # delete, Esc close — not while typing
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (e.key === '/') { e.preventDefault(); document.getElementById('ix-q')?.focus(); return; }
      if (e.key === 'j' || e.key === 'k' || e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); step(e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1); return; }
      if (e.key === 'Escape') { if (sel.size) setSel(new Set()); else if (st.m) set('m', ''); return; }
      const cur = rows.find((r) => r.id === (st.m || cursor)); if (!cur) return;
      if (e.key === 'Enter' || e.key === 'o') { e.preventDefault(); open(cur.id); }
      if (e.key === 'x' && manage) setSel((s) => { const n = new Set(s); if (n.has(cur.id)) n.delete(cur.id); else n.add(cur.id); return n; });
      if (e.key === 's') star(cur);
      if (e.key === 'e' && manage) bulk(cur.archived ? 'unarchive' : 'archive', [cur.id], cur.archived ? 'moved to the inbox' : 'archived');
      if (e.key === 'u' && manage) { bulk(cur.unread ? 'read' : 'unread', [cur.id], cur.unread ? 'marked read' : 'marked unread'); if (!cur.unread) set('m', ''); }
      if (e.key === '#' && manage) setConfirmDel([cur.id]);
    };
    document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k);
  }, [rows, st.m, cursor, sel]);

  const chosen = rows.filter((r) => sel.has(r.id));
  const allOn = rows.length > 0 && chosen.length === rows.length;
  const title = st.topic || (st.status ? SLABEL[st.status as Status] : VIEW_LABEL[st.view as View]);
  const filtered = !!(st.q || st.topic || st.status);
  const ids = [...sel];
  const byDay = st.sort === 'newest' || st.sort === 'oldest';   // day headings only make sense in date order

  return <>
    <section className="ix-list" aria-label="Messages">
      <div className={`ix-list-h${chosen.length ? ' bulk' : ''}`}>
        {manage && rows.length > 0 && <label className="check ix-all" title="Select all shown (x selects one)"><input type="checkbox" checked={allOn} ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && !allOn; }} onChange={() => setSel(allOn ? new Set() : new Set(rows.map((r) => r.id)))} aria-label="Select all shown messages" /></label>}
        {chosen.length ? <div className="ix-bulk" role="toolbar" aria-label={`${chosen.length} selected`}>
          <b>{chosen.length} selected</b>
          <button className="btn btn-sm btn-ghost" onClick={() => bulk('read', ids, 'marked read')} title="Mark read"><Glyph n="open" /><span>Read</span></button>
          <button className="btn btn-sm btn-ghost" onClick={() => bulk('unread', ids, 'marked unread')} title="Mark unread"><Glyph n="dot" /><span>Unread</span></button>
          {st.view === 'archived' ? <button className="btn btn-sm btn-ghost" onClick={() => bulk('unarchive', ids, 'moved to the inbox')}><Icon n="undo" /><span>Unarchive</span></button>
            : st.view !== 'spam' && <button className="btn btn-sm btn-ghost" onClick={() => bulk('archive', ids, 'archived')}><Icon n="archive" /><span>Archive</span></button>}
          {st.view === 'spam' ? <button className="btn btn-sm btn-ghost" onClick={() => bulk('not_spam', ids, 'moved to the inbox')}><span>Not spam</span></button>
            : <button className="btn btn-sm btn-ghost" onClick={() => bulk('spam', ids, 'moved to spam')}><Glyph n="shield" /><span>Spam</span></button>}
          {st.view !== 'spam' && <button className="btn btn-sm btn-ghost" onClick={() => bulk('close', ids, 'closed')}><span>Close</span></button>}
          <button className="btn btn-sm btn-ghost btn-danger" onClick={() => setConfirmDel(ids)} title="Delete permanently"><Icon n="x" /><span>Delete</span></button>
          <button className="btn btn-sm btn-ghost ix-bulk-x" onClick={() => setSel(new Set())} aria-label="Clear selection">Done</button>
        </div> : <>
          <div className="ix-list-t"><h2>{title}</h2><small className="muted">{data ? data.total : '…'}</small></div>
          <select className="select ix-sort" value={st.sort} onChange={(e) => set('sort', e.target.value)} aria-label="Sort">{SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <button className="btn btn-ghost icon-btn" onClick={() => { load(rows.length).then(onChange).catch((e) => toast(e.message, true)); }} aria-label="Refresh" title="Refresh"><Glyph n="refresh" /></button>
        </>}
      </div>
      {!data ? <div className="ix-skel">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i}><span className="skeleton ix-skel-av" /><div><div className="skeleton" style={{ width: '45%' }} /><div className="skeleton" style={{ width: '85%' }} /></div></div>)}</div>
        : rows.length === 0 ? <Empty view={st.view as View} filtered={filtered} onClear={() => { set('q', ''); set('topic', ''); set('status', ''); set('view', 'all'); }} />
        : <ul className="ix-rows" ref={listRef} aria-label={`${title}, ${data.total} messages`}>
          {rows.map((r, i) => <Fragment key={r.id}>
            {byDay && (i === 0 || dayLabel(rows[i - 1].createdAt) !== dayLabel(r.createdAt)) && <li className="ix-day" role="presentation"><span>{dayLabel(r.createdAt)}</span></li>}
            <li data-id={r.id} className={`ix-row${r.id === st.m ? ' on' : ''}${r.unread ? ' unread' : ''}${sel.has(r.id) ? ' sel' : ''}${r.id === cursor && !st.m ? ' cur' : ''}${leaving.has(r.id) ? ' leaving' : ''}`}>
            {manage && <input type="checkbox" className="ix-check" checked={sel.has(r.id)} onChange={() => setSel((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} aria-label={`Select message from ${r.name}`} />}
            <button className={`ix-star${r.starred ? ' on' : ''}`} onClick={() => star(r)} aria-pressed={r.starred} aria-label={r.starred ? 'Unstar' : 'Star'} title={r.starred ? 'Unstar (s)' : 'Star (s)'}><Glyph n="star" solid={r.starred} /></button>
            <button className="ix-row-main" onClick={() => open(r.id)} aria-current={r.id === st.m ? 'true' : undefined}>
              <span className={`ix-av ${hue(r.email || r.name)}`} aria-hidden="true">{initials(r.name || r.email)}</span>
              <span className="ix-row-b">
                <span className="ix-row-top">{r.unread && <span className="ix-unread" aria-label="Unread" />}<b className="ix-name">{r.name || r.email}</b>
                  <span className="ix-row-in"><span className="ix-chip">{r.topic}</span><span className="ix-prev-i">{r.preview.split('\n')[0]}</span></span>
                  <time className="muted" dateTime={r.createdAt} title={fmtDate(r.createdAt)}>{ago(r.createdAt)}</time></span>
                <span className="ix-prev">{r.preview.split('\n')[0]}</span>
                <span className="ix-row-meta"><span className="ix-chip">{r.topic}</span>{r.status !== 'new' && <span className={`ix-st s-${r.status}`}>{SLABEL[r.status]}</span>}
                  {r.spam && <span className="ix-st s-spam">Spam</span>}{r.assigneeName && <span className="ix-who" title={`Assigned to ${r.assigneeName}`}>{initials(r.assigneeName)}</span>}</span>
              </span>
            </button>
            {manage && <div className="ix-hover" role="toolbar" aria-label={`Actions for ${r.name || r.email}`}>
              {!r.spam && <button onClick={() => bulk(r.archived ? 'unarchive' : 'archive', [r.id], r.archived ? 'moved to the inbox' : 'archived')} title={r.archived ? 'Move to inbox (e)' : 'Archive (e)'} aria-label={r.archived ? 'Move to inbox' : 'Archive'}><Icon n={r.archived ? 'undo' : 'archive'} /></button>}
              <button onClick={() => bulk(r.unread ? 'read' : 'unread', [r.id], r.unread ? 'marked read' : 'marked unread')} title={r.unread ? 'Mark read (u)' : 'Mark unread (u)'} aria-label={r.unread ? 'Mark read' : 'Mark unread'}><Glyph n={r.unread ? 'open' : 'dot'} /></button>
              <span className="ix-assign">
                <button onClick={() => setAssignFor(assignFor === r.id ? null : r.id)} title="Assign" aria-label="Assign" aria-expanded={assignFor === r.id}><Glyph n="user" /></button>
                {assignFor === r.id && <div className="ix-amenu" role="menu">
                  {people.filter((p) => p.id === me.user.id).map((p) => <button key={p.id} role="menuitem" className={r.assignedTo === p.id ? 'on' : ''} onClick={() => assign(r, p)}>Assign to me</button>)}
                  {people.filter((p) => p.id !== me.user.id).map((p) => <button key={p.id} role="menuitem" className={r.assignedTo === p.id ? 'on' : ''} onClick={() => assign(r, p)}><span className="ix-who">{initials(p.name)}</span>{p.name}</button>)}
                  {r.assignedTo && <button role="menuitem" onClick={() => assign(r, null)}>Remove assignee</button>}
                </div>}
              </span>
            </div>}
          </li></Fragment>)}
          {data.total > rows.length && <li className="ix-more"><button className="btn btn-sm" disabled={more} onClick={loadMore}>{more ? 'Loading…' : `Load ${Math.min(PAGE, data.total - rows.length)} more`}</button></li>}
        </ul>}
    </section>
    <Resizer width={listW} onChange={setListW} />
    <section className="ix-read" aria-label="Message">
      {st.m ? <Reader key={st.m} id={st.m} people={people} onBack={() => set('m', '')} onChanged={async (p) => { if (p) patchRow(st.m, p); await reload(); }} onDelete={() => setConfirmDel([st.m])} onGone={() => set('m', '')} onOpened={onChange} mail={mail} onSetupMail={onSetupMail}
          pos={{ i: rows.findIndex((r) => r.id === st.m), n: data?.total ?? 0 }} onStep={step} />
        : <div className="ix-read-empty">
          <span className="ix-empty-ic"><Icon n="mail" /></span>
          <b>{sum.views.unread.total ? `${sum.views.unread.total} unread ${sum.views.unread.total === 1 ? 'message' : 'messages'}` : 'Nothing selected'}</b>
          <small className="muted">Choose a message to read it, or press <kbd>j</kbd> to open the first one.</small>
          <dl className="ix-keys-mini"><div><dt><kbd>j</kbd><kbd>k</kbd></dt><dd>Next, previous</dd></div><div><dt><kbd>r</kbd></dt><dd>Reply</dd></div><div><dt><kbd>e</kbd></dt><dd>Archive</dd></div><div><dt><kbd>/</kbd></dt><dd>Search</dd></div><div><dt><kbd>?</kbd></dt><dd>All shortcuts</dd></div></dl>
        </div>}
    </section>
    {confirmDel && <Modal size="sm" title={confirmDel.length === 1 ? 'Delete this message?' : `Delete ${confirmDel.length} messages?`} onClose={() => setConfirmDel(null)}
      footer={<><button className="btn" onClick={() => setConfirmDel(null)}>Cancel</button><button className="btn btn-primary" onClick={() => remove(confirmDel)}>Delete permanently</button></>}>
      <div className="modal-b"><p style={{ margin: 0 }}>The message{confirmDel.length === 1 ? '' : 's'}, notes and history are deleted for good, for example after a request to erase personal data. This can’t be undone. Archive instead if you only want {confirmDel.length === 1 ? 'it' : 'them'} out of the way.</p></div></Modal>}
  </>;
}

/** The border between the list and the reading pane: drag it, or focus it and use ← →. */
function Resizer({ width, onChange }: { width: number; onChange: (n: number) => void }) {
  const clamp = (n: number) => Math.min(640, Math.max(300, Math.round(n)));
  function drag(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const x0 = e.clientX, w0 = width, el = e.currentTarget;
    el.setPointerCapture(e.pointerId); document.body.classList.add('ix-resizing');
    const move = (ev: PointerEvent) => onChange(clamp(w0 + ev.clientX - x0));
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); document.body.classList.remove('ix-resizing'); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
  }
  return <div className="ix-resize" role="separator" aria-orientation="vertical" aria-label="Resize the message list" aria-valuemin={300} aria-valuemax={640} aria-valuenow={width} tabIndex={0}
    onPointerDown={drag} onDoubleClick={() => onChange(400)}
    onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); onChange(clamp(width + (e.key === 'ArrowLeft' ? -24 : 24))); } }} />;
}

function Empty({ view, filtered, onClear }: { view: View; filtered: boolean; onClear: () => void }) {
  const [icon, title, text] = filtered ? ['search', 'No messages match', 'Try fewer filters or other words.']
    : view === 'unread' ? ['check', 'You’re all caught up', 'Every message has been read.']
    : view === 'mine' ? ['user', 'Nothing assigned to you', 'Messages a teammate assigns to you appear here.']
    : view === 'starred' ? ['star', 'No starred messages', 'Star a message (s) to keep it close at hand.']
    : view === 'spam' ? ['shield', 'No spam', 'Suspicious messages land here instead of being lost. Spam is deleted after 30 days.']
    : view === 'archived' ? ['archive', 'Nothing archived', 'Archive a message (e) when it needs no more work. It stays searchable.']
    : ['inbox', 'No messages yet', 'Messages sent through the website’s contact form appear here.'];
  return <div className="ix-empty"><span className="ix-empty-ic"><Glyph n={icon} /></span><b>{title}</b><small className="muted">{text}</small>
    {filtered && <button className="btn btn-sm" onClick={onClear}>Clear filters</button>}</div>;
}

const KEYS: [string[], string][] = [
  [['j', '↓'], 'Next message'], [['k', '↑'], 'Previous message'], [['Enter', 'o'], 'Open'], [['Esc'], 'Close the message, or clear the selection'],
  [['x'], 'Select or unselect'], [['s'], 'Star or unstar'], [['e'], 'Archive, or move back to the inbox'], [['u'], 'Mark read or unread'],
  [['#'], 'Delete permanently (asks first)'], [['r'], 'Reply'], [['⌘', 'Enter'], 'Send the reply'], [['/'], 'Search'], [['['], 'Show or hide the folders'], [['?'], 'This list'],
];
function Shortcuts({ onClose }: { onClose: () => void }) {
  return <Modal size="sm" title="Keyboard shortcuts" onClose={onClose} footer={<button className="btn btn-primary" onClick={onClose}>Done</button>}>
    <div className="modal-b"><dl className="ix-keys">{KEYS.map(([k, l]) => <div key={l}><dt>{k.map((x) => <kbd key={x}>{x}</kbd>)}</dt><dd>{l}</dd></div>)}</dl>
      <p className="muted" style={{ margin: '12px 0 0' }}>Shortcuts work when you’re not typing in a field. Actions that change a message need Inbox manager access.</p></div>
  </Modal>;
}

// ================================================================ Reading pane
function Reader({ id, people, onBack, onChanged, onDelete, onGone, onOpened, mail, onSetupMail: _setup, pos, onStep }: { id: string; people: Person[]; onBack: () => void; onChanged: (p?: Partial<Row>) => Promise<void>; onDelete: () => void; onGone: () => void; onOpened: () => void; mail: MailInfo; onSetupMail: () => void; pos: { i: number; n: number }; onStep: (d: 1 | -1) => void }) {
  const can = useCan(); const me = useMe(); const toast = useToast();
  const [m, setM] = useState<Msg | null>(null);
  const [note, setNote] = useState(''); const [busy, setBusy] = useState('');
  const [nudge, setNudge] = useState(false);
  const [composing, setComposing] = useState(false);
  const [template, setTemplate] = useState('');
  // reply templates (Settings → Email templates) offered as one-click starts
  const [tpls, setTpls] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { api<{ templates: { id: string; name: string }[] }>('/settings/templates').then((r) => setTpls(r.templates)).catch(() => {}); }, []);
  // r = reply (when typing nowhere)
  useEffect(() => {
    const k = (e: KeyboardEvent) => { const t = e.target as HTMLElement; if (e.key !== 'r' || e.metaKey || e.ctrlKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable) return;
      if (mail.ready && can('forms.manage')) { e.preventDefault(); setTemplate(''); setComposing(true); } };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [mail.ready]);
  const load = useCallback(() => api<Msg>(`/inbox/messages/${id}`).then(setM), [id]);
  useEffect(() => { load().then(onOpened).catch((e) => { toast(e.message, true); onGone(); }); }, [load]);
  // assigned from the list's hover menu: show the new assignee here too
  useEffect(() => { const f = () => { load().catch(() => undefined); }; window.addEventListener('studio:inbox-reader', f); return () => window.removeEventListener('studio:inbox-reader', f); }, [load]);
  // on a phone the reader replaces the list: start at the top of the message
  useEffect(() => { document.querySelector('.ix-read')?.scrollTo(0, 0); }, [id]);   // each message starts at the top
  const manage = can('forms.manage');
  // …&reply=1 opens the reply box, once the message is here and email is known to work
  const ready = !!m && m.id === id && manage && mail.ready && !m.spam;
  useEffect(() => {
    const f = () => {
      const u = new URL(location.href);
      if (!ready || u.searchParams.get('reply') !== '1' || u.searchParams.get('m') !== id) return;
      u.searchParams.delete('reply'); history.replaceState(history.state, '', u);
      setNudge(false); setComposing(true);
    };
    f(); window.addEventListener('studio:nav', f); return () => window.removeEventListener('studio:nav', f);
  }, [ready, id]);
  async function run(label: string, f: () => Promise<unknown>, msg?: string, p?: Partial<Row>) {
    setBusy(label);
    try { await f(); await load(); await onChanged(p); if (msg) toast(msg); } catch (e) { toast((e as Error).message, true); } finally { setBusy(''); }
  }
  if (!m) return <div className="ix-read-b"><div className="skeleton" style={{ width: '50%', height: 22 }} /><div className="skeleton" style={{ width: '30%' }} /><div className="skeleton" style={{ height: 120 }} /></div>;
  const setStatus = (s: Status) => run('status', () => patch(`/inbox/messages/${m.id}`, { status: s }), `Marked ${SLABEL[s].toLowerCase()}`, { status: s });
  const flag = (f: string, msg: string) => run(f, () => post('/inbox/flag', { ids: [m.id], flag: f }), msg);
  const facts: [string, ReactNode][] = [
    ['Email', <a href={`mailto:${m.email}`} className="mono">{m.email}</a>],
    ...(m.phone ? [['Phone', <a href={`tel:${m.phone.replace(/[^\d+]/g, '')}`}>{m.phone}</a>] as [string, ReactNode]] : []),
    ...(m.org ? [['Organisation', m.org] as [string, ReactNode]] : []),
    ['Received', <time dateTime={m.createdAt}>{fmtDate(m.createdAt)}</time>],
    ['Source page', <span className="mono">{m.page || 'contact.html'}</span>],
    ['Consent', m.consentAt ? `Agreed to the privacy notice · ${fmtDate(m.consentAt)}` : '—'],
  ];

  // the conversation in time order: the message, then replies, notes and status changes as they happened
  const thread = [...m.events].sort((a, b) => a.at.localeCompare(b.at));
  const canReply = manage && mail.ready && !m.spam;
  const settingsAdmin = can('settings.admin');
  const openReply = (tpl = '') => { setTemplate(tpl); setComposing(true); setNudge(false); };

  const top = <>
    <div className="ix-read-top">
        <button className="btn btn-ghost btn-sm ix-back" onClick={onBack} aria-label="Back to messages"><Glyph n="back" /><span className="ix-tl">Messages</span></button>
        <div className="ix-nav" role="group" aria-label="Move through messages">
          <button className="btn btn-ghost icon-btn" onClick={() => onStep(-1)} disabled={pos.i <= 0} aria-label="Previous message" title="Previous (k)"><Glyph n="prev" /></button>
          <button className="btn btn-ghost icon-btn" onClick={() => onStep(1)} disabled={pos.i < 0 || pos.i >= pos.n - 1} aria-label="Next message" title="Next (j)"><Glyph n="next" /></button>
          {pos.i >= 0 && <small className="muted">{pos.i + 1} of {pos.n}</small>}
        </div>
        <div className="ix-read-actions" role="toolbar" aria-label="Message actions">
          {canReply && !composing && <button className="btn btn-sm btn-primary ix-top-reply" onClick={() => openReply()} title="Reply (r)" aria-label="Reply"><Glyph n="reply" /><span className="ix-tl">Reply</span></button>}
          <button className={`btn btn-ghost icon-btn ix-star${m.starred ? ' on' : ''}`} aria-pressed={m.starred} title={m.starred ? 'Unstar (s)' : 'Star (s)'} aria-label={m.starred ? 'Unstar' : 'Star'}
            onClick={() => run('star', () => post(`/inbox/messages/${m.id}/star`, { starred: !m.starred }), undefined, { starred: !m.starred })}><Glyph n="star" solid={m.starred} /></button>
          {manage && <>
            <button className="btn btn-ghost icon-btn" title="Mark unread (u)" aria-label="Mark unread" onClick={() => run('unread', () => post('/inbox/flag', { ids: [m.id], flag: 'unread' }), 'Marked unread', { unread: true }).then(onBack)}><Glyph n="dot" /></button>
            {!m.spam && <button className="btn btn-ghost icon-btn" title={m.archived ? 'Move to inbox (e)' : 'Archive (e)'} aria-label={m.archived ? 'Move to inbox' : 'Archive'} disabled={!!busy} onClick={() => flag(m.archived ? 'unarchive' : 'archive', m.archived ? 'Moved to the inbox' : 'Archived')}><Icon n={m.archived ? 'undo' : 'archive'} /></button>}
            <button className="btn btn-ghost icon-btn" title={m.spam ? 'Not spam' : 'Mark as spam'} aria-label={m.spam ? 'Not spam' : 'Mark as spam'} disabled={!!busy} onClick={() => flag(m.spam ? 'not_spam' : 'spam', m.spam ? 'Moved to the inbox' : 'Moved to spam')}><Glyph n="shield" /></button>
            <button className="btn btn-ghost icon-btn btn-danger" title="Delete permanently" aria-label="Delete permanently" onClick={onDelete}><Icon n="x" /></button>
          </>}
        </div>
      </div>
  </>;
  // replying: the writing sheet takes the whole pane (their message stays beside it)
  if (composing) return <article className="ix-read-b ix-r2 ix-writing">{top}
    <Composer m={m} mail={mail} template={template} onCancel={() => setComposing(false)} onSent={async (marked) => { setComposing(false); await load(); await onChanged(marked && m.status !== 'closed' ? { status: 'replied' } : undefined); toast(`Reply sent to ${m.email}`); }} />
  </article>;

  return <article className="ix-read-b ix-r2">
    {top}

    {m.spam && <div className="notice n-warn"><div><b>In spam.</b> {SPAM_WHY[m.spamReason ?? ''] ?? ''} {manage && <button className="btn btn-sm" style={{ marginLeft: 6 }} onClick={() => flag('not_spam', 'Moved to the inbox')}>Not spam</button>}</div></div>}
    {m.archived && !m.spam && <div className="notice n-info"><div>Archived {m.archivedAt ? ago(m.archivedAt) : ''}. It stays searchable and is deleted with the retention rules.</div></div>}

    <header className="ix-head">
      <div className="ix-head-k"><span className="ix-chip">{m.topic || 'Message'}</span><span className={`ix-st s-${m.status}`}><span className={`ix-sdot s-${m.status}`} aria-hidden="true" />{SLABEL[m.status]}</span>{m.assigneeName && <span className="ix-chip">Assigned to {m.assignedTo === me.user.id ? 'you' : m.assigneeName}</span>}</div>
      <h2>{m.topic ? `${m.topic} · ${m.name || m.email}` : (m.name || m.email)}</h2>
    </header>

    <div className="ix-r2-grid">
      <div className="ix-conv">
        <ol className="ix-thread" aria-label="Conversation">
          <li className="ix-msg in">
            <div className="ix-msg-h"><span className={`ix-av ${hue(m.email || m.name)}`} aria-hidden="true">{initials(m.name || m.email)}</span>
              <span className="ix-msg-who"><b>{m.name || m.email}</b><small className="muted">{m.email} · via the website</small></span>
              <time className="muted" dateTime={m.createdAt} title={fmtDate(m.createdAt)}>{ago(m.createdAt)}</time></div>
            <div className="ix-msg-b">{m.message}</div>
          </li>
          {thread.map((e) => e.kind === 'email_sent' ? <li key={e.id} className="ix-msg out">
              <div className="ix-msg-h"><span className="ix-av ix-av-me" aria-hidden="true">{initials(e.actorName ?? 'AFCD')}</span>
                <span className="ix-msg-who"><b>{e.actorId === me.user.id ? 'You' : e.actorName ?? 'Former teammate'} replied</b><small className="muted">From {String(e.meta?.from ?? '')} to {String(e.meta?.to ?? '')}</small></span>
                <time className="muted" dateTime={e.at} title={fmtDate(e.at)}>{ago(e.at)}</time></div>
              <div className="ix-msg-s">{String(e.meta?.subject ?? '')}</div>
              <div className="ix-msg-b" dir="auto">{e.meta?.rich ? plain(e.body) : e.body}</div>
            </li>
            : e.kind === 'ack_sent' ? <li key={e.id} className="ix-msg out ix-ack">
              <div className="ix-msg-h"><span className="ix-av ix-av-me" aria-hidden="true"><Glyph n="send" /></span>
                <span className="ix-msg-who"><b>Automatic confirmation sent</b><small className="muted">{ACK_LANG[String(e.meta?.lang)] ?? ''} · from {String(e.meta?.from ?? '')} to {String(e.meta?.to ?? '')} · <Link to="/studio/settings/templates" className="ix-link">Change the text</Link></small></span>
                <time className="muted" dateTime={e.at} title={fmtDate(e.at)}>{ago(e.at)}</time></div>
              <div className="ix-msg-s">{String(e.meta?.subject ?? '')}</div>
              <details className="ix-ack-b"><summary>Show what was sent</summary><div className="ix-msg-b" dir={e.meta?.lang === 'ar' ? 'rtl' : undefined}>{e.body}</div></details>
            </li>
            : e.kind === 'note' ? <li key={e.id} className="ix-msg note">
              <div className="ix-msg-h"><span className="ix-note-tag">Internal note</span><span className="ix-msg-who"><b>{e.actorName ?? 'Former teammate'}</b></span>
                <time className="muted" dateTime={e.at} title={fmtDate(e.at)}>{ago(e.at)}</time>
                {manage && e.actorId === me.user.id && <button className="btn btn-ghost btn-sm btn-danger" onClick={() => run('delnote', () => del(`/inbox/messages/${m.id}/notes/${e.id}`), 'Note deleted')}>Delete</button>}</div>
              <div className="ix-msg-b">{e.body}</div>
            </li>
            : <li key={e.id} className="ix-sys"><span className="ix-ev-dot" aria-hidden="true" /><span><b>{e.actorName ?? (e.actorId ? 'Former teammate' : 'Studio')}</b> {describe(e)} <time className="muted" title={fmtDate(e.at)}>· {ago(e.at)}</time></span></li>)}
        </ol>

        {canReply ? <div className="ix-quick">
            <button type="button" className="ix-quick-box" onClick={() => openReply()}><span className="ix-av ix-av-me" aria-hidden="true">{initials(me.user.name)}</span><span>Reply to {firstName(m.name) || m.email}…</span><kbd>r</kbd></button>
            {tpls.length > 0 && <div className="ix-quick-t" aria-label="Start from a template"><span className="muted">Start from:</span>{tpls.slice(0, 6).map((t) => <button key={t.id} type="button" className="ix-tchip" onClick={() => openReply(t.id)}>{t.name}</button>)}</div>}
            <small className="muted">Sent from {mail.fromEmail}. The reply stays in this conversation. <a href={mailto(m)} className="ix-link" onClick={() => { post(`/inbox/messages/${m.id}/reply`).then(load).catch(() => undefined); if (m.status !== 'replied' && m.status !== 'closed') setNudge(true); }}>Use your email app instead</a></small>
          </div>
          : m.spam ? null
          : <div className="ix-setup">
            <span className="ix-setup-ic" aria-hidden="true"><Glyph n="send" /></span>
            <div className="ix-setup-t"><b>Reply from Studio</b>
              <p className="muted">{manage ? 'Email sending isn’t set up yet. Once an administrator connects the foundation’s mailbox (server, sender address and password, about two minutes), you can answer here and every reply is kept in this conversation.' : 'Only Inbox managers can reply.'}</p>
              <div className="ix-setup-a">
                {manage && (settingsAdmin ? <Link to="/studio/settings/email" className="btn btn-sm btn-primary"><Icon n="send" />Set up email sending</Link> : <span className="muted">Ask an administrator to set up email sending in Settings → Email &amp; SMTP.</span>)}
                {manage && <a className="btn btn-sm" href={mailto(m)} onClick={() => { post(`/inbox/messages/${m.id}/reply`).then(load).catch(() => undefined); if (m.status !== 'replied' && m.status !== 'closed') setNudge(true); }}><Glyph n="reply" />Reply in your email app</a>}
              </div></div>
          </div>}
        {nudge && <div className="notice n-info ix-nudge" role="status"><div>Sent your reply? <button className="btn btn-sm btn-primary" onClick={() => { setNudge(false); setStatus('replied'); }}>Mark as replied</button> <button className="btn btn-sm btn-ghost" onClick={() => setNudge(false)}>Not yet</button></div></div>}

        {manage && <form className="ix-note-form" onSubmit={(e) => { e.preventDefault(); if (note.trim()) run('note', () => post(`/inbox/messages/${m.id}/notes`, { body: note }), 'Note added').then(() => setNote('')); }}>
          <textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} maxLength={4000} rows={2} placeholder="Add an internal note for the team. It is never sent." aria-label="Internal note"
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit(); }} />
          {note.trim() && <div className="ix-note-f"><small className="muted">⌘/Ctrl + Enter to add</small><button className="btn btn-sm" disabled={busy === 'note'}>{busy === 'note' ? 'Adding…' : 'Add note'}</button></div>}
        </form>}
      </div>

      <aside className="ix-side" aria-label="Details">
        <div className="ix-side-b">
          <span className="ix-side-k">Status</span>
          <div className="ix-stlist" role="group" aria-label="Status">{STATUSES.map(([k, l]) => <button key={k} type="button" className={m.status === k ? 'on' : ''} aria-pressed={m.status === k} disabled={!manage || !!busy} onClick={() => m.status !== k && setStatus(k)}><span className={`ix-sdot s-${k}`} aria-hidden="true" />{l}</button>)}</div>
        </div>
        <label className="ix-side-b"><span className="ix-side-k">Assigned to</span>
          <select className="select" aria-label="Assigned to" value={m.assignedTo ?? ''} disabled={!manage || !!busy} onChange={(e) => run('assign', () => patch(`/inbox/messages/${m.id}`, { assignedTo: e.target.value || null }), e.target.value ? 'Assigned' : 'Unassigned')}>
            <option value="">Nobody</option>{people.map((p) => <option key={p.id} value={p.id}>{p.id === me.user.id ? `${p.name} (me)` : p.name}</option>)}
            {m.assignedTo && !people.some((p) => p.id === m.assignedTo) && <option value={m.assignedTo}>{m.assigneeName ?? 'Former teammate'}</option>}</select></label>
        <dl className="ix-side-b ix-sfacts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </aside>
    </div>
  </article>;
}

function describe(e: Ev) {
  const m = e.meta ?? {};
  switch (e.kind) {
    case 'status': return <>changed the status{m.from ? <> from <i>{SLABEL[m.from as Status] ?? m.from}</i></> : null} to <i>{SLABEL[m.to as Status] ?? m.to}</i></>;
    case 'assign': return m.to ? <>assigned it to <i>{m.name ?? 'a teammate'}</i></> : <>removed the assignee</>;
    case 'archive': return 'archived it'; case 'unarchive': return 'moved it back to the inbox';
    case 'spam': return 'marked it as spam'; case 'not_spam': return 'marked it as not spam';
    case 'reply': return 'opened a reply in their email app';
    case 'email_sent': return 'sent a reply';
    case 'ack_skipped': return <>sent no automatic confirmation: {ACK_SKIP[m.reason as string] ?? m.reason}</>;
    case 'ack_failed': return <>could not send the automatic confirmation: {m.error ? <i>{String(m.error)}</i> : 'the email server did not accept it'}</>;
    default: return e.kind;
  }
}

// ================================================================ Reply composer (sends through the saved SMTP server)
// A writing sheet over the reading pane: the editor (bold, links, lists, pictures, buttons: admin/apply/EmailEditor.tsx)
// takes the room, their message stays readable beside it (above it on a narrow pane). The body is the light markup of
// settings/email-markup.ts and holds only what staff wrote; the sender's message is quoted under it by the server, as
// plain text, so a stranger's words can never become a link, button or picture.
type Extra = { heading?: string; preheader?: string; button: { label: string; url: string } | null; details: { title?: string; rows: { label: string; value: string }[] } | null };
type Lang = 'en' | 'fr' | 'ar';
type Draft = { v: 2; subject: string; body: string; quote: boolean; lang: Lang };
const HOLE = '[Your answer]';
const GREET: Record<Lang, (n: string) => string> = {
  en: (n) => `Hello ${n},\n\nThank you for contacting AFCD Foundation.\n\n${HOLE}\n\nBest regards,\nAFCD Foundation`,
  fr: (n) => `Bonjour ${n},\n\nMerci d’avoir contacté la Fondation AFCD.\n\n${HOLE}\n\nBien cordialement,\nFondation AFCD`,
  ar: (n) => `مرحبًا ${n}،\n\nشكرًا لتواصلك مع مؤسسة AFCD.\n\n${HOLE}\n\nمع أطيب التحيات،\nمؤسسة AFCD`,
};
/** The language a message was written in, roughly: Arabic script → Arabic, common French words → French. */
function langOf(text: string): Lang {
  const s = text.slice(0, 600), ar = (s.match(/[\u0600-\u06FF]/g) ?? []).length, letters = (s.match(/\p{L}/gu) ?? []).length || 1;
  if (ar / letters > .3) return 'ar';
  return (s.match(/\b(bonjour|merci|je|nous|vous|est|une|pour|avec|madame|monsieur)\b/gi) ?? []).length >= 3 ? 'fr' : 'en';
}
function loadDraft(key: string, initial: Draft): Draft {
  try {
    const x = localStorage.getItem(key); if (!x) return initial;
    const j = JSON.parse(x);
    if (j?.v === 2) return { ...initial, ...j };
    // a draft from before the editor: plain text with their message quoted at the end. Its text stays text.
    const body = String(j?.body ?? ''), at = body.lastIndexOf('\n---\nOn ');
    return { ...initial, subject: String(j?.subject || initial.subject), body: literal(at > 0 ? body.slice(0, at).trimEnd() : body), quote: at > 0 || initial.quote };
  } catch { return initial; }
}
const LANGS: [Lang, string][] = [['en', 'English'], ['fr', 'Français'], ['ar', 'العربية']];

function Composer({ m, mail, template, onCancel, onSent }: { m: Msg; mail: MailInfo; template?: string; onCancel: () => void; onSent: (markedReplied: boolean) => Promise<void> }) {
  const toast = useToast();
  const draftKey = `studio.reply.${m.id}`;
  const initial = useMemo<Draft>(() => { const lang = langOf(m.message); return { v: 2, subject: replySubject(m), body: GREET[lang](literal(firstName(m.name))), quote: true, lang }; }, [m.id]);
  const [d, setD] = useState<Draft>(() => loadDraft(draftKey, initial));
  const [mark, setMark] = useState(m.status !== 'closed');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const ed = useRef<EmailEditorHandle>(null), form = useRef<HTMLFormElement>(null);
  const dirty = d.subject !== initial.subject || d.body !== initial.body || d.quote !== initial.quote || d.lang !== initial.lang;
  const rtl = d.lang === 'ar';
  // keep an unsent draft in this browser, so a reload or a misclick doesn't lose it
  useEffect(() => { try { if (dirty) localStorage.setItem(draftKey, JSON.stringify(d)); else localStorage.removeItem(draftKey); } catch { /* private mode */ } }, [d]);
  const clear = () => { try { localStorage.removeItem(draftKey); } catch { /* private mode */ } };
  // start writing at once, over the [Your answer] blank
  useEffect(() => { const t = setTimeout(() => ed.current?.focus(), 80); return () => clearTimeout(t); }, []);
  // pictures already in a reopened draft
  const [pics, setPics] = useState<Record<string, string>>({});
  useEffect(() => { const ids = refs(d.body).images; if (ids.length) api<Record<string, string>>(`/inbox/thumbs?ids=${ids.join(',')}`).then(setPics).catch(() => {}); }, []);
  // more room: the folder rail and the message list step aside while writing. '' decides from the room there is (a
  // narrow reading pane on a laptop), '1' / '0' is what the person chose last.
  const [wideP, setWide] = usePref('wide', '');
  const [narrow] = useState(() => { const w = document.querySelector('.ix-read')?.clientWidth ?? 0; return w > 0 && w < 900 && window.innerWidth > 760; });
  const wide = wideP === '1' || (wideP === '' && narrow);
  useEffect(() => { const app = form.current?.closest('.ix-app'); app?.classList.toggle('ix-wide', wide); return () => app?.classList.remove('ix-wide'); }, [wide]);
  // their message beside the editor when the sheet is wide enough, otherwise on request (above it)
  const [origP, setOrig] = usePref('orig', '');
  const [sheetW, setSheetW] = useState(0);
  useEffect(() => { const f = form.current; if (!f) return; const ro = new ResizeObserver(([e]) => setSheetW(e.contentRect.width)); ro.observe(f); return () => ro.disconnect(); }, []);
  const orig = origP === '1' || (origP === '' && sheetW >= 900);
  // reply templates (Settings → Email templates), filled in on the server with this message's name and topic
  const [tpls, setTpls] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { api<{ templates: { id: string; name: string }[] }>('/settings/templates').then((r) => setTpls(r.templates)).catch(() => {}); }, []);
  useEffect(() => { if (template) applyTemplate(template, true); }, [template]);
  async function applyTemplate(id: string, quiet = false) {
    if (!id || (!quiet && dirty && !confirm('Replace your text with this template?'))) return;
    try { const r = await post<{ subject: string; body: string } & Extra>(`/inbox/messages/${m.id}/template/${id}?rich=1`);
      // the template's layout parts (heading, button, details card) travel with the reply; the text stays editable
      const x: Extra = { heading: r.heading || undefined, preheader: r.preheader || undefined, button: r.button ?? null, details: r.details ?? null };
      setExtra(x.heading || x.button || x.details ? x : null);
      setD((v) => ({ ...v, subject: r.subject, body: r.body })); setTab('write'); setTimeout(() => ed.current?.focus(), 60); }
    catch (e) { toast((e as Error).message, true); }
  }
  const [extra, setExtra] = useState<Extra | null>(null);
  // Write / Preview: the preview is the real branded email the person will get (built on the server, nothing sent)
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [pv, setPv] = useState<{ html?: string; text: string } | null>(null);
  const [pvView, setPvView] = useState<'desktop' | 'phone'>('desktop');
  const payload = () => ({ subject: d.subject, body: d.body, rich: true as const, quote: d.quote, lang: d.lang, ...(extra ?? {}) });
  useEffect(() => {
    if (tab !== 'preview') return;
    setPv(null);
    post<{ html?: string; text: string }>(`/inbox/messages/${m.id}/preview`, { ...payload(), subject: d.subject || ' ', body: d.body || ' ' }).then(setPv).catch((e) => { setPv({ text: '' }); toast((e as Error).message, true); });
  }, [tab]);
  const unfilled = d.body.includes(literal(HOLE)) || d.body.includes(HOLE);
  async function send() {
    if (busy) return;
    if (unfilled) { setErr(`Write your answer in place of ${HOLE}.`); setTab('write'); setTimeout(() => ed.current?.focus(), 60); return; }
    setErr(''); setBusy(true);
    try { await post(`/inbox/messages/${m.id}/send`, { ...payload(), markReplied: mark }); clear(); await onSent(mark); }
    catch (e) { setErr((e as Error).message); toast((e as Error).message, true); } finally { setBusy(false); }
  }
  const close = () => { if (!dirty || confirm('Discard this reply?')) { clear(); onCancel(); } };
  const earlier = m.events.filter((e) => e.kind === 'email_sent').sort((a, b) => a.at.localeCompare(b.at));

  return <form ref={form} className={`ix-w${orig ? ' with-orig' : ''}`} aria-label={`Reply to ${m.name || m.email}`} onSubmit={(e) => { e.preventDefault(); send(); }}
    onKeyDown={(e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
      // Escape in the text closes an untouched reply; in the link box or the picture picker it only closes those
      if (e.key === 'Escape' && !dirty && (e.target as Element).closest?.('.eme-doc')) onCancel();
    }}>
    <div className="ix-w-h">
      <Glyph n="reply" />
      <h3>Reply to {m.name || m.email}</h3>
      <span className="seg" role="tablist" aria-label="Reply view">
        <button type="button" role="tab" aria-selected={tab === 'write'} className={tab === 'write' ? 'on' : ''} onClick={() => setTab('write')}>Write</button>
        <button type="button" role="tab" aria-selected={tab === 'preview'} className={tab === 'preview' ? 'on' : ''} onClick={() => setTab('preview')}>Preview</button>
      </span>
      <button type="button" className={`btn btn-ghost btn-sm ix-w-tog${orig ? ' on' : ''}`} aria-pressed={orig} onClick={() => setOrig(orig ? '0' : '1')} title="Show their message beside your reply"><Glyph n="note" /><span className="ix-tl">Their message</span></button>
      <button type="button" className={`btn btn-ghost icon-btn ix-w-wide${wide ? ' on' : ''}`} aria-pressed={wide} onClick={() => setWide(wide ? '0' : '1')} title={wide ? 'Show the folders and the message list again' : 'More room: hide the folders and the message list'} aria-label="More room"><Glyph n="rail" /></button>
      <button type="button" className="btn btn-ghost icon-btn" onClick={close} title={dirty ? 'Discard' : 'Close'} aria-label={dirty ? 'Discard the reply' : 'Close the reply'}><Icon n="x" /></button>
    </div>

    <div className="ix-w-fields">
      <div className="ix-compose-row ix-w-to"><span>To</span><b>{m.name} &lt;{m.email}&gt;</b><small className="muted" title={mail.fromName ? `${mail.fromName} <${mail.fromEmail}>` : mail.fromEmail}>from {mail.fromEmail}</small></div>
      <label className="ix-compose-row"><span>Subject</span><input className="input" value={d.subject} maxLength={200} onChange={(e) => setD({ ...d, subject: e.target.value })} required /></label>
      <div className="ix-compose-row ix-w-opts"><span>Options</span><span className="ix-w-optl">
        {tpls.length > 0 && <select className="select" value="" onChange={(e) => applyTemplate(e.target.value)} aria-label="Use a reply template"><option value="">Use a template…</option>{tpls.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}
        <span className="seg ix-w-lang" role="group" aria-label="Language of the reply">{LANGS.map(([k, l]) => <button key={k} type="button" className={d.lang === k ? 'on' : ''} aria-pressed={d.lang === k} lang={k} onClick={() => { if (d.lang === k) return; setD({ ...d, lang: k, ...(d.body === GREET[d.lang](literal(firstName(m.name))) ? { body: GREET[k](literal(firstName(m.name))) } : {}) }); }}>{l}</button>)}</span>
      </span></div>
      {extra && <div className="ix-compose-row ix-extra"><span>Includes</span><span className="ix-extra-l">
        {extra.heading && <i>Heading: “{extra.heading}”</i>}{extra.button && <i>Button: {extra.button.label}</i>}{extra.details && <i>Details card{extra.details.title ? `: ${extra.details.title}` : ''}</i>}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExtra(null)}>Send text only</button></span></div>}
    </div>

    <div className="ix-w-main">
      <div className="ix-w-ed">
        {tab === 'write'
          ? <EmailEditor handle={ed} value={d.body} onChange={(body) => setD((v) => ({ ...v, body }))} dir={rtl ? 'rtl' : 'ltr'} lang={d.lang} name="Reply text" pictures={pics} max={20000} />
          : <div className={`ix-compose-pv ix-w-pv is-${pvView}`}>
            <span className="seg" role="group" aria-label="Preview size">{(['desktop', 'phone'] as const).map((v) => <button key={v} type="button" className={pvView === v ? 'on' : ''} aria-pressed={pvView === v} onClick={() => setPvView(v)}>{v === 'desktop' ? 'Desktop' : 'Phone'}</button>)}</span>
            {!pv ? <div className="skeleton" style={{ height: 300 }} /> : pv.html ? <iframe title="How the reply will look" sandbox="" srcDoc={pv.html} /> : <pre>{pv.text}</pre>}</div>}
        <label className="check ix-w-quote"><input type="checkbox" checked={d.quote} onChange={(e) => setD({ ...d, quote: e.target.checked })} /><span>Quote their message under your reply</span></label>
      </div>
      {orig && <aside className="ix-w-orig" aria-label="Their message">
        <div className="ix-w-orig-h"><b>{m.name || m.email}</b><time className="muted" dateTime={m.createdAt}>{fmtDate(m.createdAt)}</time></div>
        {m.topic && <small className="muted">{m.topic}</small>}
        <div className="ix-w-orig-b" dir="auto">{m.message}</div>
        {earlier.map((e) => <details key={e.id} className="ix-w-prev"><summary>{e.actorName ?? 'A teammate'} replied · {ago(e.at)}</summary><div dir="auto">{e.meta?.rich ? plain(e.body) : e.body}</div></details>)}
      </aside>}
    </div>

    {err && <div className="notice n-warn ix-w-err" role="alert"><div>{err}</div></div>}
    <div className="ix-w-f">
      <label className="check"><input type="checkbox" checked={mark} onChange={(e) => setMark(e.target.checked)} /><span>Mark as replied</span></label>
      <small className="muted ix-w-hint">⌘/Ctrl + Enter to send · ⌘/Ctrl + K for a link · kept in this conversation</small>
      <span className="ix-compose-btns">
        <button type="button" className="btn btn-ghost" onClick={close}>{dirty ? 'Discard' : 'Cancel'}</button>
        <button className="btn btn-primary" disabled={busy || !d.subject.trim() || !d.body.trim()}><Icon n="send" />{busy ? 'Sending…' : 'Send'}</button>
      </span>
    </div>
  </form>;
}

// ================================================================ Newsletter subscribers → Mailing list
// The subscriber list moved to its own module (pages/Mailing.tsx): double opt-in, campaigns, import/export.
function Subscribers({ onChange: _ }: { onChange: () => void }) {
  const can = useCan();
  return <section className="ix-subs-b card">
    <div className="ix-subs-h">
      <div><h2>Newsletter subscribers</h2><p className="muted">Sign-ups from the website’s newsletter panel now live in the Mailing list: people confirm by email, and you can send newsletters in English, French and Arabic from Studio.</p></div>
    </div>
    <EmptyState icon="mail" text="Subscribers are in the Mailing list" sub={can('mailing.read') ? 'Search, filter, import, export and send campaigns there.' : 'Ask an administrator for access to the Mailing list.'}
      action={can('mailing.read') ? <Link to="/studio/mailing/subscribers" className="btn btn-sm btn-primary">Open the Mailing list</Link> : undefined} />
  </section>;
}

// ================================================================ Settings
function SettingsDialog({ forms, onClose, onSaved }: { forms: FormInfo[]; onClose: () => void; onSaved: () => void }) {
  const me = useMe(); const toast = useToast();
  const [v, setV] = useState(() => Object.fromEntries(forms.map((f) => [f.key, { ...f.settings }])) as Record<string, FormInfo['settings']>);
  const [mail, setMail] = useState<MailSettings | null>(null); const [pw, setPw] = useState<string | undefined>(undefined);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(''); const [tested, setTested] = useState('');
  useEffect(() => { api<MailSettings>('/inbox/mail/settings').then(setMail).catch((e) => setErr(e.message)); }, []);
  const up = (k: string, p: Partial<FormInfo['settings']>) => setV((x) => ({ ...x, [k]: { ...x[k], ...p } }));
  const um = (p: Partial<MailSettings>) => setMail((x) => x && { ...x, ...p });
  const mailBody = () => mail && { enabled: mail.enabled, host: mail.host, port: mail.port, security: mail.security, user: mail.user, fromName: mail.fromName, fromEmail: mail.fromEmail, replyTo: mail.replyTo, ...(pw !== undefined ? { password: pw } : {}) };
  async function saveMail() { if (!mail) return; const r = await put<MailSettings>('/inbox/mail/settings', mailBody()); setMail(r); setPw(undefined); }
  async function save() {
    setErr(''); setBusy('save');
    try {
      for (const f of forms) await put(`/inbox/settings/${f.key}`, { enabled: v[f.key].enabled, retentionDays: v[f.key].retentionDays, ...(f.key === 'contact' ? { closedRetentionMonths: v[f.key].closedRetentionMonths } : {}) });
      await saveMail(); onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  }
  async function test() {
    setErr(''); setTested(''); setBusy('test');
    try { await saveMail(); const r = await post<{ to: string }>('/inbox/mail/test', {}); setTested(`Test email sent to ${r.to}. Check that inbox (and its spam folder).`); toast('Test email sent'); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  }
  const PORTS = { starttls: 587, tls: 465, none: 25 } as const;
  const c = v.contact;
  return <Modal title="Inbox settings" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save'}</button></>}>
    <div className="modal-b stack ix-settings">
      <fieldset className="ix-smtp"><legend>Email sending (SMTP) {mail && <span className={`ix-st ${mail.ready ? 's-replied' : 's-closed'}`}>{mail.ready ? 'On' : 'Off'}</span>}</legend>
        {!mail ? <div className="skeleton" style={{ height: 120 }} /> : <>
          <p className="muted" style={{ margin: 0 }}>Lets your team answer website messages from the Inbox. Use the SMTP details from your email provider (for example Google Workspace, Microsoft 365 or your host). Replies are plain text.</p>
          <label className="check"><input type="checkbox" checked={mail.enabled} onChange={(e) => um({ enabled: e.target.checked })} /><span><b>Send replies from Studio</b></span></label>
          <div className="ix-grid">
            <Field label="SMTP server"><input className="input" aria-label="SMTP server" value={mail.host} placeholder="smtp.example.org" autoComplete="off" spellCheck={false} onChange={(e) => um({ host: e.target.value.trim() })} /></Field>
            <Field label="Security"><select className="select" aria-label="Security" value={mail.security} onChange={(e) => { const s = e.target.value as MailSettings['security']; um({ security: s, port: Object.values(PORTS).includes(mail.port as 25) ? PORTS[s] : mail.port }); }}>
              <option value="starttls">STARTTLS (usually port 587)</option><option value="tls">SSL/TLS (usually port 465)</option><option value="none">None (local relay only)</option></select></Field>
            <Field label="Port"><input className="input" aria-label="Port" type="number" min={1} max={65535} value={mail.port} onChange={(e) => um({ port: Number(e.target.value) })} /></Field>
            <Field label="Username" hint="Often the full email address."><input className="input" aria-label="Username" value={mail.user} autoComplete="off" spellCheck={false} onChange={(e) => um({ user: e.target.value })} /></Field>
            <Field label="Password" hint={mail.hasPassword && pw === undefined ? <>A password is saved (encrypted). <button type="button" className="ix-link" onClick={() => setPw('')}>Remove it</button></> : 'For Google or Microsoft accounts, use an app password.'}>
              <input className="input" aria-label="SMTP password" type="password" autoComplete="new-password" value={pw ?? ''} placeholder={mail.hasPassword ? '•••••••• (unchanged)' : ''} onChange={(e) => setPw(e.target.value)} /></Field>
            <Field label="Sender name"><input className="input" aria-label="Sender name" value={mail.fromName} maxLength={100} onChange={(e) => um({ fromName: e.target.value })} /></Field>
            <Field label="Sender email" hint="Must be an address your SMTP account may send from."><input className="input" aria-label="Sender email" type="email" value={mail.fromEmail} placeholder="contact@afcdteam.com" onChange={(e) => um({ fromEmail: e.target.value.trim() })} /></Field>
            <Field label="Reply-to (optional)" hint="Where answers to your replies go, if not the sender email."><input className="input" aria-label="Reply-to (optional)" type="email" value={mail.replyTo} onChange={(e) => um({ replyTo: e.target.value.trim() })} /></Field>
          </div>
          {mail.security === 'none' && mail.host && !/^(localhost|127\.0\.0\.1)$/.test(mail.host) && <div className="notice n-warn"><div>Without encryption the password and messages cross the network in clear text. Use STARTTLS or SSL/TLS for any external server.</div></div>}
          <div className="ix-smtp-f">
            <button type="button" className="btn" disabled={!!busy || !mail.enabled} onClick={test} title={mail.enabled ? `Saves these settings and sends a test to ${me.user.email}` : 'Switch sending on first'}>{busy === 'test' ? 'Sending…' : 'Save and send a test email'}</button>
            <small className="muted">{mail.updatedAt ? `Last changed ${ago(mail.updatedAt)}${mail.updatedBy ? ` by ${mail.updatedBy}` : ''}.` : 'Not set up yet.'}{mail.keySource === 'data-folder' ? ' The password is encrypted with a key in Studio’s data folder.' : ''}</small>
          </div>
          {tested && <div className="notice n-info" role="status"><div>{tested}</div></div>}
        </>}
      </fieldset>
      {forms.map((f) => <fieldset key={f.key}><legend>{f.label} <small className="muted">· {f.site}</small></legend>
        <label className="check"><input type="checkbox" checked={v[f.key].enabled} onChange={(e) => up(f.key, { enabled: e.target.checked })} /><span><b>Accept new submissions</b><br /><small className="muted">When paused, the website asks people to email contact@afcdteam.com instead.</small></span></label>
        <Field label="Delete every submission after (days)" hint={f.key === 'contact' ? 'Spam is deleted after 30 days.' : 'The subscriber list itself is kept until people unsubscribe or are deleted.'}>
          <input className="input" aria-label="Delete every submission after (days)" type="number" min={30} max={1825} value={v[f.key].retentionDays} onChange={(e) => up(f.key, { retentionDays: Number(e.target.value) })} /></Field>
      </fieldset>)}
      {c && <fieldset><legend>Closed messages</legend>
        <label className="check"><input type="checkbox" checked={c.closedRetentionMonths != null} onChange={(e) => up('contact', { closedRetentionMonths: e.target.checked ? 6 : null })} /><span><b>Delete closed messages sooner</b><br /><small className="muted">Personal data is kept only as long as needed. Notes, replies and history are deleted with the message.</small></span></label>
        {c.closedRetentionMonths != null && <Field label="Months after closing"><input className="input" aria-label="Months after closing" type="number" min={1} max={60} value={c.closedRetentionMonths} onChange={(e) => up('contact', { closedRetentionMonths: Number(e.target.value) })} /></Field>}
      </fieldset>}
      <div className="notice n-info"><div>The website sends forms here only when it is built with <span className="mono">FORMS_ENDPOINT</span> set to this Studio’s address. Retention runs every 15 minutes while Studio is running.</div></div>
      {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}
    </div>
  </Modal>;
}
