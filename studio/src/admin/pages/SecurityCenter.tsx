// Settings → Security for Super Administrators (security audit phase 5, step 1): Overview, Sessions, Sign-ins, Activity
// log and Data protection (Law 09-08). Everything is read from the server; every action is recorded in the activity log.
import { useEffect, useState } from 'react';
import { api, post, postDownload, ApiError } from '../api.ts';
import { Icon, Link, Modal, ago, fmtDate, useMe, useToast } from '../ui.tsx';
import { Loading, PanelHead, useFacts } from './settingsKit.tsx';

type Cat = { id: string; label: string; icon: string; summary: string };
type Check = { id: string; label: string; ok: boolean | null; warn?: boolean; detail: string; link?: string };
type Overview = { checks: Check[]; activeSessions: number; at: string };
type Sess = { ref: string; userId: string; email: string; name: string; role: string; createdAt: string; lastActiveAt: string | null; expiresAt: string; ip: string | null; userAgent: string | null };
type SignIns = { keptDays: number; attempts: { email: string; ip: string | null; success: boolean; at: string; newAddress: boolean }[]; locked: { email: string; failures: number; until: string }[] };
type Entry = { id: string; at: string; actorEmail: string | null; action: string; entityType: string | null; entityId: string | null; summary: string; ip: string | null };
type Activity = { items: Entry[]; next: string | null; actions: string[]; keptYears: number };
type DP = { details: { cndpNumber: string; contactName: string; contactEmail: string }; register: { what: string; data: string; count: number; kept: string; where: string }[]; erasures: { at: string; action: string; summary: string; by: string }[] };

