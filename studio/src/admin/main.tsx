// AFCD Studio admin app: session gate, shell (sidebar + top bar) and routes.
import { ForgotForm, ResetForm, resetToken } from './AuthForms.tsx';
import React, { StrictMode, Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import './studio.css';
import './design-system.css';
import { api, post, setCsrf, ApiError } from './api.ts';
import { Icon, Link, MeCtx, ReloadMeCtx, ToastHost, initials, navigate, useCan, useMe, usePath, type Me } from './ui.tsx';
import { Dashboard, Loading } from './pages/Dashboard.tsx';
import { Breadcrumbs, Notifications, SearchButton, UserMenu, useRecent, type NavLink } from './Topbar.tsx';
import { NAV, Sidebar } from './Sidebar.tsx';
import { WaitingReminder } from './WaitingReminder.tsx';
import { AREA_TITLE, settingsArea } from './pages/settingsArea.ts';

// Screens load on demand: the first visit downloads the shell and the dashboard only. Each screen is its own file,
// fetched the first time it is opened, and all of them are fetched in the background once Studio is idle.
const SCREENS = {
  projects: () => import('./pages/Projects.tsx'), projectEditor: () => import('./pages/ProjectEditor.tsx'), pagesList: () => import('./pages/PagesList.tsx'),
  builder: () => import('./pages/Builder.tsx'), news: () => import('./pages/News.tsx'), partners: () => import('./pages/Partners.tsx'), team: () => import('./pages/Team.tsx'), pillars: () => import('./pages/Pillars.tsx'), about: () => import('./pages/About.tsx'),
  events: () => import('./pages/Events.tsx'), opportunities: () => import('./pages/Opportunities.tsx'), publications: () => import('./pages/Publications.tsx'), inbox: () => import('./pages/Inbox.tsx'), community: () => import('./pages/Community.tsx'), seo: () => import('./pages/Seo.tsx'),
  translations: () => import('./pages/Translations.tsx'), menus: () => import('./pages/Menus.tsx'), home: () => import('./pages/Home.tsx'), media: () => import('./pages/Media.tsx'),
  admin: () => import('./pages/Admin.tsx'), approvals: () => import('./pages/Approvals.tsx'),
  mailing: () => import('./pages/Mailing.tsx'),
  open: () => import('./pages/OpenPage.tsx'), profile: () => import('./pages/Profile.tsx'), settings: () => import('./pages/Settings.tsx'),
  applyOverview: () => import('./apply/Overview.tsx'), applyProgramAnalytics: () => import('./apply/ProgramAnalytics.tsx'), applyAlumni: () => import('./apply/Alumni.tsx'), applySheets: () => import('./apply/Sheets.tsx'), applyCalls: () => import('./apply/Calls.tsx'), applyForms: () => import('./apply/Forms.tsx'), applySubmissions: () => import('./apply/Submissions.tsx'), applyEvaluation: () => import('./apply/Evaluation.tsx'), applyComms: () => import('./apply/Communications.tsx'),
  applyWorkspace: () => import('./apply/Workspace.tsx'), applyApplicants: () => import('./apply/Applicants.tsx'), applyFollowUp: () => import('./apply/FollowUpList.tsx'),
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const screen = <K extends keyof typeof SCREENS>(k: K, name: string) => lazy(() => SCREENS[k]().then((m) => ({ default: (m as any)[name] as React.ComponentType<any> })));
const ProjectsList = screen('projects', 'ProjectsList'), ProjectEditor = screen('projectEditor', 'ProjectEditor'), PagesList = screen('pagesList', 'PagesList');
const Builder = screen('builder', 'Builder'), NewsList = screen('news', 'NewsList'), ArticleEditor = screen('news', 'ArticleEditor');
const TeamScreen = screen('team', 'TeamScreen'), TeamMemberEditor = screen('team', 'TeamMemberEditor');
const PartnersList = screen('partners', 'PartnersList'), PartnerEditor = screen('partners', 'PartnerEditor'), PillarsScreen = screen('pillars', 'PillarsScreen'), AboutEditor = screen('about', 'AboutEditor');
const EventsList = screen('events', 'EventsList'), EventEditor = screen('events', 'EventEditor'), OpportunitiesList = screen('opportunities', 'OpportunitiesList');
const OpportunityEditor = screen('opportunities', 'OpportunityEditor'), InboxPage = screen('inbox', 'InboxPage'), CommunityPage = screen('community', 'CommunityPage'), SeoPage = screen('seo', 'SeoPage');
const TranslationsPage = screen('translations', 'TranslationsPage'), MenusPage = screen('menus', 'MenusPage'), HomeEditor = screen('home', 'HomeEditor');
const MediaLibrary = screen('media', 'MediaLibrary'), Publishing = screen('admin', 'Publishing'), ActivityLog = screen('admin', 'ActivityLog'), Users = screen('admin', 'Users');
const ApprovalsPage = screen('approvals', 'ApprovalsPage');
const MailingPage = screen('mailing', 'MailingPage');
const ProgramAnalyticsPage = screen('applyProgramAnalytics', 'ProgramAnalyticsPage'), AlumniPage = screen('applyAlumni', 'AlumniPage'), SheetsConnected = screen('applySheets', 'SheetsConnected');
const ApplyOverview = screen('applyOverview', 'ApplyOverview'), CallsList = screen('applyCalls', 'CallsList'), CallWorkspace = screen('applyWorkspace', 'CallWorkspace');
const TemplatesPage = screen('applyForms', 'TemplatesPage'), TemplateBuilder = screen('applyForms', 'TemplateBuilder');
const ApplicantsPage = screen('applyApplicants', 'ApplicantsPage'), FollowUpPage = screen('applyFollowUp', 'FollowUpPage'), FollowUpProgramme = screen('applyFollowUp', 'FollowUpProgramme'), MyReviewsPage = screen('applyEvaluation', 'MyReviewsPage'), ReviewScreen = screen('applyEvaluation', 'ReviewScreen');
const MessagesPage = screen('applyComms', 'MessagesPage');
const PublicationsList = screen('publications', 'PublicationsList'), PublicationEditor = screen('publications', 'PublicationEditor');
const OpenPage = screen('open', 'OpenPage');
const SettingsPage = screen('settings', 'SettingsPage');
const ProfilePage = screen('profile', 'ProfilePage');
let warmed = false;
function warmScreens() {   // fetch every screen in the background after the first render, so later navigation is instant
  if (warmed) return; warmed = true;
  const go = () => Object.values(SCREENS).forEach((f) => { f().catch(() => {}); });
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(go, { timeout: 4000 }); else setTimeout(go, 1500);
}

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const load = () => api<Me>('/me').then((m) => { setCsrf(m.csrf, m.user.id); setMe(m); }).catch(() => setMe(null));
  useEffect(() => { load(); }, []);
  if (me === undefined) return <div className="login"><div className="skeleton" style={{ width: 160 }} /></div>;
  // a password link opens the sign-in screen's "choose a new password" step, even in a browser that is signed in
  if (me === null || resetToken()) return <Login onDone={load} />;
  return <MeCtx.Provider value={me}><ReloadMeCtx.Provider value={load}><ToastHost><Shell onLogout={() => { post('/auth/logout').finally(() => setMe(null)); }} /></ToastHost></ReloadMeCtx.Provider></MeCtx.Provider>;
}

function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState(''); const [fieldErr, setFieldErr] = useState<{ email?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);
  const [siteUrl, setSiteUrl] = useState('');
  const [mode, setMode] = useState<'signin' | 'forgot' | 'reset'>(() => (resetToken() ? 'reset' : 'signin'));
  const [canReset, setCanReset] = useState(false);
  useEffect(() => { api<{ siteUrl: string; passwordReset?: boolean }>('/public-config').then((c) => { setSiteUrl(c.siteUrl); setCanReset(!!c.passwordReset); }).catch(() => {}); }, []);
  async function submit(e: FormEvent) {
    e.preventDefault(); setErr('');
    const fe: typeof fieldErr = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) fe.email = 'Enter the email address of your Studio account.';
    if (!password) fe.password = 'Enter your password.';
    setFieldErr(fe);
    if (fe.email || fe.password) return;
    setBusy(true);
    try { await post('/auth/login', { email: email.trim(), password }); onDone(); }
    catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not sign in. Check your connection and try again.'); }
    finally { setBusy(false); }
  }
  const FEATURES: [string, string, string][] = [
    ['users', 'Youth Empowerment', 'Young people building leadership, civic skills and local initiatives.'],
    ['heart', 'Women’s Empowerment', 'Confidence, learning and opportunities for women in community life.'],
    ['leaf', 'Environment and Climate', 'Community action and dialogue on Morocco’s climate priorities.'],
    ['monitor', 'Digital Inclusion and Innovation', 'Digital skills, AI, science and emerging technologies for all.'],
  ];
  useEffect(() => { const prev = document.title; document.title = 'AFCD Portal · Sign in'; return () => { document.title = prev; }; }, []);
  return (
    <main className="auth">
      <section className="auth-brand" aria-label="AFCD Portal">
        <div className="auth-motif" aria-hidden="true" />
        <div className="auth-line" aria-hidden="true" />
        <div className="auth-glow" aria-hidden="true" />
        <img className="auth-logo" src="/studio/brand/afcd-logo-white.png" alt="AFCD Foundation" width="1525" height="318" />
        <div className="auth-copy">
          <span className="auth-kicker"><span className="auth-dot" aria-hidden="true" />AFCD Portal</span>
          <h1>AFCD Foundation <span>Portal.</span></h1>
          <p>Sign in to manage our work across four pillars, from projects and stories to events and media.</p>
        </div>
        <ul className="auth-features" aria-label="Our four pillars">{FEATURES.map(([ic, t, d]) => <li key={t}><span className="auth-ico"><Icon n={ic} /></span><b>{t}</b><small>{d}</small></li>)}</ul>
        <small className="auth-foot">© {new Date().getFullYear()} AFCD Foundation · Marrakech, Morocco</small>
      </section>

      <section className="auth-panel">
        {mode === 'forgot' ? <ForgotForm available={canReset} onBack={() => setMode('signin')} /> : mode === 'reset' ? <ResetForm token={resetToken()} onDone={() => setMode('signin')} /> :
        <form className="auth-form" onSubmit={submit} noValidate aria-describedby={err ? 'auth-err' : undefined}>
          <h2>Sign in</h2>
          <p className="auth-sub">Use your AFCD Portal account.</p>
          <label className="auth-field">
            <span>Email</span>
            <span className={`auth-in${fieldErr.email ? ' bad' : ''}`}><Icon n="mail" />
              <input type="email" autoComplete="username" value={email} onChange={(e) => { setEmail(e.target.value); setFieldErr((f) => ({ ...f, email: undefined })); }}
                aria-invalid={!!fieldErr.email} aria-describedby={fieldErr.email ? 'err-email' : undefined} placeholder="you@afcdteam.com" autoFocus required /></span>
            {fieldErr.email && <small id="err-email" className="auth-err-t">{fieldErr.email}</small>}
          </label>
          <label className="auth-field">
            <span className="auth-label-row">Password<button type="button" className="auth-link" onClick={() => setMode('forgot')}>Forgot password?</button></span>
            <span className={`auth-in${fieldErr.password ? ' bad' : ''}`}><Icon n="lock" />
              <input type={show ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => { setPassword(e.target.value); setFieldErr((f) => ({ ...f, password: undefined })); }}
                aria-invalid={!!fieldErr.password} aria-describedby={fieldErr.password ? 'err-pw' : undefined} required />
              <button type="button" className="auth-eye" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}><Icon n={show ? 'eyeoff' : 'eye'} /></button></span>
            {fieldErr.password && <small id="err-pw" className="auth-err-t">{fieldErr.password}</small>}
          </label>
          {err && <div id="auth-err" className="auth-alert" role="alert"><Icon n="alert" />{err}</div>}
          <button className="auth-btn" disabled={busy}>{busy ? <><span className="auth-spin" aria-hidden="true" />Signing in…</> : <>Sign in<span className="auth-btn-arr" aria-hidden="true">→</span></>}</button>
          <p className="auth-note">Access is for AFCD staff. Ask an administrator for an account.</p>
          {siteUrl && <a className="auth-back" href={siteUrl}>← Back to website</a>}
        </form>}
      </section>
    </main>
  );
}

