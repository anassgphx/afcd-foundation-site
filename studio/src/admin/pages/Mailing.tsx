// Mailing list: subscribers from the website's newsletter panel (double opt-in), people added or imported by staff,
// and newsletters (campaigns) in English, French and Arabic sent one email per person through Studio's email server.
// Personal data: the page needs mailing.read; changing people, importing and exporting need mailing.manage; sending
// needs mailing.send. Numbers shown are counts from the database, nothing estimated.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import '../mailing.css';
import { api, del, patch, post, put } from '../api.ts';
import { Icon, Link, Modal, ago, fmtDate, navigate, useCan, useMe, usePath, useToast } from '../ui.tsx';
import { EmptyState, useUrlState } from '../DataTable.tsx';
import { Loading } from './Dashboard.tsx';
import { CampaignEditor } from './MailingEditor.tsx';
import { MoreMenu, type MenuItem } from '../PageShell.tsx';

type Lang = 'en' | 'fr' | 'ar';
type SubStatus = 'unconfirmed' | 'subscribed' | 'unsubscribed' | 'bounced';
const LANGS: [Lang, string][] = [['en', 'English'], ['fr', 'French'], ['ar', 'Arabic']];
const LANG_SHORT: Record<string, string> = { en: 'EN', fr: 'FR', ar: 'AR' };
const SUB_LABEL: Record<SubStatus, string> = { subscribed: 'Subscribed', unconfirmed: 'Awaiting confirmation', unsubscribed: 'Unsubscribed', bounced: 'Bounced' };
const CONSENT_LABEL: Record<string, string> = {
  double_opt_in: 'Confirmed by email (double opt-in)', legacy_single_opt_in: 'Signed up on the website before confirmation emails',
  staff_added: 'Added by a teammate who says they agreed', import: 'Imported by a teammate who says they agreed',
  application: 'Ticked the newsletter question in an application (selected participant)',
};
type Facets = { statuses: Record<SubStatus, number>; langs: Record<Lang, number>; sources: { source: string; n: number }[]; sourceKinds?: Record<'website' | 'import' | 'studio' | 'application' | 'other', number>; tags: { tag: string; n: number }[] };
type Sub = { id: string; email: string; name: string; status: SubStatus; lang: Lang; tags: string[]; source: string; consent: Record<string, string | null> | null; consentAt: string; confirmedAt: string | null; confirmSentAt: string | null; unsubscribedAt: string | null; unsubscribeReason: string | null; bouncedAt: string | null; lastError: string | null; createdAt: string };
type Stats = { total: number; queued: number; sending: number; sent: number; failed: number; skipped: number; cancelled: number; bounced: number };
type Version = { subject: string; preheader: string; heading: string; body: string; buttonLabel: string; buttonUrl: string };
type Campaign = { id: string; title: string; status: 'draft' | 'scheduled' | 'sending' | 'sent' | 'cancelled' | 'archived'; subject?: string; audienceSize?: number; report?: { unsubscribes: number } | null; scheduledLocal?: string | null; createdAt?: string; content: Partial<Record<Lang, Version>>; audience: { langs: Lang[]; tags: string[] }; scheduledAt: string | null; startedAt: string | null; finishedAt: string | null; updatedAt: string; versions: Lang[]; problems: string[]; stats: Stats; audienceCount?: { total: number; byLang: Record<Lang, number> } };
type Queue = { queued: number; failedThisWeek: number; sentLast24h: number; pace: { perMinute: number; perDay: number }; mailReady: boolean; etaMinutes: number };
type Overview = { facets: Facets; growth: { week: string; joined: number; left: number }[]; queue: Queue; campaigns: (Pick<Campaign, 'id' | 'title' | 'status' | 'scheduledAt' | 'startedAt' | 'finishedAt' | 'updatedAt' | 'versions'> & { stats: Stats | null; report?: { unsubscribes: number } | null })[] };

const C_LABEL: Record<Campaign['status'], string> = { draft: 'Draft', scheduled: 'Scheduled', sending: 'Sending', sent: 'Sent', cancelled: 'Stopped', archived: 'Archived' };
const n = (x: number) => x.toLocaleString('en-GB');
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;
const sourceLabel = (s: string) => (s === 'studio' ? 'Added in Studio' : s === 'import' ? 'Imported' : s === 'application' ? 'From an application' : s ? `Website · ${s.replace(/^\/(fr|ar)\//, '$1 · ').replace(/\.html$/, '').replace(/^\//, '') || 'home'}` : '—');
const SOURCE_KIND: Record<string, string> = { website: 'Website form', import: 'Imported', studio: 'Added in Studio', application: 'From an application' };
const DATE_PRESETS: [string, string][] = [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['year', 'This year']];
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
function presetRange(k: string): [string, string] {
  const today = new Date(); if (!k) return ['', ''];
  if (k === 'year') return [`${today.getUTCFullYear()}-01-01`, isoDay(today)];
  const days = Number(k); if (!days) return ['', ''];
  return [isoDay(new Date(today.getTime() - (days - 1) * 864e5)), isoDay(today)];
}
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const dateLabel = (a: string, b: string) => { const p = DATE_PRESETS.find(([k]) => presetRange(k).join() === [a, b].join()); return p ? p[1].toLowerCase() : a && b ? `${dayLabel(a)} – ${dayLabel(b)}` : a ? `since ${dayLabel(a)}` : `until ${dayLabel(b)}`; };
const eta = (min: number) => (min < 60 ? `${Math.max(1, min)} min` : min < 24 * 60 ? `${Math.round(min / 60)} h` : 'more than a day (daily limit)');

const G: Record<string, string> = {
  tag: 'M3 3h7l7 7-7 7-7-7V3ZM7 7h.01', down: 'M10 3v10M5.5 8.5 10 13l4.5-4.5M4 17h12', file: 'M5 2.5h7l3 3v12H5v-15ZM12 2.5v3h3',
  phone: 'M6.5 2.5h7a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1ZM9 15h2', copy: 'M7 7h9v9H7V7ZM4 13V4h9',
  stop: 'M5 5h10v10H5V5Z', clock: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM10 6v4l2.5 2.5', trash: 'M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11',
  minus: 'M5 10h10', retry: 'M4 10a6 6 0 1 0 2-4.5M4 3v3.5h3.5',
};
const Glyph = ({ n: k, ...p }: { n: string } & React.SVGProps<SVGSVGElement>) => (G[k]
  ? <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}><path d={G[k]} /></svg>
  : <Icon n={k} {...p} />);

// ================================================================ Page and tabs
export function MailingPage() {
  const path = usePath();
  const m = path.match(/^\/studio\/mailing\/campaigns\/([0-9a-f-]{36})/);
  if (m) return <CampaignEditor id={m[1]} MailNotice={MailNotice} Delivery={Delivery} />;
  const tab = path.startsWith('/studio/mailing/subscribers') ? 'subscribers' : path.startsWith('/studio/mailing/campaigns') ? 'campaigns' : 'overview';
  return <div className="nl-page">
    <div className="page-h">
      <div><h1>Mailing list</h1><p>People who signed up on the website, and the newsletters you send them. Personal data: views, imports and exports are logged.</p></div>
    </div>
    <nav className="tabs nl-tabs" aria-label="Mailing list">
      {([['overview', 'Overview', '/studio/mailing'], ['subscribers', 'Subscribers', '/studio/mailing/subscribers'], ['campaigns', 'Campaigns', '/studio/mailing/campaigns']] as const).map(([k, l, to]) =>
        <button key={k} className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => navigate(to)}>{l}</button>)}
    </nav>
    {tab === 'overview' ? <OverviewTab /> : tab === 'subscribers' ? <SubscribersTab /> : <CampaignsTab />}
  </div>;
}

function MailNotice({ q }: { q: Queue }) {
  const can = useCan();
  if (q.mailReady) return null;
  return <div className="nl-notice"><Icon n="mail" /><div><b>Email sending isn’t set up.</b> Sign-ups are kept and confirmation emails wait in the queue until it is.
    {can('settings.admin') ? <> <Link to="/studio/settings/email">Set up email</Link></> : ' An administrator can set it up in System → Email & SMTP.'}</div></div>;
}