const TABS = [['overview', 'Overview'], ['sessions', 'Sessions'], ['signins', 'Sign-ins'], ['activity', 'Activity log'], ['data', 'Data protection']] as const;
type Tab = (typeof TABS)[number][0];
const msg = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
/** A short, readable browser name from a user agent. */
const browser = (ua: string | null) => {
  if (!ua) return 'Unknown browser';
  const b = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${b} on ${os}` : b;
};

export function SecurityCenter({ c }: { c: Cat }) {
  const [tab, setTab] = useState<Tab>('overview');
  return <>
    <PanelHead title="Security" summary="Sign-ins, sessions, the activity log and personal data. Only Super Administrators see this page; what you do here is recorded." icon={c.icon} />
    <div className="seg sec-tabs" role="tablist" aria-label="Security">{TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
    {tab === 'overview' ? <OverviewTab /> : tab === 'sessions' ? <SessionsTab /> : tab === 'signins' ? <SignInsTab /> : tab === 'activity' ? <ActivityTab /> : <DataTab />}
  </>;
}

function OverviewTab() {
  const { d, err } = useFacts<Overview>('/security/overview');
  if (!d) return <Loading err={err} />;
  const bad = d.checks.filter((x) => x.ok === false).length, warn = d.checks.filter((x) => x.ok === null && x.warn).length;
  return <div className="set-card">
    <p style={{ margin: 0 }}>{bad ? <b className="sec-bad">{bad} problem{bad === 1 ? '' : 's'} to fix.</b> : <b>No problems found.</b>}{warn ? ` ${warn} thing${warn === 1 ? '' : 's'} worth a look.` : ''} {d.activeSessions} {d.activeSessions === 1 ? 'person' : 'people'} signed in now.</p>
    <ul className="set-checks">{d.checks.map((x) => {
      const cls = x.ok === true ? 'ok' : x.ok === false ? 'bad' : x.warn ? 'warn' : 'na';
      return <li key={x.id}><i className={`set-ck ${cls}`} role="img" aria-label={cls === 'ok' ? 'Passed' : cls === 'bad' ? 'Problem' : cls === 'warn' ? 'Worth a look' : 'Not applicable'} />
        <div><b>{x.label}</b><small>{x.detail}{x.link && x.ok !== true && <Link to={x.link} className="sec-ck-link">Open</Link>}</small></div></li>;
    })}<li className="muted set-checked">Checked {fmtDate(d.at)}</li></ul>
  </div>;
}

function SessionsTab() {
  const me = useMe(); const toast = useToast();
  const { d, err, reload } = useFacts<Sess[]>('/security/sessions');
  const [ask, setAsk] = useState<{ ref?: string; userId?: string; label: string } | null>(null); const [busy, setBusy] = useState(false);
  async function go() {
    if (!ask) return; setBusy(true);
    try { const r = await post<{ signedOut: number }>('/security/sessions/revoke', ask.ref ? { ref: ask.ref } : { userId: ask.userId }); toast(`Signed out ${r.signedOut} session${r.signedOut === 1 ? '' : 's'}.`); setAsk(null); reload(); }
    catch (e) { toast(msg(e), true); } finally { setBusy(false); }
  }
  if (!d) return <Loading err={err} />;
  return <div className="set-card">
    <p className="muted" style={{ margin: 0 }}>Everyone signed in to Studio now. Sign someone out if they left, lost a device or you see a browser or address you don’t recognise. They can sign in again with their password, so also change it or deactivate the account if needed.</p>
    {!d.length ? <p className="muted">Nobody is signed in.</p> : <div className="sb-scroll"><table className="set-table sec-table"><thead><tr><th>Person</th><th>Browser and address</th><th>Signed in</th><th>Last active</th><th><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{d.map((s) => <tr key={s.ref}>
        <td><b>{s.name}</b><br /><small className="muted">{s.email}</small></td>
        <td>{browser(s.userAgent)}<small className="sec-ua" title={s.userAgent ?? ''}>{s.ip ?? 'Address unknown'}</small></td>
        <td><small>{fmtDate(s.createdAt)}</small></td><td><small>{s.lastActiveAt ? ago(s.lastActiveAt) : 'Today'}</small></td>
        <td className="r">{s.userId === me.user.id ? <small className="muted">You</small> : <>
          <button type="button" className="btn btn-sm" onClick={() => setAsk({ ref: s.ref, label: `this session of ${s.name}` })}>Sign out</button>{' '}
          {d.filter((x) => x.userId === s.userId).length > 1 && <button type="button" className="btn btn-sm" onClick={() => setAsk({ userId: s.userId, label: `every session of ${s.name}` })}>All of theirs</button>}</>}</td>
      </tr>)}</tbody></table></div>}
    {ask && <Modal size="sm" title="Sign out?" onClose={() => !busy && setAsk(null)} footer={<><button className="btn" disabled={busy} onClick={() => setAsk(null)}>Cancel</button><button className="btn btn-danger" disabled={busy} onClick={() => void go()}>{busy ? 'Signing out…' : 'Sign out'}</button></>}>
      <div className="modal-b"><p style={{ margin: 0 }}>Sign out {ask.label}? Unsaved work in that browser may be lost.</p></div></Modal>}
  </div>;
}

function SignInsTab() {
  const toast = useToast();
  const [q, setQ] = useState(''); const [failed, setFailed] = useState(false); const [path, setPath] = useState('/security/sign-ins');
  const { d, err, reload } = useFacts<SignIns>(path);
  useEffect(() => { const t = setTimeout(() => setPath(`/security/sign-ins?${new URLSearchParams({ q, failed: failed ? '1' : '' })}`), 300); return () => clearTimeout(t); }, [q, failed]);
  async function unlock(email: string) { try { await post('/security/unlock', { email }); toast(`${email} can sign in again.`); reload(); } catch (e) { toast(msg(e), true); } }
  return <>
    {d && d.locked.length > 0 && <div className="set-card"><h3>Blocked right now</h3>
      <p className="muted" style={{ margin: 0 }}>After 5 wrong passwords in 15 minutes an account is blocked for 15 minutes. Unblock it only if you know it was the real person. Unblocking removes those failures from this list; they stay in the Activity log.</p>
      <table className="set-table sec-table"><tbody>{d.locked.map((l) => <tr key={l.email}><td>{l.email}</td><td>{l.failures} failures</td><td><small>until {fmtDate(l.until)}</small></td><td className="r"><button type="button" className="btn btn-sm" onClick={() => void unlock(l.email)}>Unblock</button></td></tr>)}</tbody></table></div>}
    <div className="set-card">
      <div className="sec-filters"><label className="field"><span>Email or address</span><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" /></label>
        <label className="check"><input type="checkbox" checked={failed} onChange={(e) => setFailed(e.target.checked)} /> Failed only</label></div>
      {!d ? <Loading err={err} /> : <>
        <p className="muted" style={{ margin: 0 }}>The last {d.keptDays} days of sign-in attempts (older ones are deleted). “New address” marks a successful sign-in from an address that person had not used before.</p>
        {!d.attempts.length ? <p className="muted">No sign-in attempts.</p> : <div className="sb-scroll"><table className="set-table sec-table"><thead><tr><th>When</th><th>Email</th><th>Address</th><th>Result</th></tr></thead>
          <tbody>{d.attempts.map((a, i) => <tr key={i}><td><small>{fmtDate(a.at)}</small></td><td>{a.email}</td><td>{a.ip ?? '—'}{a.newAddress && <span className="sec-flag">New address</span>}</td>
            <td>{a.success ? 'Signed in' : <span className="sec-bad">Failed</span>}</td></tr>)}</tbody></table></div>}</>}
    </div>
  </>;
}

const EMPTY = { who: '', action: '', from: '', to: '', refused: '' };
function ActivityTab() {
  const toast = useToast();
  const [f, setF] = useState(EMPTY); const [rows, setRows] = useState<Entry[] | null>(null); const [next, setNext] = useState<string | null>(null);
  const [actions, setActions] = useState<string[]>([]); const [kept, setKept] = useState(2); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const qs = (before = '') => new URLSearchParams(Object.entries({ ...f, before }).filter(([, v]) => v) as [string, string][]).toString();
  useEffect(() => {
    const t = setTimeout(() => { setRows(null); api<Activity>(`/security/activity?${qs()}`).then((r) => { setRows(r.items); setNext(r.next); setActions(r.actions); setKept(r.keptYears); setErr(''); }).catch((e) => setErr(msg(e))); }, 300);
    return () => clearTimeout(t);
  }, [f]);
  async function more() { if (!next) return; setBusy(true); try { const r = await api<Activity>(`/security/activity?${qs(next)}`); setRows((x) => [...(x ?? []), ...r.items]); setNext(r.next); } catch (e) { toast(msg(e), true); } finally { setBusy(false); } }
  async function exportCsv() { setBusy(true); try { await postDownload('/security/activity/export', Object.fromEntries(Object.entries(f).filter(([, v]) => v))); } catch (e) { toast(msg(e), true); } finally { setBusy(false); } }
  const set = (k: keyof typeof EMPTY, v: string) => setF((x) => ({ ...x, [k]: v }));
  return <div className="set-card">
    <div className="sec-filters">
      <label className="field"><span>Person</span><input className="input" value={f.who} onChange={(e) => set('who', e.target.value)} placeholder="Email" /></label>
      <label className="field"><span>Action</span><select className="select" value={f.action} onChange={(e) => set('action', e.target.value)} disabled={!!f.refused}><option value="">All</option>{actions.map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
      <label className="field"><span>From</span><input className="input" type="date" value={f.from} onChange={(e) => set('from', e.target.value)} /></label>
      <label className="field"><span>To</span><input className="input" type="date" value={f.to} onChange={(e) => set('to', e.target.value)} /></label>
      <label className="check"><input type="checkbox" checked={!!f.refused} onChange={(e) => set('refused', e.target.checked ? '1' : '')} /> Refused actions only</label>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void exportCsv()}><Icon n="download" />Export CSV</button>
    </div>
    <p className="muted" style={{ margin: 0 }}>Nobody can edit or remove entries. Studio deletes them automatically after {kept} years. Exporting is recorded too.</p>
    {err ? <Loading err={err} /> : !rows ? <Loading /> : !rows.length ? <p className="muted">Nothing matches.</p> : <div className="sb-scroll"><table className="set-table sec-table"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>What</th><th>Address</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.id}><td><small>{fmtDate(r.at)}</small></td><td>{r.actorEmail ?? <span className="muted">Studio</span>}</td><td><code>{r.action}</code></td><td className="sec-sum">{r.summary || r.entityId || '—'}</td><td><small>{r.ip ?? ''}</small></td></tr>)}</tbody></table></div>}
    {next && <div><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void more()}>{busy ? 'Loading…' : 'Show 100 more'}</button></div>}
  </div>;
}

function DataTab() {
  const toast = useToast();
  const { d, err, setD } = useFacts<DP>('/security/data-protection');
  const [v, setV] = useState<DP['details'] | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { if (d && !v) setV(d.details); }, [d]);
  async function save() {
    if (!v) return; setBusy(true);
    try { const details = await api<DP['details']>('/security/data-protection', { method: 'PUT', json: v }); setD((x) => (x ? { ...x, details } : x)); setV(details); toast('Saved.'); }
    catch (e) { toast(msg(e), true); } finally { setBusy(false); }
  }
  if (!d || !v) return <Loading err={err} />;
  const dirty = JSON.stringify(v) !== JSON.stringify(d.details);
  return <>
    <div className="set-card"><h3>Declaration and contact</h3>
      <p className="muted" style={{ margin: 0 }}>Law 09-08: AFCD declares its processing of personal data to the CNDP, and people need someone to contact about their data.</p>
      <label className="field"><span>CNDP declaration or authorisation number</span><input className="input" value={v.cndpNumber} onChange={(e) => setV({ ...v, cndpNumber: e.target.value })} maxLength={80} /></label>
      <label className="field"><span>Data-protection contact (name)</span><input className="input" value={v.contactName} onChange={(e) => setV({ ...v, contactName: e.target.value })} maxLength={120} /></label>
      <label className="field"><span>Data-protection contact (email)</span><input className="input" type="email" value={v.contactEmail} onChange={(e) => setV({ ...v, contactEmail: e.target.value })} maxLength={200} /></label>
      <div><button type="button" className="btn btn-primary btn-sm" disabled={!dirty || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button></div>
    </div>
    <div className="set-card"><h3>Personal data Studio holds</h3>
      <div className="sb-scroll"><table className="set-table sec-table"><thead><tr><th>What</th><th>Data</th><th className="r">Now</th><th>Kept</th><th>Where</th></tr></thead>
        <tbody>{d.register.map((r) => <tr key={r.what}><td><b>{r.what}</b></td><td><small>{r.data}</small></td><td className="r">{r.count.toLocaleString('en-GB')}</td><td><small>{r.kept}</small></td><td><small>{r.where}</small></td></tr>)}</tbody></table></div>
      <p className="muted set-note">Copies outside Studio (Google Sheets exports, downloaded files, email inboxes) are not counted here.</p>
    </div>
    <div className="set-card"><h3>Erasures</h3>
      {!d.erasures.length ? <p className="muted" style={{ margin: 0 }}>None yet.</p> : <table className="set-table sec-table"><thead><tr><th>When</th><th>What</th><th>By</th></tr></thead>
        <tbody>{d.erasures.map((e, i) => <tr key={i}><td><small>{fmtDate(e.at)}</small></td><td>{e.summary}</td><td><small>{e.by}</small></td></tr>)}</tbody></table>}
    </div>
  </>;
}
