// Settings → Email templates → Contact form confirmation: the automatic "we received your message" email that the
// website's contact form sends (server: modules/inbox/ack.ts). Texts in English, French and Arabic, on/off, whether the
// visitor's message is quoted, a live preview with example values and a test to yourself. Needs forms.read to see,
// forms.manage to change (the same people who answer the Inbox).
import { useEffect, useState } from 'react';
import { api, post, put } from '../api.ts';
import { Icon, Link, useToast } from '../ui.tsx';
import { F, Loading } from './settingsKit.tsx';
import '../contact-ack.css';

type Lang = 'en' | 'fr' | 'ar';
type Text = { subject: string; heading: string; body: string };
type Settings = { enabled: boolean; quoteMessage: boolean; texts: Record<Lang, Text> };
type Data = { settings: Settings; defaults: Settings; variables: { name: string; label: string; example: string }[]; mailReady: boolean; canEdit: boolean;
  limits: { perAddressPerDay: number; perConnectionPerHour: number; perHour: number }; lastWeek: Record<string, number> };
type Pv = { subject: string; html?: string; text: string; unknown: string[] };
const LANGS: [Lang, string][] = [['en', 'English'], ['fr', 'French'], ['ar', 'Arabic']];

export function AckEditor() {
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState('');
  const load = () => { setErr(''); api<Data>('/inbox/ack').then(setD).catch((e) => setErr((e as { status?: number }).status === 403 ? 'forbidden' : (e as Error).message)); };
  useEffect(load, []);
  if (!d) return <div className="set-card et-ed ack-ed"><div className="et-ed-h"><h3>Contact form confirmation</h3></div>
    {err ? <div className="notice n-warn"><Icon n="lock" /><div>{err === 'forbidden' ? 'Only people who can read the Inbox can see this email.' : err}</div></div> : <Loading />}</div>;
  return <AckForm d={d} onSaved={(x) => setD(x)} />;
}