// ================================================================ Overview
type Dash = { series: { week: string; joined: number; left: number; total: number }[]; joined30: number; left30: number; net30: number; signups30: number; confirmed30: number; confirmRate: number | null; subscribedNow: number };
const wk = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Subscribed people over time (line) with weekly joins and departures (bars). Real dates only. */
function GrowthChart({ series }: { series: Dash['series'] }) {
  const W = 720, H = 220, P = { l: 36, r: 12, t: 14, b: 26 };
  const [hover, setHover] = useState<number | null>(null);
  const maxT = Math.max(4, ...series.map((s) => s.total)), maxB = Math.max(2, ...series.map((s) => Math.max(s.joined, s.left)));
  const x = (i: number) => P.l + ((W - P.l - P.r) * (i + 0.5)) / series.length;
  const y = (v: number) => P.t + (H - P.t - P.b) * (1 - v / maxT);
  const bw = Math.max(3, ((W - P.l - P.r) / series.length) * 0.28);
  const by = (v: number) => (v / maxB) * (H - P.t - P.b) * 0.35;
  const line = series.map((s, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(s.total).toFixed(1)}`).join(' ');
  const area = `${line} L${x(series.length - 1).toFixed(1)},${H - P.b} L${x(0).toFixed(1)},${H - P.b} Z`;
  const ticks = [0, Math.round(maxT / 2), maxT];
  const h = hover !== null ? series[hover] : null;
  return <div className="nl-gchart">
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Subscribed people over ${series.length} weeks: from ${series[0]?.total ?? 0} to ${series[series.length - 1]?.total ?? 0}`} onMouseLeave={() => setHover(null)}>
      {ticks.map((t) => <g key={t}><line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className="gl" /><text x={P.l - 8} y={y(t) + 4} className="gt" textAnchor="end">{t}</text></g>)}
      {series.map((s, i) => <g key={s.week}>
        <rect x={x(i) - bw - 1} y={H - P.b - by(s.joined)} width={bw} height={by(s.joined)} className="bj" rx="1.5" />
        <rect x={x(i) + 1} y={H - P.b - by(s.left)} width={bw} height={by(s.left)} className="bl" rx="1.5" />
        {(i % Math.ceil(series.length / 6) === 0 || i === series.length - 1) && <text x={x(i)} y={H - 8} className="gt" textAnchor="middle">{wk(s.week)}</text>}
        <rect x={x(i) - (W - P.l - P.r) / series.length / 2} y={P.t} width={(W - P.l - P.r) / series.length} height={H - P.t - P.b} fill="transparent" onMouseEnter={() => setHover(i)} />
      </g>)}
      <path d={area} className="ga" /><path d={line} className="gline" />
      {h && hover !== null && <g><line x1={x(hover)} x2={x(hover)} y1={P.t} y2={H - P.b} className="gh" /><circle cx={x(hover)} cy={y(h.total)} r="4" className="gd" /></g>}
    </svg>
    <div className="nl-gtip" aria-live="polite">{h ? <><b>Week of {wk(h.week)}</b><span>{n(h.total)} subscribed</span><span className="j">+{n(h.joined)} confirmed</span><span className="l">−{n(h.left)} left</span></>
      : <span className="muted">Point at a week to see its numbers.</span>}</div>
    <div className="nl-legend"><span><i className="line" />Subscribed</span><span><i className="j" />Confirmed that week</span><span><i className="l" />Unsubscribed or bounced</span></div>
  </div>;
}
function Bars({ rows, total }: { rows: [string, number, string?][]; total: number }) {
  return <div className="nl-bars-list">{rows.map(([label, v, cls]) => <div key={label} className="nl-bar-row"><span>{label}</span><div className="nl-meter"><i className={cls} style={{ width: `${total ? (v / total) * 100 : 0}%` }} /></div><b>{n(v)}</b><em>{total ? `${Math.round((v / total) * 100)}%` : '—'}</em></div>)}</div>;
}

function OverviewTab() {
  const toast = useToast(); const can = useCan();
  const [o, setO] = useState<(Overview & { dashboard: Dash }) | null>(null);
  useEffect(() => { api<Overview & { dashboard: Dash }>('/mailing/overview').then(setO).catch((e) => toast(e.message, true)); }, []);
  if (!o) return <div className="card"><Loading /></div>;
  const f = o.facets, d = o.dashboard, total = Object.values(f.statuses).reduce((a, b) => a + b, 0);
  const subs = f.statuses.subscribed;
  const kinds = f.sourceKinds ?? { website: 0, import: 0, studio: 0, application: 0, other: 0 };
  return <div className="nl-stack nl-dash">
    <MailNotice q={o.queue} />
    <div className="nl-hero">
      <Link to="/studio/mailing/subscribers?status=subscribed" className="nl-hero-main">
        <span>Subscribed</span><b>{n(subs)}</b>
        <small className={d.net30 > 0 ? 'up' : d.net30 < 0 ? 'down' : ''}>{d.net30 > 0 ? '▲' : d.net30 < 0 ? '▼' : '•'} {d.net30 > 0 ? '+' : ''}{n(d.net30)} in the last 30 days</small>
      </Link>
      <div className="nl-hero-kpis">
        <div><span>Joined, 30 days</span><b>{n(d.joined30)}</b><small>confirmed their address</small></div>
        <div><span>Left, 30 days</span><b>{n(d.left30)}</b><small>unsubscribed or bounced</small></div>
        <div><span>Confirmation rate</span><b>{d.confirmRate === null ? '—' : `${d.confirmRate}%`}</b><small>{d.signups30 ? `${n(d.confirmed30)} of ${plural(d.signups30, 'sign-up')} in 30 days` : 'no website sign-ups in 30 days'}</small></div>
        <Link to="/studio/mailing/subscribers?status=unconfirmed"><span>Awaiting confirmation</span><b>{n(f.statuses.unconfirmed)}</b><small>deleted after 30 days if not confirmed</small></Link>
      </div>
    </div>
    <section className="card">
      <div className="card-h"><h2 className="nl-h2">Subscribers over time</h2><span className="muted">Last {d.series.length} weeks</span></div>
      <div className="card-b">{total === 0 ? <EmptyState icon="mail" text="No subscribers yet" sub="The chart fills in as people confirm their sign-up." /> : <GrowthChart series={d.series} />}</div>
    </section>
    <div className="nl-grid3">
      <section className="card"><div className="card-h"><h2 className="nl-h2">By status</h2><span className="muted">{plural(total, 'address', 'addresses')}</span></div>
        <div className="card-b"><div className="nl-stackbar" aria-hidden="true">{(['subscribed', 'unconfirmed', 'unsubscribed', 'bounced'] as SubStatus[]).map((k) => <i key={k} className={`s-${k}`} style={{ width: `${total ? (f.statuses[k] / total) * 100 : 0}%` }} />)}</div>
          <Bars total={total} rows={(['subscribed', 'unconfirmed', 'unsubscribed', 'bounced'] as SubStatus[]).map((k) => [SUB_LABEL[k], f.statuses[k], `s-${k}`])} /></div></section>
      <section className="card"><div className="card-h"><h2 className="nl-h2">By language</h2><span className="muted">subscribed people</span></div>
        <div className="card-b"><Bars total={subs} rows={LANGS.map(([l, label]) => [label, f.langs[l]])} /></div></section>
      <section className="card"><div className="card-h"><h2 className="nl-h2">How they joined</h2><span className="muted">all addresses</span></div>
        <div className="card-b"><Bars total={total} rows={[['Website form', kinds.website], ['Imported', kinds.import], ['Added in Studio', kinds.studio], ['From an application', kinds.application], ...(kinds.other ? [['Other', kinds.other]] as [string, number][] : [])]} /></div></section>
    </div>
    <div className="nl-grid">
      <section className="card">
        <div className="card-h"><h2 className="nl-h2">Recent campaigns</h2><Link to="/studio/mailing/campaigns" className="btn btn-sm btn-ghost">All campaigns</Link></div>
        {o.campaigns.length ? <div className="nl-table-wrap"><table className="table nl-table nl-ctable">
          <thead><tr><th>Campaign</th><th>Status</th><th className="num">Recipients</th><th className="num">Delivered</th><th className="num nl-hide-s">Failed</th><th className="num nl-hide-s">Unsubscribed</th></tr></thead>
          <tbody>{o.campaigns.map((c) => <tr key={c.id}>
            <td><Link to={`/studio/mailing/campaigns/${c.id}`} className="nl-link"><b>{c.title}</b><small>{c.finishedAt ? `Sent ${fmtDate(c.finishedAt)}` : c.status === 'scheduled' && c.scheduledAt ? `Scheduled ${fmtDate(c.scheduledAt)}` : `Edited ${ago(c.updatedAt)}`} · {c.versions.map((v) => LANG_SHORT[v]).join(' ') || '—'}</small></Link></td>
            <td><span className={`nl-st c-${c.status}`}>{C_LABEL[c.status]}</span></td>
            <td className="num">{c.stats?.total ? n(c.stats.total) : '—'}</td>
            <td className="num">{c.stats?.total ? <>{n(c.stats.sent)} <small className="muted">{Math.round((c.stats.sent / c.stats.total) * 100)}%</small></> : '—'}</td>
            <td className="num nl-hide-s">{c.stats?.total ? n(c.stats.failed) : '—'}</td>
            <td className="num nl-hide-s">{c.report ? n(c.report.unsubscribes) : '—'}</td>
          </tr>)}</tbody></table></div>
          : <EmptyState icon="send" text="No campaigns yet" sub="Write your first newsletter from a template." action={can('mailing.manage') ? <Link to="/studio/mailing/campaigns" className="btn btn-sm">Go to campaigns</Link> : undefined} />}
        <p className="muted nl-note nl-pad">Opens and clicks aren’t tracked: no tracking pixels or rewritten links, to respect readers’ privacy.</p>
      </section>
      <section className="card">
        <div className="card-h"><h2 className="nl-h2">Sending</h2><span className={`nl-pill ${o.queue.mailReady ? 'ok' : 'warn'}`}>{o.queue.mailReady ? 'Email ready' : 'Not set up'}</span></div>
        <div className="card-b nl-facts">
          <div><span>Sent in the last 24 h</span><b>{n(o.queue.sentLast24h)} / {n(o.queue.pace.perDay)}</b></div>
          <div className="nl-meter nl-meter-lg"><i style={{ width: `${Math.min(100, (o.queue.sentLast24h / Math.max(1, o.queue.pace.perDay)) * 100)}%` }} /></div>
          <div><span>Waiting in the queue</span><b>{n(o.queue.queued)}</b></div>
          {o.queue.queued > 0 && <div><span>Queue done in about</span><b>{eta(o.queue.etaMinutes)}</b></div>}
          <div><span>Failed this week</span><b>{n(o.queue.failedThisWeek)}</b></div>
          <div><span>Pace</span><b>{o.queue.pace.perMinute} a minute</b></div>
          <p className="muted">The daily limit counts every email Studio sends, and stays under Gmail’s limit.</p>
        </div>
      </section>
    </div>
  </div>;
}

