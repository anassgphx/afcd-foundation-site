// AFCD Community: what people post on the website's community page. The team chooses if people need an account,
// for the community or for one discussion, checks every post, looks at reports, answers as "AFCD team", and can block someone. Needs forms.read to see and forms.manage to change,
// like the Inbox (server: modules/community).
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, del, post, put } from '../api.ts';
import { Icon, Link, Modal, ago, fmtDate, useCan, useMe, useToast } from '../ui.tsx';
import { EmptyState, useUrlState } from '../DataTable.tsx';
import { Loading } from './Dashboard.tsx';
import '../community.css';

type View = 'review' | 'reported' | 'unanswered' | 'online' | 'closed' | 'spam';
type State = 'hidden' | 'open' | 'paused';
type Post = { id: string; parentId: string | null; author: 'member' | 'team'; memberId: string | null; name: string; kind: string; topic: string; title: string; slug: string | null; body: string; original: string;
  status: 'waiting' | 'published' | 'refused' | 'removed'; spam: boolean; hold: string | null; pinned: boolean; closed: boolean; best: boolean; account: boolean | null; assignedTo: string | null; rev: number; createdAt: string;
  parentTitle: string; parentSlug: string; replies: number; votes: number; reports: { reason: string; note: string; at: string }[] };
type Data = { rows: Post[]; counts: Record<View, number>; state: State; accounts: boolean; own: { needed: number; free: number }; mailReady: boolean; contactQuestions: number; stats: Stats; team: Mate[]; lateHours: number };
type Stats = { posts: number; people: number; checkHours: number | null; replyHours: number | null };
type Mate = { id: string; name: string };
type Saved = { id: string; title: string; body: string };
type Member = { id: string; name: string; email: string; blocked: boolean; online: number; posts: number; joinedAt: string };
type Site = { site: 'updated' | 'later' | null };
type Done = (msg: string, bad?: boolean) => Promise<void>;

const TABS: [View | 'members', string][] = [['review', 'To review'], ['reported', 'Reported'], ['unanswered', 'Unanswered'], ['online', 'Discussions'], ['members', 'People'], ['closed', 'Closed'], ['spam', 'Spam']];
const TOPICS: [string, string][] = [['programmes', 'Programmes'], ['volunteering', 'Volunteering'], ['ideas', 'Ideas'], ['civic', 'Civil society'], ['general', 'General']];
const KINDS: [string, string][] = [['question', 'Question'], ['idea', 'Idea'], ['experience', 'Experience']];
const REASONS: Record<string, string> = { rude: 'Rude or hateful', spam: 'Advertising or spam', private: 'Shows private details', false: 'Wrong information', other: 'Something else' };
const HOLD: Record<string, string> = { check: 'Waiting', blocked: 'From a blocked person', links: 'Contains a link', contact_details: 'Contains contact details', bot: 'Sent by a bot', manual: 'Set aside by the team' };
const EMPTY: Record<View, [string, string?]> = { review: ['Nothing to review', 'New posts that need a check appear here.'], reported: ['No reported posts'], unanswered: ['Every discussion has a reply from the team'], online: ['No discussion is on the website yet'], closed: ['Nothing here', 'Posts you refused or removed appear here for 30 days.'], spam: ['No spam'] };
/** What every card needs: who can look after a post, the saved replies, and from when a post waits too long. */
const Team = createContext<{ me: string; team: Mate[]; saved: Saved[]; lateHours: number }>({ me: '', team: [], saved: [], lateHours: 24 });
const hours = (h: number | null) => (h === null ? '–' : h < 1 ? 'Under 1 hour' : h < 1.5 ? '1 hour' : h < 48 ? `${Math.round(h)} hours` : `${Math.round(h / 24)} days`);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const RISKY = ['links', 'contact_details', 'blocked'];
type Bulk = 'approve' | 'refuse' | 'spam';
const label = (all: [string, string][], k: string) => all.find((x) => x[0] === k)?.[1] ?? k;
const changed = () => window.dispatchEvent(new Event('studio:community'));
const own = (o: Data['own']) => { const n = o.needed + o.free; return n ? ` ${n === 1 ? 'One discussion has its' : `${n} discussions have their`} own setting.` : ''; };
const soon = (msg: string, r: Site) => (r.site === 'later' ? `${msg} The website shows it in a few minutes.` : msg);

