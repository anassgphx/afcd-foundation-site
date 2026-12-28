// Mailing list → campaign editor: a newsletter builder. Blocks (heading, text with bold/italic/links, image from the
// media library, button, divider, text + image, quote, cards from the website), templates, "Insert from the website"
// (live News, Events, open calls, Opportunities, Publications), EN/FR/AR versions with "Copy English layout", a live
// preview of the real branded email (desktop / phone), the pre-send checklist from the server, and send now or schedule
// in Morocco time. Drafts save themselves, and with "Save draft". Keyboard: ⌘/Ctrl+B, I, K in a text; Alt+↑/↓ moves the focused block.
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { api, del, post, put } from '../api.ts';
import { Icon, Link, Modal, ago, fmtDate, navigate, useCan, useMe, useToast } from '../ui.tsx';
import { EmptyState } from '../DataTable.tsx';
import { Loading } from './Dashboard.tsx';
import { MediaPicker, type MediaItem } from './Media.tsx';
import { GroupDot, useLists } from './MailingGroups.tsx';

export type Lang = 'en' | 'fr' | 'ar';
const LANGS: [Lang, string][] = [['en', 'English'], ['fr', 'French'], ['ar', 'Arabic']];
const LANG_SHORT: Record<string, string> = { en: 'EN', fr: 'FR', ar: 'AR' };
const n = (x: number) => x.toLocaleString('en-GB');
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;
const bid = () => Math.random().toString(36).slice(2, 10);

type Src = 'news' | 'event' | 'call' | 'opportunity' | 'publication';
export type Block =
  | { id: string; type: 'heading'; text: string }
  | { id: string; type: 'text'; text: string }
  | { id: string; type: 'image'; mediaId: string | null; alt: string; caption: string; href: string }
  | { id: string; type: 'button'; label: string; url: string }
  | { id: string; type: 'divider' }
  | { id: string; type: 'columns'; text: string; mediaId: string | null; alt: string; side: 'left' | 'right' }
  | { id: string; type: 'quote'; text: string; cite: string }
  | { id: string; type: 'card'; source: Src; refId: string; title: string; text: string; meta: string; url: string; mediaId: string | null; alt: string; cta: string; layout: 'full' | 'compact' };
export type Version = { subject: string; preheader: string; heading: string; body: string; buttonLabel: string; buttonUrl: string; blocks?: Block[] };
type Stats = { total: number; queued: number; sending: number; sent: number; failed: number; skipped: number; cancelled: number; bounced: number };
type Check = { key: string; label: string; ok: boolean; required: boolean; detail: string };
type Audience = { langs: Lang[]; tags: string[]; lists: string[] };
export type Campaign = { id: string; kind: 'campaign' | 'welcome'; title: string; folderId: string | null; status: 'draft' | 'scheduled' | 'sending' | 'sent' | 'cancelled' | 'archived' | 'live'; content: Partial<Record<Lang, Version>>; audience: Audience;
  scheduledAt: string | null; scheduledLocal: string | null; startedAt: string | null; finishedAt: string | null; updatedAt: string; versions: Lang[]; problems: string[]; stats: Stats;
  audienceCount?: { total: number; byLang: Record<Lang, number> }; checks?: Check[]; report?: { unsubscribes: number; clicks: number; links: { url: string; clicks: number }[] } | null };
type Queue = { queued: number; failedThisWeek: number; sentLast24h: number; pace: { perMinute: number; perDay: number }; mailReady: boolean; etaMinutes: number };
type Item = { source: Src; refId: string; title: string; text: string; meta: string; url: string; mediaId: string | null; alt: string; date: string; thumb?: string };
const SRC_LABEL: Record<Src, string> = { news: 'News & Stories', event: 'Events', call: 'Open calls', opportunity: 'Opportunities', publication: 'Publications' };
const C_LABEL: Record<Campaign['status'], string> = { draft: 'Draft', scheduled: 'Scheduled', sending: 'Sending', sent: 'Sent', cancelled: 'Stopped', archived: 'Archived', live: 'On' };
const EMPTY: Version = { subject: '', preheader: '', heading: '', body: '', buttonLabel: '', buttonUrl: '', blocks: [] };
const morocco = (local: string | null) => (local ? `${new Date(`${local}:00Z`).toLocaleString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} Morocco time` : '');

const G: Record<string, string> = {
  up: 'M10 15V5M5.5 9.5 10 5l4.5 4.5', down: 'M10 5v10M5.5 10.5 10 15l4.5-4.5', copy: 'M7 7h9v9H7V7ZM4 13V4h9', trash: 'M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11',
  h: 'M5 4v12M15 4v12M5 10h10', text: 'M4 5h12M4 9h12M4 13h8', img: 'M3 4h14v12H3V4ZM3 13l4-4 4 4 2-2 4 4M13 8h.01', btn: 'M3 7h14v6H3V7ZM7 10h6',
  hr: 'M3 10h14', cols: 'M3 4h6v12H3V4ZM11 6h6M11 10h6M11 14h4', quote: 'M6 6H4v4h3v4l2-4V6H6ZM14 6h-2v4h3v4l2-4V6h-3Z', web: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM3 10h14M10 3c2 2.2 2.8 4.5 2.8 7S12 14.8 10 17M10 3C8 5.2 7.2 7.5 7.2 10S8 14.8 10 17',
  plus: 'M10 4v12M4 10h12', wand: 'M4 16 13 7M12 4l.5 1.5L14 6l-1.5.5L12 8l-.5-1.5L10 6l1.5-.5L12 4ZM15 10l.4 1 1 .4-1 .4-.4 1-.4-1-1-.4 1-.4.4-1Z', phone: 'M6.5 2.5h7a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1ZM9 15h2',
  stop: 'M5 5h10v10H5V5Z', clock: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM10 6v4l2.5 2.5', check: 'M4.5 10.5 8 14l7.5-8', warn: 'M10 3 2.5 16.5h15L10 3ZM10 8v4M10 14.5h.01',
  link: 'M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-1 1M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1-1', retry: 'M4 10a6 6 0 1 0 2-4.5M4 3v3.5h3.5', swap: 'M4 7h12l-3-3M16 13H4l3 3',
};
const Glyph = ({ n: k, ...p }: { n: string } & React.SVGProps<SVGSVGElement>) => (G[k]
  ? <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}><path d={G[k]} /></svg>
  : <Icon n={k} {...p} />);