function Shell({ onLogout }: { onLogout: () => void }) {
  const me = useMe(); const can = useCan(); const path = usePath();
  const [collapsed, setCollapsed] = useState(() => localStorageGet('studio.side') === '1');
  const [mobile, setMobile] = useState(false);
  useEffect(() => { setMobile(false); }, [path]);
  useEffect(() => { warmScreens(); }, []);
  // Inbox unread badge: on navigation, when the Inbox changes something, and every 2 minutes while Studio is open
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!can('forms.read')) return;
    const f = () => { api<{ unread: number }>('/inbox/unread').then((r) => setUnread(r.unread)).catch(() => {}); };
    f(); window.addEventListener('studio:inbox', f); const t = setInterval(f, 120_000);
    return () => { window.removeEventListener('studio:inbox', f); clearInterval(t); };
  }, [path]);
  const links: NavLink[] = NAV.flatMap((g) => g.items.filter((i) => can(i.perm)).map((i) => ({ to: i.to, label: i.label, icon: i.icon, perm: i.perm, group: g.group })));
  useRecent(path, links);
  const page = route(path);
  return (
    <div className={`shell${collapsed ? ' collapsed' : ''}${mobile ? ' mobile-open' : ''}`}>
      <Sidebar path={path} collapsed={collapsed} unread={unread} onCloseMobile={() => setMobile(false)}
        onToggle={() => { const v = !collapsed; setCollapsed(v); localStorageSet('studio.side', v ? '1' : '0'); }} />
      <div className="main">
        <header className="top">
          <button className="btn btn-ghost icon-btn mobile-menu" onClick={() => setMobile((v) => !v)} aria-label="Open navigation" aria-expanded={mobile}><Icon n="menu" /></button>
          <Breadcrumbs path={path} title={page.title} nav={links} />
          <div className="top-right">
            <SearchButton nav={links} />
            <Notifications path={path} />
            <UserMenu onLogout={onLogout} />
          </div>
        </header>
        <main className={`content${page.full ? ' content-full' : ''}`} id="main"><Suspense fallback={<Loading />}>{page.el}</Suspense></main>
      </div>
      <WaitingReminder />
      {mobile && <div className="overlay" style={{ zIndex: 30, background: 'rgba(0,0,0,.25)' }} onClick={() => setMobile(false)} />}
    </div>
  );
}

