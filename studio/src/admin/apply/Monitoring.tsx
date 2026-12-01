// AFCD Apply → a call's intake at the top of its Analytics tab: applications so far against the target, the pace, a
// forecast to the deadline and a countdown; and the alert emails (weekly summary, behind-target warning) with who gets
// them. Counts only. Changing the target or the alerts needs apply.call.manage (the server says who may).
import { useEffect, useState } from 'react';
import { api, post, put, ApiError } from '../api.ts';
import { Icon, Modal, useToast } from '../ui.tsx';

type State = 'none' | 'reached' | 'on_track' | 'behind' | 'closed';
type Intake = { total: number; drafts: number; week: number; pace: number; open: boolean; opensAt: string | null; closesAt: string | null; daysLeft: number | null; forecast: number | null;
  target: number | null; places: number | null; suggested: number | null; neededPerDay: number | null; state: State };
type Settings = { target: number | null; recipients: string[]; weekly: boolean; behind: boolean; lastWeeklyAt: string | null; lastBehindAt: string | null; lastError: string | null };
type Data = { settings: Settings; intake: Intake; mailReady: boolean; people: { id: string; name: string; email: string }[] | null };
const STATE: Record<State, { label: string; cls: string }> = {
  none: { label: 'No target set', cls: 'mo-none' }, reached: { label: 'Target reached', cls: 'mo-good' }, on_track: { label: 'On track', cls: 'mo-good' },
  behind: { label: 'Behind target', cls: 'mo-bad' }, closed: { label: 'Closed below target', cls: 'mo-bad' } };
const n = (x: number) => x.toLocaleString('en-GB');
const errText = (e: unknown) => (e instanceof ApiError ? e.message : (e as Error).message);
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(new Date(iso)) : '');

export function IntakePanel({ callId }: { callId: string }) {
  const [d, setD] = useState<Data | null>(null); const [open, setOpen] = useState(false);
  const load = () => api<Data>(`/apply/calls/${callId}/monitoring`).then(setD).catch(() => setD(null));
  useEffect(() => { void load(); }, [callId]);
  if (!d) return null;
  const it = d.intake, s = d.settings, st = STATE[it.state];
  const scale = Math.max(1, it.target ?? 0, it.forecast ?? 0, it.total);
  const days = it.daysLeft === null ? null : Math.ceil(it.daysLeft);
  const alerts = [s.weekly && 'weekly summary', s.behind && 'warning when behind'].filter(Boolean) as string[];
  return <section className="card mo" aria-label="Intake">
    <div className="mo-top">
      <div className="mo-big"><span className="mo-k">Intake</span>
        <b>{n(it.total)}{it.target ? <small> / {n(it.target)}</small> : null}</b>
        <span className={`mo-state ${st.cls}`}>{st.label}</span></div>
      <dl className="mo-facts">
        <div><dt>{it.open ? 'Time left' : 'Deadline'}</dt><dd>{days === null ? 'No deadline' : it.open ? `${n(days)} day${days === 1 ? '' : 's'}` : 'Passed'}</dd></div>
        <div><dt>Pace</dt><dd>{it.pace.toLocaleString('en-GB')} a day</dd></div>
        <div><dt>This week</dt><dd>{n(it.week)}</dd></div>
        <div><dt>Forecast at deadline</dt><dd>{it.forecast === null ? '—' : `≈ ${n(it.forecast)}`}</dd></div>
        <div><dt>Needed</dt><dd>{it.neededPerDay === null || !it.open ? '—' : it.neededPerDay < 0.1 ? 'under 0.1 a day' : `${it.neededPerDay.toLocaleString('en-GB')} a day`}</dd></div>
        <div><dt>Started, not sent</dt><dd>{n(it.drafts)}</dd></div>
      </dl>
    </div>
    <div className="mo-bar" role="img" aria-label={`${it.total} applications${it.target ? ` of a target of ${it.target}` : ''}${it.forecast !== null ? `, forecast ${it.forecast} at the deadline` : ''}`}>
      {it.forecast !== null && it.forecast > it.total && <span className="mo-fc" style={{ width: `${(it.forecast / scale) * 100}%` }} />}
      <span className={`mo-now ${st.cls}`} style={{ width: `${(it.total / scale) * 100}%` }} />
      {it.target ? <i className="mo-target" style={{ left: `${(it.target / scale) * 100}%` }} title={`Target: ${it.target}`} /> : null}
    </div>
    <div className="mo-foot">
      <span className="mo-legend"><i className={`mo-now ${st.cls}`} />Received{it.forecast !== null && <><i className="mo-fc" />Forecast</>}{it.target ? <><i className="mo-tg" />Target</> : null}</span>
      <span className="an-sp" />
      <span className="muted mo-alerts"><Icon n="mail" width={14} height={14} />{alerts.length && s.recipients.length ? `Alerts on: ${alerts.join(' and ')} to ${s.recipients.length} ${s.recipients.length === 1 ? 'person' : 'people'}` : 'No alert emails'}</span>
      {d.people && <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}><Icon n="settings" />Target & alerts</button>}
    </div>
    {open && d.people && <SettingsDialog callId={callId} d={d} onClose={() => setOpen(false)} onSaved={(x) => { setD(x); setOpen(false); }} />}
  </section>;
}

function SettingsDialog({ callId, d, onClose, onSaved }: { callId: string; d: Data; onClose: () => void; onSaved: (d: Data) => void }) {
  const toast = useToast();
  const [target, setTarget] = useState(d.settings.target ? String(d.settings.target) : '');
  const [who, setWho] = useState<string[]>(d.settings.recipients);
  const [weekly, setWeekly] = useState(d.settings.weekly); const [behind, setBehind] = useState(d.settings.behind);
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const places = d.intake.places;
  async function save() {
    setBusy('save'); setErr('');
    try { onSaved(await put<Data>(`/apply/calls/${callId}/monitoring`, { target: target.trim() ? Number(target) : null, recipients: who, weekly, behind })); toast('Target and alerts saved'); }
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