const ADD: [Block['type'] | 'web', string, string][] = [['heading', 'Heading', 'h'], ['text', 'Text', 'text'], ['image', 'Image', 'img'], ['button', 'Button', 'btn'], ['columns', 'Text + image', 'cols'], ['quote', 'Quote', 'quote'], ['divider', 'Divider', 'hr'], ['web', 'From the website', 'web']];
const fresh = (t: Block['type']): Block => {
  switch (t) {
    case 'heading': return { id: bid(), type: 'heading', text: '' };
    case 'text': return { id: bid(), type: 'text', text: '' };
    case 'image': return { id: bid(), type: 'image', mediaId: null, alt: '', caption: '', href: '' };
    case 'button': return { id: bid(), type: 'button', label: '', url: 'https://' };
    case 'divider': return { id: bid(), type: 'divider' };
    case 'columns': return { id: bid(), type: 'columns', text: '', mediaId: null, alt: '', side: 'left' };
    case 'quote': return { id: bid(), type: 'quote', text: '', cite: '' };
    default: return { id: bid(), type: 'card', source: 'news', refId: '', title: '', text: '', meta: '', url: '', mediaId: null, alt: '', cta: '', layout: 'compact' };
  }
};
const cardOf = (x: Item, layout: 'full' | 'compact' = 'compact'): Block => ({ id: bid(), type: 'card', source: x.source, refId: x.refId, title: x.title, text: x.text, meta: x.meta, url: x.url, mediaId: x.mediaId, alt: x.alt, cta: '', layout });
/** An old plain-text version becomes blocks (one text block per paragraph group, the button as a button block). */
function toBlocks(v: Version): Version {
  if (v.blocks?.length || (!v.body.trim() && !v.buttonLabel)) return { ...v, blocks: v.blocks ?? [] };
  const blocks: Block[] = v.body.trim() ? [{ id: bid(), type: 'text', text: v.body.trim() }] : [];
  if (v.buttonLabel && v.buttonUrl) blocks.push({ id: bid(), type: 'button', label: v.buttonLabel, url: v.buttonUrl });
  return { ...v, body: '', buttonLabel: '', buttonUrl: '', blocks };
}
const written = (v?: Version) => !!v && !!(v.subject.trim() || v.body.trim() || (v.blocks ?? []).length);
const thumbOf = (id: string | null, known: Record<string, string>) => (id ? known[id] ?? `/mail/v1/img/${id}-320.jpg` : '');