// AFCD Apply: Overview, Calls (each call a workspace with tabs), Applicants (one pipeline), My reviews, Messages.
// Addresses of the earlier pages lead to where their content lives now.
const UUID = '([0-9a-f-]{36})';
function applyRoute(path: string): { title: string; el: React.ReactElement; full?: boolean } | null {
  const m = (re: string) => path.match(new RegExp(`^/studio/apply/${re}/?$`));
  const q = location.search;
  let x;
  if ((x = m(`calls/templates/${UUID}`))) return { title: 'Template', el: <TemplateBuilder key={x[1]} id={x[1]} />, full: true };
  if (m('calls/templates')) return { title: 'Form templates', el: <TemplatesPage /> };
  if ((x = m(`calls/${UUID}/form`))) return { title: 'Application form', el: <CallWorkspace key={`${x[1]}:form`} id={x[1]} tab="form" />, full: true };
  if ((x = m(`calls/${UUID}/(details|applicants|analytics|participants|reviews|checkin|emails)`))) return { title: 'Call', el: <CallWorkspace key={`${x[1]}:${x[2]}`} id={x[1]} tab={x[2] as 'details'} /> };
  if ((x = m(`calls/${UUID}`))) return { title: 'Call', el: <CallWorkspace key={`${x[1]}:overview`} id={x[1]} tab="overview" /> };
  if ((x = m(`follow-up/${UUID}`))) return { title: 'Programme', el: <FollowUpProgramme key={x[1]} id={x[1]} /> };
  if (m('follow-up')) return { title: 'Follow-up', el: <FollowUpPage /> };
  if (m('calls')) return { title: 'Calls', el: <CallsList /> };
  // one application opens in the drawer over its call's applicants (the separate application page was retired)
  if ((x = m(`applicants/${UUID}`))) return { title: 'Application', el: <OpenApplication key={x[1]} id={x[1]} /> };
  if (m('applicants')) return { title: 'Applicants', el: <ApplicantsPage /> };
  if ((x = m(`reviews/${UUID}`))) return { title: 'Review', el: <ReviewScreen key={x[1]} id={x[1]} /> };
  if (m('analytics')) return { title: 'Analytics', el: <ProgramAnalyticsPage /> };
  if (m('alumni')) return { title: 'Alumni', el: <AlumniPage /> };
  if (m('sheets-connected')) return { title: 'Google Sheets', el: <SheetsConnected /> };
  if (m('reviews')) return { title: 'My reviews', el: <MyReviewsPage /> };
  if (m('messages')) return { title: 'Messages', el: <MessagesPage /> };
  // earlier addresses
  const call = new URLSearchParams(q).get('call');
  const old: [RegExp, (r: RegExpMatchArray) => string][] = [
    [/^\/studio\/apply\/submissions\/([0-9a-f-]{36})$/, (r) => `/studio/apply/applicants/${r[1]}`],
    [/^\/studio\/apply\/submissions\/?$/, () => (call ? `/studio/apply/calls/${call}/applicants` : '/studio/apply/applicants')],
    [/^\/studio\/apply\/evaluation\/?$/, () => (call ? `/studio/apply/calls/${call}/reviews` : '/studio/apply/reviews')],
    [/^\/studio\/apply\/shortlists\/?$/, () => (call ? `/studio/apply/calls/${call}/applicants?stage=shortlist` : '/studio/apply/applicants')],
    [/^\/studio\/apply\/decisions\/?$/, () => (call ? `/studio/apply/calls/${call}/applicants?stage=decision` : '/studio/apply/applicants')],
    [/^\/studio\/apply\/communications\/?$/, () => '/studio/apply/messages'],
    [/^\/studio\/apply\/forms\/?$/, () => '/studio/apply/calls'],
    [/^\/studio\/apply\/templates\/([0-9a-f-]{36})$/, (r) => `/studio/apply/calls/templates/${r[1]}`],
    [/^\/studio\/apply\/templates\/?$/, () => '/studio/apply/calls/templates'],
  ];
  for (const [re, to] of old) { const r = path.match(re); if (r) return { title: 'Applications', el: <Moved to={to(r)} /> }; }
  return null;
}
/** An application's address: finds its call, then shows it in the drawer over that call's applicants. */
function OpenApplication({ id }: { id: string }) {
  const [err, setErr] = useState('');
  useEffect(() => {
    api<{ call: { id: string } }>(`/apply/submissions/${id}`)
      .then((d) => { history.replaceState(null, '', `/studio/apply/calls/${d.call.id}/applicants?view=pipeline&app=${id}`); window.dispatchEvent(new Event('studio:nav')); })
      .catch((e) => setErr((e as Error).message));
  }, [id]);
  return err ? <div className="notice n-warn"><div>{err}</div></div> : <Loading />;
}
function Moved({ to }: { to: string }) {
  useEffect(() => { history.replaceState(null, '', to); window.dispatchEvent(new Event('studio:nav')); }, [to]);
  return <Loading />;
}

