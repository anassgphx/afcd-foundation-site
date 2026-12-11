// Dashboard: the overview of the whole website. Everything comes from the database and respects permissions;
// nothing is invented. Each thing is said once: what did not reach the website, what waits for you, content, what is next.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, post } from '../api.ts';
import { Badge, Icon, Link, LiveBadge, ago, navigate, useCan, useMe, useToast, siteLink } from '../ui.tsx';
import '../dashboard.css';

type Mod = { key: string; label: string; href: string; icon: string; live: number; drafts: number; review: number; ready?: number; edits?: number; note?: string; scheduled?: number };
type Kind = 'review' | 'publish' | 'changes' | 'failed';
type Problem = { key: string; what: string; title: string; removing: boolean; count: number; at: string; error: string; approvedAt: string | null; href: string | null; retry: string | null };
type Data = {
  today: string;
  modules: Mod[];
  decisions: { id: string; kind: Kind; title: string; sub: string; href: string; at: string }[];
  decisionCounts?: Record<Kind, number>;
  health: { key: string; label: string; value: string; tone: 'ok' | 'warn' | 'bad'; href: string; detail: string }[];
  upcoming: { kind: string; title: string; date: string; href: string; label: string; apps?: number }[];
  problems?: Problem[];
  recent: { kind: string; title: string; status: string; live: boolean; href: string; at: string }[];
  delivery: { id: string; label: string; what: string; status: string; at: string; error: string | null }[];
};
type Cache = { d: Data; langs: Lang[] | null; unread: number | null; at: number };
type Lang = { lang: string; name: string; native: string; dir: string; total: number; translated: number; status: string | null; live: boolean; publishedLive: boolean };