function AckForm({ d, onSaved }: { d: Data; onSaved: (d: Data) => void }) {
  const [v, setV0] = useState<Settings>(d.settings);
  const [lang, setLang] = useState<Lang>('en');
  const [view, setView] = useState<'desktop' | 'phone' | 'text'>('desktop');
  const [pv, setPv] = useState<Pv | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'' | 'save' | 'test'>('');
  const toast = useToast();
  const ro = !d.canEdit;
  const dirty = JSON.stringify(v) !== JSON.stringify(d.settings);
  const t = v.texts[lang];
  const setV = (x: Settings) => { setV0(x); setErrs({}); };
  const upd = (p: Partial<Text>) => setV({ ...v, texts: { ...v.texts, [lang]: { ...t, ...p } } });
  useEffect(() => {
    const h = setTimeout(() => { post<Pv>('/inbox/ack/preview', { lang, settings: v }).then(setPv).catch(() => {}); }, 250);
    return () => clearTimeout(h);
  }, [lang, JSON.stringify(v)]);

  async function save() {
    setBusy('save');
    try { const r = await put<Data & { changed: string[] }>('/inbox/ack', v); toast(r.changed.length ? 'Saved.' : 'Nothing changed.'); onSaved(r); setV0(r.settings); }
    catch (e) {
      const x = e as Error & { details?: { path?: string; message: string }[] };
      const fields = (x.details ?? []).filter((f) => f.path);
      if (fields.length) setErrs(Object.fromEntries(fields.map((f) => [f.path!, f.message])));
      toast(x.message, true);
    } finally { setBusy(''); }
  }
  async function test() {
    setBusy('test');
    try { const r = await post<{ to: string }>('/inbox/ack/test', { lang }); toast(`Test sent to ${r.to}.`); }
    catch (e) { toast((e as Error).message, true); } finally { setBusy(''); }
  }
  const e = (k: keyof Text) => errs[`texts.${lang}.${k}`];
  const week = d.lastWeek;
  const rtl = lang === 'ar';

  return <>
    <div className="set-card et-ed ack-ed">
      <div className="et-ed-h"><h3>Contact form confirmation</h3>
        <p className="muted">Sent automatically to everyone who writes through the website’s <a href="/contact" target="_blank" rel="noreferrer">contact page</a>, in the language of the page they used, a few seconds after their message arrives. It is recorded in the message’s conversation in the <Link to="/studio/inbox">Inbox</Link>.</p></div>

      {!d.mailReady && <div className="notice n-warn"><Icon n="alert" /><div>Email sending isn’t set up, so no confirmations are sent. <Link to="/studio/settings/email">Set up Email &amp; SMTP</Link></div></div>}
      <label className="check et-check"><input type="checkbox" checked={v.enabled} disabled={ro} onChange={(x) => setV({ ...v, enabled: x.target.checked })} />
        <span><b>Send a confirmation for every website message</b><small className="muted">{v.enabled ? 'On.' : 'Off: people get no email until the team replies.'}{errs.enabled ? ` ${errs.enabled}` : ''}</small></span></label>
      <label className="check et-check"><input type="checkbox" checked={v.quoteMessage} disabled={ro} onChange={(x) => setV({ ...v, quoteMessage: x.target.checked })} />
        <span><b>Quote their message under the text</b><small className="muted">Links in it are left out, so the form can’t be used to send links to other people.</small></span></label>

      <div className="seg" role="tablist" aria-label="Language">{LANGS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={lang === k} className={lang === k ? 'on' : ''} onClick={() => setLang(k)}>{l}</button>)}</div>
      <F id="ack-subject" label="Subject" effect="immediate" error={e('subject')}>
        <input id="set-ack-subject" className="input" dir={rtl ? 'rtl' : undefined} value={t.subject} maxLength={200} disabled={ro} onChange={(x) => upd({ subject: x.target.value })} /></F>
      <F id="ack-heading" label="Heading" effect="immediate" error={e('heading')} hint="Optional. A large title at the top of the email.">
        <input id="set-ack-heading" className="input" dir={rtl ? 'rtl' : undefined} value={t.heading} maxLength={120} disabled={ro} onChange={(x) => upd({ heading: x.target.value })} /></F>
      <F id="ack-body" label="Text" effect="immediate" error={e('body')} hint="Plain text. A blank line starts a new paragraph. Their message is added under it when quoting is on.">
        <textarea id="set-ack-body" className="textarea set-tpl-body" dir={rtl ? 'rtl' : undefined} rows={9} value={t.body} maxLength={3000} disabled={ro} onChange={(x) => upd({ body: x.target.value })} /></F>
      {!ro && <div className="set-vars" aria-label="Insert a variable"><span className="muted">Insert:</span>
        {d.variables.map((x) => <button key={x.name} type="button" className="set-var" title={`${x.label} (e.g. ${x.example})`} onClick={() => upd({ body: `${t.body}{{${x.name}}}` })}>{`{{${x.name}}}`}</button>)}</div>}

      <p className="muted et-note">Limits, so the form can’t be used to email strangers: nothing for messages in Spam, one confirmation per address a day, {d.limits.perConnectionPerHour} per connection an hour, {d.limits.perHour} an hour in all.
        {' '}Last 7 days: {week.sent ?? 0} sent{week.skipped ? `, ${week.skipped} skipped` : ''}{week.failed ? `, ${week.failed} failed` : ''}{week.queued ? `, ${week.queued} waiting` : ''}.</p>

      {!ro && <div className="et-actions">
        <button className="btn btn-sm btn-primary" disabled={!dirty || !!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save confirmation'}</button>
        <button className="btn btn-sm" disabled={!dirty || !!busy} onClick={() => setV(d.settings)}>Undo changes</button>
        <button className="btn btn-sm btn-ghost" disabled={!!busy} onClick={() => setV({ ...v, texts: { ...v.texts, [lang]: d.defaults.texts[lang] } })}>Restore the suggested {LANGS.find(([k]) => k === lang)![1]} text</button>
        <button className="btn btn-sm btn-ghost" disabled={!d.mailReady || dirty || !!busy} title={dirty ? 'Save first: the test uses the saved text.' : undefined} onClick={test}><Icon n="send" />{busy === 'test' ? 'Sending…' : 'Send me a test'}</button>
      </div>}
      {ro && <p className="muted"><Icon n="lock" /> Only Inbox managers can change this email.</p>}
    </div>

    <section className="set-card et-pv" aria-label="Preview">
      <div className="et-pv-h">
        <span><b>Preview</b><small className="muted">With example values</small></span>
        <span className="seg" role="group" aria-label="Preview size">{(['desktop', 'phone', 'text'] as const).map((x) => <button key={x} type="button" className={view === x ? 'on' : ''} aria-pressed={view === x} onClick={() => setView(x)}>{x === 'desktop' ? 'Desktop' : x === 'phone' ? 'Phone' : 'Plain text'}</button>)}</span>
      </div>
      {pv && <div className="et-inbox" aria-label="How it looks in an inbox"><span className="et-av">A</span><span><b>{pv.subject || 'No subject'}</b><small>{pv.text.split('\n').find((l) => l.trim()) ?? ''}</small></span></div>}
      {pv?.unknown.length ? <small className="err">Unknown: {pv.unknown.map((u) => `{{${u}}}`).join(', ')}. Only the variables listed can be used.</small> : null}
      <div className={`et-frame is-${view}`}>
        {!pv ? <div className="skeleton" style={{ height: 320 }} /> : view === 'text' || !pv.html ? <pre className="et-text" dir={rtl ? 'rtl' : undefined}>{pv.text}</pre>
          : <iframe title="Confirmation email preview" sandbox="" srcDoc={pv.html} />}
      </div>
    </section>
  </>;
}