// ================================================================ Editor
export function CampaignEditor({ id, MailNotice, Delivery }: { id: string; MailNotice: (p: { q: Queue }) => ReactNode; Delivery: (p: { c: Campaign; onChange: () => void }) => ReactNode }) {
  const can = useCan(); const toast = useToast(); const me = useMe();
  const [c, setC] = useState<Campaign | null>(null);
  const [draft, setDraft] = useState<{ title: string; content: Partial<Record<Lang, Version>>; audience: Audience } | null>(null);
  const [lists] = useLists();
  const [lang, setLang] = useState<Lang>('en');
  const [saved, setSaved] = useState<'saved' | 'saving' | 'dirty' | 'error'>('saved');
  const [tags, setTags] = useState<string[]>([]);
  const [count, setCount] = useState<{ total: number; byLang: Record<Lang, number> } | null>(null);
  const [dialog, setDialog] = useState<null | 'send' | 'stop' | 'delete' | 'templates' | 'web' | 'pick' | 'welcome'>(null);
  const [insertAt, setInsertAt] = useState<number>(-1);          // where "From the website" / an image goes
  const [pickFor, setPickFor] = useState<string | null>(null);   // block id waiting for an image
  const [mail, setMail] = useState<Queue | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [focus, setFocus] = useState<string | null>(null);
  const first = useRef(true);   // a draft set by loading is not an edit: the autosave skips it
  const load = useCallback(() => api<Campaign>(`/mailing/campaigns/${id}`).then((x) => {
    setC(x); setCount(x.audienceCount ?? null); first.current = true;
    setDraft({ title: x.title, content: Object.fromEntries(Object.entries(x.content).map(([l, v]) => [l, toBlocks({ ...EMPTY, ...v! })])) as Partial<Record<Lang, Version>>, audience: { ...x.audience, lists: x.audience.lists ?? [] } });
  }).catch((e) => toast(e.message, true)), [id]);
  useEffect(() => { load(); api<{ facets: { tags: { tag: string }[] }; queue: Queue }>('/mailing/overview').then((o) => { setTags(o.facets.tags.map((t) => t.tag)); setMail(o.queue); }).catch(() => undefined); }, [load]);
  const editable = c?.status === 'draft' && can('mailing.manage');
  const askedToSend = useRef(new URLSearchParams(location.search).get('send') === '1');
  useEffect(() => {
    if (!askedToSend.current || c?.kind !== 'campaign' || c.status !== 'draft' || !can('mailing.send')) return;
    askedToSend.current = false; setDialog('send');
    const u = new URL(location.href); u.searchParams.delete('send'); history.replaceState(history.state, '', u);
  }, [c?.status]);

  // Drafts save themselves shortly after the last change, at once with "Save draft", and when leaving the page.
  // One save at a time; afterwards the checklist is refreshed.
  const pending = useRef<typeof draft>(null), busy = useRef<Promise<boolean> | null>(null), here = useRef(true);
  const save = useCallback(async (): Promise<boolean> => {
    while (busy.current) await busy.current;
    const d = pending.current; if (!d) return true;
    pending.current = null; if (here.current) setSaved('saving');
    busy.current = (async () => {
      try { await put<Campaign>(`/mailing/campaigns/${id}`, d); if (here.current) { setC(await api<Campaign>(`/mailing/campaigns/${id}`)); setSaved(pending.current ? 'dirty' : 'saved'); } return true; }
      catch (e) { pending.current ??= d; if (here.current) setSaved('error'); toast((e as Error).message, true); return false; }
      finally { busy.current = null; }
    })();
    return busy.current;
  }, [id]);
  useEffect(() => {
    if (!draft || !editable) return;
    if (first.current) { first.current = false; return; }
    pending.current = draft; setSaved('dirty');
    const t = setTimeout(() => void save(), 800);
    return () => clearTimeout(t);
  }, [draft]);
  useEffect(() => {
    here.current = true;
    const k = (e: BeforeUnloadEvent) => { if (pending.current || busy.current) e.preventDefault(); };
    window.addEventListener('beforeunload', k);
    return () => { window.removeEventListener('beforeunload', k); here.current = false; void save(); };
  }, [save]);
  const welcome = c?.kind === 'welcome';
  const saveNow = async () => { if (await save()) toast(welcome ? 'Saved.' : 'Draft saved. You can finish it later: it stays under Campaigns.'); };
  useEffect(() => { if (draft) post('/mailing/audience', draft.audience).then(setCount).catch(() => undefined); }, [JSON.stringify(draft?.audience)]);
  useEffect(() => { if (c?.status !== 'sending') return; const t = setInterval(load, 5000); return () => clearInterval(t); }, [c?.status, load]);

  const v: Version = { ...EMPTY, ...(draft?.content[lang] ?? {}) };
  const blocks = v.blocks ?? [];
  const setV = (patch: Partial<Version>) => setDraft((d) => d && { ...d, content: { ...d.content, [lang]: { ...EMPTY, ...(d.content[lang] ?? {}), ...patch } } });
  const setBlocks = (f: (b: Block[]) => Block[]) => setDraft((d) => d && { ...d, content: { ...d.content, [lang]: { ...EMPTY, ...(d.content[lang] ?? {}), blocks: f((d.content[lang]?.blocks ?? [])) } } });
  const upd = (bidv: string, patch: Partial<Block>) => setBlocks((bs) => bs.map((b) => (b.id === bidv ? { ...b, ...patch } as Block : b)));
  const move = (i: number, d: -1 | 1) => setBlocks((bs) => { const j = i + d; if (j < 0 || j >= bs.length) return bs; const x = [...bs]; [x[i], x[j]] = [x[j], x[i]]; return x; });
  const insert = (at: number, add: Block[]) => { setBlocks((bs) => { const x = [...bs]; x.splice(at < 0 ? x.length : at, 0, ...add); return x; }); setFocus(add[0]?.id ?? null); };
  const addType = (t: Block['type'] | 'web', at = -1) => {
    if (t === 'web') { setInsertAt(at); setDialog('web'); return; }
    const b = fresh(t); insert(at, [b]);
    if (t === 'image' || t === 'columns') { setPickFor(b.id); setDialog('pick'); }
  };
  const copyEnglish = () => {
    const en = draft?.content.en; if (!en) return;
    setV({ ...toBlocks({ ...EMPTY, ...en }), blocks: (toBlocks({ ...EMPTY, ...en }).blocks ?? []).map((b) => ({ ...b, id: bid() })) });
    toast(`English layout copied to ${LANGS.find((x) => x[0] === lang)![1]}: translate the texts`);
  };

  if (!c || !draft) return <div className="card"><Loading /></div>;
  const rtl = lang === 'ar';
  const sentLike = c.status === 'sending' || c.status === 'sent' || c.status === 'cancelled' || !!c.startedAt;   // an archived draft that never went out has no report
  const switchWelcome = async (on: boolean) => { try { await post(`/mailing/welcome/${on ? 'on' : 'off'}`); toast(on ? 'Welcome email is on' : 'Welcome email is off'); load(); } catch (e) { toast((e as Error).message, true); } };
  const toggleAud = (k: 'langs' | 'tags' | 'lists', x: string) => { const cur = draft.audience[k] as string[]; setDraft({ ...draft, audience: { ...draft.audience, [k]: cur.includes(x) ? cur.filter((y) => y !== x) : [...cur, x] } }); };

  return <div className="nl-page nl-editor">
    <div className="nl-ed-bar">
      <Link to="/studio/mailing/campaigns" className="btn btn-ghost btn-sm" onClick={(e: MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); void save().then((ok) => { if (ok) navigate('/studio/mailing/campaigns'); }); }}><Icon n="chev" style={{ transform: 'rotate(180deg)' }} />Campaigns</Link>
      {editable && !welcome ? <input className="input nl-title" aria-label="Campaign name (only your team sees it)" value={draft.title} maxLength={120} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /> : <h1 className="nl-title-ro">{c.title}</h1>}
      <span className={`nl-st c-${c.status}`}>{welcome && c.status === 'draft' ? 'Off' : C_LABEL[c.status]}</span>
      {editable && <span className={`nl-save ${saved}`} aria-live="polite">{saved === 'saved' ? <><Glyph n="check" /> Saved</> : saved === 'saving' ? 'Saving…' : saved === 'dirty' ? 'Editing…' : 'Not saved'}</span>}
      <span className="nl-grow" />
      {editable && <button className="btn btn-sm" onClick={() => setDialog('templates')}><Glyph n="wand" />Templates</button>}
      {can('mailing.manage') && !welcome && <button className="btn btn-sm" onClick={async () => { if (!await save()) return; try { const d = await post<Campaign>(`/mailing/campaigns/${id}/duplicate`); navigate(`/studio/mailing/campaigns/${d.id}`); } catch (e) { toast((e as Error).message, true); } }}><Glyph n="copy" />Duplicate</button>}
      {can('mailing.manage') && !welcome && (c.status === 'draft' || c.status === 'cancelled') && <button className="btn btn-sm btn-ghost btn-danger" onClick={() => setDialog('delete')} aria-label="Delete campaign" title="Delete campaign"><Glyph n="trash" /></button>}
      {editable && <button className="btn" onClick={() => void saveNow()} disabled={saved === 'saving'} title="Save now and finish later"><Icon n="save" />{welcome ? 'Save' : 'Save draft'}</button>}
      {can('mailing.send') && welcome && (c.status === 'live' ? <button className="btn" onClick={() => switchWelcome(false)}><Glyph n="stop" />Switch off</button> : <button className="btn btn-primary" disabled={saved !== 'saved'} onClick={() => setDialog('welcome')}>Switch on</button>)}
      {can('mailing.send') && !welcome && c.status === 'draft' && <button className="btn btn-primary" onClick={() => setDialog('send')} disabled={saved !== 'saved'}><Icon n="send" />Send or schedule</button>}
      {can('mailing.send') && (c.status === 'scheduled' || c.status === 'sending') && <button className="btn" onClick={() => setDialog('stop')}><Glyph n="stop" />{c.status === 'scheduled' ? 'Unschedule' : 'Stop sending'}</button>}
    </div>
    {mail && <MailNotice q={mail} />}
    {c.status === 'scheduled' && <div className="nl-notice info"><Glyph n="clock" /><div><b>Scheduled for {morocco(c.scheduledLocal)}.</b> Unschedule it to make changes.</div></div>}
    {welcome && <div className="nl-notice info"><Icon n="mail" /><div>{c.status === 'live' ? <><b>On.</b> Each person gets it once, right after confirming their sign-up. Switch it off to edit it.</> : <><b>Off.</b> Nobody gets this email until you switch it on. People already subscribed won’t get it.</>}</div></div>}
    {(sentLike || (welcome && c.stats.total > 0)) && c.status !== 'scheduled' && <><Report c={c} /><Delivery c={c} onChange={load} /></>}

    <div className="nl-ed-grid">
      <div className="nl-ed-form">
        <section className="card">
          <div className="card-h nl-lang-tabs" role="tablist" aria-label="Language version">
            {LANGS.map(([l, label]) => <button key={l} role="tab" aria-selected={lang === l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>
              {label}{l === 'en' ? <em>required</em> : written(draft.content[l]) ? <i className="nl-dot" aria-label="written" /> : <em>optional</em>}</button>)}
            <span className="nl-grow" />
            {editable && lang !== 'en' && written(draft.content.en) && <button className="btn btn-sm btn-ghost" onClick={copyEnglish} title="Copies the blocks of the English version here, so you only translate the texts"><Glyph n="copy" />Copy English layout</button>}
          </div>
          <div className="card-b nl-form">
            {lang !== 'en' && !written(draft.content[lang]) && <p className="nl-hint nl-span">People who chose {LANGS.find((x) => x[0] === lang)![1]} get the English version until you write this one.{written(draft.content.en) && editable ? ' Start with “Copy English layout”.' : ''}</p>}
            <Fld label="Subject" count={[v.subject.length, 200]} span><input className="input nl-subject" dir={rtl ? 'rtl' : 'ltr'} lang={lang} disabled={!editable} value={v.subject} maxLength={200} onChange={(e) => setV({ subject: e.target.value })} placeholder={rtl ? 'أخبار AFCD لهذا الشهر' : lang === 'fr' ? 'Les nouvelles de l’AFCD' : 'AFCD news: applications are open'} /></Fld>
            <Fld label="Preview text" hint="The grey line inboxes show after the subject." span><input className="input" dir={rtl ? 'rtl' : 'ltr'} lang={lang} disabled={!editable} value={v.preheader} maxLength={200} onChange={(e) => setV({ preheader: e.target.value })} /></Fld>
            <Fld label="Title at the top of the email" hint="Optional" span><input className="input" dir={rtl ? 'rtl' : 'ltr'} lang={lang} disabled={!editable} value={v.heading} maxLength={200} onChange={(e) => setV({ heading: e.target.value })} /></Fld>
          </div>
        </section>

        <section className="card nl-blocks" aria-label="Email content">
          <div className="card-h"><h2 className="nl-h2">Content</h2><span className="muted">{plural(blocks.length, 'block')}</span></div>
          {blocks.length === 0 && editable && <div className="card-b nl-start">
            <p className="muted">Start from a template, pull in what’s new on the website, or add blocks one by one.</p>
            <div className="nl-start-grid">
              <button className="nl-start-card on" onClick={() => setDialog('templates')}><Glyph n="wand" /><b>Start from a template</b><small>This month at AFCD, open call, event invitation, thank-you</small></button>
              <button className="nl-start-card" onClick={() => addType('web')}><Glyph n="web" /><b>Insert from the website</b><small>Latest news, events, open calls, opportunities, publications</small></button>
              <button className="nl-start-card" onClick={() => addType('text')}><Glyph n="text" /><b>Blank</b><small>Begin with a text block</small></button>
            </div>
          </div>}
          {blocks.length === 0 && !editable && <EmptyState icon="mail" text="No content in this language" />}
          <ol className="nl-block-list">
            {blocks.map((b, i) => <li key={b.id}>
              {editable && <Inserter onAdd={(t) => addType(t, i)} />}
              <BlockCard b={b} i={i} last={i === blocks.length - 1} editable={editable} rtl={rtl} lang={lang} thumbs={thumbs} autoFocus={focus === b.id}
                onChange={(p) => upd(b.id, p)} onMove={(d) => move(i, d)} onRemove={() => setBlocks((bs) => bs.filter((x) => x.id !== b.id))}
                onDuplicate={() => insert(i + 1, [{ ...b, id: bid() }])} onPick={() => { setPickFor(b.id); setDialog('pick'); }} />
            </li>)}
          </ol>
          {editable && blocks.length > 0 && <div className="nl-add" role="toolbar" aria-label="Add a block">
            {ADD.map(([t, label, g]) => <button key={t} className="nl-add-b" onClick={() => addType(t)}><Glyph n={g} /><span>{label}</span></button>)}
          </div>}
        </section>

        {!welcome && <section className="card">
          <div className="card-h"><h2 className="nl-h2">Audience</h2><span className="muted">{count ? <><b className="nl-count">{plural(count.total, 'person', 'people')}</b> will receive it</> : '…'}</span></div>
          <div className="card-b nl-aud">
            <div><span className="nl-lbl">Languages</span><div className="nl-chips">
              <button disabled={!editable} className={`nl-chip ${draft.audience.langs.length === 0 ? 'on' : ''}`} onClick={() => setDraft({ ...draft, audience: { ...draft.audience, langs: [] } })}>Everyone</button>
              {LANGS.map(([l, label]) => <button key={l} disabled={!editable} className={`nl-chip ${draft.audience.langs.includes(l) ? 'on' : ''}`} aria-pressed={draft.audience.langs.includes(l)} onClick={() => toggleAud('langs', l)}>{label}{count ? <em>{n(count.byLang[l])}</em> : null}</button>)}
            </div></div>
            {(lists.length > 0 || draft.audience.lists.length > 0) && <div><span className="nl-lbl">Lists <small className="muted">people on any of these</small></span><div className="nl-chips">
              {lists.map((l) => <button key={l.id} disabled={!editable} className={`nl-chip ${draft.audience.lists.includes(l.id) ? 'on' : ''}`} aria-pressed={draft.audience.lists.includes(l.id)} onClick={() => toggleAud('lists', l.id)}><GroupDot color={l.color} />{l.name}<em>{n(l.subscribed)}</em></button>)}
              {draft.audience.lists.filter((x) => !lists.some((l) => l.id === x)).map((x) => <button key={x} disabled={!editable} className="nl-chip on" onClick={() => toggleAud('lists', x)}>Deleted list ×</button>)}
            </div></div>}
            <div><span className="nl-lbl">Segments (tags) <small className="muted">people with any of these</small></span><div className="nl-chips">
              {tags.length === 0 && <span className="muted">No tags yet. Tag people in Subscribers to send to a group.</span>}
              {tags.map((t) => <button key={t} disabled={!editable} className={`nl-chip ${draft.audience.tags.includes(t) ? 'on' : ''}`} aria-pressed={draft.audience.tags.includes(t)} onClick={() => toggleAud('tags', t)}>{t}</button>)}
            </div></div>
            <p className="nl-hint">Only people who confirmed their subscription. Each gets their own email, in their language; nobody sees anyone else’s address.{[draft.audience.langs, draft.audience.tags, draft.audience.lists].filter((x) => x.length).length > 1 ? ' People must match every row you chose from.' : ''}</p>
          </div>
        </section>}
        {c.status === 'draft' && c.checks && <Checklist checks={c.checks} />}
      </div>
      <Preview id={id} lang={lang} setLang={setLang} version={draft.content[lang]} savedAt={c.updatedAt} canTest={can('mailing.send') && !!mail?.mailReady} me={me.user.email} onTested={load} />
    </div>

    {dialog === 'templates' && <TemplatesDialog hasContent={LANGS.some(([l]) => written(draft.content[l]))} onClose={() => setDialog(null)} onApply={(t) => { setDraft({ ...draft, content: t }); setLang('en'); setDialog(null); toast('Template applied in English, French and Arabic'); }} />}
    {dialog === 'web' && <WebDialog lang={lang} onClose={() => setDialog(null)} onInsert={(items, layout) => { insert(insertAt, items.map((x, k) => cardOf(x, layout === 'full' && k === 0 && x.mediaId ? 'full' : 'compact'))); setThumbs((t) => ({ ...t, ...Object.fromEntries(items.filter((x) => x.mediaId && x.thumb).map((x) => [x.mediaId!, x.thumb!])) })); setDialog(null); }} />}
    {dialog === 'pick' && <MediaPicker onClose={() => { setDialog(null); setPickFor(null); }} onPick={([m]: MediaItem[]) => {
      if (m && pickFor) { const cur = blocks.find((b) => b.id === pickFor); upd(pickFor, { mediaId: m.id, alt: cur && 'alt' in cur && cur.alt ? cur.alt : m.alt } as Partial<Block>); setThumbs((t) => ({ ...t, [m.id]: m.url })); }
      setDialog(null); setPickFor(null);
    }} />}
    {dialog === 'send' && <SendDialog c={c} count={count} queue={mail} onClose={() => setDialog(null)} onDone={load} />}
    {dialog === 'welcome' && <Modal title="Switch on the welcome email?" size="sm" onClose={() => setDialog(null)} footer={<><button className="btn" onClick={() => setDialog(null)}>Cancel</button><button className="btn btn-primary" onClick={() => { setDialog(null); switchWelcome(true); }}>Switch on</button></>}>
      <div className="modal-b"><p>From now on, each person who confirms their sign-up gets this email once. The {n(count?.total ?? 0)} already subscribed won’t get it.</p></div></Modal>}
    {dialog === 'stop' && <Modal title={c.status === 'scheduled' ? 'Unschedule this campaign?' : 'Stop sending?'} size="sm" onClose={() => setDialog(null)} footer={<><button className="btn" onClick={() => setDialog(null)}>Keep going</button>
      <button className="btn btn-danger" onClick={async () => { try { await post(`/mailing/campaigns/${id}/cancel`); toast(c.status === 'scheduled' ? 'Unscheduled: back to draft' : 'Stopped'); setDialog(null); load(); } catch (e) { toast((e as Error).message, true); } }}>{c.status === 'scheduled' ? 'Unschedule' : 'Stop sending'}</button></>}>
      <div className="modal-b"><p>{c.status === 'scheduled' ? 'It goes back to a draft you can edit and schedule again.' : `Emails already sent can’t be recalled. The ${n(c.stats.queued)} not sent yet are cancelled.`}</p></div></Modal>}
    {dialog === 'delete' && <Modal title="Delete this campaign?" size="sm" onClose={() => setDialog(null)} footer={<><button className="btn" onClick={() => setDialog(null)}>Cancel</button>
      <button className="btn btn-danger" onClick={async () => { try { while (busy.current) await busy.current; await del(`/mailing/campaigns/${id}`); pending.current = null; toast('Campaign deleted'); navigate('/studio/mailing/campaigns'); } catch (e) { toast((e as Error).message, true); } }}>Delete</button></>}>
      <div className="modal-b"><p>“{c.title}” and its text in every language will be deleted.</p></div></Modal>}
  </div>;
}