// ================================================================ Subscribers
function SubscribersTab() {
  const can = useCan(); const toast = useToast();
  const [st, set] = useUrlState({ status: '', lang: '', source: '', tag: '', from: '', to: '', q: '', sort: 'newest', page: '1' });
  const [qIn, setQIn] = useState(st.q);
  useEffect(() => { const t = setTimeout(() => { if (qIn !== st.q) { set('q', qIn); set('page', '1'); } }, 250); return () => clearTimeout(t); }, [qIn]);
  const [data, setData] = useState<{ rows: Sub[]; total: number; page: number; pageSize: number; facets: Facets } | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | 'add' | 'import' | 'tag' | 'untag' | 'unsub' | 'delete'>(null);
  const qs = useMemo(() => new URLSearchParams(Object.entries(st).filter(([, v]) => v)).toString(), [st]);
  const load = useCallback(() => api<typeof data>(`/mailing/subscribers?${qs}`).then((d) => { setData(d); setSel(new Set()); }).catch((e) => toast(e.message, true)), [qs]);
  useEffect(() => { load(); }, [load]);
  const choose = (k: string, v: string) => { set(k, v); set('page', '1'); };
  if (!data) return <div className="card"><Loading /></div>;
  const f = data.facets, all = Object.values(f.statuses).reduce((a, b) => a + b, 0);
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const filtered = !!(st.status || st.lang || st.source || st.tag || st.from || st.to || st.q);
  const clearAll = () => { ['status', 'lang', 'source', 'tag', 'from', 'to', 'q'].forEach((k) => set(k, '')); setQIn(''); set('page', '1'); };
  const datePreset = DATE_PRESETS.find(([k]) => presetRange(k).join() === [st.from, st.to].join())?.[0] ?? (st.from || st.to ? 'custom' : '');
  const chips: [string, string, () => void][] = [
    ...(st.status ? [[`Status: ${SUB_LABEL[st.status as SubStatus]}`, 'status', () => choose('status', '')]] as [string, string, () => void][] : []),
    ...(st.lang ? [[`Language: ${LANGS.find((x) => x[0] === st.lang)?.[1]}`, 'lang', () => choose('lang', '')]] as [string, string, () => void][] : []),
    ...(st.source ? [[`Source: ${SOURCE_KIND[st.source] ?? sourceLabel(st.source)}`, 'source', () => choose('source', '')]] as [string, string, () => void][] : []),
    ...(st.tag ? [[`Tag: ${st.tag}`, 'tag', () => choose('tag', '')]] as [string, string, () => void][] : []),
    ...(st.from || st.to ? [[`Added: ${dateLabel(st.from, st.to)}`, 'date', () => { set('from', ''); set('to', ''); set('page', '1'); }]] as [string, string, () => void][] : []),
    ...(st.q ? [[`Search: “${st.q}”`, 'q', () => { setQIn(''); set('q', ''); }]] as [string, string, () => void][] : []),
  ];
  const rows = data.rows, allSel = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const toggle = (id: string) => setSel((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });
  const exportHref = `/studio/api/mailing/subscribers/export.csv?${new URLSearchParams(Object.entries({ ...st, page: '' }).filter(([, v]) => v)).toString()}`;

  return <div className="nl-stack">
    <div className="nl-actions">
      <div className="seg nl-status" role="tablist" aria-label="Status">
        {([['', 'All', all], ['subscribed', 'Subscribed', f.statuses.subscribed], ['unconfirmed', 'Awaiting', f.statuses.unconfirmed], ['unsubscribed', 'Unsubscribed', f.statuses.unsubscribed], ['bounced', 'Bounced', f.statuses.bounced]] as [string, string, number][]).map(([k, l, c]) =>
          <button key={k || 'all'} role="tab" aria-selected={st.status === k} className={st.status === k ? 'on' : ''} onClick={() => choose('status', k)}>{l} <em>{n(c)}</em></button>)}
      </div>
      <span className="nl-grow" />
      {can('mailing.manage') && <>
        <a className="btn" href={exportHref} download title={filtered ? 'Exports the people matching the filters' : 'Exports everyone on the list'}><Glyph n="down" />Export {filtered ? n(data.total) : 'all'}</a>
        <button className="btn" onClick={() => setDialog('import')}><Glyph n="file" />Import or paste</button>
        <button className="btn btn-primary" onClick={() => setDialog('add')}><Icon n="plus" />Add person</button>
      </>}
    </div>
    <section className="card">
      <div className="card-h nl-filters">
        <label className="search nl-search"><Icon n="search" /><span className="sr-only">Search subscribers</span><input className="input" placeholder="Search email or name" value={qIn} onChange={(e) => setQIn(e.target.value)} />{qIn && <button type="button" className="dt-clear" onClick={() => setQIn('')} aria-label="Clear search">×</button>}</label>
        <select className="select" aria-label="Language" value={st.lang} onChange={(e) => choose('lang', e.target.value)}><option value="">All languages</option>{LANGS.map(([l, x]) => <option key={l} value={l}>{x}</option>)}</select>
        <select className="select" aria-label="Source" value={st.source} onChange={(e) => choose('source', e.target.value)}>
          <option value="">All sources</option>
          <optgroup label="How they joined">
            {(['website', 'import', 'studio', 'application'] as const).map((k) => <option key={k} value={k}>{SOURCE_KIND[k]}{f.sourceKinds ? ` (${n(f.sourceKinds[k])})` : ''}</option>)}
          </optgroup>
          <optgroup label="Website page">
            {f.sources.filter((s) => s.source.startsWith('/')).map((s) => <option key={s.source} value={s.source}>{sourceLabel(s.source)} ({s.n})</option>)}
          </optgroup>
        </select>
        <select className="select" aria-label="Date added" value={datePreset} onChange={(e) => { const k = e.target.value; if (k === 'custom') { set('from', st.from || presetRange('30')[0]); set('to', st.to || presetRange('30')[1]); } else { const [a, b] = presetRange(k); set('from', a); set('to', b); } set('page', '1'); }}>
          <option value="">Any date</option>{DATE_PRESETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}<option value="custom">Custom dates…</option>
        </select>
        {datePreset === 'custom' && <span className="nl-dates"><input className="input" type="date" aria-label="Added from" value={st.from} max={st.to || undefined} onChange={(e) => choose('from', e.target.value)} /><span className="muted">to</span><input className="input" type="date" aria-label="Added until" value={st.to} min={st.from || undefined} onChange={(e) => choose('to', e.target.value)} /></span>}
        <select className="select" aria-label="Tag" value={st.tag} onChange={(e) => choose('tag', e.target.value)}><option value="">All tags</option>{f.tags.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.n})</option>)}</select>
        <select className="select" aria-label="Sort" value={st.sort} onChange={(e) => choose('sort', e.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="email">Email A–Z</option></select>
      </div>
      <div className="nl-active" aria-live="polite">
        <b>{plural(data.total, 'person', 'people')}</b><span className="muted">{filtered ? 'match' : 'on the list'}</span>
        {chips.map(([label, k, clear]) => <button key={k} className="nl-fchip" onClick={clear} aria-label={`Remove filter ${label}`}>{label}<span aria-hidden="true">×</span></button>)}
        {chips.length > 1 && <button className="btn btn-ghost btn-sm" onClick={clearAll}>Clear all</button>}
      </div>
      {sel.size > 0 && can('mailing.manage') && <div className="nl-bulk" role="region" aria-label="Selection">
        <b>{plural(sel.size, 'person', 'people')} selected</b>
        <button className="btn btn-sm" onClick={() => setDialog('tag')}><Glyph n="tag" />Add tag</button>
        <button className="btn btn-sm" onClick={() => setDialog('untag')}><Glyph n="minus" />Remove tag</button>
        <button className="btn btn-sm" onClick={() => setDialog('unsub')}>Unsubscribe</button>
        <button className="btn btn-sm btn-danger" onClick={() => setDialog('delete')}><Glyph n="trash" />Delete</button>
        <button className="btn btn-sm btn-ghost" onClick={() => setSel(new Set())}>Clear</button>
      </div>}
      {rows.length === 0
        ? <EmptyState icon="mail" text={filtered ? 'Nobody matches these filters' : 'No subscribers yet'} sub={filtered ? undefined : 'People appear here when they sign up with the newsletter form at the bottom of every page of the website.'} onClear={filtered ? clearAll : undefined} />
        : <div className="nl-table-wrap"><table className="table nl-table">
          <thead><tr>
            {can('mailing.manage') && <th className="nl-ck"><input type="checkbox" aria-label="Select all on this page" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(rows.map((r) => r.id)))} /></th>}
            <th>Email</th><th>Status</th><th className="nl-hide-s">Language</th><th className="nl-hide-s">Tags</th><th className="nl-hide-s">Source</th><th className="nl-hide-s">Signed up</th>
          </tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id} className={sel.has(r.id) ? 'sel' : ''}>
            {can('mailing.manage') && <td className="nl-ck"><input type="checkbox" aria-label={`Select ${r.email}`} checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>}
            <td><button className="nl-link" onClick={() => setOpen(r.id)}><b>{r.email}</b>{r.name && <small>{r.name}</small>}</button></td>
            <td><span className={`nl-st s-${r.status}`}>{SUB_LABEL[r.status]}</span></td>
            <td className="nl-hide-s"><span className="nl-lang-tag">{LANG_SHORT[r.lang]}</span></td>
            <td className="nl-hide-s">{r.tags.length ? r.tags.map((t) => <span key={t} className="nl-tag">{t}</span>) : <span className="muted">—</span>}</td>
            <td className="nl-hide-s muted">{sourceLabel(r.source)}</td>
            <td className="nl-hide-s muted" title={fmtDate(r.createdAt)}>{ago(r.createdAt)}</td>
          </tr>)}</tbody>
        </table></div>}
      {pages > 1 && <div className="nl-pager"><span className="muted">{n((data.page - 1) * data.pageSize + 1)}–{n(Math.min(data.total, data.page * data.pageSize))} of {n(data.total)}</span>
        <button className="btn btn-sm" disabled={data.page <= 1} onClick={() => set('page', String(data.page - 1))}>Previous</button>
        <button className="btn btn-sm" disabled={data.page >= pages} onClick={() => set('page', String(data.page + 1))}>Next</button></div>}
    </section>
    {open && <SubscriberDrawer id={open} tags={f.tags.map((t) => t.tag)} onClose={() => setOpen(null)} onChange={load} />}
    {dialog === 'add' && <AddDialog onClose={() => setDialog(null)} onDone={load} />}
    {dialog === 'import' && <ImportDialog onClose={() => setDialog(null)} onDone={load} />}
    {(dialog === 'tag' || dialog === 'untag') && <TagDialog remove={dialog === 'untag'} ids={[...sel]} known={f.tags.map((t) => t.tag)} onClose={() => setDialog(null)} onDone={load} />}
    {(dialog === 'unsub' || dialog === 'delete') && <ConfirmMany kind={dialog} ids={[...sel]} onClose={() => setDialog(null)} onDone={load} />}
  </div>;
}

