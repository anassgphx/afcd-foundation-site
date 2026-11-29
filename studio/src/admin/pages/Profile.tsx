// My profile: the signed-in user's own name, sign-in email, role and password. Everyone can open it, whatever their role.
// The server checks it all (PATCH /me): a new email needs the current password and must not belong to another account.
import { useEffect, useState, type FormEvent } from 'react';
import { api, patch, ApiError } from '../api.ts';
import { Icon, ago, useMe, useReloadMe, useToast } from '../ui.tsx';
import { ChangeMyPassword, PasswordInput } from './Users.tsx';
import { Loading } from './Dashboard.tsx';
import '../account.css';

type Profile = { id: string; email: string; name: string; role: string; roleLabel: string; roleDescription: string; lastLoginAt: string | null; createdAt: string };
type Errs = Partial<Record<'name' | 'email' | 'current' | 'form', string>>;
const initials = (n: string) => n.split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase();
// addresses that look made up for local testing: Studio can't deliver mail to them
const undeliverable = (e: string) => /\.(local|test|example|invalid|localhost)$/i.test(e.trim());
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ProfilePage() {
  const me = useMe(); const reloadMe = useReloadMe(); const toast = useToast();
  const [p, setP] = useState<Profile | null>(null); const [loadErr, setLoadErr] = useState('');
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [current, setCurrent] = useState('');
  const [errs, setErrs] = useState<Errs>({}); const [busy, setBusy] = useState(false); const [pwd, setPwd] = useState(false);

  const load = () => api<Profile>('/me/profile').then((x) => { setP(x); setName(x.name); setEmail(x.email); setCurrent(''); }).catch((e) => setLoadErr((e as Error).message));
  useEffect(() => { load(); }, []);
  if (loadErr) return <div className="notice n-warn" role="alert"><div>{loadErr}</div></div>;
  if (!p) return <Loading />;

  const emailChanged = email.trim().toLowerCase() !== p.email;
  const dirty = name.trim() !== p.name || emailChanged;

  async function save(e: FormEvent) {
    e.preventDefault();
    const x: Errs = {};
    if (name.trim().length < 2) x.name = 'Use at least 2 characters.';
    if (!EMAIL_RE.test(email.trim())) x.email = 'Enter a valid email address.';
    if (emailChanged && !current) x.current = 'Enter your current password to change your email.';
    setErrs(x); if (Object.keys(x).length) return;
    setBusy(true);
    try {
      const r = await patch<{ changed: string[] }>('/me', { name: name.trim(), ...(emailChanged && { email: email.trim(), current }) });
      await Promise.all([load(), reloadMe()]);
      toast(r.changed.includes('email') ? 'Saved. Sign in with your new email from now on.' : r.changed.length ? 'Saved.' : 'Nothing to change.');
    } catch (err) {
      const d = err instanceof ApiError ? err.details ?? [] : [];
      const by: Errs = {};
      for (const it of d) { const k = (it as { path?: string }).path as keyof Errs; if (k === 'name' || k === 'email' || k === 'current') by[k] = it.message; }
      setErrs(Object.keys(by).length ? by : { form: (err as Error).message });
    } finally { setBusy(false); }
  }
  const reset = () => { setName(p.name); setEmail(p.email); setCurrent(''); setErrs({}); };

  return <div className="stack profile">
    <div className="page-h"><div><h1>My profile</h1><p>Your name, the email you sign in with, and your password.</p></div></div>

    <section className="card">
      <div className="card-b profile-who">
        <span className="avatar profile-avatar" aria-hidden="true">{initials(p.name)}</span>
        <div className="profile-id">
          <b>{p.name}</b><span>{p.email}</span>
          <small className="muted">Signed in {p.lastLoginAt ? ago(p.lastLoginAt) : 'now'} · Member since {new Date(p.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</small>
        </div>
        <div className="profile-role"><span className="pill">{p.roleLabel}</span><small className="role-desc">{p.roleDescription}</small></div>
      </div>
      {undeliverable(p.email) && <div className="card-b profile-warn"><div className="notice n-warn"><div><b>This address can’t receive email.</b> Studio sends test emails, password links and notices to your sign-in email. Change it below to an address you can read.</div></div></div>}
    </section>

    <section className="card">
      <div className="card-h"><h2>Details</h2><span className="muted">Only you can see and change these here</span></div>
      <form className="card-b stack profile-form" onSubmit={save} noValidate>
        <label className="field"><span>Full name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={120} aria-invalid={!!errs.name} />
          {errs.name && <small className="err">{errs.name}</small>}</label>
        <label className="field"><span>Email</span>
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" maxLength={200} aria-invalid={!!errs.email} />
          {errs.email ? <small className="err">{errs.email}</small> : <small>You sign in with this address, and password links are sent to it.</small>}</label>
        {emailChanged && <div className="field"><span>Current password</span>
          <PasswordInput label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" />
          {errs.current ? <small className="err">{errs.current}</small> : <small>To change your email, confirm it’s you. You stay signed in.</small>}</div>}
        <div className="field"><span>Role</span><div className="profile-ro"><Icon n="lock" width={15} height={15} />{p.roleLabel}<small className="muted">{me.permissions.includes('users.manage') ? 'Roles are changed in Users & roles, by another administrator.' : 'Ask an administrator to change your role.'}</small></div></div>
        {errs.form && <div className="notice n-warn" role="alert"><div>{errs.form}</div></div>}
        <div className="profile-actions">
          <button type="button" className="btn" onClick={reset} disabled={!dirty || busy}>Cancel</button>
          <button className="btn btn-primary" disabled={!dirty || busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </section>

    <section className="card">
      <div className="card-h"><h2>Password</h2></div>
      <div className="card-b profile-pw">
        <p className="muted">Changing it signs you out on your other devices. This one stays signed in.</p>
        <button className="btn" onClick={() => setPwd(true)}><Icon n="lock" />Change password</button>
      </div>
    </section>
    {pwd && <ChangeMyPassword onClose={() => setPwd(false)} />}
  </div>;
}