function route(path: string): { title: string; el: React.ReactElement; full?: boolean } {
  if (path.startsWith('/studio/open')) return { title: 'Opening the editor', el: <OpenPage key={location.search} /> };
  if (path.startsWith('/studio/home')) return { title: 'Homepage', el: <HomeEditor key="home" />, full: true };
  if (path.startsWith('/studio/contact')) return { title: 'Contact page', el: <HomeEditor key="contact" path="/page-text/contact.html" />, full: true };
  if (path.startsWith('/studio/get-involved')) return { title: 'Get Involved page', el: <HomeEditor key="get-involved" path="/page-text/get-involved.html" />, full: true };
  if (path.startsWith('/studio/seo')) return { title: 'SEO', el: <SeoPage key={path} /> };
  if (path.startsWith('/studio/translations')) return { title: 'Translations', el: <TranslationsPage /> };
  if (path.startsWith('/studio/menus')) return { title: 'Menus', el: <MenusPage /> };
  if (path.startsWith('/studio/inbox') || path.startsWith('/studio/forms')) return { title: 'Inbox', el: <InboxPage />, full: true };
  if (path.startsWith('/studio/community')) return { title: 'AFCD Community', el: <CommunityPage /> };
  if (path.startsWith('/studio/mailing')) return { title: 'Mailing list', el: <MailingPage /> };
  if (path.startsWith('/studio/apply/')) { const r = applyRoute(path); if (r) return r; }
  if (/^\/studio\/apply\/?$/.test(path)) return { title: 'Applications', el: <ApplyOverview /> };
  const op = path.match(/^\/studio\/opportunities\/([0-9a-f-]{36})$/);
  if (op) return { title: 'Opportunity', el: <OpportunityEditor key={op[1]} id={op[1]} /> };
  if (path.startsWith('/studio/opportunities')) return { title: 'Opportunities', el: <OpportunitiesList /> };
  const pb = path.match(/^\/studio\/publications\/([0-9a-f-]{36})$/);
  if (pb) return { title: 'Publication', el: <PublicationEditor key={pb[1]} id={pb[1]} /> };
  if (path.startsWith('/studio/publications')) return { title: 'Publications', el: <PublicationsList /> };
  const ev = path.match(/^\/studio\/events\/([0-9a-f-]{36})$/);
  if (ev) return { title: 'Event', el: <EventEditor key={ev[1]} id={ev[1]} /> };
  if (path.startsWith('/studio/events')) return { title: 'Events', el: <EventsList /> };
  // site pages (Our Story, Mission & Vision, Strategy, Our Team, Partners texts) live under Pages; /studio/about/… is the older address
  const ab = path.match(/^\/studio\/(?:pages\/site|about)\/([a-z-]+|[0-9a-f-]{36})$/);
  if (ab) return { title: 'Pages', el: <AboutEditor key={ab[1]} refKey={ab[1]} />, full: true };
  if (path.startsWith('/studio/about')) return { title: 'Pages', el: <PagesList /> };
  const pl = path.match(/^\/studio\/pillars\/([0-9a-f-]{36})$/);
  if (pl) return { title: 'Pillar', el: <PillarsScreen key="pillars" id={pl[1]} /> };
  if (path.startsWith('/studio/pillars')) return { title: 'Pillars', el: <PillarsScreen key="pillars" /> };
  const tm = path.match(/^\/studio\/team\/([0-9a-f-]{36})$/);
  if (tm) return { title: 'Team member', el: <TeamMemberEditor key={tm[1]} id={tm[1]} /> };
  if (path.startsWith('/studio/team')) return { title: 'Team', el: <TeamScreen /> };
  const pt = path.match(/^\/studio\/partners\/([0-9a-f-]{36})$/);
  if (pt) return { title: 'Partner', el: <PartnerEditor key={pt[1]} id={pt[1]} /> };
  if (path.startsWith('/studio/partners')) return { title: 'Partners', el: <PartnersList /> };
  const nw = path.match(/^\/studio\/news\/([0-9a-f-]{36})$/);
  if (nw) return { title: 'Story', el: <ArticleEditor key={nw[1]} id={nw[1]} />, full: true };
  if (path.startsWith('/studio/news')) return { title: 'News & stories', el: <NewsList /> };
  const pg = path.match(/^\/studio\/pages\/([0-9a-f-]{36})$/);
  if (pg) return { title: 'Page builder', el: <Builder key={pg[1]} id={pg[1]} />, full: true };
  if (path.startsWith('/studio/pages')) return { title: 'Pages', el: <PagesList /> };
  const m = path.match(/^\/studio\/projects\/([0-9a-f-]{36}|new)$/);
  if (m) return { title: m[1] === 'new' ? 'New project' : 'Edit project', el: <ProjectEditor key={m[1]} id={m[1]} /> };
  if (path.startsWith('/studio/projects')) return { title: 'Projects', el: <ProjectsList /> };
  if (path.startsWith('/studio/media')) return { title: 'Media library', el: <MediaLibrary /> };
  // Publishing: what waits for review or publishing (the approval queue) and what was delivered (the history), one place
  if (path.startsWith('/studio/approvals')) return { title: 'Publishing', el: <PublishingHub view="waiting" /> };
  if (path.startsWith('/studio/publishing')) return { title: 'Publishing', el: <PublishingHub view="history" /> };
  if (path.startsWith('/studio/activity')) return { title: 'Activity log', el: <ActivityLog /> };
  if (path.startsWith('/studio/profile')) return { title: 'My profile', el: <ProfilePage /> };
  if (path.startsWith('/studio/users')) return { title: 'Users & roles', el: <Users /> };
  if (path.startsWith('/studio/settings')) return { title: AREA_TITLE[settingsArea(path)].title, el: <SettingsPage /> };
  if (path !== '/studio/' && path !== '/studio') { setTimeout(() => navigate('/studio/')); }
  return { title: 'Dashboard', el: <Dashboard /> };
}

function localStorageGet(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
function localStorageSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);

/** Publishing in one place: "Waiting" is the approval queue (needs project.read, as before), "History" every delivery. */
function PublishingHub({ view }: { view: 'waiting' | 'history' }) {
  const can = useCan();
  const waiting = can('project.read');
  const v = waiting ? view : 'history';
  const tab = (k: 'waiting' | 'history', label: string, to: string) => <button type="button" className={v === k ? 'on' : ''} aria-current={v === k ? 'page' : undefined} onClick={() => navigate(to)}>{label}</button>;
  return <>
    {waiting && <nav className="seg" aria-label="Publishing" style={{ marginBottom: 12 }}>{tab('waiting', 'Waiting', '/studio/approvals')}{tab('history', 'History', '/studio/publishing')}</nav>}
    {v === 'waiting' ? <ApprovalsPage /> : <Publishing />}
  </>;
}
