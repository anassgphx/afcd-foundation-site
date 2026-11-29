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

type Lang = 'en' | 'fr' | 'ar';
type SubStatus = 'unconfirmed' | 'subscribed' | 'unsubscribed' | 'bounced';
const LANGS: [Lang, string][] = [['en', 'English'], ['fr', 'French'], ['ar', 'Arabic']];
const LANG_SHORT: Record<string, string> = { en: 'EN', fr: 'FR', ar: 'AR' };
const SUB_LABEL: Record<SubStatus, string> = { subscribed: 'Subscribed', unconfirmed: 'Awaiting confirmation', unsubscribed: 'Unsubscribed', bounced: 'Bounced' };
const CONSENT_LABEL: Record<string, string> = {
  double_opt_in: 'Confirmed by email (double opt-in)', legacy_single_opt_in: 'Signed up on the website before confirmation emails',
  staff_added: 'Added by a teammate who says they agreed', import: 'Imported by a teammate who says they agreed',
};
type Facets = { statuses: Record<SubStatus, number>; langs: Record<Lang, number>; sources: { source: string; n: number }[]; tags: { tag: string; n: number }[] };
type Sub = { id: string; email: string; name: string; status: SubStatus; lang: Lang; tags: string[]; source: string; consent: Record<string, string | null> | null; consentAt: string; confirmedAt: string | null; confirmSentAt: string | null; unsubscribedAt: string | null; unsubscribeReason: string | null; bouncedAt: string | null; lastError: string | null; createdAt: string };
type Stats = { total: number; queued: number; sending: number; sent: number; failed: number; skipped: number; cancelled: number; bounced: number };
type Version = { subject: string; preheader: string; heading: string; body: string; buttonLabel: string; buttonUrl: string };
type Campaign = { id: string; title: string; status: 'draft' | 'scheduled' | 'sending' | 'sent' | 'cancelled'; content: Partial<Record<Lang, Version>>; audience: { langs: Lang[]; tags: string[] }; scheduledAt: string | null; startedAt: string | null; finishedAt: string | null; updatedAt: string; versions: Lang[]; problems: string[]; stats: Stats; audienceCount?: { total: number; byLang: Record<Lang, number> } };
type Queue = { queued: number; failedThisWeek: number; sentLast24h: number; pace: { perMinute: number; perDay: number }; mailReady: boolean; etaMinutes: number };
type Overview = { facets: Facets; growth: { week: string; joined: number; left: number }[]; queue: Queue; campaigns: (Pick<Campaign, 'id' | 'title' | 'status' | 'scheduledAt' | 'startedAt' | 'finishedAt' | 'updatedAt' | 'versions'> & { stats: Stats | null })[] };