const KIND_ICON: Record<string, string> = { Project: 'folder', Story: 'log', Event: 'calendar', Opportunity: 'spark', Publication: 'book', Partner: 'partner', 'Team member': 'users', Page: 'layers', Homepage: 'home', 'Contact page': 'mail' };
const DECISION: Record<Kind, { icon: string; cta: string; label: string }> = {
  review: { icon: 'inbox', cta: 'Review', label: 'Review' }, publish: { icon: 'rocket', cta: 'Publish', label: 'Ready' },
  changes: { icon: 'undo', cta: 'Update', label: 'Changes' }, failed: { icon: 'alert', cta: 'Details', label: 'Failed' },
};
const isoAgo = (s: string) => s.replace(/(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/, (m) => ago(m));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nf = new Intl.NumberFormat('en-GB');
/** A failed delivery's cause in plain words, so repeated failures with the same cause read as one problem. */
function causeOf(err: string) {
  if (/missing from sitemap\.xml/i.test(err)) return { title: 'Its page is missing from the website’s sitemap', help: '' };
  if (/Missing image file/i.test(err)) return { title: 'A resized copy of an image is missing on the server', help: 'Studio keeps several sizes of each photo, and one of them isn’t on the server. An administrator can regenerate the image sizes there; then publish again.' };
  if (/timed? ?out|ETIMEDOUT/i.test(err)) return { title: 'The website build took too long', help: 'Publish again in a minute. If it keeps happening, an administrator should check the server.' };
  const first = err.split(/(?<=\.)\s/)[0].replace(/\s+/g, ' ').trim();
  return { title: first.replace(/\.$/, '') || 'The website could not be updated', help: '' };
}

export function Dashboard() {
  const me = useMe(); const can = useCan(); const toast = useToast();
  const canTr = can('translation.read'); const canInbox = can('forms.read');
  // Instant view: the last numbers this user saw (this browser tab only, at most 30 minutes old) show at once,
  // and fresh numbers replace them as soon as they arrive.
  const cacheKey = `studio.dash.${me.user.id}`;
  const [cached] = useState<Cache | null>(() => { try { const c = JSON.parse(sessionStorage.getItem(cacheKey) ?? 'null') as Cache | null; return c && Date.now() - c.at < 30 * 60_000 ? c : null; } catch { return null; } });
  const [d, setD] = useState<Data | null>(cached?.d ?? null); const [err, setErr] = useState('');
  const [langs, setLangs] = useState<Lang[] | null>(cached?.langs ?? null);
  const [unread, setUnread] = useState<number | null>(cached?.unread ?? null);
  const [at, setAt] = useState<number | null>(cached?.at ?? null); const atRef = useRef(at); atRef.current = at;
  const [loading, setLoading] = useState(false); const [stale, setStale] = useState(!!cached);
  const [busy, setBusy] = useState('');
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [o, l, u] = await Promise.all([
        api<Data>('/overview'),
        canTr ? api<Lang[]>('/translations').catch(() => [] as Lang[]) : Promise.resolve(null),
        canInbox ? api<{ unread: number }>('/inbox/unread').then((r) => r.unread).catch(() => null) : Promise.resolve(null),
      ]);
      const now = Date.now();
      setD(o); setLangs(l); setUnread(u); setAt(now); setErr(''); setStale(false);
      try { sessionStorage.setItem(cacheKey, JSON.stringify({ d: o, langs: l, unread: u, at: now } satisfies Cache)); } catch { /* storage unavailable */ }
    } catch (e) { setErr((e as Error).message); }
    finally { setLoading(false); }
  }, [canTr, canInbox, cacheKey]);
  useEffect(() => { refresh(); }, [refresh]);
  // fresh numbers when you come back to the tab (after 30 s) and every 2 minutes while it is visible
  useEffect(() => {
    const vis = () => { if (document.visibilityState === 'visible' && Date.now() - (atRef.current ?? 0) > 30_000) refresh(); };
    const t = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 120_000);
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [refresh]);

  const any = (suffix: string) => me.permissions.some((p) => p.endsWith(suffix));
  // counts per kind: from the server when it sends them, otherwise from the (capped) list
  const counts: Record<Kind, number> = d?.decisionCounts ?? (['review', 'publish', 'changes', 'failed'] as Kind[]).reduce((a, k) => ({ ...a, [k]: d?.decisions.filter((x) => x.kind === k).length ?? 0 }), {} as Record<Kind, number>);
  const pending = counts.review + counts.publish + counts.changes + counts.failed;

  async function create(key: string, path: string, body: Record<string, unknown>, href: (id: string) => string) {
    setBusy(key);
    try { const r = await post<{ id: string }>(path, body); navigate(href(r.id)); }
    catch (e) { toast((e as Error).message, true); setBusy(''); }
  }
  const stamp = () => Date.now().toString(36);
  const today = d?.today ?? new Date().toISOString().slice(0, 10);
  type Action = { key: string; label: string; hint: string; icon: string; to?: string; run?: () => void };
  const actions = ([
    can('news.create') && { key: 'story', label: 'Story', hint: 'News, blog post or press release', icon: 'log', run: () => create('story', '/news', { title: 'Untitled story', slug: `story-${stamp()}`, publishDate: today }, (id) => `/studio/news/${id}`) },
    can('event.create') && { key: 'event', label: 'Event', hint: 'Workshop, training or meetup', icon: 'calendar', run: () => create('event', '/events', { title: 'Untitled event', slug: `untitled-${stamp()}`, startDate: today, registration: 'contact' }, (id) => `/studio/events/${id}`) },
    can('opportunity.create') && { key: 'opp', label: 'Opportunity', hint: 'Call, job, volunteering or grant', icon: 'spark', run: () => create('opp', '/opportunities', { title: 'Untitled opportunity', slug: `untitled-${stamp()}`, applyMethod: 'contact' }, (id) => `/studio/opportunities/${id}`) },
    can('project.create') && { key: 'project', label: 'Project', hint: 'A programme page with its story', icon: 'folder', to: '/studio/projects/new' },
    can('partner.create') && { key: 'partner', label: 'Partner', hint: 'Logo and link on the partners page', icon: 'partner', to: '/studio/partners' },
  ].filter(Boolean)) as Action[];
  async function publishAgain(p: Problem) {
    setBusy(p.key);
    try { await post(p.retry!, {}); toast(`${p.title || 'The update'} is on the website.`); }
    catch (e) { toast((e as Error).message, true); }
    finally { setBusy(''); refresh(); }
  }

  const hour = new Date().getHours();
  const first = me.user.name.split(' ')[0];
  const date = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const problems = d?.problems ?? [];
  // an approved item whose publishing failed is already in the panel above, and the failures are too
  const waiting = d?.decisions.filter((x) => x.kind !== 'failed' && !problems.some((p) => p.approvedAt && x.id.startsWith(`pub:${p.key.split(':')[0]}:`))) ?? [];
  const waitingTotal = pending - counts.failed - problems.filter((p) => p.approvedAt).length;
  const clear = d ? ([
    any('.approve') && !counts.review && 'nothing to review',
    (any('.update') || any('.create')) && !counts.changes && 'no changes requested',
    canInbox && unread === 0 && 'no unread messages',
  ].filter(Boolean) as string[]) : [];
  const sentence = clear.length ? clear.join(', ').replace(/, ([^,]*)$/, ' and $1') : '';

  if (err && !d) return <div className="notice n-bad" role="alert">{err} <button className="btn btn-sm" onClick={refresh}>Try again</button></div>;

  return <div className="dsh">
    <header className="dsh-head">
      <div className="min-w-0">
        <h1>Good {hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}, {first}</h1>
        <p className="dsh-updated" aria-live="polite">
          <span>{date}</span><span aria-hidden="true">·</span>
          {loading ? <><span className="dsh-spin" aria-hidden="true" />{stale ? 'Showing your last view, updating…' : 'Updating…'}</>
            : err ? <span className="dsh-upd-bad">Couldn’t refresh: {err}</span>
            : at ? <span>Updated {ago(new Date(at))}</span> : null}
          {!loading && <button type="button" className="dsh-refresh" onClick={refresh} aria-label="Refresh the dashboard">Refresh</button>}
        </p>
      </div>
      <div className="dsh-head-actions">
        {me.siteUrl && <a className="btn" href={siteLink(me.siteUrl)} target="_blank" rel="noreferrer"><Icon n="ext" />View website<span className="sr-only"> (opens in a new tab)</span></a>}
        {actions.length > 0 && <NewMenu actions={actions} busy={actions.some((x) => x.key === busy)} />}
      </div>
    </header>

    {/* 1 · what did not reach the website: one item, the reason, and what to do */}
    {problems.map((p, i) => <ProblemPanel key={p.key} p={p} small={i > 0} busy={busy === p.key} locked={!!busy} onRetry={() => publishAgain(p)} />)}

    {/* 2 · what waits for this person */}
    {d && waiting.length > 0 && <section className="dsh-card" aria-labelledby="dsh-need">
      <div className="dsh-card-h"><h2 id="dsh-need">Waiting for you</h2>{can('project.read') && <Link to="/studio/approvals" className="dsh-more">Approval queue<Icon n="chev" /></Link>}</div>
      <ul className="dsh-list">{waiting.map((n) => <li key={n.id}><Link to={n.href} className={`dsh-item k-${n.kind}`}>
        <span className="dsh-ico"><Icon n={DECISION[n.kind].icon} /></span>
        <span className="dsh-item-t"><b>{n.title}</b><small>{n.sub}, {ago(n.at)}</small></span>
        <span className="dsh-cta">{DECISION[n.kind].cta}<Icon n="chev" /></span></Link></li>)}</ul>
      {waitingTotal > waiting.length && <p className="dsh-foot">Showing {waiting.length} of {waitingTotal}. <Link to="/studio/approvals">See everything in the approval queue</Link></p>}
    </section>}
    {d && !problems.length && !waiting.length && <section className="dsh-card dsh-done">
      <span className="dsh-done-i"><Icon n="check" /></span><div><h2>You’re all caught up</h2><p>Nothing is waiting for you.{unread ? <> <Link to="/studio/inbox">{plural(unread, 'unread message')} in the Inbox</Link></> : null}</p></div>
    </section>}
    {(sentence || (unread ? problems.length + waiting.length > 0 : false)) && <p className="dsh-clear">
      {sentence && <><Icon n="check" /><span>{sentence[0].toUpperCase() + sentence.slice(1)}.</span></>}
      {!!unread && problems.length + waiting.length > 0 && <Link to="/studio/inbox">{plural(unread, 'unread message')} in the Inbox</Link>}
    </p>}

    <div className="dsh-cols">
      <div className="dsh-main">
        {/* 3 · content */}
        <section aria-labelledby="dsh-content">
          <h2 id="dsh-content" className="dsh-h">Content</h2>
          <div className="dsh-card">{!d ? <Rows n={6} /> : d.modules.length === 0 ? <Empty icon="layers" title="No content areas" text="Your role doesn’t include any content areas." />
            : <table className="dsh-table">
              <thead><tr><th scope="col">Type</th><th scope="col" className="num">On the website</th><th scope="col">In progress</th></tr></thead>
              <tbody>{d.modules.map((m) => { const w = progress(m); return <tr key={m.key}>
                <th scope="row"><Link to={m.href}>{m.label}</Link></th>
                <td className={`num${m.live ? '' : ' zero'}`}>{m.live}</td>
                <td className={w ? 'hot' : undefined}>{w || m.note?.replace(/^0 /, 'None ') || ''}</td></tr>; })}</tbody>
            </table>}</div>
        </section>

        {/* 4 · recent edits */}
        <section aria-labelledby="dsh-recent">
          <div className="dsh-hrow"><h2 id="dsh-recent" className="dsh-h">Recently edited</h2>{can('audit.read') && <Link to="/studio/activity" className="dsh-more">Activity log<Icon n="chev" /></Link>}</div>
          <div className="dsh-card">{!d ? <Rows /> : d.recent.length === 0 ? <Empty icon="log" title="Nothing edited yet" text="Edits to projects, stories, events and pages will appear here." />
            : <ul className="dsh-list">{d.recent.slice(0, 5).map((r, i) => <li key={i}><Link to={r.href} className="dsh-item">
              <span className="dsh-ico"><Icon n={KIND_ICON[r.kind] ?? 'dash'} /></span>
              <span className="dsh-item-t"><b>{r.title}</b><small>{r.kind}, {ago(r.at)}</small></span>
              <span className="pills">{r.live && r.status !== 'published' && <LiveBadge />}<Badge s={r.status} /></span></Link></li>)}</ul>}</div>
        </section>
      </div>

      <div className="dsh-side">
        <section aria-labelledby="dsh-soon">
          <h2 id="dsh-soon" className="dsh-h">Coming up</h2>
          <div className="dsh-card">{!d ? <Rows /> : d.upcoming.length === 0 ? <Empty icon="calendar" title="Nothing scheduled" text="Events, application deadlines and scheduled stories will appear here." />
            : <ol className="dsh-list">{d.upcoming.map((u, i) => <li key={i}><Soon u={u} today={d.today} /></li>)}</ol>}</div>
        </section>

        {canTr && <section aria-labelledby="dsh-tr">
          <div className="dsh-hrow"><h2 id="dsh-tr" className="dsh-h">Translations</h2><Link to="/studio/translations" className="dsh-more">Translate<Icon n="chev" /></Link></div>
          <div className="dsh-card">{!langs ? <Rows n={2} /> : langs.length === 0 ? <Empty icon="globe" title="No translation data" text="Translation coverage couldn’t be loaded." />
            : <ul className="dsh-langs">{langs.map((l) => { const pct = l.total ? Math.floor((l.translated / l.total) * 100) : 0; return <li key={l.lang}>
              <div className="dsh-lang-top"><b>{l.name} <span lang={l.lang} dir={l.dir}>{l.native}</span></b><span className="dsh-pct">{pct}%</span></div>
              <div className="dsh-bar" role="progressbar" aria-valuemin={0} aria-valuemax={l.total} aria-valuenow={l.translated} aria-label={`${l.name} coverage`}><span style={{ width: `${pct}%` }} /></div>
              <p>{l.total > l.translated ? `${nf.format(l.total - l.translated)} of ${nf.format(l.total)} texts still to translate.` : 'Every text is translated.'} {l.publishedLive ? 'On the site.' : 'Not on the site yet.'}</p>
            </li>; })}</ul>}</div>
        </section>}

        {(!d || d.health.length > 0) && <section aria-labelledby="dsh-checks">
          <h2 id="dsh-checks" className="dsh-h">Website checks</h2>
          <div className="dsh-card">{!d ? <Rows n={4} /> : <ul className="dsh-list">{d.health.filter((h) => !(h.key === 'delivery' && problems.length)).map((h) => <li key={h.key}><Link to={h.href} className={`dsh-check tone-${h.tone}`} title={isoAgo(h.detail)}>
            <span className="dsh-check-l">{h.label}{h.tone !== 'ok' && <small>{isoAgo(h.detail)}</small>}</span>
            <span className="dsh-status"><i aria-hidden="true" />{h.value}</span></Link></li>)}</ul>}</div>
        </section>}
      </div>
    </div>
  </div>;
}