const Fld = ({ label, hint, count, span, children }: { label: string; hint?: string; count?: [number, number]; span?: boolean; children: ReactNode }) =>
  <label className={`field${span ? ' nl-span' : ''}`}><span>{label}{count && count[0] > count[1] * 0.8 ? <em> {count[0]} / {count[1]}</em> : null}</span>{children}{hint && <small>{hint}</small>}</label>;

function Inserter({ onAdd }: { onAdd: (t: Block['type'] | 'web') => void }) {
  const [open, setOpen] = useState(false);
  return <div className={`nl-ins ${open ? 'open' : ''}`}>
    <button className="nl-ins-b" aria-label="Add a block here" aria-expanded={open} onClick={() => setOpen(!open)}><Glyph n="plus" /></button>
    {open && <div className="nl-ins-menu" role="menu" onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>
      {ADD.map(([t, label, g]) => <button key={t} role="menuitem" onClick={() => { setOpen(false); onAdd(t); }}><Glyph n={g} />{label}</button>)}
    </div>}
  </div>;
}

// ---------------------------------------------------------------- One block
const TYPE_LABEL: Record<Block['type'], string> = { heading: 'Heading', text: 'Text', image: 'Image', button: 'Button', divider: 'Divider', columns: 'Text + image', quote: 'Quote', card: 'From the website' };
const TYPE_GLYPH: Record<Block['type'], string> = { heading: 'h', text: 'text', image: 'img', button: 'btn', divider: 'hr', columns: 'cols', quote: 'quote', card: 'web' };
function BlockCard({ b, i, last, editable, rtl, lang, thumbs, autoFocus, onChange, onMove, onRemove, onDuplicate, onPick }: {
  b: Block; i: number; last: boolean; editable: boolean; rtl: boolean; lang: Lang; thumbs: Record<string, string>; autoFocus: boolean;
  onChange: (p: Partial<Block>) => void; onMove: (d: -1 | 1) => void; onRemove: () => void; onDuplicate: () => void; onPick: () => void;
}) {
  const dir = rtl ? 'rtl' : 'ltr';
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (autoFocus) ref.current?.querySelector<HTMLElement>('input,textarea,button.nl-pick')?.focus(); }, [autoFocus]);
  const keys = (e: React.KeyboardEvent) => { if (!editable || !e.altKey) return; if (e.key === 'ArrowUp') { e.preventDefault(); onMove(-1); } if (e.key === 'ArrowDown') { e.preventDefault(); onMove(1); } };
  const alt = 'alt' in b ? <label className="field"><span>Image description (alt text) <em>for people who can’t see images</em></span><input className="input" dir={dir} lang={lang} disabled={!editable} value={b.alt} maxLength={250} onChange={(e) => onChange({ alt: e.target.value } as Partial<Block>)} aria-invalid={'mediaId' in b && !!b.mediaId && b.alt.trim().length < 3} /></label> : null;
  const pic = 'mediaId' in b ? <div className="nl-pic">
    {b.mediaId ? <img src={thumbOf(b.mediaId, thumbs)} alt="" onError={(e) => { (e.target as HTMLImageElement).style.visibility = 'hidden'; }} /> : <span className="nl-pic-empty"><Glyph n="img" /></span>}
    {editable && <div className="nl-pic-a"><button className="btn btn-sm nl-pick" onClick={onPick}>{b.mediaId ? 'Change image' : 'Choose image'}</button>{b.mediaId && <button className="btn btn-sm btn-ghost" onClick={() => onChange({ mediaId: null } as Partial<Block>)}>Remove</button>}</div>}
  </div> : null;
  return <div className={`nl-block t-${b.type}`} ref={ref} onKeyDown={keys}>
    <div className="nl-block-h">
      <span className="nl-block-t"><Glyph n={TYPE_GLYPH[b.type]} />{TYPE_LABEL[b.type]}{b.type === 'card' ? <em>{SRC_LABEL[b.source]}</em> : null}</span>
      {editable && <span className="nl-block-a">
        <button className="btn btn-ghost icon-btn btn-sm" disabled={i === 0} onClick={() => onMove(-1)} aria-label="Move up" title="Move up (Alt+↑)"><Glyph n="up" /></button>
        <button className="btn btn-ghost icon-btn btn-sm" disabled={last} onClick={() => onMove(1)} aria-label="Move down" title="Move down (Alt+↓)"><Glyph n="down" /></button>
        <button className="btn btn-ghost icon-btn btn-sm" onClick={onDuplicate} aria-label="Duplicate block" title="Duplicate"><Glyph n="copy" /></button>
        <button className="btn btn-ghost icon-btn btn-sm btn-danger" onClick={onRemove} aria-label="Remove block" title="Remove"><Glyph n="trash" /></button>
      </span>}
    </div>
    <div className="nl-block-b">
      {b.type === 'heading' && <input className="input nl-in-h" dir={dir} lang={lang} disabled={!editable} value={b.text} maxLength={200} placeholder="Section title" onChange={(e) => onChange({ text: e.target.value })} />}
      {b.type === 'text' && <RichText value={b.text} dir={dir} lang={lang} disabled={!editable} onChange={(text) => onChange({ text })} rows={5} />}
      {b.type === 'image' && <div className="nl-two">{pic}<div className="nl-stack">{alt}
        <label className="field"><span>Caption <em>optional</em></span><input className="input" dir={dir} lang={lang} disabled={!editable} value={b.caption} maxLength={300} onChange={(e) => onChange({ caption: e.target.value })} /></label>
        <label className="field"><span>Link when clicked <em>optional</em></span><input className="input" dir="ltr" disabled={!editable} value={b.href} placeholder="https://" onChange={(e) => onChange({ href: e.target.value })} /></label></div></div>}
      {b.type === 'button' && <div className="nl-row2">
        <label className="field"><span>Label</span><input className="input" dir={dir} lang={lang} disabled={!editable} value={b.label} maxLength={60} placeholder={rtl ? 'ترشّح الآن' : lang === 'fr' ? 'Postuler' : 'Apply now'} onChange={(e) => onChange({ label: e.target.value })} /></label>
        <label className="field"><span>Link</span><input className="input" dir="ltr" disabled={!editable} value={b.url} onChange={(e) => onChange({ url: e.target.value })} aria-invalid={!!b.url && b.url !== 'https://' && !/^(https:\/\/|mailto:)\S+$/.test(b.url)} /></label></div>}
      {b.type === 'divider' && <hr className="nl-hr" />}
      {b.type === 'columns' && <div className="nl-two">{pic}<div className="nl-stack">
        <RichText value={b.text} dir={dir} lang={lang} disabled={!editable} onChange={(text) => onChange({ text })} rows={4} />{alt}
        <div className="seg" role="group" aria-label="Image side">{(['left', 'right'] as const).map((s) => <button key={s} disabled={!editable} className={b.side === s ? 'on' : ''} onClick={() => onChange({ side: s })}>Image {s === 'left' ? (rtl ? 'right' : 'left') : (rtl ? 'left' : 'right')}</button>)}</div></div></div>}
      {b.type === 'quote' && <div className="nl-stack">
        <RichText value={b.text} dir={dir} lang={lang} disabled={!editable} onChange={(text) => onChange({ text })} rows={3} placeholder="What someone said" />
        <label className="field"><span>Who said it <em>optional</em></span><input className="input" dir={dir} lang={lang} disabled={!editable} value={b.cite} maxLength={200} onChange={(e) => onChange({ cite: e.target.value })} /></label></div>}
      {b.type === 'card' && <div className="nl-two">{pic}<div className="nl-stack">
        <label className="field"><span>Title</span><input className="input" dir={dir} lang={lang} disabled={!editable} value={b.title} maxLength={200} onChange={(e) => onChange({ title: e.target.value })} /></label>
        <label className="field"><span>Short text</span><textarea className="textarea" dir={dir} lang={lang} disabled={!editable} value={b.text} maxLength={600} rows={3} onChange={(e) => onChange({ text: e.target.value })} /></label>
        <div className="nl-row2"><label className="field"><span>Small line above</span><input className="input" dir={dir} lang={lang} disabled={!editable} value={b.meta} maxLength={120} onChange={(e) => onChange({ meta: e.target.value })} /></label>
          <label className="field"><span>Link text <em>default “Read more”</em></span><input className="input" dir={dir} lang={lang} disabled={!editable} value={b.cta} maxLength={60} onChange={(e) => onChange({ cta: e.target.value })} /></label></div>
        <label className="field"><span>Link</span><input className="input" dir="ltr" disabled={!editable} value={b.url} onChange={(e) => onChange({ url: e.target.value })} /></label>
        {b.mediaId && alt}
        {b.mediaId && <div className="seg" role="group" aria-label="Photo size"><button disabled={!editable} className={b.layout === 'full' ? 'on' : ''} onClick={() => onChange({ layout: 'full' })}>Large photo</button><button disabled={!editable} className={b.layout === 'compact' ? 'on' : ''} onClick={() => onChange({ layout: 'compact' })}>Small photo</button></div>}
      </div></div>}
    </div>
  </div>;
}

