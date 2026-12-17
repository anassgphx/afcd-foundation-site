// AFCD Apply → Applicants → Unfinished: people who started an application and have not submitted it, how far they got,
// and the one follow-up email they can be sent. Answers are not shown: these people have not submitted them.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, post, ApiError } from '../api.ts';
import { Icon, Link, Modal, ago, fmtDate, useCan, useToast } from '../ui.tsx';
import { DataTable, EmptyState, ListToolbar, TableSkeleton, useUrlState, type Column } from '../DataTable.tsx';
import { inZone } from './shared.tsx';
import './unfinished.css';

type State = 'ready' | 'failed' | 'queued' | 'reminded' | 'asked' | 'active' | 'applied' | 'duplicate' | 'no_email';
type Row = { id: string; name: string; email: string; lang: string; step: number; steps: number; stepTitle: string; startedAt: string; updatedAt: string; state: State; remindedAt: string | null };
type Data = { items: Row[]; returned: number; blocked: string | null; closesAt: string | null; timeZone: string };
type Preview = { subject: string; text: string; html?: string };

const STATE: Record<State, [label: string, tone: string, why: string]> = {
  ready: ['Can be reminded', 'ok', 'Stopped more than 24 hours ago and has not had a follow-up email'],
  failed: ['Not sent', 'bad', 'The email could not be sent after three tries. You can send it again.'],
  queued: ['Sending', 'info', 'The email goes out in the next few minutes'],
  reminded: ['Reminded', 'info', 'Already had the follow-up email. Nobody gets it twice.'],
  asked: ['Asked for a reminder', 'plain', 'Asked for a reminder on the form: it goes out by itself in the last three days'],
  active: ['Active today', 'plain', 'Worked on it in the last 24 hours'],
  applied: ['Already applied', 'plain', 'An application with this email address was submitted'],
  duplicate: ['Started again', 'plain', 'The same person has a newer unfinished application in this list'],
  no_email: ['No email yet', 'plain', 'Stopped before giving an email address'],
};
const LANG: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const canSend = (r: Row) => r.state === 'ready' || r.state === 'failed';
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
const TABS: [string, string, (r: Row) => boolean][] = [
  ['all', 'All', () => true], ['ready', 'Can be reminded', canSend], ['reminded', 'Reminded', (r) => r.state === 'reminded' || r.state === 'queued'], ['other', 'Others', (r) => !canSend(r) && r.state !== 'reminded' && r.state !== 'queued'],
];

