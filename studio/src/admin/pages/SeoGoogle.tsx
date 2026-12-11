// SEO → Integrations (connect Google, choose what to show, the website's visitor-counting tag) and SEO → Analytics.
// Google's numbers appear only when Google returned them; otherwise the page says what to do next.
import { useCallback, useEffect, useState } from 'react';
import { api, post, put, ApiError } from '../api.ts';
import { useSite } from '../site.ts';
import { Icon, Link, Modal, ago, fmtDate, useCan, useToast } from '../ui.tsx';
import { Loading } from './Dashboard.tsx';
import { Delta, Kpi, LineChart, num, useGoogle, type GStatus } from './SeoPro.tsx';
import './seo-google.css';

const msg = (e: unknown) => (e as Error).message;
const State = ({ text, tone }: { text: string; tone: 'ok' | 'warn' | 'bad' | 'off' }) =>
  <span className="dt-state"><span className="dot" style={{ ['--c' as string]: { ok: '#16a34a', warn: '#d97706', bad: '#dc2626', off: '#a8a29e' }[tone] }} />{text}</span>;

// ---------------------------------------------------------------- Integrations
export function Integrations() {
  const can = useCan(); const toast = useToast(); const { s, load, error } = useGoogle();
  const [busy, setBusy] = useState('');
  const [flash] = useState(() => { const q = new URLSearchParams(location.search); return { ok: q.get('gsc') === 'connected', err: q.get('gsc_error') }; });
  useEffect(() => { if (flash.ok || flash.err) history.replaceState(null, '', '/studio/seo/integrations'); }, [flash]);
  const running = s?.jobs.some((j) => j.status === 'running' || j.status === 'queued');
  useEffect(() => { if (!running) return; const t = setInterval(() => load().catch(() => {}), 3000); return () => clearInterval(t); }, [running, load]);
  const act = useCallback(async (label: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(label); try { await fn(); await load(); if (ok) toast(ok); return true; } catch (e) { toast(msg(e), true); return false; } finally { setBusy(''); }
  }, [load, toast]);
  if (error) return <section className="card"><div className="dt-empty"><Icon n="alert" /><b>This page could not load</b><small>{error}</small></div></section>;
  if (!s) return <Loading />;
  const c = s.connection;
  return <div className="stack sp" style={{ gap: 16 }}>
    {flash.ok && c && <div className="notice n-ok" role="status"><div>Google is connected.{can('seo.publish') && ' Now choose what to show below.'}</div></div>}
    {flash.err && <div className="notice n-bad" role="alert"><div>{flash.err}</div></div>}
    <AccountCard s={s} busy={busy} act={act} />
    {c && <SourcesCard s={s} busy={busy} running={!!running} act={act} />}
    <TagsCard suggested={s.analytics?.measurementIds ?? []} />
  </div>;
}
type Act = (label: string, fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;

function AccountCard({ s, busy, act }: { s: GStatus; busy: string; act: Act }) {
  const can = useCan(); const toast = useToast();
  const [edit, setEdit] = useState(false); const [confirm, setConfirm] = useState(false);
  const c = s.connection, admin = can('settings.admin'), connector = can('seo.publish');
  const connect = () => act('connect', async () => { const r = await post<{ url: string }>('/seo/google/connect'); location.href = r.url; });
  const missing = c && [!s.services.searchConsole && 'Search Console', !s.services.analytics && 'Analytics'].filter(Boolean).join(' and ');
  const state = !s.setup.configured ? <State text="Not set up" tone="off" /> : !c ? <State text="Not connected" tone="off" />
    : c.status !== 'connected' ? <State text="Needs reconnecting" tone="bad" /> : <State text="Connected" tone="ok" />;
  return <section className="card sp-int">
    <div className="card-h"><div className="sp-int-h"><span className="sp-logo" aria-hidden="true">G</span><div><h2>Google account</h2><small className="muted">Read-only access to Search Console and Analytics</small></div></div>{state}</div>
    <div className="sg-b">
      {(!s.setup.configured || edit) ? (admin && s.setup.source !== 'server' ? <ClientForm s={s} busy={busy} act={act} onDone={() => setEdit(false)} canCancel={edit && s.setup.configured} />
        : <p className="sg-p">{s.setup.keyError ?? 'An administrator sets Google up here.'}</p>)
        : !c ? <div className="sg-row">
          <p className="sg-p">Sign in with AFCD’s Google account. Studio can only read; it can’t change anything at Google.</p>
          <div className="pills">
            {connector ? <button className="btn btn-primary" disabled={!!busy} onClick={connect}><Icon n="globe" />{busy === 'connect' ? 'Opening Google…' : 'Connect with Google'}</button> : <span className="muted">An administrator connects Google.</span>}
            {admin && s.setup.source === 'studio' && <button className="btn btn-ghost" onClick={() => setEdit(true)}>Change the client</button>}
          </div></div>
        : <>
          {c.status !== 'connected' && <div className="notice n-bad"><div>{c.lastError ?? 'Google stopped accepting Studio’s access.'}</div></div>}
          {c.status === 'connected' && missing && <div className="notice n-warn"><div>Google did not give access to {missing}. Connect again and tick the box for it.</div></div>}
          <div className="sg-row">
            <div className="sg-acc"><b>{c.accountEmail ?? 'Google account'}</b><small className="muted">Connected {fmtDate(c.connectedAt)}</small></div>
            <div className="pills">
              {connector && (c.status !== 'connected' || missing) && <button className="btn btn-primary" disabled={!!busy} onClick={connect}>Connect again</button>}
              {admin && s.setup.source === 'studio' && <button className="btn btn-ghost" onClick={() => setEdit(true)}>Change the client</button>}
              {connector && <button className="btn btn-ghost btn-danger" disabled={!!busy} onClick={() => setConfirm(true)}>Disconnect</button>}
            </div></div>
        </>}
    </div>
    {confirm && <Modal size="sm" title="Disconnect Google?" onClose={() => setConfirm(false)} footer={<><button className="btn" onClick={() => setConfirm(false)}>Cancel</button>
      <button className="btn btn-primary" disabled={!!busy} onClick={() => act('disc', async () => {
        const r = await post<{ revoked: boolean; shared?: boolean }>('/seo/google/disconnect'); setConfirm(false);
        toast(r.revoked ? 'Google is disconnected' : r.shared ? 'Disconnected here. Google Sheets still uses this account.' : 'Disconnected here, but Google could not be reached. Remove AFCD Studio in your Google account too.', !r.revoked && !r.shared);
      })}>Disconnect</button></>}>
      <div className="modal-b"><p style={{ margin: 0 }}>The Search Console and Analytics charts stop updating. Counting visits on the website is not affected.</p></div></Modal>}
  </section>;
}

function ClientForm({ s, busy, act, onDone, canCancel }: { s: GStatus; busy: string; act: Act; onDone: () => void; canCancel: boolean }) {
  const toast = useToast();
  const [id, setId] = useState(s.setup.clientId); const [secret, setSecret] = useState('');
  const same = s.setup.configured && id.trim() === s.setup.clientId;
  const copy = () => navigator.clipboard?.writeText(s.setup.redirectUri).then(() => toast('Copied'), () => toast('Copy it by hand', true));
  const Out = ({ to, children }: { to: string; children: string }) => <a href={to} target="_blank" rel="noopener">{children}</a>;
  return <form className="sg-form" onSubmit={async (e) => {
    e.preventDefault();
    if (await act('client', () => put('/seo/google/client', { clientId: id.trim(), ...(secret.trim() ? { clientSecret: secret.trim() } : {}) }), 'Saved. Now connect with Google.')) { setSecret(''); onDone(); }
  }}>
    <p className="sg-p">Paste the two values Google gives you. You only do this once.</p>
    {s.setup.keyError && <div className="notice n-bad"><div>{s.setup.keyError}</div></div>}
    <div className="sg-two">
      <label className="field"><span>Client ID</span><input className="input mono" value={id} onChange={(e) => setId(e.target.value)} placeholder="…apps.googleusercontent.com" autoComplete="off" spellCheck={false} /></label>
      <label className="field"><span>Client secret</span><input className="input mono" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={same ? 'Saved. Leave empty to keep it.' : ''} autoComplete="new-password" />
        <small>Stored encrypted and never shown again.</small></label>
    </div>
    <div className="pills">
      <button className="btn btn-primary" disabled={!!busy || !id.trim() || (!secret.trim() && !same)}>{busy === 'client' ? 'Saving…' : 'Save'}</button>
      {canCancel && <button type="button" className="btn btn-ghost" onClick={onDone}>Cancel</button>}
    </div>
    <details className="sg-how"><summary><Icon n="chev" width={14} height={14} />Show me how</summary>
      <ol>
        <li>Open <Out to="https://console.cloud.google.com/projectcreate">Google Cloud</Out> with your @afcdteam.com account and create a project called “AFCD Studio”.</li>
        <li>Open each of these and press <b>Enable</b>: <Out to="https://console.cloud.google.com/apis/library/searchconsole.googleapis.com">Search Console</Out>, <Out to="https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com">Analytics Data</Out>, <Out to="https://console.cloud.google.com/apis/library/analyticsadmin.googleapis.com">Analytics Admin</Out>.</li>
        <li>Open <Out to="https://console.cloud.google.com/auth/overview">Google Auth Platform</Out>, press <b>Get started</b> and choose <b>Internal</b>.<small>If only External is offered, choose it, then press <b>Publish app</b> under Audience.</small></li>
        <li>Open <Out to="https://console.cloud.google.com/auth/clients">Clients</Out>, press <b>Create client</b> and choose <b>Web application</b>. Under <b>Authorized redirect URIs</b> paste:
          <span className="sp-code"><code className="mono">{s.setup.redirectUri}</code><button type="button" className="btn btn-sm" onClick={copy}>Copy</button></span></li>
        <li>Copy the client ID and secret Google shows into the boxes above.</li>
      </ol></details>
  </form>;
}

// ---------------------------------------------------------------- which properties
type ScProp = { siteUrl: string; permissionLevel: string; usable: boolean };
type GaProp = { property: string; name: string; account: string };
function usePick<T>(on: boolean, path: string, key: string) {
  const [list, setList] = useState<T[] | null>(null); const [err, setErr] = useState('');
  useEffect(() => { if (!on) return; let live = true; setErr(''); setList(null); api<T[]>(path).then((x) => live && setList(x), (e) => live && setErr(msg(e))); return () => { live = false; }; }, [on, path, key]);
  return { list, err };
}
function SourcesCard({ s, busy, running, act }: { s: GStatus; busy: string; running: boolean; act: Act }) {
  const can = useCan(); const site = useSite(); const c = s.connection!; const ok = c.status === 'connected', admin = can('seo.publish');
  const sc = usePick<ScProp>(ok && admin && s.services.searchConsole, '/seo/google/properties', c.connectedAt);
  const ga = usePick<GaProp>(ok && admin && s.services.analytics, '/seo/ga/properties', c.connectedAt);
  const scName = (u: string) => u.replace(/^sc-domain:/, '');
  return <section className="card sp-int">
    <div className="card-h"><div><h2>What to show</h2><small className="muted">Choose AFCD’s website in each list</small></div>
      <State text={[c.property && 'Search Console', s.analytics && 'Analytics'].filter(Boolean).join(' and ') || 'Nothing chosen yet'} tone={c.property && s.analytics ? 'ok' : 'warn'} /></div>
    <div className="sg-b"><div className="sg-two">
      <label className="field"><span>Search Console</span>
        {!s.services.searchConsole ? <small>No access. Connect again to add it.</small> : !admin || !ok ? <b className="sg-val">{c.property ? scName(c.property) : 'Not chosen'}</b>
          : <><select className="select" value={c.property ?? ''} disabled={!!busy || !sc.list} onChange={(e) => act('prop', () => put('/seo/google/property', { siteUrl: e.target.value }), 'Saved. The first import has started.')}>
            <option value="" disabled>{sc.list ? (sc.list.length ? 'Choose a website' : 'None in this account') : sc.err ? 'Could not load' : 'Loading…'}</option>
            {c.property && !sc.list?.some((p) => p.siteUrl === c.property) && <option value={c.property}>{scName(c.property)}</option>}
            {sc.list?.map((p) => <option key={p.siteUrl} value={p.siteUrl} disabled={!p.usable}>{scName(p.siteUrl)}{p.usable ? '' : ' (not verified)'}</option>)}</select>
            {sc.err && <small className="err">{sc.err}</small>}
            {sc.list?.length === 0 && <small>Add {site.host} at <a href="https://search.google.com/search-console" target="_blank" rel="noopener">Search Console</a> first.</small>}</>}
      </label>
      <label className="field"><span>Analytics</span>
        {!s.services.analytics ? <small>No access. Connect again to add it.</small> : !admin || !ok ? <b className="sg-val">{s.analytics?.name ?? 'Not chosen'}</b>
          : <><select className="select" value={s.analytics?.property ?? ''} disabled={!!busy || !ga.list} onChange={(e) => act('ga', () => put('/seo/ga/property', { property: e.target.value }), 'Saved. See the Analytics tab.')}>
            <option value="" disabled>{ga.list ? (ga.list.length ? 'Choose a property' : 'None in this account') : ga.err ? 'Could not load' : 'Loading…'}</option>
            {s.analytics && !ga.list?.some((p) => p.property === s.analytics!.property) && <option value={s.analytics.property}>{s.analytics.name}</option>}
            {ga.list?.map((p) => <option key={p.property} value={p.property}>{p.name}{p.account && p.account !== p.name ? ` (${p.account})` : ''}</option>)}</select>
            {ga.err && <small className="err">{ga.err}</small>}
            {ga.list?.length === 0 && <small>Create one for {site.host} at <a href="https://analytics.google.com" target="_blank" rel="noopener">Google Analytics</a> first.</small>}</>}
      </label>
    </div>
    {c.property && <div className="sg-row sg-sync"><small className="muted">{running ? 'Importing Search Console data…' : c.lastSyncAt ? `Search Console updated ${ago(c.lastSyncAt)}${c.lastSyncedDate ? `, with data up to ${new Date(`${c.lastSyncedDate}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}` : ''}` : 'Search Console has not been imported yet'}</small>
      {can('seo.update') && ok && <button className="btn btn-sm" disabled={!!busy || running} onClick={() => act('sync', () => post('/seo/google/sync'), 'Import started')}>{running ? 'Importing…' : 'Update now'}</button>}</div>}
    {c.property && <ImportDetails s={s} busy={busy} act={act} />}
    </div>
  </section>;
}

function ImportDetails({ s, busy, act }: { s: GStatus; busy: string; act: Act }) {
  const can = useCan(); const [form, setForm] = useState(s.settings); const dirty = JSON.stringify(form) !== JSON.stringify(s.settings);
  return <details className="sg-how"><summary><Icon n="chev" width={14} height={14} />Import options and history</summary>
    {can('seo.publish') && <form className="sp-int-set" onSubmit={(e) => { e.preventDefault(); act('settings', () => put('/seo/google/settings', form), 'Saved'); }}>
      <label>First import <input className="input" type="number" min={7} max={486} value={form.backfillDays} onChange={(e) => setForm({ ...form, backfillDays: Number(e.target.value) })} /> days back</label>
      <label>Keep <input className="input" type="number" min={30} max={486} value={form.retentionDays} onChange={(e) => setForm({ ...form, retentionDays: Number(e.target.value) })} /> days</label>
      <label className="check"><input type="checkbox" checked={form.autoSync} onChange={(e) => setForm({ ...form, autoSync: e.target.checked })} /> Update every day</label>
      <button className="btn btn-sm" disabled={!!busy || !dirty}>Save</button></form>}
    {!!s.jobs.length && <ul className="sg-jobs">{s.jobs.slice(0, 5).map((j) => <li key={j.id}><span className={`sp-job is-${j.status}`}>{j.status}</span>
      <span className="min-w-0">{j.status === 'running' ? j.message || 'Starting…' : j.status === 'succeeded' ? (j.result?.days ? `${j.result.days} days imported` : 'Nothing new') : j.error || j.message || 'Waiting'}</span><small className="muted">{ago(j.createdAt)}</small>
      {(j.status === 'running' || j.status === 'queued') && can('seo.update') && <button className="btn btn-sm btn-ghost" onClick={() => act('cancel', () => post(`/seo/jobs/${j.id}/cancel`), 'Cancelled')}>Cancel</button>}</li>)}</ul>}
  </details>;
}

// ---------------------------------------------------------------- website tag
type Tags = { mode: 'analytics' | 'gtm'; analyticsId: string; gtmId: string };
type TagView = { saved: Tags; live: Tags; pending: { key: string }[]; hidesSite: boolean };
const active = (t: Tags) => (t.mode === 'gtm' ? t.gtmId : t.analyticsId);
const LABELS: Record<string, string> = { 'general.analyticsId': 'Analytics ID', 'general.gtmId': 'Tag Manager ID', 'general.tagMode': 'Analytics or Tag Manager', 'general.siteName': 'Site name', 'general.canonicalUrl': 'Website address', 'general.environment': 'Visible to search engines or not',
  'contact.phone': 'Phone', 'contact.generalEmail': 'Contact email', 'contact.boardEmail': 'Board email', 'contact.social': 'Social media links', 'branding.logoMediaId': 'Header logo', 'branding.logoLightMediaId': 'Footer logo', 'branding.faviconMediaId': 'Tab icon',
  'branding.socialImageMediaId': 'Share image', 'branding.socialImageAlt': 'Share image description', 'branding.themeColor': 'Browser colour' };

function TagsCard({ suggested }: { suggested: string[] }) {
  const can = useCan(); const toast = useToast(); const admin = can('settings.admin');
  const [d, setD] = useState<TagView | null>(null); const [f, setF] = useState<Tags | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [confirm, setConfirm] = useState(false);
  const take = (x: TagView) => { setD(x); setF(x.saved); };
  const load = useCallback(() => api<TagView>('/seo/tags').then(take, (e) => setErr(msg(e))), []);
  useEffect(() => { load(); }, [load]);
  async function save() {
    setBusy(true); setErr('');
    try { take(await put<TagView>('/seo/tags', f)); toast('Saved. It is not on the website yet.'); } catch (e) { setErr(e instanceof ApiError && e.details?.[0]?.message || msg(e)); } finally { setBusy(false); }
  }
  async function publish() { setBusy(true); try { await post('/seo/tags/publish', { changes: d!.pending.map((p) => p.key) }); setConfirm(false); await load(); toast('It is on the website'); } catch (e) { toast(msg(e), true); } finally { setBusy(false); } }
  if (!d || !f) return <section className="card"><div className="card-h"><h2>Counting visits on the website</h2></div><div className="sg-b">{err ? <p className="sg-p">{err}</p> : <Loading />}</div></section>;
  const dirty = JSON.stringify(f) !== JSON.stringify(d.saved); const live = active(d.live), tagPending = d.saved.mode !== d.live.mode || active(d.saved) !== live;
  const field = f.mode === 'gtm' ? 'gtmId' as const : 'analyticsId' as const; const idea = f.mode === 'analytics' && !f.analyticsId ? suggested[0] : undefined;
  const others = d.pending.filter((p) => !['general.analyticsId', 'general.gtmId', 'general.tagMode'].includes(p.key));
  return <section className="card sp-int">
    <div className="card-h"><div><h2>Counting visits on the website</h2><small className="muted">Only visitors who accept cookies are counted</small></div>
      {tagPending ? <State text={active(d.saved) ? 'Not on the website yet' : 'Still on, saved as off'} tone="warn" /> : live ? <State text="On" tone="ok" /> : <State text="Off" tone="off" />}</div>
    <form className="sg-b sg-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="seg" role="group" aria-label="How visits are counted">{([['analytics', 'Google Analytics'], ['gtm', 'Tag Manager']] as const).map(([k, l]) =>
        <button key={k} type="button" disabled={!admin} aria-pressed={f.mode === k} className={f.mode === k ? 'on' : ''} onClick={() => { setF({ ...f, mode: k }); setErr(''); }}>{l}</button>)}</div>
      <label className="field sg-id"><span>{f.mode === 'gtm' ? 'Container ID' : 'Measurement ID'}</span>
        <input className="input mono" value={f[field]} placeholder={f.mode === 'gtm' ? 'GTM-XXXXXXX' : 'G-XXXXXXXXXX'} disabled={!admin} aria-invalid={!!err} autoComplete="off" spellCheck={false} onChange={(e) => { setF({ ...f, [field]: e.target.value.trim().toUpperCase() }); setErr(''); }} />
        {err ? <small className="err" role="alert">{err}</small> : <small>{f.mode === 'gtm' ? 'In Tag Manager, at the top of the page. Add your Analytics tag inside Tag Manager.' : 'In Google Analytics: Admin, Data streams, your website.'} Leave it empty to turn counting off.</small>}</label>
      {admin && idea && <button type="button" className="btn btn-sm sg-start" onClick={() => setF({ ...f, analyticsId: idea })}>Use {idea} from your Analytics</button>}
      {admin ? <div className="pills">
        {(dirty || !tagPending) && <button className="btn btn-primary" disabled={busy || !dirty}>Save</button>}
        {!dirty && tagPending && can('settings.publish') && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => { setBusy(true); load().then(() => setConfirm(true)).finally(() => setBusy(false)); }}>{active(d.saved) ? 'Put it on the website' : 'Turn it off on the website'}</button>}
      </div> : <small className="muted">Only an administrator can change this.</small>}
    </form>
    {confirm && <Modal size="sm" title="Update the website?" onClose={() => !busy && setConfirm(false)} footer={<><button className="btn" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
      <button className="btn btn-primary" disabled={busy || d.hidesSite} onClick={publish}>{busy ? 'Updating…' : 'Update the website'}</button></>}>
      <div className="modal-b stack" style={{ gap: 12 }}>
        {active(d.saved) && <p style={{ margin: 0 }}>Visitors will see a cookie question. Check that your <a href="/privacy-policy" onClick={(e) => { e.preventDefault(); window.open('https://afcdfoundation.org/privacy-policy', '_blank', 'noopener'); }}>Privacy page</a> mentions Google Analytics first.</p>}
        {d.hidesSite && <div className="notice n-bad"><div>The saved settings hide the whole website from Google. Change “Build environment” to Production in <Link to="/studio/settings/general">Settings</Link> first.</div></div>}
        {!!others.length && <div className="notice n-warn"><div>These unpublished settings go live too:<ul>{others.map((p) => <li key={p.key}>{LABELS[p.key] ?? p.key}</li>)}</ul></div></div>}
      </div></Modal>}
  </section>;
}

// ---------------------------------------------------------------- Analytics
type Nums = { visitors: number; sessions: number; views: number };
type Report = { state: 'ok' | 'empty'; property: string; days: number; at: string; totals: Nums; previous: Nums | null; series: (Nums & { date: string })[]; pages: { key: string; views: number; visitors: number }[]; sources: { key: string; sessions: number }[]; limited: boolean };
const EMPTY: Record<string, [string, string]> = {
  off: ['Analytics is not connected', 'Connect Google to see your visitors here.'],
  access: ['Analytics access is missing', 'Connect Google again and tick the box for Analytics.'],
  property: ['Choose your Analytics property', 'Google is connected. Pick AFCD’s website in Integrations.'],
  empty: ['No visits counted yet', 'Google starts counting once the Analytics ID is on the website and visitors accept cookies.'],
};
const SOURCES: Record<string, string> = { 'Organic Search': 'Search engines', Direct: 'Typed or bookmarked', Referral: 'Other websites', 'Organic Social': 'Social media', Email: 'Email', Unassigned: 'Unknown', 'Organic Video': 'Videos' };

export function AnalyticsView() {
  const [days, setDays] = useState(28); const [r, setR] = useState<Report | { state: string } | null>(null); const [err, setErr] = useState('');
  useEffect(() => { let live = true; setR(null); setErr(''); api<Report>(`/seo/ga/report?days=${days}`).then((x) => live && setR(x), (e) => live && setErr(msg(e))); return () => { live = false; }; }, [days]);
  const full = r?.state === 'ok' ? r as Report : null;
  const note = !r ? null : EMPTY[r.state];
  if (note && r!.state !== 'empty') return <section className="card"><div className="dt-empty"><Icon n="users" /><b>{note[0]}</b><small>{note[1]}</small><Link to="/studio/seo/integrations" className="btn btn-sm" style={{ marginTop: 8 }}>Open Integrations</Link></div></section>;
  const line = (k: 'visitors' | 'sessions') => [{ name: k === 'visitors' ? 'Visitors' : 'Visits', values: full!.series.map((x) => ({ x: x.date, y: x[k] })) }];
  const whole = (v: number) => num(Math.round(v));
  return <div className="stack sp" style={{ gap: 16 }}>
    <div className="sp-range"><div className="seg" role="group" aria-label="Period">{[7, 28, 90].map((d) => <button key={d} aria-pressed={days === d} className={days === d ? 'on' : ''} onClick={() => setDays(d)}>{d} days</button>)}</div>
      {full && <span className="muted" style={{ fontSize: 12 }}>{full.property} · up to yesterday</span>}</div>
    {err ? <section className="card"><div className="dt-empty"><Icon n="alert" /><b>Analytics could not load</b><small>{err}</small><Link to="/studio/seo/integrations" className="btn btn-sm" style={{ marginTop: 8 }}>Open Integrations</Link></div></section>
      : !r ? <Loading /> : note ? <section className="card"><div className="dt-empty"><Icon n="users" /><b>{note[0]}</b><small>{note[1]}</small><Link to="/studio/seo/integrations" className="btn btn-sm" style={{ marginTop: 8 }}>Open Integrations</Link></div></section>
      : full && <>
        <div className="sp-krow">
          <Kpi label="Visitors" value={num(full.totals.visitors)} delta={<Delta cur={full.totals.visitors} prev={full.previous?.visitors} kind="count" />} hint="different people" />
          <Kpi label="Visits" value={num(full.totals.sessions)} delta={<Delta cur={full.totals.sessions} prev={full.previous?.sessions} kind="count" />} hint="Analytics calls these sessions" />
          <Kpi label="Pages viewed" value={num(full.totals.views)} delta={<Delta cur={full.totals.views} prev={full.previous?.views} kind="count" />} />
        </div>
        <div className="sp-grid2">
          {(['visitors', 'sessions'] as const).map((k) => <section key={k} className="card"><div className="card-h"><h2>{k === 'visitors' ? 'Visitors' : 'Visits'} per day</h2></div>
            <div className="sg-b"><LineChart label={`${k === 'visitors' ? 'Visitors' : 'Visits'} per day`} series={line(k)} fmt={whole} /></div></section>)}
          <Bars title="Most viewed pages" unit="views" rows={full.pages.map((p) => ({ key: p.key, label: p.key === '/' ? 'Home page' : p.key, value: p.views }))} />
          <Bars title="Where visitors come from" unit="visits" rows={full.sources.map((x) => ({ key: x.key, label: SOURCES[x.key] ?? x.key, value: x.sessions }))} />
        </div>
        <p className="muted sp-note">From Google Analytics, {ago(full.at)}. Only visitors who accept cookies are counted{full.limited ? ', and Google hides some very small numbers to protect privacy' : ''}.{full.previous && ' Arrows compare with the period before.'}</p>
      </>}
  </div>;
}
function Bars({ title, unit, rows }: { title: string; unit: string; rows: { key: string; label: string; value: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return <section className="card"><div className="card-h"><h2>{title}</h2><small className="muted">{unit}</small></div>
    {!rows.length ? <p className="muted sp-empty" style={{ paddingTop: 12 }}>Nothing for this period.</p>
      : <ul className="sg-bars">{rows.map((r) => <li key={r.key} title={`${r.label}: ${num(r.value)} ${unit}`}><span>{r.label}</span><b>{num(r.value)}</b><i style={{ ['--w' as string]: `${(r.value / max) * 100}%` }} aria-hidden="true" /></li>)}</ul>}</section>;
}
