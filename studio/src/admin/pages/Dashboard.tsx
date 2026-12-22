// Dashboard: the overview of the whole website. Everything comes from the database and respects permissions;
// nothing is invented. Each thing is said once: what did not reach the website, what waits for you, content, what is next.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, post } from '../api.ts';
import { Badge, Icon, Link, LiveBadge, ago, navigate, useCan, useMe, useToast, siteLink } from '../ui.tsx';
import { stageTiles, todayTasks, type Task } from '../apply/today.ts';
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
/** Applications › Overview's numbers (GET /apply/overview), for people who may see applications. Counts only. */
type Apps = {
  applications: { total: number; drafts: number; status: Record<string, number>; eligibility: Record<string, number> };
  waiting: { title: string }[]; myPending: number | null; toApprove: number | null;
  trends: { days: { day: string; n: number }[]; last30: number; prev30: number; byCall: { id: string; title: string; status: string; project: string | null; total: number; pending: number }[] };
};
type Cache = { d: Data; langs: Lang[] | null; unread: number | null; apps?: Apps | null; at: number };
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
  const canTr = can('translation.read'); const canInbox = can('forms.read'); const canApply = can('apply.read');
  // Instant view: the last numbers this user saw (this browser tab only, at most 30 minutes old) show at once,
  // and fresh numbers replace them as soon as they arrive.
  const cacheKey = `studio.dash.${me.user.id}`;
  const [cached] = useState<Cache | null>(() => { try { const c = JSON.parse(sessionStorage.getItem(cacheKey) ?? 'null') as Cache | null; return c && Date.now() - c.at < 30 * 60_000 ? c : null; } catch { return null; } });
  const [d, setD] = useState<Data | null>(cached?.d ?? null); const [err, setErr] = useState('');
  const [langs, setLangs] = useState<Lang[] | null>(cached?.langs ?? null);
  const [unread, setUnread] = useState<number | null>(cached?.unread ?? null);
  const [apps, setApps] = useState<Apps | null>(cached?.apps ?? null);
  const [at, setAt] = useState<number | null>(cached?.at ?? null); const atRef = useRef(at); atRef.current = at;
  const [loading, setLoading] = useState(false); const [stale, setStale] = useState(!!cached);
  const [busy, setBusy] = useState('');
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [o, l, u, a] = await Promise.all([
        api<Data>('/overview'),
        canTr ? api<Lang[]>('/translations').catch(() => [] as Lang[]) : Promise.resolve(null),
        canInbox ? api<{ unread: number }>('/inbox/unread').then((r) => r.unread).catch(() => null) : Promise.resolve(null),
        canApply ? api<Apps>('/apply/overview').catch(() => null) : Promise.resolve(null),
      ]);
      const now = Date.now();
      setD(o); setLangs(l); setUnread(u); setApps(a); setAt(now); setErr(''); setStale(false);
      try { sessionStorage.setItem(cacheKey, JSON.stringify({ d: o, langs: l, unread: u, apps: a, at: now } satisfies Cache)); } catch { /* storage unavailable */ }
    } catch (e) { setErr((e as Error).message); }
    finally { setLoading(false); }
  }, [canTr, canInbox, canApply, cacheKey]);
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

  // what needs this person, one tile per kind of work, only when there is some (the lists below have the details)
  const tasks: Task[] = apps ? todayTasks(apps, can) : [];
  const nextUp = d?.upcoming.find((u) => daysFrom(u.date, d.today) <= 7);
  const tiles = d ? ([
    counts.review > 0 && { key: 'review', kind: 'Review', tone: 'warn', icon: 'inbox', title: `${plural(counts.review, 'item')} waiting for your review`, sub: 'Sent for approval', cta: 'Review', to: '/studio/approvals' },
    counts.publish > 0 && { key: 'publish', kind: 'Ready', tone: 'ok', icon: 'rocket', title: `${plural(counts.publish, 'approved item')} ready to publish`, sub: 'Not on the website yet', cta: 'Publish', to: '/studio/approvals' },
    counts.changes > 0 && { key: 'changes', kind: 'Changes', tone: 'warn', icon: 'undo', title: `${plural(counts.changes, 'item')} with changes requested`, sub: 'Sent back with comments', cta: 'Update', to: '/studio/approvals' },
    !!unread && { key: 'inbox', kind: 'Inbox', tone: 'info', icon: 'mail', title: plural(unread, 'unread message'), sub: 'From the website contact form', cta: 'Open the Inbox', to: '/studio/inbox' },
    ...tasks.map((t) => ({ key: `apply-${t.key}`, kind: 'Applications', tone: t.tone === 'bad' || t.tone === 'warn' || t.tone === 'ok' ? t.tone : 'info', icon: 'users', title: `${t.n} ${t.title[0].toLowerCase()}${t.title.slice(1)}`, sub: t.sub, cta: t.cta, to: t.to })),
    nextUp && { key: 'soon', kind: 'Coming up', tone: 'neutral', icon: 'calendar', title: nextUp.title, sub: `${nextUp.label}, ${whenFrom(daysFrom(nextUp.date, d.today))}`, cta: 'Open', to: nextUp.href },
  ].filter(Boolean)) as Tile[] : [];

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

    {tiles.length > 0 && <AttentionRail tiles={tiles} />}

    {/* 2 · what waits for this person */}
    {d && waiting.length > 0 && <section className="dsh-card" aria-labelledby="dsh-need">
      <div className="dsh-card-h"><h2 id="dsh-need">Waiting for you</h2>{can('project.read') && <Link to="/studio/approvals" className="dsh-more">Approval queue<Icon n="chev" /></Link>}</div>
      <ul className="dsh-list">{waiting.map((n) => <li key={n.id}><Link to={n.href} className={`dsh-item k-${n.kind}`}>
        <span className="dsh-ico"><Icon n={DECISION[n.kind].icon} /></span>
        <span className="dsh-item-t"><b>{n.title}</b><small>{n.sub}, {ago(n.at)}</small></span>
        <span className="dsh-cta">{DECISION[n.kind].cta}<Icon n="chev" /></span></Link></li>)}</ul>
      {waitingTotal > waiting.length && <p className="dsh-foot">Showing {waiting.length} of {waitingTotal}. <Link to="/studio/approvals">See everything in the approval queue</Link></p>}
    </section>}
    {d && !problems.length && !waiting.length && !tiles.length && <section className="dsh-card dsh-done">
      <span className="dsh-done-i"><Icon n="check" /></span><div><h2>You’re all caught up</h2><p>Nothing is waiting for you.{unread ? <> <Link to="/studio/inbox">{plural(unread, 'unread message')} in the Inbox</Link></> : null}</p></div>
    </section>}
    {!tiles.length && (sentence || (unread ? problems.length + waiting.length > 0 : false)) && <p className="dsh-clear">
      {sentence && <><Icon n="check" /><span>{sentence[0].toUpperCase() + sentence.slice(1)}.</span></>}
      {!!unread && problems.length + waiting.length > 0 && <Link to="/studio/inbox">{plural(unread, 'unread message')} in the Inbox</Link>}
    </p>}

    {apps && apps.applications.total > 0 && <ApplicationsRow a={apps} />}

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
  const when = whenFrom(days);
  const time = timed ? ` at ${dt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone })}` : '';
  return <Link to={u.href} className="dsh-item soon">
    <span className={`dsh-date${days === 0 ? ' is-today' : ''}`}><small>{dt.toLocaleDateString('en-GB', { month: 'short', timeZone: zone })}</small><b>{dt.toLocaleDateString('en-GB', { day: 'numeric', timeZone: zone })}</b></span>
    <span className="dsh-item-t"><b>{u.title}</b><small>{u.label} {dt.toLocaleDateString('en-GB', { weekday: 'long', timeZone: zone })}{time}, {when}</small>
      {u.apps != null && <span className="dsh-apps"><b>{nf.format(u.apps)}</b> {u.apps === 1 ? 'application' : 'applications'} received</span>}</span></Link>;
}