export function UnfinishedApplications({ callId }: { callId: string }) {
  const can = useCan(); const toast = useToast();
  const [d, setD] = useState<Data | null>(null); const [error, setError] = useState('');
  const [st, set] = useUrlState({ who: 'all', find: '' });
  const [send, setSend] = useState<Row[] | null>(null);
  const load = useCallback(() => api<Data>(`/apply/calls/${callId}/unfinished`).then((x) => { setD(x); setError(''); }).catch((e) => setError((e as Error).message)), [callId]);
  useEffect(() => { void load(); }, [load]);
  // while emails are going out, the list follows along
  const sending = !!d?.items.some((r) => r.state === 'queued');
  useEffect(() => { if (!sending) return; const t = setInterval(() => void load(), 20_000); return () => clearInterval(t); }, [sending, load]);
  const items = d?.items ?? [];
  const base = useMemo(() => items.filter((r) => !st.find || `${r.name} ${r.email}`.toLowerCase().includes(st.find.trim().toLowerCase())), [items, st.find]);
  const tab = TABS.find((t) => t[0] === st.who) ?? TABS[0];
  const shown = useMemo(() => base.filter(tab[2]), [base, tab]);
  if (error) return <section className="card"><EmptyState icon="alert" text="The list could not be loaded" sub={error} action={<button type="button" className="btn btn-sm" onClick={() => void load()}>Try again</button>} /></section>;
  if (!d) return <section className="card"><TableSkeleton /></section>;

  const ready = items.filter(canSend); const going = items.filter((r) => r.state === 'queued').length; const reminded = items.filter((r) => r.state === 'reminded').length + d.returned;
  const mayMail = can('apply.message');
  const columns: Column<Row>[] = [
    { key: 'person', header: 'Person', sort: (r) => r.name || r.email || '~', render: (r) => <div className="unf-who"><b>{r.name || (r.email ? 'No name yet' : 'Not given yet')}</b>{r.email && <a href={`mailto:${r.email}`}>{r.email}</a>}
      <span className="unf-narrow">Step {r.step} of {r.steps} · {ago(r.updatedAt)}</span></div> },
    { key: 'step', header: 'Stopped at', hideBelow: 700, sort: (r) => r.step / r.steps, render: (r) => <div className="unf-step"><span className="unf-bar" aria-hidden="true"><i style={{ width: `${(r.step / r.steps) * 100}%` }} /></span><small>Step {r.step} of {r.steps}: {r.stepTitle}</small></div> },
    { key: 'lang', header: 'Language', hideBelow: 1200, sort: (r) => r.lang, render: (r) => <span className="sub">{LANG[r.lang] ?? r.lang}</span> },
    { key: 'updated', header: 'Last active', hideBelow: 700, sort: (r) => -new Date(r.updatedAt).getTime(), render: (r) => <span className="sub" title={`Started ${fmtDate(r.startedAt)}`}>{fmtDate(r.updatedAt)}</span> },
    { key: 'state', header: 'Follow-up', sort: (r) => Object.keys(STATE).indexOf(r.state), render: (r) => <span className={`unf-tag is-${STATE[r.state][1]}`} title={STATE[r.state][2]}>{STATE[r.state][0]}{r.state === 'reminded' && r.remindedAt ? ` ${new Date(r.remindedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}</span> },
  ];
  return <>
    <section className="card unf-top">
      <div><h2>{items.length} unfinished application{items.length === 1 ? '' : 's'}</h2>
        <p>{d.blocked && mayMail ? d.blocked : going ? `Sending ${going} email${going === 1 ? '' : 's'} now. This takes a few minutes.` : `${people(ready.length)} can get a follow-up email.`}{d.closesAt && !d.blocked ? ` The call closes ${inZone(d.closesAt, d.timeZone, false)}.` : ''}
          {reminded > 0 && ` ${people(reminded)} reminded so far; ${d.returned} then applied.`}</p></div>
      {mayMail && <button type="button" className="btn btn-primary" disabled={!!d.blocked || !ready.length} onClick={() => setSend(ready)}><Icon n="mail" />Remind {ready.length ? people(ready.length) : 'people'}</button>}
    </section>
    <section className="card">
      <ListToolbar tabs={TABS.map(([k, l, f]) => [k, l, base.filter(f).length])} value={tab[0]} onChange={(v) => set('who', v)} q={st.find} setQ={(v) => set('find', v)} placeholder="Search by name or email" />
      <DataTable id="apply-unfinished" rows={shown} total={base.length} rowKey={(r) => r.id} columns={columns} initialSort={{ key: 'updated', dir: 'asc' }}
        actions={mayMail && !d.blocked ? [{ label: 'Send reminder', icon: 'mail', applies: canSend, why: (r) => STATE[r.state][2], run: async (rows) => setSend(rows) }] : []}
        empty={<EmptyState icon="users" text={items.length ? 'No one matches' : 'No unfinished applications'} sub={items.length ? undefined : 'People who start the form and stop show here.'} onClear={items.length ? () => { set('who', 'all'); set('find', ''); } : undefined} />} />
    </section>
    {send && <SendReminder callId={callId} rows={send} onClose={() => setSend(null)} onDone={(n, skipped) => { setSend(null); toast(`Sending ${n} reminder${n === 1 ? '' : 's'}.${skipped ? ` ${skipped} left out: they applied, came back or were already reminded.` : ''}`); void load(); }} />}
  </>;
}

/** The last step before anything is sent: how many people, in which languages, and the email itself. */
function SendReminder({ callId, rows, onClose, onDone }: { callId: string; rows: Row[]; onClose: () => void; onDone: (queued: number, skipped: number) => void }) {
  const langs = ['en', 'fr', 'ar'].map((l) => [l, rows.filter((r) => (LANG[r.lang] ? r.lang : 'en') === l).length] as const).filter(([, n]) => n);
  const [lang, setLang] = useState<string>(langs[0]?.[0] ?? 'en'); const [pv, setPv] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  useEffect(() => { let on = true; setPv(null); api<Preview>(`/apply/calls/${callId}/unfinished/preview?lang=${lang}`).then((x) => { if (on) setPv(x); }).catch((e) => { if (on) setError((e as Error).message); }); return () => { on = false; }; }, [callId, lang]);
  async function go() {
    setBusy(true); setError('');
    try { const r = await post<{ queued: number; skipped: number }>(`/apply/calls/${callId}/unfinished/remind`, { draftIds: rows.map((r) => r.id) }); onDone(r.queued, r.skipped); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not send. Check your connection and try again.'); setBusy(false); }
  }
  return <Modal title={`Remind ${people(rows.length)}?`} onClose={() => !busy && onClose()} footer={<><button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
    <button type="button" className="btn btn-primary" disabled={busy || !pv} onClick={() => void go()}>{busy ? 'Sending…' : `Send to ${people(rows.length)}`}</button></>}>
    <div className="modal-b stack">
      <p className="unf-note">Each person gets one email, in the language of their form, with a private link to their saved application. You can’t send it to them twice.</p>
      {langs.length > 1 && <div className="unf-langs" role="group" aria-label="Preview language">{langs.map(([l, n]) => <button key={l} type="button" aria-pressed={lang === l} className={`btn btn-sm${lang === l ? ' on' : ''}`} onClick={() => setLang(l)}>{LANG[l]} ({n})</button>)}</div>}
      {pv ? <><div className="unf-subject"><span>Subject</span><b dir="auto">{pv.subject}</b><Link to={`/studio/apply/calls/${callId}/emails?tab=templates`}>Edit text</Link></div>
        {pv.html ? <iframe className="unf-mail" title="How the email will look" sandbox="" srcDoc={pv.html} /> : <pre className="unf-mail" dir="auto">{pv.text}</pre>}</> : !error && <div className="skeleton" style={{ height: 380 }} />}
      {error && <p className="unf-error" role="alert">{error}</p>}
    </div></Modal>;
}