const C_LABEL: Record<Campaign['status'], string> = { draft: 'Draft', scheduled: 'Scheduled', sending: 'Sending', sent: 'Sent', cancelled: 'Stopped' };
const n = (x: number) => x.toLocaleString('en-GB');
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;
const sourceLabel = (s: string) => (s === 'studio' ? 'Added in Studio' : s === 'import' ? 'Imported' : s ? `Website · ${s.replace(/^\/(fr|ar)\//, '$1 · ').replace(/\.html$/, '').replace(/^\//, '') || 'home'}` : '—');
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
  if (m) return <CampaignEditor id={m[1]} />;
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
function OverviewTab() {
  const toast = useToast();
  const [o, setO] = useState<Overview | null>(null);
  useEffect(() => { api<Overview>('/mailing/overview').then(setO).catch((e) => toast(e.message, true)); }, []);
  if (!o) return <div className="card"><Loading /></div>;
  const f = o.facets, total = Object.values(f.statuses).reduce((a, b) => a + b, 0);
  const joined = o.growth.reduce((a, g) => a + g.joined, 0), left = o.growth.reduce((a, g) => a + g.left, 0);
  const max = Math.max(1, ...o.growth.map((g) => Math.max(g.joined, g.left)));
  const subs = f.statuses.subscribed;
  return <div className="nl-stack">
    <MailNotice q={o.queue} />
    <div className="kpis nl-kpis">
      <Link to="/studio/mailing/subscribers?status=subscribed" className="kpi nl-kpi-main"><span>Subscribed</span><b>{n(subs)}</b><small>{total ? `of ${plural(total, 'address', 'addresses')} on file` : 'Nobody yet'}</small></Link>
      <Link to="/studio/mailing/subscribers?status=unconfirmed" className="kpi"><span>Awaiting confirmation</span><b>{n(f.statuses.unconfirmed)}</b><small>Deleted after 30 days if not confirmed</small></Link>
      <Link to="/studio/mailing/subscribers?status=unsubscribed" className="kpi"><span>Unsubscribed</span><b>{n(f.statuses.unsubscribed)}</b><small>Never emailed again</small></Link>
      <Link to="/studio/mailing/subscribers?status=bounced" className="kpi"><span>Bounced</span><b>{n(f.statuses.bounced)}</b><small>Addresses the mail server refused</small></Link>
    </div>
    <div className="nl-grid">
      <section className="card">
        <div className="card-h"><h2 className="nl-h2">Growth</h2><span className="muted">Last 12 weeks · <b className="nl-up">+{n(joined)}</b> confirmed · <b className="nl-down">−{n(left)}</b> left</span></div>
        <div className="card-b">
          {joined + left === 0 ? <p className="muted nl-empty-line">No confirmations or unsubscribes in the last 12 weeks.</p> : null}
          <div className="nl-chart" role="img" aria-label={`Weekly confirmations and unsubscribes over 12 weeks: ${n(joined)} confirmed, ${n(left)} left`}>
            {o.growth.map((g) => <div key={g.week} className="nl-col" title={`Week of ${new Date(g.week).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}: +${g.joined} / −${g.left}`}>
              <div className="nl-bars"><i className="j" style={{ height: `${(g.joined / max) * 100}%` }} /><i className="l" style={{ height: `${(g.left / max) * 100}%` }} /></div>
              <small>{new Date(g.week).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</small>
            </div>)}
          </div>
          <div className="nl-legend"><span><i className="j" />Confirmed</span><span><i className="l" />Unsubscribed</span></div>
        </div>
      </section>
      <section className="card">
        <div className="card-h"><h2 className="nl-h2">Languages</h2><span className="muted">Subscribed people</span></div>
        <div className="card-b nl-langs">
          {LANGS.map(([l, label]) => { const v = f.langs[l]; return <div key={l} className="nl-lang"><span>{label}</span><div className="nl-meter"><i style={{ width: `${subs ? (v / subs) * 100 : 0}%` }} /></div><b>{n(v)}</b></div>; })}
        </div>
        <div className="card-h nl-sub-h"><h2 className="nl-h2">Sending</h2><span className={`nl-pill ${o.queue.mailReady ? 'ok' : 'warn'}`}>{o.queue.mailReady ? 'Email ready' : 'Not set up'}</span></div>
        <div className="card-b nl-facts">
          <div><span>Waiting in the queue</span><b>{n(o.queue.queued)}</b></div>
          <div><span>Sent in the last 24 h</span><b>{n(o.queue.sentLast24h)} / {n(o.queue.pace.perDay)}</b></div>
          <div><span>Pace</span><b>{o.queue.pace.perMinute} a minute</b></div>
          {o.queue.queued > 0 && <div><span>Queue done in about</span><b>{eta(o.queue.etaMinutes)}</b></div>}
          <p className="muted">The daily limit counts every email Studio sends, and stays under Gmail’s limit.</p>
        </div>
      </section>
    </div>
    <section className="card">
      <div className="card-h"><h2 className="nl-h2">Recent campaigns</h2><Link to="/studio/mailing/campaigns" className="btn btn-sm btn-ghost">All campaigns</Link></div>
      {o.campaigns.length ? <ul className="nl-recent">{o.campaigns.map((c) => <li key={c.id}><Link to={`/studio/mailing/campaigns/${c.id}`}>
        <span className={`nl-st c-${c.status}`}>{C_LABEL[c.status]}</span><b>{c.title}</b>
        <span className="muted">{c.versions.map((v) => LANG_SHORT[v]).join(' · ') || 'No text yet'}</span>
        <span className="nl-r muted">{c.stats?.total ? `${n(c.stats.sent)} of ${n(c.stats.total)} sent` : c.status === 'scheduled' && c.scheduledAt ? `Scheduled ${fmtDate(c.scheduledAt)}` : `Edited ${ago(c.updatedAt)}`}</span>
      </Link></li>)}</ul>
        : <EmptyState icon="send" text="No campaigns yet" sub="Write your first newsletter in English, then add French and Arabic if you like." action={<Link to="/studio/mailing/campaigns" className="btn btn-sm">Go to campaigns</Link>} />}
    </section>
  </div>;
}

// ================================================================ Subscribers
function SubscribersTab() {
  const can = useCan(); const toast = useToast();
  const [st, set] = useUrlState({ status: '', lang: '', source: '', tag: '', q: '', sort: 'newest', page: '1' });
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
  const filtered = !!(st.status || st.lang || st.source || st.tag || st.q);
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
        <a className="btn" href={exportHref} download><Glyph n="down" />Export</a>
        <button className="btn" onClick={() => setDialog('import')}><Glyph n="file" />Import CSV</button>
        <button className="btn btn-primary" onClick={() => setDialog('add')}><Icon n="plus" />Add person</button>
      </>}
    </div>
    <section className="card">
      <div className="card-h nl-filters">
        <label className="search nl-search"><Icon n="search" /><span className="sr-only">Search subscribers</span><input className="input" placeholder="Search email or name" value={qIn} onChange={(e) => setQIn(e.target.value)} />{qIn && <button type="button" className="dt-clear" onClick={() => setQIn('')} aria-label="Clear search">×</button>}</label>
        <select className="select" aria-label="Language" value={st.lang} onChange={(e) => choose('lang', e.target.value)}><option value="">All languages</option>{LANGS.map(([l, x]) => <option key={l} value={l}>{x}</option>)}</select>
        <select className="select" aria-label="Source" value={st.source} onChange={(e) => choose('source', e.target.value)}>
          <option value="">All sources</option><option value="website">Website (any page)</option>
          {f.sources.filter((s) => s.source).map((s) => <option key={s.source} value={s.source}>{sourceLabel(s.source)} ({s.n})</option>)}
        </select>
        <select className="select" aria-label="Tag" value={st.tag} onChange={(e) => choose('tag', e.target.value)}><option value="">All tags</option>{f.tags.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.n})</option>)}</select>
        <select className="select" aria-label="Sort" value={st.sort} onChange={(e) => choose('sort', e.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="email">Email A–Z</option></select>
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
        ? <EmptyState icon="mail" text={filtered ? 'Nobody matches these filters' : 'No subscribers yet'} sub={filtered ? undefined : 'People appear here when they sign up with the newsletter form at the bottom of every page of the website.'} onClear={filtered ? () => { ['status', 'lang', 'source', 'tag', 'q'].forEach((k) => set(k, '')); setQIn(''); set('page', '1'); } : undefined} />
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

type ImportReport = { rows: number; added: number; invalid: { row: number; value: string }[]; invalidCount: number; duplicates: number; existing: number; unsubscribed: number; dryRun: boolean; mode: string };
function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [csv, setCsv] = useState(''); const [file, setFile] = useState('');
  const [mode, setMode] = useState<'confirm' | 'consented'>('confirm'); const [note, setNote] = useState(''); const [lang, setLang] = useState<Lang>('en'); const [tags, setTags] = useState('');
  const [rep, setRep] = useState<ImportReport | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const body = (dryRun: boolean) => ({ csv, mode, note: mode === 'consented' ? note : '', lang, tags: tags.split(',').map((t) => t.trim()).filter(Boolean), dryRun });
  async function run(dryRun: boolean) {
    setBusy(true); setErr('');
    try { const r = await post<ImportReport>('/mailing/import', body(dryRun)); setRep(r); if (!dryRun) { toast(`Imported ${plural(r.added, 'person', 'people')}`); onDone(); onClose(); } }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title="Import people from a CSV file" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><span style={{ flex: 1 }} />
    <button className="btn" disabled={busy || !csv} onClick={() => run(true)}>Check the file</button>
    <button className="btn btn-primary" disabled={busy || !rep || rep.added === 0} onClick={() => run(false)}>{rep ? `Import ${plural(rep.added, 'person', 'people')}` : 'Import'}</button></>}>
    <div className="modal-b nl-form">
      <div className="nl-span nl-drop">
        <input id="nl-file" type="file" accept=".csv,text/csv" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; if (f.size > 2_000_000) { setErr('The file is too large (2 MB at most).'); return; } setFile(f.name); setCsv(await f.text()); setRep(null); }} />
        <label htmlFor="nl-file" className="btn"><Glyph n="file" />{file ? 'Choose another file' : 'Choose a CSV file'}</label>
        <span className="muted">{file || 'A column named “email”; optional “name”, “language” (en, fr, ar) and “tags”. Up to 5,000 people.'}</span>
      </div>
      <label className="field"><span>Language when the file has none</span><select className="select" value={lang} onChange={(e) => { setLang(e.target.value as Lang); setRep(null); }}>{LANGS.map(([l, x]) => <option key={l} value={l}>{x}</option>)}</select></label>
      <label className="field"><span>Tags for everyone <em>optional</em></span><input className="input" value={tags} onChange={(e) => { setTags(e.target.value); setRep(null); }} placeholder="event-2026" /></label>
      <div className="nl-span nl-choices" role="radiogroup" aria-label="How they agreed">
        <label className={`choice ${mode === 'confirm' ? 'on' : ''}`}><input type="radio" checked={mode === 'confirm'} onChange={() => { setMode('confirm'); setRep(null); }} /><span><b>Send each a confirmation email</b><small>Only people who click join the list. Sent slowly, within the daily limit.</small></span></label>
        <label className={`choice ${mode === 'consented' ? 'on' : ''}`}><input type="radio" checked={mode === 'consented'} onChange={() => { setMode('consented'); setRep(null); }} /><span><b>They all already agreed</b><small>Only when you can show they asked to receive the newsletter.</small></span></label>
      </div>
      {mode === 'consented' && <label className="field nl-span"><span>How did they agree?</span><input className="input" value={note} maxLength={300} onChange={(e) => { setNote(e.target.value); setRep(null); }} placeholder="Paper sign-up sheets from the 2026 bootcamp" /></label>}
      {rep && <div className="nl-span nl-report" aria-live="polite">
        <div><b>{n(rep.added)}</b><span>will be added</span></div><div><b>{n(rep.existing)}</b><span>already on the list (unchanged)</span></div>
        <div><b>{n(rep.unsubscribed)}</b><span>unsubscribed (never added back)</span></div><div><b>{n(rep.invalidCount + rep.duplicates)}</b><span>invalid or repeated</span></div>
        {rep.invalid.length > 0 && <p className="muted">Invalid: {rep.invalid.slice(0, 5).map((x) => `row ${x.row} “${x.value}”`).join(', ')}{rep.invalidCount > 5 ? '…' : ''}</p>}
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
function CampaignsTab() {
  const can = useCan(); const toast = useToast();
  const [rows, setRows] = useState<Campaign[] | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => { api<Campaign[]>('/mailing/campaigns').then(setRows).catch((e) => toast(e.message, true)); }, []);
  async function create() {
    setCreating(true);
    try { const c = await post<Campaign>('/mailing/campaigns', { title: `Newsletter · ${new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}` }); navigate(`/studio/mailing/campaigns/${c.id}`); }
    catch (e) { toast((e as Error).message, true); setCreating(false); }
  }
  if (!rows) return <div className="card"><Loading /></div>;
  return <div className="nl-stack">
    <div className="nl-actions"><span className="muted">{plural(rows.length, 'campaign')}</span><span className="nl-grow" />{can('mailing.manage') && <button className="btn btn-primary" disabled={creating} onClick={create}><Icon n="plus" />New campaign</button>}</div>
    <section className="card">
      {rows.length === 0 ? <EmptyState icon="send" text="No campaigns yet" sub="A campaign is one newsletter: written in English, optionally in French and Arabic, and sent to the people you choose." action={can('mailing.manage') ? <button className="btn btn-sm btn-primary" onClick={create}>New campaign</button> : undefined} />
        : <ul className="nl-recent nl-campaigns">{rows.map((c) => <li key={c.id}><Link to={`/studio/mailing/campaigns/${c.id}`}>
          <span className={`nl-st c-${c.status}`}>{C_LABEL[c.status]}</span>
          <b>{c.title}<small className="muted">{c.content.en?.subject || 'No subject yet'}</small></b>
          <span className="muted nl-hide-s">{c.versions.map((v) => LANG_SHORT[v]).join(' · ') || '—'}</span>
          {c.stats.total ? <span className="nl-progress" title={`${c.stats.sent} sent of ${c.stats.total}`}><i style={{ width: `${(c.stats.sent / c.stats.total) * 100}%` }} /></span> : <span className="nl-hide-s" />}
          <span className="nl-r muted">{c.stats.total ? `${n(c.stats.sent)} / ${n(c.stats.total)} sent${c.stats.failed ? ` · ${n(c.stats.failed)} failed` : ''}` : c.status === 'scheduled' && c.scheduledAt ? `Scheduled ${fmtDate(c.scheduledAt)}` : `Edited ${ago(c.updatedAt)}`}</span>
        </Link></li>)}</ul>}
    </section>
  </div>;
}

