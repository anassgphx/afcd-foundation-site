// AFCD Apply → a call's intake target and alert emails (weekly summary, behind-target warning) with who gets them.
// Counts only. Changing them needs apply.call.manage (the server says who may). The Analytics tab shows the numbers.
import { useState } from 'react';
import { post, put, ApiError } from '../api.ts';
import { Modal, useToast } from '../ui.tsx';

type State = 'none' | 'reached' | 'on_track' | 'behind' | 'closed';
type Intake = { total: number; drafts: number; week: number; pace: number; open: boolean; opensAt: string | null; closesAt: string | null; daysLeft: number | null; forecast: number | null;
  target: number | null; places: number | null; suggested: number | null; neededPerDay: number | null; state: State };
type Settings = { target: number | null; recipients: string[]; weekly: boolean; behind: boolean; lastWeeklyAt: string | null; lastBehindAt: string | null; lastError: string | null };
export type IntakeData = { settings: Settings; intake: Intake; mailReady: boolean; people: { id: string; name: string; email: string }[] | null };
const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(new Date(iso)) : '');

/** The target and the alert emails, from the Analytics tab. */
export function IntakeSettings({ callId, d, onClose, onSaved }: { callId: string; d: IntakeData; onClose: () => void; onSaved: (d: IntakeData) => void }) {
  const toast = useToast();
  const [target, setTarget] = useState(d.settings.target ? String(d.settings.target) : '');
  const [who, setWho] = useState<string[]>(d.settings.recipients);
  const [weekly, setWeekly] = useState(d.settings.weekly); const [behind, setBehind] = useState(d.settings.behind);
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const places = d.intake.places;
  async function save() {
    setBusy('save'); setErr('');
    try { onSaved(await put<IntakeData>(`/apply/calls/${callId}/monitoring`, { target: target.trim() ? Number(target) : null, recipients: who, weekly, behind })); toast('Target and alerts saved'); }
    catch (e) { setErr(errText(e)); } finally { setBusy(''); }
  }
  async function test() {
    setBusy('test'); setErr('');
    try { const r = await post<{ to: string }>(`/apply/calls/${callId}/monitoring/test`); toast(`Test summary sent to ${r.to}`); } catch (e) { setErr(errText(e)); } finally { setBusy(''); }
  }
  return <Modal title="Intake target and alerts" onClose={() => !busy && onClose()} footer={<>
    {d.mailReady && <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={test}>{busy === 'test' ? 'Sending…' : 'Send me a test'}</button>}
    <span className="an-sp" /><button type="button" className="btn" disabled={!!busy} onClick={onClose}>Cancel</button>
    <button type="button" className="btn btn-primary" disabled={!!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save'}</button></>}>
    <div className="modal-b stack mo-dlg">
      {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}
      <section><h4>Target</h4>
        <label className="field"><span>Applications you aim for <em>optional</em></span>
          <input className="input mo-num" type="number" min={1} max={100000} inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} placeholder={d.intake.suggested ? String(d.intake.suggested) : 'e.g. 150'} /></label>
        {places ? <div className="mo-quick"><span className="muted">For {places} places:</span>{[2, 3, 5].map((k) => <button key={k} type="button" className={`btn btn-sm${target === String(places * k) ? ' on' : ''}`} onClick={() => setTarget(String(places * k))}>{k} per place · {places * k}</button>)}</div>
          : <p className="muted mo-help">This call has no number of places, so type the number you aim for.</p>}
      </section>
      <section><h4>Alert emails</h4>
        {!d.mailReady && <div className="notice n-warn"><div>Email sending isn’t set up yet (Settings → Email & SMTP), so no alert can go out until it is.</div></div>}
        <label className="ap-check"><input type="checkbox" checked={weekly} onChange={(e) => setWeekly(e.target.checked)} /><span><b>Weekly summary</b><small>Monday morning while the call is open: applications, this week, pace, forecast and stages.</small></span></label>
        <label className="ap-check"><input type="checkbox" checked={behind} disabled={!target.trim()} onChange={(e) => setBehind(e.target.checked)} /><span><b>Warning when behind target</b><small>In the last two weeks before the deadline, when the forecast is below the target. At most every three days.{!target.trim() && ' Set a target first.'}</small></span></label>
        <p className="muted mo-help">Counts only: no names, addresses or answers are ever in these emails.</p>
      </section>
      <section><h4>Who gets them</h4>
        {!d.people!.length ? <p className="muted">Nobody who can see this call can be chosen.</p> : <ul className="mo-people">{d.people!.map((p) => <li key={p.id}><label className="ap-check">
          <input type="checkbox" checked={who.includes(p.id)} onChange={(e) => setWho(e.target.checked ? [...who, p.id] : who.filter((x) => x !== p.id))} /><span>{p.name || p.email}<small>{p.email}</small></span></label></li>)}</ul>}
      </section>
      {(d.settings.lastWeeklyAt || d.settings.lastBehindAt || d.settings.lastError) && <p className="muted mo-help">
        {d.settings.lastWeeklyAt && `Last weekly summary ${when(d.settings.lastWeeklyAt)}. `}{d.settings.lastBehindAt && `Last warning ${when(d.settings.lastBehindAt)}. `}{d.settings.lastError && `Last error: ${d.settings.lastError}`}</p>}
    </div>
  </Modal>;
}