/** Days from today (Morocco) to a date or a date and time. */
function daysFrom(date: string, today: string) {
  const dt = new Date(date.length > 10 ? date : `${date}T12:00:00Z`);
  const day = dt.toLocaleDateString('en-CA', { timeZone: 'Africa/Casablanca' });
  return Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 864e5);
}
const whenFrom = (days: number) => days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A number that counts up from 0 the first time it shows (not for people who ask for less motion). */
function Num({ n }: { n: number }) {
  const [v, setV] = useState(() => (reduced() ? n : 0));
  useEffect(() => {
    if (reduced()) { setV(n); return; }
    let raf = 0; const t0 = performance.now();
    const step = (t: number) => { const p = Math.min(1, (t - t0) / 800); setV(Math.round(n * (1 - (1 - p) ** 3))); if (p < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [n]);
  return <>{nf.format(v)}</>;
}

type Tile = { key: string; kind: string; tone: 'warn' | 'bad' | 'ok' | 'info' | 'neutral'; icon: string; title: string; sub: string; cta: string; to: string };
/** Needs your attention: one card per kind of work, side by side; arrows (and the arrow keys) move through them. */
function AttentionRail({ tiles }: { tiles: Tile[] }) {
  const rail = useRef<HTMLUListElement>(null);
  const [pos, setPos] = useState({ i: 0, start: true, end: true });
  const measure = useCallback(() => {
    const r = rail.current; if (!r) return;
    const w = (r.firstElementChild as HTMLElement | null)?.offsetWidth ?? 1;
    setPos({ i: Math.round(r.scrollLeft / (w + 12)), start: r.scrollLeft < 4, end: r.scrollLeft + r.clientWidth >= r.scrollWidth - 4 });
  }, []);
  useEffect(() => {
    measure(); const r = rail.current; if (!r) return;
    const ro = new ResizeObserver(measure); ro.observe(r);
    r.addEventListener('scroll', measure, { passive: true });
    return () => { ro.disconnect(); r.removeEventListener('scroll', measure); };
  }, [measure, tiles.length]);
  const go = (dir: number) => { const r = rail.current; const w = (r?.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0; r?.scrollBy({ left: dir * (w + 12), behavior: reduced() ? 'auto' : 'smooth' }); };
  const scrolls = !(pos.start && pos.end);
  return <section className="dsh-card dsh-att" aria-labelledby="dsh-att">
    <div className="dsh-att-h">
      <h2 id="dsh-att">{tiles.length === 1 ? '1 thing needs your attention' : `${tiles.length} things need your attention`}</h2>
      {scrolls && <div className="dsh-att-nav">
        <span aria-hidden="true">{Math.min(pos.i + 1, tiles.length)} / {tiles.length}</span>
        <button type="button" onClick={() => go(-1)} disabled={pos.start} aria-label="Previous"><Icon n="chev" className="flip" /></button>
        <button type="button" onClick={() => go(1)} disabled={pos.end} aria-label="Next"><Icon n="chev" /></button>
      </div>}
    </div>
    <ul className="dsh-rail" ref={rail} onKeyDown={(e) => { if (e.key === 'ArrowRight') go(1); if (e.key === 'ArrowLeft') go(-1); }}>
      {tiles.map((t, i) => <li key={t.key} style={{ animationDelay: `${i * 50}ms` }}><Link to={t.to} className={`dsh-tile t-${t.tone}`}>
        <span className="dsh-tile-k"><span className="dsh-tile-i"><Icon n={t.icon} /></span><i aria-hidden="true" />{t.kind}</span>
        <b>{t.title}</b><small>{t.sub}</small>
        <span className="dsh-tile-cta">{t.cta}<Icon n="chev" /></span>
      </Link></li>)}
    </ul>
  </section>;
}

const STAGE_BAR: Record<string, string> = { info: '#2563EB', warn: '#D97706', violet: '#7C3AED', ok: '#16A34A', neutral: '#A8A29E' };
/** Applications: where every application stands, the busiest calls, and applications per day (Applications › Overview's numbers). */
function ApplicationsRow({ a }: { a: Apps }) {
  const { tiles } = stageTiles(a.applications.status);
  const shown = tiles.filter((t) => t.n > 0);
  const t = a.trends; const diff = t.last30 - t.prev30;
  const calls = t.byCall.slice(0, 3);
  return <div className="dsh-apps">
    <section className="dsh-card dsh-pane" aria-labelledby="dsh-pipe">
      <div className="dsh-pane-h"><h2 id="dsh-pipe">Applications</h2><Link to="/studio/apply" className="dsh-more">Open Applications<Icon n="chev" /></Link></div>
      <p className="dsh-big"><b><Num n={a.applications.total} /></b><span>{a.applications.total === 1 ? 'application' : 'applications'} received{a.applications.drafts ? `, ${nf.format(a.applications.drafts)} still drafts` : ''}</span></p>
      {shown.length > 0 && <>
        <div className="dsh-seg" role="img" aria-label={shown.map((s) => `${s.label}: ${s.n}`).join(', ')}>
          {shown.map((s, i) => <i key={s.key} style={{ flexGrow: s.n, background: STAGE_BAR[s.tone], animationDelay: `${i * 70}ms` }} />)}
        </div>
        <ul className="dsh-legend">{shown.map((s) => <li key={s.key}><i style={{ background: STAGE_BAR[s.tone] }} />{s.label} · {nf.format(s.n)}</li>)}</ul>
      </>}
      {calls.length > 0 && <ul className="dsh-list dsh-calls">{calls.map((c) => <li key={c.id}><Link to={`/studio/apply/calls/${c.id}`} className="dsh-item">
        <span className="dsh-item-t"><b>{c.title}</b><small>{c.project ?? 'No program'}</small></span>
        <span className={`dsh-tag ${c.pending ? 't-warn' : 't-ok'}`}><i aria-hidden="true" />{c.pending ? `${nf.format(c.pending)} to review` : 'All reviewed'}</span>
        <span className="dsh-n" aria-label={`${c.total} applications`}>{nf.format(c.total)}</span>
      </Link></li>)}</ul>}
    </section>
    <section className="dsh-card dsh-pane" aria-labelledby="dsh-perday">
      <div className="dsh-pane-h"><h2 id="dsh-perday">Applications per day</h2><span className="dsh-pill">Last 30 days</span></div>
      <p className="dsh-big"><b><Num n={t.last30} /></b><span>in the last 30 days</span>
        {(t.last30 > 0 || t.prev30 > 0) && <span className={`dsh-tag ${diff > 0 ? 't-ok' : diff < 0 ? 't-warn' : 't-neutral'}`}>{diff > 0 ? '+' : ''}{nf.format(diff)} vs the 30 days before</span>}</p>
      <PerDay days={t.days} />
    </section>
  </div>;
}

/** Applications per day as a line that draws itself; each day has a tooltip. Drawn at the card's width. */
function PerDay({ days }: { days: { day: string; n: number }[] }) {
  const box = useRef<SVGSVGElement>(null); const line = useRef<SVGPolylineElement>(null);
  const [w, setW] = useState(0); const [len, setLen] = useState(0);
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); setW(el.clientWidth); return () => ro.disconnect(); }, []);
  useEffect(() => { if (line.current) setLen(Math.ceil(line.current.getTotalLength())); }, [w, days]);
  const H = 160, top = 10, bot = 22, px = 6;
  const max = Math.max(4, ...days.map((d) => d.n)) * 1.15;
  const x = (i: number) => px + (i * (Math.max(w, 60) - 2 * px)) / Math.max(1, days.length - 1);
  const y = (v: number) => top + (H - top - bot) * (1 - v / max);
  const pts = days.map((d, i) => `${x(i)},${y(d.n)}`).join(' ');
  const label = (s: string) => new Date(`${s}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const last = days.length - 1; const total = days.reduce((s, d) => s + d.n, 0);
  return <svg ref={box} className="dsh-chart" viewBox={`0 0 ${Math.max(w, 60)} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${total} applications over the last 30 days, ${days[last]?.n ?? 0} today`}>
    <defs><linearGradient id="dsh-area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#16A34A" stopOpacity=".18" /><stop offset="1" stopColor="#16A34A" stopOpacity="0" /></linearGradient></defs>
    {[.25, .5, .75].map((f) => <line key={f} className="grid" x1="0" x2={Math.max(w, 60)} y1={top + (H - top - bot) * f} y2={top + (H - top - bot) * f} />)}
    {w > 0 && days.length > 1 && <>
      <polygon className="area" points={`${x(0)},${y(0)} ${pts} ${x(last)},${y(0)}`} fill="url(#dsh-area)" />
      <polyline ref={line} className="line" points={pts} style={len ? { strokeDasharray: len, strokeDashoffset: len } as React.CSSProperties : undefined} />
      <circle className="dot" cx={x(last)} cy={y(days[last].n)} r="4" />
      {days.map((d, i) => <rect key={d.day} className="hit" x={x(i) - (w / days.length) / 2} y={0} width={w / days.length} height={H - bot}><title>{`${label(d.day)}: ${d.n} ${d.n === 1 ? 'application' : 'applications'}`}</title></rect>)}
      {[0, Math.floor(last / 2), last].map((i) => <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === last ? 'end' : 'middle'}>{i === last ? 'Today' : label(days[i].day)}</text>)}
    </>}
  </svg>;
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