/** What is not finished in a content area, in words ('' = nothing). */
function progress(m: Mod) {
  const ready = m.ready ?? 0;
  return [ready && `${ready} ready to publish`, m.review - ready > 0 && `${m.review - ready} in review`, m.edits && `${m.edits} with unpublished edits`, m.drafts && plural(m.drafts, 'draft')].filter(Boolean).join(', ');
}

/** One item that did not reach the website. */
function ProblemPanel({ p, small, busy, locked, onRetry }: { p: Problem; small: boolean; busy: boolean; locked: boolean; onRetry: () => void }) {
  const cause = causeOf(p.error);
  const title = p.title || `Website update (${p.what})`;
  const tries = p.count === 1 ? 'publishing failed' : `publishing failed ${p.count} times`;
  return <section className={`dsh-prob${small ? ' small' : ''}`} aria-labelledby={`dsh-p-${p.key}`}>
    <div className="dsh-prob-top">
      <div className="dsh-prob-t">
        <p className="dsh-prob-k">{p.removing ? 'Still on the website' : p.approvedAt ? 'Not on the website yet' : 'Update not on the website'}</p>
        <h2 id={`dsh-p-${p.key}`}>{p.href ? <Link to={p.href}>{title}</Link> : title}</h2>
        <p className="dsh-prob-d">{p.approvedAt ? `This ${p.what} is approved, but ${tries}. ` : `${tries[0].toUpperCase()}${tries.slice(1)}. `}{p.error && `${cause.title}. `}{cause.help && `${cause.help} `}Visitors still see the last version that was delivered.</p>
      </div>
      <div className="dsh-prob-a">
        <Link to="/studio/publishing" className="dsh-pb">See what failed</Link>
        {p.retry && <button type="button" className="dsh-pb solid" onClick={onRetry} disabled={locked}>{busy ? 'Publishing…' : 'Publish again'}</button>}
      </div>
    </div>
    <ol className="dsh-steps" aria-label="Where it is">
      {p.approvedAt && <li><Icon n="check" /><span><b>Approved</b>, {ago(p.approvedAt)}</span></li>}
      <li className="bad"><Icon n="x" /><span><b>{p.removing ? 'Removing failed' : 'Publishing failed'}</b>, last tried {ago(p.at)}</span></li>
      <li className="next"><i aria-hidden="true" /><span>{p.removing ? 'Off the website' : 'On the website'}</span></li>
    </ol>
  </section>;
}