export function CommunityPage() {
  const can = useCan(); const me = useMe(); const toast = useToast(); const manage = can('forms.manage');
  const [st, set] = useUrlState({ view: 'review', q: '', who: '' });
  const tab = (TABS.some(([k]) => k === st.view) ? st.view : 'review') as View | 'members'; const view: View = tab === 'members' ? 'review' : tab;
  const [d, setD] = useState<(Data & { view: View }) | null>(null); const [people, setPeople] = useState<Member[] | null>(null);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [ask, setAsk] = useState<'' | 'new' | 'accounts' | 'saved' | State>('');
  const [saved, setSaved] = useState<Saved[]>([]); const [picked, setPicked] = useState<Set<string>>(new Set()); const [bulk, setBulk] = useState<Bulk | ''>('');
  const load = useCallback(async () => {
    try {
      const [r, m] = await Promise.all([api<Data>(`/community?view=${view}`), tab === 'members' ? api<{ members: Member[] }>('/community/members') : null]);
      setErr(''); return { r: { ...r, view }, m: m?.members ?? null };
    } catch (e) { setErr((e as Error).message); return null; }
  }, [view, tab]);
  const show = (x: Awaited<ReturnType<typeof load>>) => { if (x) { setD(x.r); setPeople(x.m); } };
  useEffect(() => { let on = true; setD(null); setPeople(null); void load().then((x) => { if (on) show(x); }); return () => { on = false; }; }, [load]);
  const loadSaved = useCallback(() => api<{ replies: Saved[] }>('/community/saved-replies').then((x) => setSaved(x.replies)).catch(() => undefined), []);
  useEffect(() => { void loadSaved(); }, [loadSaved]);
  useEffect(() => setPicked(new Set()), [tab, st.q, st.who]);
  const done: Done = async (msg, bad = false) => { toast(msg, bad); show(await load()); changed(); };
  async function run(f: () => Promise<string>) { setBusy(true); try { const m = await f(); setAsk(''); await done(m); } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); } }
  const setState = (state: State) => run(async () => soon({ open: 'The community is open.', paused: 'The community is paused. People can still read it.', hidden: 'The community is off the website.' }[state], await put<Site>('/community/state', { state })));

  const setAccounts = (on: boolean) => run(async () => soon(on ? 'People now need an account to post.' : 'People can post with a first name only.', await put<Site>('/community/accounts', { on })));

  async function runBulk(action: Bulk) {
    await run(async () => {
      const r = await post<Site & { done: number; skipped: number }>('/community/bulk', { action, posts: chosen.map((p) => ({ id: p.id, rev: p.rev })) }); setPicked(new Set());
      const what = { approve: 'approved', refuse: 'refused', spam: 'moved to Spam' }[action];
      return soon(`${count(r.done, 'post')} ${what}.${r.skipped ? ` ${count(r.skipped, 'post')} not changed: a colleague changed ${r.skipped === 1 ? 'it' : 'them'} first, or the discussion is not online.` : ''}`, r);
    }); setBulk('');
  }

  const words = st.q.trim().toLowerCase(), has = (...x: string[]) => !words || x.join(' ').toLowerCase().includes(words);
  const looked = (p: Post) => !st.who || (st.who === 'none' ? !p.assignedTo : p.assignedTo === (st.who === 'me' ? me.user.id : st.who));
  const rows = (d?.rows ?? []).filter((p) => looked(p) && has(p.title, p.parentTitle, p.body, p.name)), members = (people ?? []).filter((m) => has(m.name, m.email));
  const choose = manage && tab === 'review', chosen = choose ? rows.filter((p) => picked.has(p.id)).slice(0, 100) : [], risky = chosen.filter((p) => RISKY.includes(p.hold ?? '')).length;
  const pick = (id: string, on: boolean) => setPicked((was) => { const n = new Set(was); if (on) n.add(id); else n.delete(id); return n; });
  return <Team.Provider value={{ me: me.user.id, team: d?.team ?? [], saved, lateHours: d?.lateHours ?? 24 }}><div className="cy-page">
    <div className="page-h">
      <div><h1>AFCD Community</h1><p>Questions, ideas and experiences people share on the website. You decide what appears.</p></div>
      <div className="toolbar">
        {d && d.state !== 'hidden' && <a className="btn" href={`${me.siteUrl.replace(/\/$/, '')}/community.html`} target="_blank" rel="noopener"><Icon n="ext" />See the page</a>}
        {manage && <button className="btn" onClick={() => setAsk('saved')}><Icon n="edit" />Saved replies</button>}
        {manage && <button className="btn btn-primary" onClick={() => setAsk('new')}><Icon n="plus" />Start a discussion</button>}
      </div>
    </div>
    {d && <div className={`cy-state is-${d.state}`}><span className="cy-dot" aria-hidden="true" /><p><b>{{ hidden: 'Not on the website yet', open: 'Open', paused: 'Paused' }[d.state]}</b> <span className="muted">{{ hidden: 'Prepare discussions here, then open the community when you are ready.', open: 'Everyone can read, and people can post.', paused: 'Everyone can read. Nobody can post.' }[d.state]}</span></p>
      {manage && <div className="cy-btns">
        {d.state !== 'open' && <button className={`btn btn-sm${d.state === 'hidden' ? ' btn-primary' : ''}`} disabled={busy} onClick={() => setAsk('open')}>Open the community</button>}
        {d.state === 'open' && <button className="btn btn-sm" disabled={busy} onClick={() => setAsk('paused')}>Pause</button>}
        {d.state !== 'hidden' && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setAsk('hidden')}>Take off the website</button>}
      </div>}</div>}
    {d && <div className="cy-state cy-accounts">
      {manage && <button type="button" role="switch" className="cy-switch" aria-checked={d.accounts} aria-labelledby="cy-acc" aria-describedby="cy-acc-d" disabled={busy || (!d.accounts && !d.mailReady)} onClick={() => setAsk('accounts')}><span /></button>}
      <p><b id="cy-acc">Accounts {d.accounts ? 'on' : 'off'}</b> <span className="muted" id="cy-acc-d">{d.accounts ? 'People join with their email and a code before they post.' : 'People post with a first name only.'}{own(d.own)}</span></p></div>}
    {d && !d.mailReady && <div className={`notice ${d.accounts || d.own.needed ? 'n-bad' : 'n-info'}`}><Icon n="alert" /><div>{d.accounts || d.own.needed ? 'Studio can’t send emails, so nobody can get their code to join.' : 'To ask for accounts, Studio must be able to send emails with the code.'}{can('settings.admin') ? <> <Link to="/studio/settings/email" className="btn btn-sm">Set up email</Link></> : ' Ask an administrator to set up email.'}</div></div>}
    {d && (d.state !== 'hidden' || d.stats.posts > 0) && <dl className="cy-stats">
      <div><dt>New posts, last 30 days</dt><dd>{d.stats.posts}<small>{d.stats.posts ? ` from ${d.stats.people === 1 ? '1 person' : `${d.stats.people} people`}` : ''}</small></dd></div>
      <div><dt>Usual time to check a post</dt><dd>{hours(d.stats.checkHours)}</dd></div>
      <div><dt>Usual time to our first reply</dt><dd>{hours(d.stats.replyHours)}</dd></div>
      <div><dt>Discussions without our reply</dt><dd>{d.counts.unanswered}</dd></div>
    </dl>}
    <div className="toolbar cy-bar">
      <nav className="seg cy-tabs" aria-label="Community">{TABS.map(([k, l]) => <button key={k} type="button" className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => set('view', k)}>{l}{d && k !== 'members' ? ` ${d.counts[k]}` : ''}</button>)}</nav>
      <label className="search"><Icon n="search" /><input className="input" type="search" placeholder="Search" aria-label={tab === 'members' ? 'Search people' : 'Search posts'} value={st.q} onChange={(e) => set('q', e.target.value)} /></label>
      {d && tab !== 'members' && tab !== 'spam' && tab !== 'closed' && <select className="select cy-whose" aria-label="Looked after by" value={st.who} onChange={(e) => set('who', e.target.value)}>
        <option value="">Everyone’s posts</option><option value="me">Mine</option><option value="none">Nobody’s yet</option>{d.team.filter((u) => u.id !== me.user.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
    </div>
    {err && <div className="notice n-bad" role="alert"><Icon n="alert" /><div>{err} <button className="btn btn-sm" onClick={() => void load().then(show)}>Try again</button></div></div>}
    {!err && !d && <Loading />}
    {d && manage && d.contactQuestions > 0 && tab === 'review' && <div className="notice n-info"><Icon n="spark" /><div>Your Contact page already answers {d.contactQuestions} questions. Copy them here as the first discussions, check them, then approve the ones you want.{' '}
      <button className="btn btn-sm" disabled={busy} onClick={() => void run(async () => { const r = await post<{ added: number }>('/community/import-contact'); return `${r.added} questions copied. They wait for your check.`; })}>Copy them</button></div></div>}
    {d && tab !== 'members' && !rows.length && <div className="card"><EmptyState icon={words ? 'search' : 'checkcircle'} text={words ? 'No post matches your search' : st.who ? 'No post here for this choice' : EMPTY[view][0]} sub={words || st.who ? undefined : EMPTY[view][1]} onClear={words ? () => set('q', '') : st.who ? () => set('who', '') : undefined} /></div>}
    {choose && rows.length > 1 && <div className="cy-bulk"><label className="cy-pick"><input type="checkbox" checked={!!chosen.length && chosen.length === Math.min(rows.length, 100)} ref={(el) => { if (el) el.indeterminate = !!chosen.length && chosen.length < Math.min(rows.length, 100); }} onChange={(e) => setPicked(new Set(e.target.checked ? rows.slice(0, 100).map((p) => p.id) : []))} /><span>{chosen.length ? `${chosen.length} chosen` : 'Choose all'}</span></label>
      {!!chosen.length && <><span className="cy-gap" /><button className="btn btn-sm btn-primary" disabled={busy} onClick={() => setBulk('approve')}>Approve</button><button className="btn btn-sm" disabled={busy} onClick={() => setBulk('refuse')}>Refuse</button><button className="btn btn-sm" disabled={busy} onClick={() => setBulk('spam')}>Spam</button></>}</div>}
    {tab !== 'members' && <div className="cy-list">{rows.map((p) => <PostCard key={p.id} p={p} pick={choose && rows.length > 1 ? { on: picked.has(p.id), set: (on) => pick(p.id, on) } : undefined} manage={manage} siteUrl={me.siteUrl} live={d?.state !== 'hidden'} accounts={d!.accounts} mailReady={d!.mailReady} done={done} />)}</div>}
    {tab === 'spam' && !!rows.length && <p className="muted">Spam is deleted after 30 days.</p>}
    {tab === 'members' && people && (members.length ? <div className="card cy-people">{members.map((m) => <MemberRow key={m.id} m={m} manage={manage} done={done} />)}</div>
      : <div className="card"><EmptyState icon={words ? 'search' : 'users'} text={words ? 'Nobody matches your search' : 'Nobody has posted yet'} onClear={words ? () => set('q', '') : undefined} /></div>)}
    {ask === 'saved' && <SavedReplies saved={saved} reload={loadSaved} onClose={() => setAsk('')} />}
    {bulk && !!chosen.length && <Confirm title={{ approve: `Approve ${count(chosen.length, 'post')}?`, refuse: `Refuse ${count(chosen.length, 'post')}?`, spam: `Mark ${count(chosen.length, 'post')} as spam?` }[bulk]} yes={{ approve: 'Approve', refuse: 'Refuse', spam: 'Mark as spam' }[bulk]} busy={busy} onClose={() => setBulk('')} onYes={() => void runBulk(bulk)}>
      {{ approve: d?.state === 'hidden' ? 'They appear on the website when you open the community.' : 'They go on the website now.', refuse: 'Nothing is published. They stay under Closed for 30 days.', spam: 'Nothing is published. They stay under Spam for 30 days.' }[bulk]}{bulk === 'approve' && risky > 0 && <div className="notice n-warn cy-risk"><Icon n="alert" /><div>{risky === 1 ? 'One of them contains a link or contact details, or comes from a blocked person.' : `${risky} of them contain links or contact details, or come from blocked people.`} Read {risky === 1 ? 'it' : 'them'} first.</div></div>}</Confirm>}
    {ask === 'new' && d && <NewDiscussion accounts={d.accounts} mailReady={d.mailReady} onClose={() => setAsk('')} onAdded={async (msg) => { setAsk(''); await done(msg); }} />}
    {ask === 'accounts' && d && <Confirm title={d.accounts ? 'Turn accounts off?' : 'Turn accounts on?'} yes={d.accounts ? 'Turn off' : 'Turn on'} busy={busy} onClose={() => setAsk('')} onYes={() => void setAccounts(!d.accounts)}>
      {d.accounts ? 'Anyone can post with a first name, without an email. Existing accounts keep working.' : 'To post, reply or mark a post as helpful, people give their first name and email, then enter the code we send them. They get an email when someone replies.'} Every post still waits for your check.{(d.own.needed + d.own.free) > 0 && ' Discussions with their own setting keep it.'}</Confirm>}
    {ask && ask !== 'new' && ask !== 'accounts' && ask !== 'saved' && <Confirm title={{ open: 'Open the community?', paused: 'Pause the community?', hidden: 'Take the community off the website?' }[ask]} yes={{ open: 'Open', paused: 'Pause', hidden: 'Take off' }[ask]} busy={busy} onClose={() => setAsk('')} onYes={() => void setState(ask)}>
      {{ open: 'The page goes online with the discussions you approved, and people can post. Every post waits for your check.', paused: 'Everything stays online to read. Nobody can post, reply or vote until you open it again.', hidden: 'The community page and every discussion leave the website. Nothing is deleted here.' }[ask]}</Confirm>}
  </div></Team.Provider>;
}

function Confirm({ title, yes, busy, danger, onClose, onYes, children }: { title: string; yes: string; busy: boolean; danger?: boolean; onClose: () => void; onYes: () => void; children: ReactNode }) {
  return <Modal size="sm" title={title} onClose={() => !busy && onClose()} footer={<><button className="btn" disabled={busy} onClick={onClose}>Cancel</button><button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy} onClick={onYes}>{busy ? 'One moment…' : yes}</button></>}><div className="modal-b">{children}</div></Modal>;
}

/** Is an account needed in this discussion? '' follows the community. */
function AccountSelect({ value, accounts, mailReady, disabled, onChange }: { value: boolean | null; accounts: boolean; mailReady: boolean; disabled: boolean; onChange: (v: boolean | null) => void }) {
  return <select className="select" value={value === null ? '' : value ? 'yes' : 'no'} disabled={disabled} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'yes')}>
    <option value="">Same as the community ({accounts ? 'needed' : 'not needed'})</option><option value="yes" disabled={!mailReady && value !== true}>Needed</option><option value="no">Not needed</option></select>;
}