// ================================================================ Campaign editor
const EMPTY: Version = { subject: '', preheader: '', heading: '', body: '', buttonLabel: '', buttonUrl: '' };
function CampaignEditor({ id }: { id: string }) {
  const can = useCan(); const toast = useToast(); const me = useMe();
  const [c, setC] = useState<Campaign | null>(null);
  const [draft, setDraft] = useState<{ title: string; content: Partial<Record<Lang, Version>>; audience: { langs: Lang[]; tags: string[] } } | null>(null);
  const [lang, setLang] = useState<Lang>('en');
  const [saved, setSaved] = useState<'saved' | 'saving' | 'dirty' | 'error'>('saved');
  const [tags, setTags] = useState<string[]>([]);
  const [count, setCount] = useState<{ total: number; byLang: Record<Lang, number> } | null>(null);
  const [dialog, setDialog] = useState<null | 'send' | 'stop' | 'delete'>(null);
  const [mail, setMail] = useState<Queue | null>(null);
  const [pvKey, setPvKey] = useState(0);
  const load = useCallback(() => api<Campaign>(`/mailing/campaigns/${id}`).then((x) => { setC(x); setDraft({ title: x.title, content: x.content, audience: x.audience }); setCount(x.audienceCount ?? null); setPvKey((k) => k + 1); }).catch((e) => toast(e.message, true)), [id]);
  useEffect(() => { load(); api<Overview>('/mailing/overview').then((o) => { setTags(o.facets.tags.map((t) => t.tag)); setMail(o.queue); }).catch(() => undefined); }, [load]);
  const editable = c?.status === 'draft' && can('mailing.manage');

  // autosave (drafts only), then refresh the preview and the audience count
  const first = useRef(true);
  useEffect(() => {
    if (!draft || !editable) return;
    if (first.current) { first.current = false; return; }
    setSaved('dirty');
    const t = setTimeout(async () => {
      setSaved('saving');
      try { const x = await put<Campaign>(`/mailing/campaigns/${id}`, draft); setC((p) => ({ ...p!, ...x, audienceCount: p?.audienceCount })); setSaved('saved'); setPvKey((k) => k + 1); }
      catch (e) { setSaved('error'); toast((e as Error).message, true); }
    }, 700);
    return () => clearTimeout(t);
  }, [draft]);
  useEffect(() => { if (draft) post('/mailing/audience', draft.audience).then(setCount).catch(() => undefined); }, [JSON.stringify(draft?.audience)]);
  // a sending campaign: refresh its numbers every few seconds
  useEffect(() => { if (c?.status !== 'sending') return; const t = setInterval(load, 5000); return () => clearInterval(t); }, [c?.status, load]);

  if (!c || !draft) return <div className="card"><Loading /></div>;
  const v = { ...EMPTY, ...(draft.content[lang] ?? {}) };
  const setV = (k: keyof Version, val: string) => setDraft({ ...draft, content: { ...draft.content, [lang]: { ...v, [k]: val } } });
  const rtl = lang === 'ar';
  const hasLang = (l: Lang) => !!(draft.content[l]?.subject?.trim() || draft.content[l]?.body?.trim());
  const toggleAud = (k: 'langs' | 'tags', x: string) => { const cur = draft.audience[k] as string[]; setDraft({ ...draft, audience: { ...draft.audience, [k]: cur.includes(x) ? cur.filter((y) => y !== x) : [...cur, x] } }); };
  const sentLike = c.status !== 'draft';

  return <div className="nl-page nl-editor">
    <div className="nl-ed-bar">
      <Link to="/studio/mailing/campaigns" className="btn btn-ghost btn-sm"><Icon n="chev" style={{ transform: 'rotate(180deg)' }} />Campaigns</Link>
      {editable ? <input className="input nl-title" aria-label="Campaign name (only you see it)" value={draft.title} maxLength={120} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /> : <h1 className="nl-title-ro">{c.title}</h1>}
      <span className={`nl-st c-${c.status}`}>{C_LABEL[c.status]}</span>
      {editable && <span className={`nl-save ${saved}`} aria-live="polite">{saved === 'saved' ? 'Saved' : saved === 'saving' ? 'Saving…' : saved === 'dirty' ? 'Editing…' : 'Not saved'}</span>}
      <span className="nl-grow" />
      {can('mailing.manage') && <button className="btn btn-sm" onClick={async () => { try { const d = await post<Campaign>(`/mailing/campaigns/${id}/duplicate`); navigate(`/studio/mailing/campaigns/${d.id}`); } catch (e) { toast((e as Error).message, true); } }}><Glyph n="copy" />Duplicate</button>}
      {can('mailing.manage') && (c.status === 'draft' || c.status === 'cancelled') && <button className="btn btn-sm btn-ghost btn-danger" onClick={() => setDialog('delete')} aria-label="Delete campaign"><Glyph n="trash" /></button>}
      {can('mailing.send') && c.status === 'draft' && <button className="btn btn-primary" onClick={() => setDialog('send')} disabled={saved === 'saving' || saved === 'dirty'}><Icon n="send" />Send or schedule</button>}
      {can('mailing.send') && (c.status === 'scheduled' || c.status === 'sending') && <button className="btn" onClick={() => setDialog('stop')}><Glyph n="stop" />{c.status === 'scheduled' ? 'Unschedule' : 'Stop sending'}</button>}
    </div>
    {mail && <MailNotice q={mail} />}
    {c.status === 'scheduled' && c.scheduledAt && <div className="nl-notice info"><Glyph n="clock" /><div><b>Scheduled for {fmtDate(c.scheduledAt)}.</b> Unschedule it to make changes.</div></div>}
    {sentLike && c.status !== 'scheduled' && <Delivery c={c} onChange={load} />}

    <div className="nl-ed-grid">
      <div className="nl-ed-form">
        <section className="card">
          <div className="card-h nl-lang-tabs" role="tablist" aria-label="Language version">
            {LANGS.map(([l, label]) => <button key={l} role="tab" aria-selected={lang === l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>
              {label}{l === 'en' ? <em>required</em> : hasLang(l) ? <i className="nl-dot" aria-label="written" /> : <em>optional</em>}</button>)}
          </div>
          <div className="card-b nl-form">
            {lang !== 'en' && !hasLang(lang) && <p className="nl-hint nl-span">People who chose {LANGS.find((x) => x[0] === lang)![1]} get the English version until you write this one.</p>}
            <Fld label="Subject" count={[v.subject.length, 200]} span><input className="input" dir={rtl ? 'rtl' : 'ltr'} lang={lang} disabled={!editable} value={v.subject} maxLength={200} onChange={(e) => setV('subject', e.target.value)} placeholder={rtl ? 'أخبار AFCD لشهر…' : lang === 'fr' ? 'Les nouvelles de l’AFCD…' : 'AFCD news: …'} /></Fld>
            <Fld label="Preview text" hint="Shown after the subject in most inboxes." span><input className="input" dir={rtl ? 'rtl' : 'ltr'} lang={lang} disabled={!editable} value={v.preheader} maxLength={200} onChange={(e) => setV('preheader', e.target.value)} /></Fld>
            <Fld label="Heading" span><input className="input" dir={rtl ? 'rtl' : 'ltr'} lang={lang} disabled={!editable} value={v.heading} maxLength={200} onChange={(e) => setV('heading', e.target.value)} /></Fld>
            <Fld label="Message" hint="Plain text. A blank line starts a new paragraph; https:// links become clickable; a line with --- draws a divider." span>
              <textarea className="textarea nl-body" dir={rtl ? 'rtl' : 'ltr'} lang={lang} disabled={!editable} value={v.body} maxLength={20000} onChange={(e) => setV('body', e.target.value)} rows={14} /></Fld>
            <Fld label="Button label" hint="Optional"><input className="input" dir={rtl ? 'rtl' : 'ltr'} lang={lang} disabled={!editable} value={v.buttonLabel} maxLength={60} onChange={(e) => setV('buttonLabel', e.target.value)} placeholder={rtl ? 'اقرأ المزيد' : lang === 'fr' ? 'Lire la suite' : 'Read more'} /></Fld>
            <Fld label="Button link"><input className="input" dir="ltr" disabled={!editable} value={v.buttonUrl} maxLength={500} onChange={(e) => setV('buttonUrl', e.target.value)} placeholder="https://afcdfoundation.com/…" /></Fld>
            <p className="nl-hint nl-span">Every email ends with your organisation’s footer and a one-click unsubscribe link in the reader’s language.</p>
          </div>
        </section>
        <section className="card">
          <div className="card-h"><h2 className="nl-h2">Audience</h2><span className="muted">{count ? <><b className="nl-count">{plural(count.total, 'person', 'people')}</b> subscribed</> : '…'}</span></div>
          <div className="card-b nl-aud">
            <div><span className="nl-lbl">Languages</span><div className="nl-chips">
              <button disabled={!editable} className={`nl-chip ${draft.audience.langs.length === 0 ? 'on' : ''}`} onClick={() => setDraft({ ...draft, audience: { ...draft.audience, langs: [] } })}>Everyone</button>
              {LANGS.map(([l, label]) => <button key={l} disabled={!editable} className={`nl-chip ${draft.audience.langs.includes(l) ? 'on' : ''}`} aria-pressed={draft.audience.langs.includes(l)} onClick={() => toggleAud('langs', l)}>{label}{count ? <em>{n(count.byLang[l])}</em> : null}</button>)}
            </div></div>
            <div><span className="nl-lbl">Tags <small className="muted">people with any of these</small></span><div className="nl-chips">
              {tags.length === 0 && <span className="muted">No tags yet. Add tags to people in Subscribers to send to a group.</span>}
              {tags.map((t) => <button key={t} disabled={!editable} className={`nl-chip ${draft.audience.tags.includes(t) ? 'on' : ''}`} aria-pressed={draft.audience.tags.includes(t)} onClick={() => toggleAud('tags', t)}>{t}</button>)}
            </div></div>
            <p className="nl-hint">Only people who confirmed their subscription are included. Each person gets their own email; nobody sees anyone else’s address.</p>
          </div>
        </section>
        {c.problems.length > 0 && c.status === 'draft' && <section className="card nl-problems"><div className="card-b"><b>Before sending</b><ul>{c.problems.map((p) => <li key={p}>{p}</li>)}</ul></div></section>}
      </div>
      <Preview id={id} k={pvKey} lang={lang} canTest={can('mailing.send') && !!mail?.mailReady} me={me.user.email} />
    </div>

    {dialog === 'send' && <SendDialog c={c} count={count} queue={mail} onClose={() => setDialog(null)} onDone={load} />}
    {dialog === 'stop' && <Modal title={c.status === 'scheduled' ? 'Unschedule this campaign?' : 'Stop sending?'} size="sm" onClose={() => setDialog(null)} footer={<><button className="btn" onClick={() => setDialog(null)}>Keep going</button>
      <button className="btn btn-danger" onClick={async () => { try { await post(`/mailing/campaigns/${id}/cancel`); toast(c.status === 'scheduled' ? 'Unscheduled: back to draft' : 'Stopped'); setDialog(null); load(); } catch (e) { toast((e as Error).message, true); } }}>{c.status === 'scheduled' ? 'Unschedule' : 'Stop sending'}</button></>}>
      <div className="modal-b"><p>{c.status === 'scheduled' ? 'It goes back to a draft you can edit and schedule again.' : `Emails already sent can’t be recalled. The ${n(c.stats.queued)} not sent yet are cancelled.`}</p></div></Modal>}
    {dialog === 'delete' && <Modal title="Delete this campaign?" size="sm" onClose={() => setDialog(null)} footer={<><button className="btn" onClick={() => setDialog(null)}>Cancel</button>
      <button className="btn btn-danger" onClick={async () => { try { await del(`/mailing/campaigns/${id}`); toast('Campaign deleted'); navigate('/studio/mailing/campaigns'); } catch (e) { toast((e as Error).message, true); } }}>Delete</button></>}>
      <div className="modal-b"><p>“{c.title}” and its text in every language will be deleted.</p></div></Modal>}
  </div>;
}

const Fld = ({ label, hint, count, span, children }: { label: string; hint?: string; count?: [number, number]; span?: boolean; children: ReactNode }) =>
  <label className={`field${span ? ' nl-span' : ''}`}><span>{label}{count && count[0] > count[1] * 0.8 ? <em> {count[0]} / {count[1]}</em> : null}</span>{children}{hint && <small>{hint}</small>}</label>;

function Preview({ id, k, lang: initial, canTest, me }: { id: string; k: number; lang: Lang; canTest: boolean; me: string }) {
  const toast = useToast();
  const [lang, setLang] = useState<Lang>(initial);
  useEffect(() => setLang(initial), [initial]);
  const [device, setDevice] = useState<'desktop' | 'phone'>('desktop');
  const [pv, setPv] = useState<{ html: string; subject: string; lang: Lang; empty: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<typeof pv>(`/mailing/campaigns/${id}/preview?lang=${lang}`).then(setPv).catch(() => undefined); }, [id, k, lang]);
  async function test() {
    setBusy(true);
    try { const r = await post<{ to: string; lang: Lang }>(`/mailing/campaigns/${id}/test`, { lang }); toast(`Test (${LANG_SHORT[r.lang]}) sent to ${r.to}`); } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  }
  return <aside className="card nl-preview">
    <div className="card-h nl-pv-h">
      <div className="seg" role="group" aria-label="Device"><button className={device === 'desktop' ? 'on' : ''} onClick={() => setDevice('desktop')}><Icon n="monitor" /> Desktop</button><button className={device === 'phone' ? 'on' : ''} onClick={() => setDevice('phone')}><Glyph n="phone" /> Phone</button></div>
      <div className="seg" role="group" aria-label="Preview language">{LANGS.map(([l]) => <button key={l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>{LANG_SHORT[l]}</button>)}</div>
    </div>
    <div className="nl-pv-meta"><span className="muted">Subject</span><b dir={pv?.lang === 'ar' ? 'rtl' : 'ltr'}>{pv?.subject || '—'}</b>{pv && pv.lang !== lang && !pv.empty && <small className="muted">No {LANGS.find((x) => x[0] === lang)![1]} version yet: showing English</small>}</div>
    <div className={`nl-pv-stage ${device}`}>
      {!pv ? <div className="skeleton" style={{ height: 200 }} /> : pv.empty ? <EmptyState icon="mail" text="Nothing to preview yet" sub="Write a subject and a message." />
        : <iframe title="Email preview" sandbox="" srcDoc={pv.html} />}
    </div>
    {canTest && <div className="nl-pv-f"><button className="btn" disabled={busy || !pv || pv.empty} onClick={test}><Icon n="send" />{busy ? 'Sending…' : `Send a test to ${me}`}</button><small className="muted">Only you get it. Its unsubscribe link is a sample.</small></div>}
  </aside>;
}

function SendDialog({ c, count, queue, onClose, onDone }: { c: Campaign; count: { total: number; byLang: Record<Lang, number> } | null; queue: Queue | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const tomorrow = new Date(Date.now() + 864e5); tomorrow.setHours(9, 0, 0, 0);
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const [at, setAt] = useState(local(tomorrow));
  const [ok, setOk] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const total = count?.total ?? 0;
  const minutes = queue ? Math.ceil(total / queue.pace.perMinute) : 0;
  const overDay = queue ? total > Math.max(0, queue.pace.perDay - queue.sentLast24h) : false;
  async function go() {
    setBusy(true); setErr('');
    try { await post(`/mailing/campaigns/${c.id}/send`, when === 'now' ? {} : { at: new Date(at).toISOString() }); toast(when === 'now' ? 'Sending started' : `Scheduled for ${fmtDate(new Date(at))}`); onDone(); onClose(); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  const blocked = c.problems.length > 0 || total === 0;
  return <Modal title="Send this campaign" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || blocked || !ok} onClick={go}><Icon n="send" />{when === 'now' ? `Send to ${plural(total, 'person', 'people')}` : 'Schedule'}</button></>}>
    <div className="modal-b nl-form">
      <div className="nl-span nl-sum">
        <div><span>Campaign</span><b>{c.title}</b></div>
        <div><span>Recipients</span><b>{plural(total, 'person', 'people')}</b>{count && <small className="muted">{LANGS.filter(([l]) => count.byLang[l]).map(([l]) => `${LANG_SHORT[l]} ${n(count.byLang[l])}${l !== 'en' && !c.versions.includes(l) ? ' (get English)' : ''}`).join(' · ')}</small>}</div>
        <div><span>Versions</span><b>{c.versions.map((v) => LANG_SHORT[v]).join(' · ') || '—'}</b></div>
        {queue && total > 0 && <div><span>Takes about</span><b>{eta(minutes)}</b><small className="muted">{queue.pace.perMinute} a minute{overDay ? `; the daily limit of ${n(queue.pace.perDay)} means it continues tomorrow` : ''}</small></div>}
      </div>
      {c.problems.length > 0 && <ul className="nl-span nl-err">{c.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      {total === 0 && <p className="nl-span nl-err">Nobody subscribed matches this audience.</p>}
      <div className="nl-span nl-choices" role="radiogroup" aria-label="When">
        <label className={`choice ${when === 'now' ? 'on' : ''}`}><input type="radio" checked={when === 'now'} onChange={() => setWhen('now')} /><span><b>Send now</b><small>Starts within a minute.</small></span></label>
        <label className={`choice ${when === 'later' ? 'on' : ''}`}><input type="radio" checked={when === 'later'} onChange={() => setWhen('later')} /><span><b>Schedule</b><small>Your computer’s time zone.</small></span></label>
      </div>
      {when === 'later' && <label className="field nl-span"><span>Date and time</span><input className="input" type="datetime-local" value={at} min={local(new Date())} onChange={(e) => setAt(e.target.value)} /></label>}
      <label className="check nl-span"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /><span>I checked the preview{c.versions.length > 1 ? ' of every language' : ''} and sent myself a test.</span></label>
      {err && <p className="nl-err nl-span" role="alert">{err}</p>}
    </div>
  </Modal>;
}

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
        <td><span className={`nl-st m-${x.status}`}>{x.bounced ? 'bounced' : x.status}</span>{x.lastError && <small className="nl-err nl-block">{x.lastError}</small>}</td>
        <td className="nl-hide-s muted">{x.sentAt ? fmtDate(x.sentAt) : x.attempts ? `${x.attempts} attempt(s)` : '—'}</td></tr>)}</tbody>
    </table></div>}
    {r && r.total > r.pageSize && <div className="nl-pager"><span className="muted">{n((page - 1) * r.pageSize + 1)}–{n(Math.min(r.total, page * r.pageSize))} of {n(r.total)}</span>
      <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><button className="btn btn-sm" disabled={page * r.pageSize >= r.total} onClick={() => setPage(page + 1)}>Next</button></div>}
  </section>;
}
