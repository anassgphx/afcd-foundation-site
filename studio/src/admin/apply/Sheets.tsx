// AFCD Apply → Google Sheets, from the responses table's Export menu: link this call to a Google Sheet that Studio
// creates and keeps updated (every few minutes), sync now, open it, or stop updating it. Connecting the Google account
// happens once for Studio. Sensitive answers are never sent to the sheet.
import { useEffect, useState } from 'react';
import { api, del, post, ApiError } from '../api.ts';
import { useCan, useToast } from '../ui.tsx';

type Status = { setup: { configured: boolean; missing: string[]; keyError: string | null; redirectUri: string };
  connection: null | { status: string; accountEmail: string | null; lastError: string | null };
  links: { callId: string; url: string; status: string; rows: number; lastSyncedAt: string | null; lastError: string | null }[] };
const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
const ago = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : 'never');

export function SheetPanel({ callId }: { callId: string }) {
  const can = useCan(); const toast = useToast();
  const [s, setS] = useState<Status | null>(null); const [busy, setBusy] = useState('');
  const load = () => api<Status>('/apply/sheets').then(setS).catch(() => setS(null));
  useEffect(() => { void load(); }, [callId]);
  if (!s || !can('apply.export')) return null;
  const link = s.links.find((l) => l.callId === callId);
  const run = async (what: string, fn: () => Promise<unknown>, done: string) => { setBusy(what); try { await fn(); toast(done); await load(); } catch (e) { toast(errText(e), true); } finally { setBusy(''); } };
  const connect = async () => {
    setBusy('connect');
    try { try { localStorage.setItem('afcd-sheets-return', location.pathname + location.search); } catch { /* fine */ } const r = await post<{ url: string }>('/apply/sheets/connect'); location.href = r.url; }
    catch (e) { toast(errText(e), true); setBusy(''); }
  };
  return <div className="rs-sheet">
    <b>Google Sheets</b>
    {!s.setup.configured ? <p className="rs-hint">Not set up on this Studio yet: an administrator adds the Google keys to the server ({s.setup.missing.join(', ') || s.setup.keyError}).</p>
      : !s.connection || s.connection.status !== 'connected' ? <>
        <p className="rs-hint">{s.connection?.lastError ?? 'Connect a Google account once. Studio can then create sheets in its Drive and only ever touches the sheets it created.'}</p>
        {can('apply.call.manage') && <button type="button" className="rs-exp-btn" disabled={!!busy} onClick={connect}><b>Connect Google</b><small>Opens Google to allow access</small></button>}</>
      : link ? <>
        <p className="rs-hint">{link.status === 'error' ? `Last update failed: ${link.lastError}` : `Updated ${ago(link.lastSyncedAt)} · ${link.rows} application${link.rows === 1 ? '' : 's'}. Checked every 5 minutes.`}</p>
        <div className="rs-sheet-btns">
          <a className="btn btn-sm btn-primary" href={link.url} target="_blank" rel="noopener noreferrer">Open the sheet</a>
          <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => run('sync', () => post(`/apply/calls/${callId}/sheet/sync`), 'The sheet is up to date.')}>{busy === 'sync' ? 'Updating…' : 'Update now'}</button>
          <button type="button" className="btn btn-sm btn-ghost" disabled={!!busy} onClick={() => run('unlink', () => del(`/apply/calls/${callId}/sheet`), 'The sheet stays in Google Drive but no longer updates.')}>Stop updating</button>
        </div></>
      : <button type="button" className="rs-exp-btn" disabled={!!busy} onClick={() => run('link', () => post(`/apply/calls/${callId}/sheet`), 'Google Sheet created and filled. It updates by itself.')}>
        <b>{busy === 'link' ? 'Creating…' : 'Create a linked Google Sheet'}</b><small>In {s.connection.accountEmail ?? 'the connected'} Drive; every application, kept up to date; sensitive answers left out</small></button>}
  </div>;
}

/** Google sends the browser back here after the Sheets connection: say how it went, then return to where it started. */
export function SheetsConnected() {
  const q = new URLSearchParams(location.search); const error = q.get('error');
  let back = '/studio/apply/calls'; try { back = localStorage.getItem('afcd-sheets-return') || back; } catch { /* fine */ }
  return <div className="page-h"><div><h1>{error ? 'Google Sheets was not connected' : 'Google Sheets connected'}</h1>
    <p>{error ?? 'Studio can now create Google Sheets for calls and keep them up to date.'}</p>
    <p><a className="btn btn-primary" href={back}>Back to where you were</a></p></div></div>;
}