/** Plain text with **bold**, *italic* and [links](https://…): a toolbar and ⌘/Ctrl+B, I, K. */
function RichText({ value, onChange, dir, lang, disabled, rows, placeholder }: { value: string; onChange: (v: string) => void; dir: string; lang: string; disabled: boolean; rows: number; placeholder?: string }) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const wrap = (kind: 'b' | 'i' | 'k') => {
    const el = ta.current; if (!el || disabled) return;
    const [s, e] = [el.selectionStart, el.selectionEnd]; const sel = value.slice(s, e);
    let ins: string, caret: [number, number];
    if (kind === 'k') {
      const url = window.prompt('Link address (https://…)', 'https://'); if (!url) return;
      const label = sel || 'link text'; ins = `[${label}](${url.trim()})`; caret = [s + 1, s + 1 + label.length];
    } else { const m = kind === 'b' ? '**' : '*'; ins = `${m}${sel || (kind === 'b' ? 'bold text' : 'italic text')}${m}`; caret = [s + m.length, s + ins.length - m.length]; }
    onChange(value.slice(0, s) + ins + value.slice(e));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(caret[0], caret[1]); });
  };
  return <div className="nl-rt">
    {!disabled && <div className="nl-rt-bar" role="toolbar" aria-label="Formatting">
      <button type="button" onClick={() => wrap('b')} title="Bold (⌘/Ctrl+B)" aria-label="Bold"><b>B</b></button>
      <button type="button" onClick={() => wrap('i')} title="Italic (⌘/Ctrl+I)" aria-label="Italic"><i>I</i></button>
      <button type="button" onClick={() => wrap('k')} title="Link (⌘/Ctrl+K)" aria-label="Link"><Glyph n="link" /></button>
      <span className="muted">A blank line starts a new paragraph</span>
    </div>}
    <textarea ref={ta} className="textarea nl-rt-ta" dir={dir} lang={lang} disabled={disabled} value={value} rows={rows} placeholder={placeholder ?? 'Write here…'} onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => { if (!(e.metaKey || e.ctrlKey)) return; const k = e.key.toLowerCase(); if (k === 'b' || k === 'i' || k === 'k') { e.preventDefault(); wrap(k === 'k' ? 'k' : (k as 'b' | 'i')); } }} />
  </div>;
}

