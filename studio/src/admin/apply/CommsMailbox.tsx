// Connecting the mailbox people answer to (administrators). The password is typed by the administrator, tested, stored
// encrypted and never shown again.
import { useEffect, useState } from 'react';
import { api, post, put } from '../api.ts';
import { Icon, Modal, useToast } from '../ui.tsx';
import { Loading } from '../pages/Dashboard.tsx';
import { Seg } from './CommsParts.tsx';
import { errText, at as when_ } from './comms.ts';

type M = { enabled: boolean; host: string; port: number; user: string; folder: string; hasPassword: boolean; answersGoTo: string; suggestedUser: string; lastOkAt: string | null; lastError: string | null; kept: number; skipped: number; missed: number };
export function MailboxDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast(), [m, setM] = useState<M | null>(null), [user, setUser] = useState(''), [pw, setPw] = useState(''), [days, setDays] = useState<'0' | '7' | '30'>('0'), [adv, setAdv] = useState(false), [host, setHost] = useState(''), [port, setPort] = useState(993), [folder, setFolder] = useState('INBOX'), [busy, setBusy] = useState(''), [err, setErr] = useState('');
  const take = (x: M) => { setM(x); setUser(x.user || x.suggestedUser); setHost(x.host); setPort(x.port); setFolder(x.folder); setPw(''); };
  useEffect(() => { api<M>('/apply/mailbox').then(take).catch((e) => setErr(errText(e))); }, []);
  async function save(enabled: boolean) { setBusy(enabled ? 'on' : 'off'); setErr(''); try { take(await put('/apply/mailbox', { enabled, host, port, user, folder, days: Number(days), ...(pw ? { password: pw } : {}) })); toast(enabled ? 'Connected. New answers appear within a minute.' : 'Disconnected. What already arrived stays here.'); if (enabled) { await post('/apply/mailbox/check').catch(() => {}); } onClose(); } catch (e) { setErr(errText(e)); } finally { setBusy(''); } }
  const gmail = /(^|\.)gmail\.com$|google/i.test(host), other = m && user && m.answersGoTo && user.trim().toLowerCase() !== m.answersGoTo.toLowerCase();
  return <Modal title={m?.enabled ? 'The mailbox' : 'Connect the mailbox'} onClose={onClose} footer={m && <>{m.enabled && <button type="button" className="btn btn-danger" disabled={!!busy} onClick={() => void save(false)}>Disconnect</button>}<span className="cc-sp" /><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" disabled={!!busy || !user || (!pw && !m.hasPassword)} onClick={() => void save(true)}>{busy === 'on' ? 'Testing…' : m.enabled ? 'Test and save' : 'Test and connect'}</button></>}>
    <form className="modal-b cc-form" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(true); }}>{!m ? (err ? <p className="cc-note bad">{err}</p> : <Loading />) : <>
      <ul className="cc-safe"><li><Icon n="eye" />Studio only reads. It never deletes, moves or marks anything in the mailbox.</li><li><Icon n="lock" />It opens only emails from people it wrote to. All other mail is ignored and not kept.</li></ul>
      {m.enabled && <p className="cc-note">{m.lastError ? <><Icon n="alert" />{m.lastError}</> : <><Icon n="check" />Working. Last read {when_(m.lastOkAt)}. {m.kept} kept, {m.skipped} ignored.</>}</p>}
      {m.missed > 0 && <p className="cc-note"><Icon n="alert" />{m.missed === 1 ? 'One email' : `${m.missed} emails`} from people you wrote to could not be brought in. Look in the mailbox itself.</p>}
      <label className="field"><span>Mailbox address</span><input className="input" type="email" value={user} autoComplete="off" onChange={(e) => setUser(e.target.value)} /></label>
      {other && <p className="cc-note warn"><Icon n="alert" />People’s answers go to {m.answersGoTo}, not to this address. Connect that mailbox, or their answers will not be found.</p>}
      <label className="field"><span>{gmail ? 'App password' : 'Password'} {m.hasPassword && <em>(saved; type only to change it)</em>}</span><input className="input" type="password" value={pw} autoComplete="new-password" placeholder={gmail ? '16 letters from Google' : ''} onChange={(e) => setPw(e.target.value)} /></label>
      {gmail && <details className="cc-help"><summary>Where do I find the app password?</summary><ol><li>Sign in to that Google account and open <b>myaccount.google.com/apppasswords</b>.</li><li>Google asks for 2-Step Verification: switch it on if it isn’t yet.</li><li>Type “AFCD Studio” as the name, press Create, and copy the 16 letters here.</li></ol><p>If Google says the setting is not available, the account’s administrator has blocked app passwords and must allow them first.</p></details>}
      {!m.enabled && <div className="field"><span>Emails that already arrived</span><Seg label="Read" value={days} onChange={setDays} options={[['0', 'Only new ones'], ['7', 'Last 7 days'], ['30', 'Last 30 days']]} /></div>}
      <button type="button" className="cc-link" onClick={() => setAdv(!adv)}>{adv ? 'Hide server settings' : 'Server settings'}</button>
      {adv && <div className="cc-3"><label className="field"><span>Server</span><input className="input" value={host} onChange={(e) => setHost(e.target.value)} /></label><label className="field"><span>Port</span><input className="input" type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} /></label><label className="field"><span>Folder</span><input className="input" value={folder} onChange={(e) => setFolder(e.target.value)} /></label></div>}
      {err && <p className="cc-note bad" role="alert"><Icon n="alert" />{err}</p>}</>}</form></Modal>;
}