type Draft = { title: string; body: string; topic: string; kind: string };
const draftOf = (p: Post): Draft => ({ title: p.title, body: p.body, topic: p.topic, kind: p.kind });

function PostCard({ p, pick, manage, siteUrl, live, accounts, mailReady, done, inThread }: { p: Post; pick?: { on: boolean; set: (on: boolean) => void }; manage: boolean; siteUrl: string; live: boolean; accounts: boolean; mailReady: boolean; done: Done; inThread?: boolean }) {
  const { me, team, lateHours } = useContext(Team), late = p.status === 'waiting' && !p.spam && p.author === 'member' && Date.now() - +new Date(p.createdAt) > lateHours * 36e5, mate = team.find((u) => u.id === p.assignedTo);
  const toast = useToast(); const top = !p.parentId, online = p.status === 'published' && !p.spam;
  const [edit, setEdit] = useState(false); const [v, setV] = useState<Draft>(() => draftOf(p));
  const [open, setOpen] = useState(false); const [busy, setBusy] = useState(''); const [ask, setAsk] = useState<'' | 'remove' | 'delete' | 'block'>(''); const [alsoPosts, setAlso] = useState(false);
  useEffect(() => { setV(draftOf(p)); setEdit(false); }, [p.rev]);
  async function run(k: string, f: () => Promise<string>) { setBusy(k); try { const m = await f(); setAsk(''); await done(m); } catch (e) { setAsk(''); toast((e as Error).message, true); } finally { setBusy(''); } }
  const act = (a: string, msg: string) => run(a, async () => soon(msg, await post<Site>(`/community/posts/${p.id}/${a}`, { rev: p.rev })));
  const button = (a: string, text: string, msg: string, cls = '') => <button className={`btn btn-sm ${cls}`} disabled={!!busy} onClick={() => void act(a, msg)}>{text}</button>;
  const slug = top ? p.slug : p.parentSlug, who = p.author === 'team' ? 'AFCD team' : p.name || 'Visitor';
  return <article className={`cy-card${inThread ? ' is-reply' : ' card'}${p.author === 'team' ? ' is-team' : ''}`} aria-label={p.title || `Reply from ${who}`}>
    <header className="cy-h">
      <div className="cy-who">{pick && <input type="checkbox" className="cy-tick" aria-label={`Choose the post from ${who}`} checked={pick.on} onChange={(e) => pick.set(e.target.checked)} />}<b dir="auto">{who}</b><span className="muted" title={fmtDate(p.createdAt)}>{ago(p.createdAt)}</span></div>
      <div className="cy-tags">{!top && !inThread && <span className="pill">Reply</span>}{top && <><span className="pill">{label(KINDS, p.kind)}</span><span className="pill">{label(TOPICS, p.topic)}</span></>}
        {late && <span className="pill cy-bad">Waiting too long</span>}{mate && !manage && <span className="pill">For {mate.name}</span>}
        {p.pinned && <span className="pill">Pinned</span>}{p.closed && <span className="pill">Closed</span>}{p.best && <span className="pill">Best answer</span>}
        {p.status === 'waiting' && !p.spam && !(late && (HOLD[p.hold ?? ''] ?? 'Waiting') === 'Waiting') && <span className="pill cy-wait">{HOLD[p.hold ?? ''] ?? 'Waiting'}</span>}{p.status === 'refused' && <span className="pill">Refused</span>}{p.status === 'removed' && <span className="pill">Removed</span>}
        {p.votes > 0 && <span className="pill">{p.votes} helpful</span>}</div>
    </header>
    {!top && !inThread && <p className="muted cy-in">In “<bdi>{p.parentTitle}</bdi>”</p>}
    {!!p.reports.length && <div className="notice n-warn"><Icon n="alert" /><div><b>{p.reports.length === 1 ? 'Reported once' : `Reported ${p.reports.length} times`}</b><ul className="cy-reports">{p.reports.map((r, i) => <li key={i}>{REASONS[r.reason] ?? r.reason}{r.note && <>: <bdi>{r.note}</bdi></>}</li>)}</ul></div></div>}
    {!edit ? <div className="cy-read">{top && <h2 dir="auto">{p.title}</h2>}{p.body && <p dir="auto">{p.body}</p>}</div> : <div className="cy-form"><Fields v={v} setV={setV} top={top} max={p.author === 'team' ? 4000 : 2000} disabled={!!busy} /></div>}
    {p.original && <details className="cy-orig"><summary>What they wrote first</summary><p dir="auto">{p.original}</p></details>}
    {manage && <footer className="cy-f">{edit ? <>
      <button className="btn btn-sm btn-primary" disabled={!!busy || JSON.stringify(v) === JSON.stringify(draftOf(p))} onClick={() => void run('save', async () => soon('Saved.', await put<Site>(`/community/posts/${p.id}`, { ...(top ? v : { body: v.body }), rev: p.rev })))}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
      <button className="btn btn-sm" disabled={!!busy} onClick={() => { setV(draftOf(p)); setEdit(false); }}>Cancel</button>
    </> : p.spam ? <>{button('not_spam', 'Not spam', 'Moved to review.')}<button className="btn btn-sm btn-ghost btn-danger" disabled={!!busy} onClick={() => setAsk('delete')}>Delete</button></>
      : p.status === 'waiting' ? <>
        {button('approve', busy === 'approve' ? 'Approving…' : 'Approve', live ? 'Approved. It is on the website.' : 'Approved. It appears when you open the community.', 'btn-primary')}
        <button className="btn btn-sm" disabled={!!busy} onClick={() => setEdit(true)}><Icon n="edit" />Edit</button>
        {top && !!p.replies && <button className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide the answer' : 'See the answer'}</button>}
        <span className="cy-gap" />
        {button('refuse', 'Refuse', 'Refused. Nothing was published.', 'btn-ghost')}{p.author === 'member' && button('spam', 'Spam', 'Moved to Spam.', 'btn-ghost')}{p.memberId && <button className="btn btn-sm btn-ghost btn-danger" disabled={!!busy} onClick={() => setAsk('block')}>Block</button>}
      </> : online ? <>
        {!!p.reports.length && button('keep', 'Keep it online', 'Kept. The reports are closed.', 'btn-primary')}
        {top && !inThread && <button className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide replies' : p.replies ? `Replies (${p.replies})` : 'Reply'}</button>}
        {!top && (p.best ? button('not_best', 'Not the best answer', 'Best answer cleared.') : button('best', 'Best answer', 'Shown first as the best answer.'))}
        <button className="btn btn-sm" disabled={!!busy} onClick={() => setEdit(true)}><Icon n="edit" />Edit</button>
        {top && <>{p.pinned ? button('unpin', 'Unpin', 'Unpinned.') : button('pin', 'Pin', 'Pinned to the top.')}{p.closed ? button('open', 'Reopen', 'People can reply again.') : button('close', 'Close', 'Closed. Nobody can reply.')}</>}
        {live && slug && !inThread && <a className="btn btn-sm" href={`${siteUrl.replace(/\/$/, '')}/community-${slug}.html`} target="_blank" rel="noopener"><Icon n="ext" />See it</a>}
        <span className="cy-gap" />
        <button className="btn btn-sm btn-ghost btn-danger" disabled={!!busy} onClick={() => setAsk('remove')}>Remove</button>{p.memberId && <button className="btn btn-sm btn-ghost btn-danger" disabled={!!busy} onClick={() => setAsk('block')}>Block</button>}
      </> : <>{button('reopen', 'Move back to review', 'Moved back to review.')}<button className="btn btn-sm btn-ghost btn-danger" disabled={!!busy} onClick={() => setAsk('delete')}>Delete</button></>}</footer>}
    {manage && !edit && !inThread && !p.spam && (p.status === 'waiting' || online) && <div className="cy-sets">
      <label className="cy-account"><span>Looked after by</span><select className="select" value={mate ? mate.id : ''} disabled={!!busy} onChange={(e) => { const to = e.target.value || null; void run('assign', async () => { await put(`/community/posts/${p.id}/assigned`, { to }); return to ? (to === me ? 'It is yours.' : `${team.find((u) => u.id === to)?.name} looks after it.`) : 'Nobody looks after it now.'; }); }}>
        <option value="">Nobody yet</option>{team.map((u) => <option key={u.id} value={u.id}>{u.id === me ? `${u.name} (you)` : u.name}</option>)}</select></label>
      {top && <label className="cy-account"><span>Account to reply</span><AccountSelect value={p.account} accounts={accounts} mailReady={mailReady} disabled={!!busy}
      onChange={(account) => void run('account', async () => soon(account === null ? 'This discussion follows the community setting.' : account ? 'People need an account to reply here.' : 'People can reply here without an account.', await put<Site>(`/community/posts/${p.id}/account`, { account, rev: p.rev })))} /></label>}</div>}
    {!manage && top && online && !inThread && <footer className="cy-f"><button className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide replies' : `Replies (${p.replies})`}</button></footer>}
    {open && <Thread p={p} manage={manage} canReply={manage && online} siteUrl={siteUrl} live={live} accounts={accounts} mailReady={mailReady} done={done} />}
    {ask === 'remove' && <Confirm title="Remove it from the website?" yes="Remove" busy={!!busy} onClose={() => setAsk('')} onYes={() => void act('remove', 'Removed from the website.')}>{top ? 'The discussion and its replies leave the website.' : 'The reply leaves the website.'} It stays here under Closed for 30 days, so you can bring it back.</Confirm>}
    {ask === 'delete' && <Confirm title="Delete it for good?" yes="Delete for good" danger busy={!!busy} onClose={() => setAsk('')} onYes={() => void run('delete', async () => { await del(`/community/posts/${p.id}`); return 'Deleted.'; })}>{top ? 'The discussion and all its replies are deleted.' : 'The reply is deleted.'} This can’t be undone.</Confirm>}
    {ask === 'block' && <Confirm title={`Block ${who}?`} yes="Block" danger busy={!!busy} onClose={() => setAsk('')} onYes={() => void run('block', async () => soon('Blocked.', await post<Site>(`/community/members/${p.memberId}/block`, { removePosts: alsoPosts })))}><BlockWords also={alsoPosts} setAlso={setAlso} /></Confirm>}
  </article>;
}
function BlockWords({ also, setAlso }: { also: boolean; setAlso: (v: boolean) => void }) {
  return <>Their waiting posts are refused, and what they send next goes to Spam. They are not told. A person with an account stays blocked everywhere. Without an account, the block only works on the browser they used.<label className="cy-check"><input type="checkbox" checked={also} onChange={(e) => setAlso(e.target.checked)} />Also remove their posts from the website</label></>;
}

function Fields({ v, setV, top, max, disabled }: { v: Draft; setV: (v: Draft) => void; top: boolean; max: number; disabled: boolean }) {
  return <>
    {top && <label className="field"><span>Title</span><input className="input" maxLength={140} dir="auto" value={v.title} disabled={disabled} onChange={(e) => setV({ ...v, title: e.target.value })} /></label>}
    <label className="field"><span>{top ? 'Details' : 'Reply'}</span><textarea className="textarea" rows={5} maxLength={max} dir="auto" value={v.body} disabled={disabled} onChange={(e) => setV({ ...v, body: e.target.value })} /></label>
    {top && <div className="cy-two">
      <label className="field"><span>What is it?</span><select className="select" value={v.kind} disabled={disabled} onChange={(e) => setV({ ...v, kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label className="field"><span>Topic</span><select className="select" value={v.topic} disabled={disabled} onChange={(e) => setV({ ...v, topic: e.target.value })}>{TOPICS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label></div>}
  </>;
}

/** The replies of one discussion, and the box to answer as the AFCD team. */
function Thread({ p, manage, canReply, siteUrl, live, accounts, mailReady, done }: { p: Post; manage: boolean; canReply: boolean; siteUrl: string; live: boolean; accounts: boolean; mailReady: boolean; done: Done }) {
  const toast = useToast(); const [replies, setReplies] = useState<Post[] | null>(null); const [err, setErr] = useState('');
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const { saved } = useContext(Team);
  const load = useCallback(() => api<{ replies: Post[] }>(`/community/discussions/${p.id}`).then((r) => { setReplies(r.replies); setErr(''); }).catch((e) => setErr((e as Error).message)), [p.id]);
  useEffect(() => { void load(); }, [load, p.rev]);
  // the replies first, then the list: under "Unanswered" the card leaves the list once the team has replied
  const both: Done = async (msg, bad) => { await load(); await done(msg, bad); };
  async function send() { setBusy(true); try { await post(`/community/discussions/${p.id}/reply`, { body: text }); setText(''); await both('Reply published as the AFCD team.'); } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); } }
  return <div className="cy-thread">
    {err ? <div className="notice n-bad" role="alert"><Icon n="alert" /><div>{err} <button className="btn btn-sm" onClick={() => void load()}>Try again</button></div></div> : !replies ? <Loading /> : replies.length ? replies.map((r) => <PostCard key={r.id} p={r} manage={manage} siteUrl={siteUrl} live={live} accounts={accounts} mailReady={mailReady} done={both} inThread />) : <p className="muted">No replies yet.</p>}
    {canReply && <div className="cy-form"><label className="field"><span>Reply as the AFCD team</span><textarea className="textarea" rows={4} maxLength={4000} dir="auto" value={text} disabled={busy} onChange={(e) => setText(e.target.value)} /></label>
      <div className="cy-btns"><button className="btn btn-primary" disabled={busy || text.trim().length < 2} onClick={() => void send()}>{busy ? 'Publishing…' : 'Publish reply'}</button>
        {!!saved.length && <select className="select" aria-label="Use a saved reply" value="" disabled={busy} onChange={(e) => { const r = saved.find((x) => x.id === e.target.value); if (r) setText((was) => (was.trim() ? `${was.trimEnd()}\n\n${r.body}` : r.body).slice(0, 4000)); }}>
          <option value="">Use a saved reply…</option>{saved.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}</select>}</div></div>}
  </div>;
}

function MemberRow({ m, manage, done }: { m: Member; manage: boolean; done: Done }) {
  const toast = useToast(); const [busy, setBusy] = useState(false); const [ask, setAsk] = useState<'' | 'block' | 'delete'>(''); const [also, setAlso] = useState(false);
  async function act(a: string, msg: string, body: object = {}) { setBusy(true); try { const r = await post<Site>(`/community/members/${m.id}/${a}`, body); setAsk(''); await done(soon(msg, r)); } catch (e) { setAsk(''); toast((e as Error).message, true); } finally { setBusy(false); } }
  return <div className="cy-member">
    <div className="cy-who"><b dir="auto">{m.name}</b><span className="muted">{m.email || 'No account'}</span><span className="muted">{m.email ? 'Joined' : 'First post'} {fmtDate(m.joinedAt)} · {m.online} online of {m.posts}</span></div>
    {m.blocked && <span className="pill cy-bad">Blocked</span>}
    {manage && <div className="cy-btns">
      {m.blocked ? <button className="btn btn-sm" disabled={busy} onClick={() => void act('unblock', 'Unblocked.')}>Unblock</button> : <button className="btn btn-sm" disabled={busy} onClick={() => setAsk('block')}>Block</button>}
      <button className="btn btn-sm btn-ghost btn-danger" disabled={busy} onClick={() => setAsk('delete')}>Delete</button></div>}
    {ask === 'block' && <Confirm title={`Block ${m.name}?`} yes="Block" danger busy={busy} onClose={() => setAsk('')} onYes={() => void act('block', 'Blocked.', { removePosts: also })}><BlockWords also={also} setAlso={setAlso} /></Confirm>}
    {ask === 'delete' && <Confirm title={`Delete ${m.name}’s details?`} yes="Delete for good" danger busy={busy} onClose={() => setAsk('')} onYes={() => void act('delete', 'Details deleted.')}>Their name, {m.email && 'email, '}votes and waiting posts are deleted for good. Posts on the website stay, without the name.{m.blocked ? ' They are no longer blocked.' : ''}</Confirm>}
  </div>;
}

function NewDiscussion({ accounts, mailReady, onClose, onAdded }: { accounts: boolean; mailReady: boolean; onClose: () => void; onAdded: (msg: string) => Promise<void> }) {
  const [v, setV] = useState<Draft>({ title: '', body: '', topic: 'general', kind: 'question' }); const [answer, setAnswer] = useState(''); const [account, setAccount] = useState<boolean | null>(null);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  async function add(publish: boolean) {
    setBusy(true); setErr('');
    try { const r = await post<Site>('/community/discussions', { ...v, answer, account, publish }); await onAdded(publish ? soon('Published as the AFCD team.', r) : 'Saved under To review.'); } catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  return <Modal title="Start a discussion" onClose={() => !busy && onClose()} footer={<><button className="btn" disabled={busy} onClick={onClose}>Cancel</button><button className="btn" disabled={busy} onClick={() => void add(false)}>Save for review</button><button className="btn btn-primary" disabled={busy} onClick={() => void add(true)}>{busy ? 'Saving…' : 'Publish'}</button></>}>
    <div className="modal-b cy-form">
      <p className="muted">It appears as written by the AFCD team.</p>
      <Fields v={v} setV={(x) => { setV(x); setErr(''); }} top max={4000} disabled={busy} />
      <label className="field"><span>Answer <em>optional, for questions people often ask</em></span><textarea className="textarea" rows={4} maxLength={4000} dir="auto" value={answer} disabled={busy} onChange={(e) => { setAnswer(e.target.value); setErr(''); }} /></label>
      <label className="field"><span>Account to reply</span><AccountSelect value={account} accounts={accounts} mailReady={mailReady} disabled={busy} onChange={setAccount} /></label>
      {err && <div className="notice n-bad" role="alert">{err}</div>}
    </div></Modal>;
}

/** Answers kept ready for questions that come back. Picked in the reply box, where they can still be changed. */
function SavedReplies({ saved, reload, onClose }: { saved: Saved[]; reload: () => Promise<unknown>; onClose: () => void }) {
  const [v, setV] = useState<{ id: string; title: string; body: string } | null>(null); const [sure, setSure] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  async function run(f: () => Promise<unknown>) { setBusy(true); setErr(''); try { await f(); await reload(); setV(null); setSure(''); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } }
  const save = () => run(() => (v!.id ? put(`/community/saved-replies/${v!.id}`, { title: v!.title, body: v!.body }) : post('/community/saved-replies', { title: v!.title, body: v!.body })));
  return <Modal title={v ? (v.id ? 'Change the saved reply' : 'New saved reply') : 'Saved replies'} onClose={() => !busy && (v ? setV(null) : onClose())}
    footer={v ? <><button className="btn" disabled={busy} onClick={() => { setV(null); setErr(''); }}>Back</button><button className="btn btn-primary" disabled={busy || v.title.trim().length < 2 || v.body.trim().length < 2} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button></>
      : <><button className="btn" onClick={onClose}>Close</button><button className="btn btn-primary" onClick={() => setV({ id: '', title: '', body: '' })}><Icon n="plus" />New saved reply</button></>}>
    <div className="modal-b cy-form">
      {v ? <><label className="field"><span>Name <em>only the team sees it</em></span><input className="input" maxLength={80} value={v.title} disabled={busy} onChange={(e) => setV({ ...v, title: e.target.value })} /></label>
        <label className="field"><span>Reply</span><textarea className="textarea" rows={7} maxLength={4000} dir="auto" value={v.body} disabled={busy} onChange={(e) => setV({ ...v, body: e.target.value })} /></label></>
        : <><p className="muted">Answers to questions people often ask. Pick one when you reply, then change it if needed.</p>
          {saved.length ? <ul className="cy-saved">{saved.map((r) => <li key={r.id}><div><b>{r.title}</b><p dir="auto">{r.body}</p></div><div className="cy-btns">{sure === r.id ? <><button className="btn btn-sm btn-danger" disabled={busy} onClick={() => void run(() => del(`/community/saved-replies/${r.id}`))}>Delete for good</button><button className="btn btn-sm" disabled={busy} onClick={() => setSure('')}>Keep</button></>
            : <><button className="btn btn-sm" onClick={() => setV(r)}>Change</button><button className="btn btn-sm btn-ghost btn-danger" onClick={() => setSure(r.id)}>Delete</button></>}</div></li>)}</ul> : <p>No saved replies yet.</p>}</>}
      {err && <div className="notice n-bad" role="alert">{err}</div>}
    </div></Modal>;
}