// ---------------------------------------------------------------- Preview (live, unsaved edits)
function Preview({ id, lang, setLang, version, savedAt, canTest, me, onTested }: { id: string; lang: Lang; setLang: (l: Lang) => void; version?: Version; savedAt: string; canTest: boolean; me: string; onTested: () => void }) {
  const toast = useToast();
  const [device, setDevice] = useState<'desktop' | 'phone'>('desktop');
  const [pv, setPv] = useState<{ html: string; subject: string; lang: Lang; empty: boolean } | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const key = JSON.stringify(version ?? null);
  useEffect(() => {
    const t = setTimeout(() => {
      const req = version && written(version) ? post<typeof pv>(`/mailing/campaigns/${id}/preview`, { lang, version }) : api<typeof pv>(`/mailing/campaigns/${id}/preview?lang=${lang}`);
      req.then((x) => { setPv(x); setErr(''); }).catch((e) => setErr((e as Error).message));
    }, 450);
    return () => clearTimeout(t);
  }, [id, lang, key, savedAt]);   // again after each save: new images are only served once saved in the campaign
  async function test() {
    setBusy(true);
    try { const r = await post<{ to: string; lang: Lang }>(`/mailing/campaigns/${id}/test`, { lang }); toast(`Test (${LANG_SHORT[r.lang]}) sent to ${r.to}`); onTested(); } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  }
  return <aside className="card nl-preview" aria-label="Email preview">
    <div className="card-h nl-pv-h">
      <div className="seg" role="group" aria-label="Device"><button className={device === 'desktop' ? 'on' : ''} onClick={() => setDevice('desktop')}><Icon n="monitor" /> Desktop</button><button className={device === 'phone' ? 'on' : ''} onClick={() => setDevice('phone')}><Glyph n="phone" /> Phone</button></div>
      <div className="seg" role="group" aria-label="Preview language">{LANGS.map(([l]) => <button key={l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>{LANG_SHORT[l]}</button>)}</div>
    </div>
    <div className="nl-pv-meta"><span className="muted">Subject</span><b dir={pv?.lang === 'ar' ? 'rtl' : 'ltr'}>{pv?.subject || '—'}</b>{pv && pv.lang !== lang && !pv.empty && <small className="muted">No {LANGS.find((x) => x[0] === lang)![1]} version yet: showing English</small>}{err && <small className="nl-err">{err}</small>}</div>
    <div className={`nl-pv-stage ${device}`}>
      {!pv ? <div className="skeleton" style={{ height: 200 }} /> : pv.empty ? <EmptyState icon="mail" text="Nothing to preview yet" sub="Add a subject and some content." />
        : <iframe title="Email preview" sandbox="allow-same-origin" srcDoc={pv.html} />   /* same origin so Studio-served images load; scripts stay off */}
    </div>
    {canTest && <div className="nl-pv-f"><button className="btn" disabled={busy || !pv || pv.empty} onClick={test}><Icon n="send" />{busy ? 'Sending…' : `Send a test to ${me}`}</button><small className="muted">Only you get it, in the language shown. Its unsubscribe link is a sample.</small></div>}
  </aside>;
}

// ---------------------------------------------------------------- Checklist, report
function Checklist({ checks }: { checks: Check[] }) {
  const blocking = checks.filter((x) => x.required && !x.ok).length, advice = checks.filter((x) => !x.required && !x.ok).length;
  return <section className={`card nl-checks ${blocking ? 'bad' : 'good'}`} aria-label="Before sending">
    <div className="card-h"><h2 className="nl-h2">Before sending</h2><span className={`nl-pill ${blocking ? 'warn' : 'ok'}`}>{blocking ? `${blocking} to fix` : advice ? `Ready · ${advice} tip${advice > 1 ? 's' : ''}` : 'Ready to send'}</span></div>
    <ul className="nl-check-list">{checks.map((x) => <li key={x.key} className={x.ok ? 'ok' : x.required ? 'bad' : 'tip'}>
      <span className="nl-check-i" aria-hidden="true"><Glyph n={x.ok ? 'check' : 'warn'} /></span>
      <span><b>{x.label}</b>{!x.ok && !x.required ? <em> recommended</em> : null}{x.detail && <small>{x.detail}</small>}</span>
    </li>)}</ul>
  </section>;
}
function Report({ c }: { c: Campaign }) {
  const s = c.stats;
  return <section className="card nl-report-card" aria-label="Report">
    <div className="card-h"><h2 className="nl-h2">Report</h2><span className="muted">{c.finishedAt ? `Finished ${ago(c.finishedAt)}` : c.status === 'sending' ? 'Sending now…' : ''}</span></div>
    <div className="card-b nl-kpi-row">
      <div><b>{n(s.sent)}</b><span>Delivered to the mail server</span></div>
      <div><b>{n(c.report?.clicks ?? 0)}</b><span>Link clicks, in all</span></div>
      <div><b>{n(s.failed)}</b><span>Failed{s.bounced ? ` (${n(s.bounced)} bounced)` : ''}</span></div>
      <div><b>{n(c.report?.unsubscribes ?? 0)}</b><span>Unsubscribed from this email</span></div>
      <div><b>{n(s.queued + s.sending)}</b><span>Still waiting</span></div>
    </div>
    {!!c.report?.links.length && <div className="nl-table-wrap"><table className="table nl-table nl-linkt">
      <thead><tr><th>Link</th><th className="num">Clicks</th></tr></thead>
      <tbody>{c.report.links.map((l) => <tr key={l.url}><td><a href={l.url} target="_blank" rel="noreferrer">{l.url.replace(/^https:\/\//, '')}</a></td><td className="num">{n(l.clicks)}</td></tr>)}</tbody>
    </table><p className="muted nl-note nl-pad">Totals only: who clicked isn’t recorded. Security scanners open links too, so read these as approximate.</p></div>}
  </section>;
}

// ---------------------------------------------------------------- Templates, website items
function TemplatesDialog({ hasContent, onClose, onApply }: { hasContent: boolean; onClose: () => void; onApply: (c: Partial<Record<Lang, Version>>) => void }) {
  const toast = useToast();
  const [list, setList] = useState<{ key: string; title: string; hint: string }[] | null>(null);
  const [busy, setBusy] = useState('');
  useEffect(() => { api<typeof list>('/mailing/templates').then(setList).catch((e) => toast(e.message, true)); }, []);
  async function pick(k: string) {
    if (hasContent && !window.confirm('Replace the current content in all three languages with this template?')) return;
    setBusy(k);
    try { onApply(await post<Partial<Record<Lang, Version>>>(`/mailing/templates/${k}`)); } catch (e) { toast((e as Error).message, true); setBusy(''); }
  }
  const G2: Record<string, string> = { monthly: 'web', call: 'btn', event: 'clock', thanks: 'quote' };
  return <Modal title="Start from a template" onClose={onClose}>
    <div className="modal-b"><p className="muted nl-tpl-intro">Each template fills English, French and Arabic, and pulls the latest items live from the website. Everything stays editable.</p>
      {!list ? <Loading /> : <div className="nl-tpl-grid">{list.map((t) => <button key={t.key} className="nl-tpl" disabled={!!busy} onClick={() => pick(t.key)}>
        <span className="nl-tpl-i"><Glyph n={G2[t.key] ?? 'wand'} /></span><b>{t.title}</b><small>{t.hint}</small>{busy === t.key && <em>Building…</em>}
      </button>)}</div>}
    </div>
  </Modal>;
}
function WebDialog({ lang, onClose, onInsert }: { lang: Lang; onClose: () => void; onInsert: (items: Item[], layout: 'full' | 'compact') => void }) {
  const toast = useToast();
  const [items, setItems] = useState<Item[] | null>(null);
  const [tab, setTab] = useState<Src | ''>('');
  const [sel, setSel] = useState<string[]>([]);
  const [layout, setLayout] = useState<'full' | 'compact'>('compact');
  useEffect(() => { api<Item[]>(`/mailing/sources?lang=${lang}`).then(setItems).catch((e) => toast(e.message, true)); }, [lang]);
  const key = (x: Item) => `${x.source}:${x.refId}`;
  const shown = useMemo(() => (items ?? []).filter((x) => !tab || x.source === tab), [items, tab]);
  const counts = useMemo(() => Object.fromEntries((Object.keys(SRC_LABEL) as Src[]).map((s) => [s, (items ?? []).filter((x) => x.source === s).length])), [items]);
  const chosen = (items ?? []).filter((x) => sel.includes(key(x))).sort((a, b) => sel.indexOf(key(a)) - sel.indexOf(key(b)));
  return <Modal title="Insert from the website" wide onClose={onClose} footer={<><span className="muted">{sel.length ? `${plural(sel.length, 'item')} selected` : 'Select one or more items'}</span><span className="nl-grow" />
    <div className="seg" role="group" aria-label="Card style"><button className={layout === 'compact' ? 'on' : ''} onClick={() => setLayout('compact')}>Small photos</button><button className={layout === 'full' ? 'on' : ''} onClick={() => setLayout('full')}>First one large</button></div>
    <button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!sel.length} onClick={() => onInsert(chosen, layout)}>Insert {sel.length || ''}</button></>}>
    <div className="nl-web">
      <nav className="nl-web-tabs" aria-label="Sections">
        <button className={tab === '' ? 'on' : ''} onClick={() => setTab('')}>Everything <em>{items?.length ?? ''}</em></button>
        {(Object.keys(SRC_LABEL) as Src[]).map((s) => <button key={s} className={tab === s ? 'on' : ''} onClick={() => setTab(s)}>{SRC_LABEL[s]} <em>{counts[s] ?? ''}</em></button>)}
      </nav>
      <div className="nl-web-list">
        {!items ? <Loading /> : shown.length === 0 ? <EmptyState icon="globe" text="Nothing live here" sub="Only what is published on the website (upcoming events, open calls) can be inserted." />
          : shown.map((x) => { const on = sel.includes(key(x)); return <button key={key(x)} className={`nl-web-item ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setSel((s) => (on ? s.filter((y) => y !== key(x)) : [...s, key(x)]))}>
            <span className="nl-web-thumb">{x.thumb ? <img src={x.thumb} alt="" /> : <Glyph n="web" />}</span>
            <span className="nl-web-t"><small>{x.meta}</small><b dir="auto">{x.title}</b><span dir="auto">{x.text}</span></span>
            <span className="nl-web-ck" aria-hidden="true">{on ? <Glyph n="check" /> : null}</span>
          </button>; })}
      </div>
    </div>
  </Modal>;
}

// ---------------------------------------------------------------- Send
function moroccoNow() { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; }
function tomorrowNine() { const d = new Date(`${moroccoNow().slice(0, 10)}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return `${d.toISOString().slice(0, 10)}T09:00`; }
function SendDialog({ c, count, queue, onClose, onDone }: { c: Campaign; count: { total: number; byLang: Record<Lang, number> } | null; queue: Queue | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [at, setAt] = useState(tomorrowNine());
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const total = count?.total ?? 0;
  const minutes = queue ? Math.ceil(total / queue.pace.perMinute) : 0;
  const overDay = queue ? total > Math.max(0, queue.pace.perDay - queue.sentLast24h) : false;
  const checks = c.checks ?? [];
  const blocking = checks.filter((x) => x.required && !x.ok);
  const tips = checks.filter((x) => !x.required && !x.ok);
  async function go() {
    setBusy(true); setErr('');
    try { await post(`/mailing/campaigns/${c.id}/send`, when === 'now' ? {} : { atLocal: at }); toast(when === 'now' ? 'Sending started' : `Scheduled for ${morocco(at)}`); onDone(); onClose(); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  return <Modal title="Send this campaign" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || blocking.length > 0 || !total} onClick={go}><Icon n="send" />{when === 'now' ? `Send to ${plural(total, 'person', 'people')}` : 'Schedule'}</button></>}>
    <div className="modal-b nl-form">
      <div className="nl-span nl-sum">
        <div><span>Campaign</span><b>{c.title}</b></div>
        <div><span>Recipients</span><b>{plural(total, 'person', 'people')}</b>{count && <small className="muted">{LANGS.filter(([l]) => count.byLang[l]).map(([l]) => `${LANG_SHORT[l]} ${n(count.byLang[l])}${l !== 'en' && !c.versions.includes(l) ? ' (get English)' : ''}`).join(' · ')}</small>}</div>
        <div><span>Versions</span><b>{c.versions.map((v) => LANG_SHORT[v]).join(' · ') || '—'}</b></div>
        {queue && total > 0 && <div><span>Takes about</span><b>{minutes < 60 ? `${Math.max(1, minutes)} min` : `${Math.round(minutes / 60)} h`}</b><small className="muted">{queue.pace.perMinute} a minute{overDay ? `; the daily limit of ${n(queue.pace.perDay)} means it continues the next day` : ''}</small></div>}
      </div>
      {blocking.length > 0 && <div className="nl-span nl-blocking"><b>Fix before sending</b><ul>{blocking.map((x) => <li key={x.key}>{x.label}{x.detail ? `: ${x.detail}` : ''}</li>)}</ul></div>}
      {blocking.length === 0 && tips.length > 0 && <div className="nl-span nl-tips"><b>Worth a look</b><ul>{tips.map((x) => <li key={x.key}>{x.label}{x.detail ? `: ${x.detail}` : ''}</li>)}</ul></div>}
      <div className="nl-span nl-choices" role="radiogroup" aria-label="When">
        <label className={`choice ${when === 'now' ? 'on' : ''}`}><input type="radio" checked={when === 'now'} onChange={() => setWhen('now')} /><span><b>Send now</b><small>Starts within a minute.</small></span></label>
        <label className={`choice ${when === 'later' ? 'on' : ''}`}><input type="radio" checked={when === 'later'} onChange={() => setWhen('later')} /><span><b>Schedule</b><small>Date and time in Morocco (now {moroccoNow().slice(11)}).</small></span></label>
      </div>
      {when === 'later' && <label className="field nl-span"><span>Date and time (Morocco time)</span><input className="input" type="datetime-local" value={at} min={moroccoNow()} onChange={(e) => setAt(e.target.value)} /><small>{morocco(at)}</small></label>}
      {err && <p className="nl-err nl-span" role="alert">{err}</p>}
    </div>
  </Modal>;
}