/** An event, a deadline or a scheduled story. Application deadlines say how many applications came in. */
function Soon({ u, today }: { u: Data['upcoming'][number]; today: string }) {
  const timed = u.date.length > 10;
  const dt = new Date(timed ? u.date : `${u.date}T12:00:00Z`);
  const zone = 'Africa/Casablanca';
  const day = dt.toLocaleDateString('en-CA', { timeZone: zone });
  const days = Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 864e5);
  const when = days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
  const time = timed ? ` at ${dt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone })}` : '';
  return <Link to={u.href} className="dsh-item soon">
    <span className={`dsh-date${days === 0 ? ' is-today' : ''}`}><small>{dt.toLocaleDateString('en-GB', { month: 'short', timeZone: zone })}</small><b>{dt.toLocaleDateString('en-GB', { day: 'numeric', timeZone: zone })}</b></span>
    <span className="dsh-item-t"><b>{u.title}</b><small>{u.label} {dt.toLocaleDateString('en-GB', { weekday: 'long', timeZone: zone })}{time}, {when}</small>
      {u.apps != null && <span className="dsh-apps"><b>{nf.format(u.apps)}</b> {u.apps === 1 ? 'application' : 'applications'} received</span>}</span></Link>;
}

/** New: everything this person can create, in one menu. */
function NewMenu({ actions, busy }: { actions: { key: string; label: string; hint: string; icon: string; to?: string; run?: () => void }[]; busy: boolean }) {
  const [open, setOpen] = useState(false); const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); box.current?.querySelector('button')?.focus(); } };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return <div className="dsh-new" ref={box} onBlur={(e) => { if (e.relatedTarget && !box.current?.contains(e.relatedTarget as Node)) setOpen(false); }}>
    <button type="button" className="btn btn-primary" aria-expanded={open} aria-controls="dsh-new" onClick={() => setOpen((v) => !v)} disabled={busy}><Icon n="plus" />{busy ? 'Creating…' : 'New'}<Icon n="chev" className="dsh-down" /></button>
    <ul id="dsh-new" className="dsh-menu" hidden={!open}>{actions.map((a) => { const inner = <><Icon n={a.icon} /><span><b>{a.label}</b><small>{a.hint}</small></span></>;
      return <li key={a.key}>{a.run ? <button type="button" onClick={() => { setOpen(false); a.run!(); }}>{inner}</button> : <Link to={a.to!}>{inner}</Link>}</li>; })}</ul>
  </div>;
}

const Empty = ({ icon, title, text, ok }: { icon: string; title: string; text: string; ok?: boolean }) =>
  <div className={`dsh-empty${ok ? ' ok' : ''}`}><span className="dsh-ico"><Icon n={icon} /></span><div><b>{title}</b><small>{text}</small></div></div>;
const Rows = ({ n = 3 }: { n?: number }) => <div className="dsh-skel" aria-hidden="true">{Array.from({ length: n }, (_, i) => <div key={i} className="skeleton" style={{ width: `${90 - (i % 3) * 18}%` }} />)}</div>;

export const Loading = () => <div className="card-b stack"><div className="skeleton" /><div className="skeleton" style={{ width: '70%' }} /><div className="skeleton" style={{ width: '50%' }} /></div>;