function SubscriberDrawer({ id, tags: known, onClose, onChange }: { id: string; tags: string[]; onClose: () => void; onChange: () => void }) {
  const can = useCan(); const toast = useToast();
  const [d, setD] = useState<{ subscriber: Sub; messages: { id: string; kind: string; campaignId: string | null; status: string; sentAt: string | null; lastError: string | null; createdAt: string }[] } | null>(null);
  const [edit, setEdit] = useState<{ name: string; lang: Lang; tags: string } | null>(null);
  const load = () => api<typeof d>(`/mailing/subscribers/${id}`).then((x) => { setD(x); setEdit({ name: x!.subscriber.name, lang: x!.subscriber.lang, tags: x!.subscriber.tags.join(', ') }); }).catch((e) => toast(e.message, true));
  useEffect(() => { load(); }, [id]);
  async function save() {
    try { await patch(`/mailing/subscribers/${id}`, { name: edit!.name, lang: edit!.lang, tags: edit!.tags.split(',').map((t) => t.trim()).filter(Boolean) }); toast('Saved'); load(); onChange(); } catch (e) { toast((e as Error).message, true); }
  }
  const s = d?.subscriber;
  return <Modal title={s ? s.email : 'Subscriber'} onClose={onClose} footer={s && can('mailing.manage') ? <>
    {s.status !== 'unsubscribed' && <button className="btn" onClick={async () => { try { await post('/mailing/subscribers/unsubscribe', { ids: [id] }); toast('Unsubscribed'); load(); onChange(); } catch (e) { toast((e as Error).message, true); } }}>Unsubscribe</button>}
    <span style={{ flex: 1 }} />
    <button className="btn btn-primary" onClick={save}>Save changes</button>
  </> : undefined}>
    {!s || !edit ? <Loading /> : <div className="modal-b nl-drawer">
      <div className="nl-drawer-top"><span className={`nl-st s-${s.status}`}>{SUB_LABEL[s.status]}</span>
        {s.status === 'unsubscribed' && <span className="muted">since {fmtDate(s.unsubscribedAt)}{s.unsubscribeReason ? ` · ${{ link: 'from the link in an email', one_click: 'one-click, from their email app', staff: 'by a teammate', bounce: 'bounced' }[s.unsubscribeReason] ?? s.unsubscribeReason}` : ''}</span>}
        {s.status === 'bounced' && <span className="muted">{s.lastError}</span>}
        {s.status === 'unconfirmed' && s.confirmSentAt && <span className="muted">Confirmation email requested {ago(s.confirmSentAt)}</span>}
      </div>
      {can('mailing.manage') ? <div className="nl-form">
        <label className="field"><span>Name <em>optional</em></span><input className="input" value={edit.name} maxLength={120} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
        <label className="field"><span>Language of their emails</span><select className="select" value={edit.lang} onChange={(e) => setEdit({ ...edit, lang: e.target.value as Lang })}>{LANGS.map(([l, x]) => <option key={l} value={l}>{x}</option>)}</select></label>
        <label className="field nl-span"><span>Tags <em>separate with commas</em></span><input className="input" list="nl-known-tags" value={edit.tags} onChange={(e) => setEdit({ ...edit, tags: e.target.value })} placeholder="volunteers, alumni" /><datalist id="nl-known-tags">{known.map((t) => <option key={t} value={t} />)}</datalist></label>
      </div> : null}
      <h3 className="nl-h3">Consent record</h3>
      <dl className="nl-dl">
        <dt>How</dt><dd>{CONSENT_LABEL[s.consent?.method ?? ''] ?? '—'}</dd>
        <dt>When</dt><dd>{fmtDate(s.consent?.at ?? s.consentAt)}{s.confirmedAt ? ` · confirmed ${fmtDate(s.confirmedAt)}` : ''}</dd>
        {s.consent?.form && <><dt>Form</dt><dd>{s.consent.form === 'newsletter' ? 'Website newsletter panel' : s.consent.form}{s.consent.page ? ` · ${s.consent.page}` : ''}{s.consent.lang ? ` · ${LANG_SHORT[s.consent.lang] ?? s.consent.lang}` : ''}</dd></>}
        {s.consent?.ipHash && <><dt>Connection</dt><dd>Recorded as a one-way hash (the IP address is never stored)</dd></>}
        {s.consent?.by && <><dt>By</dt><dd>{s.consent.by}{s.consent.note ? ` — “${s.consent.note}”` : ''}</dd></>}
        {s.consent?.text && <><dt>Agreed to</dt><dd>{s.consent.text}</dd></>}
      </dl>
      <h3 className="nl-h3">Emails</h3>
      {d!.messages.length ? <ul className="nl-mails">{d!.messages.map((m) => <li key={m.id}><span className={`nl-st m-${m.status}`}>{m.status}</span>
        <span>{m.kind === 'confirm' ? 'Confirmation email' : m.campaignId ? <Link to={`/studio/mailing/campaigns/${m.campaignId}`}>Campaign</Link> : 'Campaign'}</span>
        <span className="muted nl-r">{m.sentAt ? fmtDate(m.sentAt) : fmtDate(m.createdAt)}</span>{m.lastError && <small className="nl-err">{m.lastError}</small>}</li>)}</ul>
        : <p className="muted">No emails yet.</p>}
    </div>}
  </Modal>;
}

function AddDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [v, setV] = useState({ email: '', name: '', lang: 'en' as Lang, tags: '', mode: 'confirm' as 'confirm' | 'consented', note: '' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  async function go() {
    setBusy(true); setErr('');
    try {
      const r = await post<{ queued: boolean }>('/mailing/subscribers', { ...v, tags: v.tags.split(',').map((t) => t.trim()).filter(Boolean), note: v.mode === 'consented' ? v.note : '' });
      toast(v.mode === 'confirm' ? (r.queued ? 'Added. A confirmation email is on its way.' : 'Added. A confirmation email was sent recently.') : 'Added to the list');
      onDone(); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title="Add a person" size="sm" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !v.email.trim()} onClick={go}>{busy ? 'Adding…' : 'Add'}</button></>}>
    <div className="modal-b nl-form">
      <label className="field nl-span"><span>Email</span><input className="input" type="email" autoFocus value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></label>
      <label className="field"><span>Name <em>optional</em></span><input className="input" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
      <label className="field"><span>Language</span><select className="select" value={v.lang} onChange={(e) => setV({ ...v, lang: e.target.value as Lang })}>{LANGS.map(([l, x]) => <option key={l} value={l}>{x}</option>)}</select></label>
      <label className="field nl-span"><span>Tags <em>optional, separate with commas</em></span><input className="input" value={v.tags} onChange={(e) => setV({ ...v, tags: e.target.value })} /></label>
      <div className="nl-span nl-choices" role="radiogroup" aria-label="How they agreed">
        <label className={`choice ${v.mode === 'confirm' ? 'on' : ''}`}><input type="radio" checked={v.mode === 'confirm'} onChange={() => setV({ ...v, mode: 'confirm' })} /><span><b>Send them a confirmation email</b><small>They join the list when they click the link. Recommended.</small></span></label>
        <label className={`choice ${v.mode === 'consented' ? 'on' : ''}`}><input type="radio" checked={v.mode === 'consented'} onChange={() => setV({ ...v, mode: 'consented' })} /><span><b>They already agreed</b><small>For example on a paper sign-up sheet. Say where; it goes into their consent record.</small></span></label>
      </div>
      {v.mode === 'consented' && <label className="field nl-span"><span>How did they agree?</span><input className="input" value={v.note} maxLength={300} placeholder="Signed the list at the community day, 12 October" onChange={(e) => setV({ ...v, note: e.target.value })} /></label>}
      {err && <p className="nl-err nl-span" role="alert">{err}</p>}
    </div>
  </Modal>;
}

type ImportReport = { rows: number; added: number; invalid: { row: number; value: string }[]; invalidCount: number; duplicates: number; existing: number; unsubscribed: number; dryRun: boolean; mode: string;
  existingByStatus: { subscribed: number; unconfirmed: number; bounced: number }; notAddresses: string[]; source: 'pasted' | 'csv'; people: { email: string; name: string; lang: Lang }[] };
const SAMPLE_CSV = '\uFEFFemail,name,language,tags\r\namina@example.com,Amina Benali,ar,volunteers|bootcamp-2026\r\njohn@example.com,John Smith,en,partners\r\n';
function downloadSample() {
  const url = URL.createObjectURL(new Blob([SAMPLE_CSV], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = 'afcd-mailing-list-sample.csv'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** Addresses found in pasted text, counted as you type (the server does the real check). */
const countAddresses = (t: string) => new Set((t.match(/[^\s<>,;"'()[\]]+@[^\s<>,;"'()[\]]+\.[a-z]{2,}/gi) ?? []).map((x) => x.toLowerCase())).size;

function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [tab, setTab] = useState<'paste' | 'csv'>('paste');
  const [text, setText] = useState('');
  const [csv, setCsv] = useState(''); const [file, setFile] = useState('');
  const [mode, setMode] = useState<'confirm' | 'consented'>('confirm'); const [note, setNote] = useState(''); const [lang, setLang] = useState<Lang>('en'); const [tags, setTags] = useState('');
  const [rep, setRep] = useState<ImportReport | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const reset = () => { setRep(null); setErr(''); };
  const ready = tab === 'paste' ? !!text.trim() : !!csv;
  const body = (dryRun: boolean) => ({ ...(tab === 'paste' ? { text } : { csv }), mode, note: mode === 'consented' ? note : '', lang, tags: tags.split(',').map((t) => t.trim()).filter(Boolean), dryRun });
  async function run(dryRun: boolean) {
    setBusy(true); setErr('');
    try { const r = await post<ImportReport>('/mailing/import', body(dryRun)); setRep(r); if (!dryRun) { toast(mode === 'confirm' ? `${plural(r.added, 'confirmation email')} on the way` : `Added ${plural(r.added, 'person', 'people')}`); onDone(); onClose(); } }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const found = tab === 'paste' ? countAddresses(text) : 0;
  return <Modal title="Add people to the mailing list" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><span style={{ flex: 1 }} />
    <button className="btn" disabled={busy || !ready} onClick={() => run(true)}>{tab === 'paste' ? 'Check addresses' : 'Check the file'}</button>
    <button className="btn btn-primary" disabled={busy || !rep || rep.added === 0} onClick={() => run(false)}>{rep ? (mode === 'confirm' ? `Invite ${plural(rep.added, 'person', 'people')}` : `Add ${plural(rep.added, 'person', 'people')}`) : 'Add'}</button></>}>
    <div className="modal-b nl-form">
      <div className="nl-span seg nl-imp-tabs" role="tablist" aria-label="How to add">
        <button role="tab" aria-selected={tab === 'paste'} className={tab === 'paste' ? 'on' : ''} onClick={() => { setTab('paste'); reset(); }}><Glyph n="tag" /> Paste or type addresses</button>
        <button role="tab" aria-selected={tab === 'csv'} className={tab === 'csv' ? 'on' : ''} onClick={() => { setTab('csv'); reset(); }}><Glyph n="file" /> Upload a CSV file</button>
      </div>
      {tab === 'paste' ? <label className="field nl-span"><span>Email addresses <em>one per line, or separated by commas · “Name &lt;email&gt;” works too</em></span>
        <textarea className="textarea nl-paste" rows={7} value={text} autoFocus spellCheck={false} placeholder={'amina@example.com\nJohn Smith <john@example.com>\nsara@example.com, youssef@example.com'} onChange={(e) => { setText(e.target.value); reset(); }} />
        <small>{text.trim() ? `${plural(found, 'address', 'addresses')} found` : 'Paste a list from a spreadsheet, an email or a sign-up sheet. Up to 5,000 at a time.'}</small></label>
        : <div className="nl-span nl-drop">
          <input id="nl-file" type="file" accept=".csv,text/csv" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; if (f.size > 2_000_000) { setErr('The file is too large (2 MB at most).'); return; } setFile(f.name); setCsv(await f.text()); reset(); }} />
          <label htmlFor="nl-file" className="btn"><Glyph n="file" />{file ? 'Choose another file' : 'Choose a CSV file'}</label>
          <span className="muted nl-grow">{file || 'Columns: email (required), name, language (en, fr, ar), tags (separate with |). Up to 5,000 people.'}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={downloadSample}><Glyph n="down" />Download a sample</button>
        </div>}
      <label className="field"><span>Language of their emails {tab === 'csv' ? <em>when the file has none</em> : null}</span><select className="select" value={lang} onChange={(e) => { setLang(e.target.value as Lang); reset(); }}>{LANGS.map(([l, x]) => <option key={l} value={l}>{x}</option>)}</select></label>
      <label className="field"><span>Tags for everyone <em>optional</em></span><input className="input" value={tags} onChange={(e) => { setTags(e.target.value); reset(); }} placeholder="bootcamp-2026" /></label>
      <div className="nl-span nl-choices" role="radiogroup" aria-label="How they agreed">
        <label className={`choice ${mode === 'confirm' ? 'on' : ''}`}><input type="radio" checked={mode === 'confirm'} onChange={() => { setMode('confirm'); reset(); }} /><span><b>Send each a confirmation email</b><small>Recommended. Only people who click the link join the list. Sent slowly, within the daily limit.</small></span></label>
        <label className={`choice ${mode === 'consented' ? 'on' : ''}`}><input type="radio" checked={mode === 'consented'} onChange={() => { setMode('consented'); reset(); }} /><span><b>They all already agreed</b><small>Only when you can show they asked for the newsletter, e.g. a signed sign-up sheet.</small></span></label>
      </div>
      {mode === 'consented' && <label className="field nl-span"><span>How did they agree?</span><input className="input" value={note} maxLength={300} onChange={(e) => { setNote(e.target.value); reset(); }} placeholder="Paper sign-up sheets from the 2026 bootcamp" /></label>}
      {rep && <div className="nl-span nl-imp-report" aria-live="polite">
        <div className="nl-imp-main"><b>{n(rep.added)}</b><span>{rep.added === 1 ? 'new person' : 'new people'} {mode === 'confirm' ? 'will get a confirmation email' : 'will be added'}</span>
          {rep.people.length > 0 && <small className="muted">{rep.people.map((p) => p.name ? `${p.name} <${p.email}>` : p.email).join(', ')}{rep.added > rep.people.length ? `, and ${n(rep.added - rep.people.length)} more` : ''}</small>}</div>
        <ul className="nl-imp-rest">
          {rep.existingByStatus.subscribed > 0 && <li><b>{n(rep.existingByStatus.subscribed)}</b> already subscribed: unchanged</li>}
          {rep.existingByStatus.unconfirmed > 0 && <li><b>{n(rep.existingByStatus.unconfirmed)}</b> already waiting to confirm: unchanged</li>}
          {rep.existingByStatus.bounced > 0 && <li><b>{n(rep.existingByStatus.bounced)}</b> bounced before: unchanged</li>}
          {rep.unsubscribed > 0 && <li><b>{n(rep.unsubscribed)}</b> unsubscribed: never added back (only they can re-subscribe)</li>}
          {rep.duplicates > 0 && <li><b>{n(rep.duplicates)}</b> repeated in the list: counted once</li>}
          {rep.invalidCount > 0 && <li className="bad"><b>{n(rep.invalidCount)}</b> not valid: {rep.invalid.slice(0, 4).map((x) => `“${x.value}”`).join(', ')}{rep.invalidCount > 4 ? '…' : ''}</li>}
          {rep.notAddresses.length > 0 && <li className="bad"><b>{n(rep.notAddresses.length)}</b> line(s) with no address: {rep.notAddresses.slice(0, 3).map((x) => `“${x}”`).join(', ')}</li>}
        </ul>
      </div>}
      {err && <p className="nl-err nl-span" role="alert">{err}</p>}
    </div>
  </Modal>;
}

function TagDialog({ ids, remove, known, onClose, onDone }: { ids: string[]; remove: boolean; known: string[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const [t, setT] = useState(''); const [err, setErr] = useState('');
  async function go() { try { const r = await post<{ changed: number }>('/mailing/subscribers/tags', { ids, [remove ? 'remove' : 'add']: [t.trim()] }); toast(`${plural(r.changed, 'person', 'people')} updated`); onDone(); onClose(); } catch (e) { setErr((e as Error).message); } }
  return <Modal title={remove ? 'Remove a tag' : 'Add a tag'} size="sm" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!t.trim()} onClick={go}>{remove ? 'Remove' : 'Add'}</button></>}>
    <div className="modal-b nl-form"><label className="field nl-span"><span>Tag for {plural(ids.length, 'person', 'people')}</span><input className="input" autoFocus list="nl-tags-k" value={t} onChange={(e) => setT(e.target.value)} placeholder="volunteers" /><datalist id="nl-tags-k">{known.map((k) => <option key={k} value={k} />)}</datalist></label>{err && <p className="nl-err nl-span">{err}</p>}</div>
  </Modal>;
}

function ConfirmMany({ kind, ids, onClose, onDone }: { kind: 'unsub' | 'delete'; ids: string[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try { if (kind === 'unsub') { const r = await post<{ changed: number }>('/mailing/subscribers/unsubscribe', { ids }); toast(`${plural(r.changed, 'person', 'people')} unsubscribed`); } else { const r = await post<{ deleted: number }>('/mailing/subscribers/delete', { ids }); toast(`${plural(r.deleted, 'person', 'people')} deleted`); } onDone(); onClose(); }
    catch (e) { toast((e as Error).message, true); setBusy(false); }
  }
  return <Modal title={kind === 'unsub' ? `Unsubscribe ${plural(ids.length, 'person', 'people')}?` : `Delete ${plural(ids.length, 'person', 'people')}?`} size="sm" onClose={onClose}
    footer={<><button className="btn" onClick={onClose}>Cancel</button><button className={`btn ${kind === 'delete' ? 'btn-danger' : 'btn-primary'}`} disabled={busy} onClick={go}>{kind === 'unsub' ? 'Unsubscribe' : 'Delete for good'}</button></>}>
    <div className="modal-b"><p>{kind === 'unsub' ? 'They won’t receive any more newsletters. Only they can subscribe again, from the website.' : 'Their address and consent record are erased. Use this for a deletion request; to stop emails, unsubscribe instead. This can’t be undone.'}</p></div>
  </Modal>;
}

// ================================================================ Campaigns list
type CStatus = Campaign['status'];
const C_TABS: [string, string][] = [['active', 'All'], ['draft', 'Drafts'], ['scheduled', 'Scheduled'], ['sending', 'Sending'], ['sent', 'Sent'], ['archived', 'Archived']];
const morocco = (local?: string | null) => (local ? new Date(`${local}:00Z`).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const canDelete = (c: Campaign) => c.status === 'draft' || c.status === 'cancelled' || (c.status === 'archived' && !c.startedAt);

function CampaignsTab() {
  const can = useCan(); const toast = useToast(); const me = useMe();
  const [st, set] = useUrlState({ cstatus: 'active', clang: '', csort: 'updated', cq: '' });
  const [qIn, setQIn] = useState(st.cq);
  useEffect(() => { const t = setTimeout(() => { if (qIn !== st.cq) set('cq', qIn); }, 250); return () => clearTimeout(t); }, [qIn]);
  const [data, setData] = useState<{ rows: Campaign[]; counts: Record<string, number> } | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [dialog, setDialog] = useState<null | { kind: 'preview' | 'rename' | 'delete' | 'bulk-delete'; c?: Campaign }>(null);
  const qs = new URLSearchParams({ status: st.cstatus === 'active' ? 'active' : st.cstatus, lang: st.clang, sort: st.csort, q: st.cq }).toString();
  const load = useCallback(() => api<NonNullable<typeof data>>(`/mailing/campaigns?${qs}`).then((d) => { setData(d); setSel((s) => new Set([...s].filter((id) => d.rows.some((r) => r.id === id)))); }).catch((e) => toast(e.message, true)), [qs]);
  useEffect(() => { load(); }, [load]);
  async function create() {
    setCreating(true);
    try { const c = await post<Campaign>('/mailing/campaigns', { title: `Newsletter · ${new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}` }); navigate(`/studio/mailing/campaigns/${c.id}`); }
    catch (e) { toast((e as Error).message, true); setCreating(false); }
  }
  const act = async (fn: () => Promise<unknown>, done: string) => { try { await fn(); toast(done); await load(); } catch (e) { toast((e as Error).message, true); } };
  const test = (c: Campaign) => act(() => post(`/mailing/campaigns/${c.id}/test`, { lang: 'en' }), `Test sent to ${me.user.email}`);
  const dup = (c: Campaign) => act(async () => { const d = await post<Campaign>(`/mailing/campaigns/${c.id}/duplicate`); navigate(`/studio/mailing/campaigns/${d.id}`); }, 'Duplicated as a new draft');
  const arch = (c: Campaign, on: boolean) => act(() => post(`/mailing/campaigns/${c.id}/${on ? 'archive' : 'unarchive'}`), on ? `“${c.title}” archived` : `“${c.title}” restored`);
  const open = (c: Campaign) => navigate(`/studio/mailing/campaigns/${c.id}`);
  function items(c: Campaign): MenuItem[] {
    const m = can('mailing.manage'), snd = can('mailing.send'), draft = c.status === 'draft', sentLike = c.status === 'sent' || c.status === 'cancelled' || c.status === 'sending' || (c.status === 'archived' && !!c.startedAt);
    const out: MenuItem[] = [];
    out.push({ label: draft && m ? 'Edit' : sentLike ? 'View report' : 'Open', icon: draft && m ? 'edit' : 'log', run: () => open(c) });
    out.push({ label: 'Preview', icon: 'eye', run: () => setDialog({ kind: 'preview', c }) });
    if (snd && c.versions.length) out.push({ label: 'Send a test to me', icon: 'send', hint: me.user.email, run: () => test(c) });
    if (snd && draft) out.push({ label: 'Send or schedule…', icon: 'calendar', run: () => navigate(`/studio/mailing/campaigns/${c.id}?send=1`) });
    if (m) out.push({ label: sentLike ? 'Duplicate as a new draft' : 'Duplicate', icon: 'plus', run: () => dup(c), sep: true });
    if (m) out.push({ label: 'Rename', icon: 'edit', run: () => setDialog({ kind: 'rename', c }) });
    if (m && sentLike && c.stats.total) out.push({ label: 'Export results (CSV)', icon: 'upload', hint: 'per recipient · logged', run: () => { location.href = `/studio/api/mailing/campaigns/${c.id}/results.csv`; } });
    if (m && c.status !== 'archived' && c.status !== 'scheduled' && c.status !== 'sending') out.push({ label: 'Archive', icon: 'folder', run: () => arch(c, true), sep: true });
    if (m && c.status === 'archived') out.push({ label: 'Restore from archive', icon: 'undo', run: () => arch(c, false), sep: true });
    if (m && canDelete(c)) out.push({ label: 'Delete', icon: 'x', danger: true, run: () => setDialog({ kind: 'delete', c }) });
    return out;
  }
  if (!data) return <div className="card"><Loading /></div>;
  const rows = data.rows, picked = rows.filter((r) => sel.has(r.id));
  const allSel = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const filtered = !!(st.cq || st.clang || st.cstatus !== 'active');
  const bulk = (action: 'archive' | 'unarchive' | 'duplicate') => act(async () => { const r = await post<{ done: number; skipped: { title: string; why: string }[] }>('/mailing/campaigns/bulk', { ids: [...sel], action }); setSel(new Set()); if (r.skipped.length) toast(`${r.skipped.length} skipped: ${r.skipped[0].title} (${r.skipped[0].why})`, true); },
    action === 'duplicate' ? 'Duplicated as new drafts' : action === 'archive' ? 'Archived' : 'Restored');
  return <div className="nl-stack">
    <div className="nl-actions">
      <div className="seg nl-status" role="tablist" aria-label="Status">
        {C_TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={st.cstatus === k} className={st.cstatus === k ? 'on' : ''} onClick={() => { set('cstatus', k); setSel(new Set()); }}>{l} <em>{n(data.counts[k] ?? 0)}</em></button>)}
      </div>
      <span className="nl-grow" />
      {can('mailing.manage') && <button className="btn btn-primary" disabled={creating} onClick={create}><Icon n="plus" />New campaign</button>}
    </div>
    <section className="card">
      <div className="card-h nl-filters">
        <label className="search nl-search"><Icon n="search" /><span className="sr-only">Search campaigns</span><input className="input" placeholder="Search name or subject" value={qIn} onChange={(e) => setQIn(e.target.value)} />{qIn && <button type="button" className="dt-clear" onClick={() => setQIn('')} aria-label="Clear search">×</button>}</label>
        <select className="select" aria-label="Language" value={st.clang} onChange={(e) => set('clang', e.target.value)}><option value="">All languages</option>{LANGS.map(([l, x]) => <option key={l} value={l}>Written in {x}</option>)}</select>
        <select className="select" aria-label="Sort" value={st.csort} onChange={(e) => set('csort', e.target.value)}><option value="updated">Last edited</option><option value="sent">Send date</option><option value="newest">Newest first</option><option value="title">Name A–Z</option></select>
      </div>
      {sel.size > 0 && can('mailing.manage') && <div className="nl-bulk" role="region" aria-label="Selection">
        <b>{plural(sel.size, 'campaign')} selected</b>
        <button className="btn btn-sm" onClick={() => bulk('duplicate')}>Duplicate</button>
        {picked.some((c) => c.status !== 'archived') && <button className="btn btn-sm" onClick={() => bulk('archive')}>Archive</button>}
        {picked.some((c) => c.status === 'archived') && <button className="btn btn-sm" onClick={() => bulk('unarchive')}>Restore</button>}
        <button className="btn btn-sm btn-danger" disabled={!picked.some(canDelete)} title={picked.some(canDelete) ? undefined : 'Only drafts can be deleted'} onClick={() => setDialog({ kind: 'bulk-delete' })}>Delete drafts{picked.some(canDelete) ? ` (${picked.filter(canDelete).length})` : ''}</button>
        <button className="btn btn-sm btn-ghost" onClick={() => setSel(new Set())}>Clear</button>
      </div>}
      {rows.length === 0
        ? <EmptyState icon="send" text={filtered ? 'No campaign matches' : 'No campaigns yet'} sub={filtered ? undefined : 'A campaign is one newsletter: written in English, optionally French and Arabic, sent to the people you choose.'}
          onClear={filtered ? () => { setQIn(''); set('cq', ''); set('clang', ''); set('cstatus', 'active'); } : undefined} action={!filtered && can('mailing.manage') ? <button className="btn btn-sm btn-primary" onClick={create}>New campaign</button> : undefined} />
        : <div className="nl-table-wrap"><table className="table nl-table nl-camps">
          <thead><tr>
            {can('mailing.manage') && <th className="nl-ck"><input type="checkbox" aria-label="Select all" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(rows.map((r) => r.id)))} /></th>}
            <th>Campaign</th><th>Status</th><th className="nl-hide-s">Languages</th><th className="num nl-hide-s">Audience</th><th className="nl-hide-s">When</th><th className="nl-hide-s">Delivery</th><th className="nl-row-actions"><span className="sr-only">Actions</span></th>
          </tr></thead>
          <tbody>{rows.map((c) => { const s = c.stats; const pct = s.total ? Math.round((s.sent / s.total) * 100) : 0; return <tr key={c.id} className={sel.has(c.id) ? 'sel' : ''}>
            {can('mailing.manage') && <td className="nl-ck"><input type="checkbox" aria-label={`Select ${c.title}`} checked={sel.has(c.id)} onChange={() => setSel((x) => { const y = new Set(x); if (y.has(c.id)) y.delete(c.id); else y.add(c.id); return y; })} /></td>}
            <td className="nl-ccell"><button className="nl-link" onClick={() => open(c)}><b>{c.title}</b><small dir="auto">{c.subject || <span className="muted">No subject yet</span>}</small></button></td>
            <td><span className={`nl-st c-${c.status}`}>{C_LABEL[c.status]}</span></td>
            <td className="nl-hide-s">{c.versions.length ? c.versions.map((v) => <span key={v} className="nl-lang-tag">{LANG_SHORT[v]}</span>) : <span className="muted">—</span>}</td>
            <td className="num nl-hide-s" title={c.status === 'draft' || c.status === 'scheduled' ? 'Subscribed people matching the audience now' : 'People it was sent to'}>{c.audienceSize ? n(c.audienceSize) : '—'}</td>
            <td className="nl-hide-s nl-when">{c.status === 'scheduled' && c.scheduledLocal ? <><b>Scheduled</b><small>{morocco(c.scheduledLocal)} (Morocco)</small></>
              : c.finishedAt ? <><b>{c.status === 'cancelled' ? 'Stopped' : 'Sent'}</b><small title={fmtDate(c.finishedAt)}>{fmtDate(c.finishedAt)}</small></>
              : c.startedAt ? <><b>Started</b><small>{fmtDate(c.startedAt)}</small></> : <><b>Edited</b><small>{ago(c.updatedAt)}</small></>}</td>
            <td className="nl-hide-s nl-deliv">{s.total ? <><span className="nl-progress" title={`${s.sent} of ${s.total} delivered`}><i style={{ width: `${pct}%` }} /></span>
              <small><b>{n(s.sent)}</b>/{n(s.total)} delivered{s.failed ? <> · <span className="bad">{n(s.failed)} failed</span></> : null}{s.bounced ? ` · ${n(s.bounced)} bounced` : ''}{c.report?.unsubscribes ? ` · ${n(c.report.unsubscribes)} unsubscribed` : ''}</small></> : <span className="muted">Not sent</span>}</td>
            <td className="nl-row-actions"><span className="nl-quick">
              <button className="btn btn-ghost icon-btn btn-sm" title="Preview" aria-label={`Preview ${c.title}`} onClick={() => setDialog({ kind: 'preview', c })}><Icon n="eye" /></button>
              {c.status === 'draft' && can('mailing.manage') && <button className="btn btn-ghost icon-btn btn-sm" title="Edit" aria-label={`Edit ${c.title}`} onClick={() => open(c)}><Icon n="edit" /></button>}
              {c.status !== 'draft' && <button className="btn btn-ghost icon-btn btn-sm" title="View report" aria-label={`Report of ${c.title}`} onClick={() => open(c)}><Icon n="log" /></button>}
            </span><MoreMenu items={items(c)} label={`Actions for ${c.title}`} /></td>
          </tr>; })}</tbody>
        </table></div>}
      <p className="muted nl-note nl-pad">Delivered = accepted by the email server. Opens and clicks aren’t tracked, to respect readers’ privacy.</p>
    </section>
    {dialog?.kind === 'preview' && dialog.c && <PreviewDialog c={dialog.c} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'rename' && dialog.c && <RenameDialog c={dialog.c} onClose={() => setDialog(null)} onDone={load} />}
    {dialog?.kind === 'delete' && dialog.c && <Modal title="Delete this draft?" size="sm" onClose={() => setDialog(null)} footer={<><button className="btn" onClick={() => setDialog(null)}>Cancel</button>
      <button className="btn btn-danger" onClick={() => { const c = dialog.c!; setDialog(null); act(() => del(`/mailing/campaigns/${c.id}`), `“${c.title}” deleted`); }}>Delete</button></>}>
      <div className="modal-b"><p>“{dialog.c.title}” and its text in every language will be deleted. This can’t be undone.</p></div></Modal>}
    {dialog?.kind === 'bulk-delete' && <Modal title={`Delete ${plural(picked.filter(canDelete).length, 'draft')}?`} size="sm" onClose={() => setDialog(null)} footer={<><button className="btn" onClick={() => setDialog(null)}>Cancel</button>
      <button className="btn btn-danger" onClick={() => { const ids = picked.filter(canDelete).map((c) => c.id); setDialog(null); act(async () => { await post('/mailing/campaigns/bulk', { ids, action: 'delete' }); setSel(new Set()); }, 'Deleted'); }}>Delete</button></>}>
      <div className="modal-b"><p>{picked.filter(canDelete).map((c) => `“${c.title}”`).join(', ')} will be deleted. This can’t be undone.{picked.some((c) => !canDelete(c)) ? ' Sent campaigns in the selection are kept: archive them instead.' : ''}</p></div></Modal>}
  </div>;
}

function PreviewDialog({ c, onClose }: { c: Campaign; onClose: () => void }) {
  const [lang, setLang] = useState<Lang>(c.versions[0] ?? 'en');
  const [device, setDevice] = useState<'desktop' | 'phone'>('desktop');
  const [pv, setPv] = useState<{ html: string; subject: string; lang: Lang; empty: boolean } | null>(null);
  useEffect(() => { setPv(null); api<typeof pv>(`/mailing/campaigns/${c.id}/preview?lang=${lang}`).then(setPv).catch(() => undefined); }, [lang]);
  return <Modal title={c.title} wide onClose={onClose} footer={<><span className="muted">Subject: <b dir="auto">{pv?.subject || '—'}</b></span><span style={{ flex: 1 }} /><Link to={`/studio/mailing/campaigns/${c.id}`} className="btn">{c.status === 'draft' ? 'Edit' : 'Open'}</Link><button className="btn btn-primary" onClick={onClose}>Close</button></>}>
    <div className="nl-pvd">
      <div className="nl-pvd-bar">
        <div className="seg" role="group" aria-label="Device"><button className={device === 'desktop' ? 'on' : ''} onClick={() => setDevice('desktop')}><Icon n="monitor" /> Desktop</button><button className={device === 'phone' ? 'on' : ''} onClick={() => setDevice('phone')}>Phone</button></div>
        <div className="seg" role="group" aria-label="Language">{LANGS.map(([l]) => <button key={l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>{LANG_SHORT[l]}{!c.versions.includes(l) ? '*' : ''}</button>)}</div>
        {pv && pv.lang !== lang && !pv.empty && <small className="muted">* No {LANGS.find((x) => x[0] === lang)![1]} version: these readers get English</small>}
      </div>
      <div className={`nl-pv-stage ${device}`}>{!pv ? <div className="skeleton" style={{ height: 200, width: '100%' }} /> : pv.empty ? <EmptyState icon="mail" text="Nothing to preview yet" /> : <iframe title="Email preview" sandbox="allow-same-origin" srcDoc={pv.html} />}</div>
    </div>
  </Modal>;
}
function RenameDialog({ c, onClose, onDone }: { c: Campaign; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const [t, setT] = useState(c.title); const [err, setErr] = useState('');
  async function go() { try { await patch(`/mailing/campaigns/${c.id}`, { title: t }); toast('Renamed'); onDone(); onClose(); } catch (e) { setErr((e as Error).message); } }
  return <Modal title="Rename campaign" size="sm" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!t.trim()} onClick={go}>Rename</button></>}>
    <div className="modal-b nl-form"><label className="field nl-span"><span>Name <em>only your team sees it</em></span><input className="input" autoFocus value={t} maxLength={120} onChange={(e) => setT(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') go(); }} /></label>{err && <p className="nl-err nl-span">{err}</p>}</div>
  </Modal>;
}

// ================================================================ Campaign editor: pages/MailingEditor.tsx

function Delivery({ c, onChange }: { c: Campaign; onChange: () => void }) {
  const can = useCan(); const toast = useToast();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [r, setR] = useState<{ rows: { id: string; email: string; lang: string; status: string; attempts: number; lastError: string | null; bounced: boolean; sentAt: string | null }[]; total: number; pageSize: number } | null>(null);
  useEffect(() => { api<typeof r>(`/mailing/campaigns/${c.id}/recipients?status=${status}&page=${page}`).then(setR).catch(() => undefined); }, [c.id, status, page, c.stats.sent, c.stats.failed]);
  const s = c.stats, pct = s.total ? Math.round((s.sent / s.total) * 100) : 0;
  return <section className="card nl-delivery">
    <div className="card-h"><h2 className="nl-h2">Delivery</h2>
      <span className="muted">{c.startedAt ? `Started ${fmtDate(c.startedAt)}` : ''}{c.finishedAt ? ` · finished ${fmtDate(c.finishedAt)}` : ''}</span>
      <span className="nl-grow" />
      {can('mailing.manage') && s.total > 0 && <a className="btn btn-sm" href={`/studio/api/mailing/campaigns/${c.id}/results.csv`} download title="One row per recipient. Logged."><Glyph n="down" />Export results</a>}
      {can('mailing.send') && s.failed - s.bounced > 0 && <button className="btn btn-sm" onClick={async () => { try { const x = await post<{ retried: number }>(`/mailing/campaigns/${c.id}/retry`); toast(`Retrying ${x.retried}`); onChange(); } catch (e) { toast((e as Error).message, true); } }}><Glyph n="retry" />Retry failed</button>}
    </div>
    <div className="card-b">
      <div className="nl-bar" aria-label={`${pct}% sent`}><i style={{ width: `${pct}%` }} /></div>
      <div className="nl-dstats">
        {([['', 'All', s.total], ['sent', 'Sent', s.sent], ['queued', 'Waiting', s.queued + s.sending], ['failed', 'Failed', s.failed], ['skipped', 'Skipped', s.skipped], ['cancelled', 'Cancelled', s.cancelled]] as [string, string, number][]).map(([k, l, x]) =>
          <button key={k || 'all'} className={status === k ? 'on' : ''} onClick={() => { setStatus(k); setPage(1); }}><b>{n(x)}</b><span>{l}</span></button>)}
      </div>
      <p className="muted nl-note">“Sent” means our email server accepted the message. Skipped: people who unsubscribed or bounced after the campaign started. No open or click tracking.</p>
    </div>
    {r && r.rows.length > 0 && <div className="nl-table-wrap"><table className="table nl-table">
      <thead><tr><th>Email</th><th>Language</th><th>Status</th><th className="nl-hide-s">When</th></tr></thead>
      <tbody>{r.rows.map((x) => <tr key={x.id}><td>{x.email}</td><td><span className="nl-lang-tag">{LANG_SHORT[x.lang] ?? x.lang}</span></td>
        <td><span className={`nl-st m-${x.status}`}>{x.bounced ? 'bounced' : x.status}</span>{x.lastError && <small className="nl-err nl-note-block">{x.lastError}</small>}</td>
        <td className="nl-hide-s muted">{x.sentAt ? fmtDate(x.sentAt) : x.attempts ? `${x.attempts} attempt(s)` : '—'}</td></tr>)}</tbody>
    </table></div>}
    {r && r.total > r.pageSize && <div className="nl-pager"><span className="muted">{n((page - 1) * r.pageSize + 1)}–{n(Math.min(r.total, page * r.pageSize))} of {n(r.total)}</span>
      <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><button className="btn btn-sm" disabled={page * r.pageSize >= r.total} onClick={() => setPage(page + 1)}>Next</button></div>}
  </section>;
}
