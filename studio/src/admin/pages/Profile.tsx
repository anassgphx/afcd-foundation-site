// My profile: the signed-in user's own name, sign-in email, role and password. Everyone can open it, whatever their role.
// The server checks it all (PATCH /me): a new email needs the current password and must not belong to another account.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, del, patch, put, ApiError } from '../api.ts';
import { Avatar, Icon, Modal, ago, useMe, useReloadMe, useToast } from '../ui.tsx';
import { AvatarCropper, type Crop } from '../AvatarCropper.tsx';
import { ChangeMyPassword, PasswordInput } from './Users.tsx';
import { Loading } from './Dashboard.tsx';
import '../account.css';

type Profile = { id: string; email: string; name: string; role: string; roleLabel: string; roleDescription: string; lastLoginAt: string | null; createdAt: string; avatarUrl: string | null; avatarCrop: Crop | null };
type Errs = Partial<Record<'name' | 'email' | 'current' | 'form', string>>;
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
        <PhotoControl p={p} onChanged={async () => { await Promise.all([load(), reloadMe()]); }} />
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

// ---------------------------------------------------------------- Profile photo: add, crop, re-crop, replace, remove
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/heic', 'image/heif'];
const PHOTO_MAX = 8 * 1024 * 1024;
type Editing = { kind: 'new'; file: File; url: string } | { kind: 'recrop' };

function PhotoControl({ p, onChanged }: { p: Profile; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [edit, setEdit] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [ask, setAsk] = useState(false);
  useEffect(() => () => { if (edit?.kind === 'new') URL.revokeObjectURL(edit.url); }, [edit]);

  const pick = () => { setErr(''); input.current?.click(); };
  const chosen = (f: File | undefined) => {
    if (input.current) input.current.value = '';
    if (!f) return;
    if (f.type && !PHOTO_TYPES.includes(f.type)) { toast('Use a JPEG, PNG or WebP photo.', true); return; }
    if (f.size > PHOTO_MAX) { toast('The photo is larger than 8 MB.', true); return; }
    setErr(''); setEdit({ kind: 'new', file: f, url: URL.createObjectURL(f) });
  };
  async function save(c: Crop) {
    if (!edit) return;
    setBusy(true); setErr('');
    try {
      if (edit.kind === 'new') {
        const fd = new FormData(); fd.set('file', edit.file); fd.set('crop', JSON.stringify(c));
        await api('/me/avatar', { method: 'POST', body: fd });
      } else await put('/me/avatar/crop', c);
      await onChanged(); setEdit(null);
      toast(edit.kind === 'new' ? (p.avatarUrl ? 'Photo replaced.' : 'Photo added.') : 'Photo cropped.');
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true);
    try { await del('/me/avatar'); await onChanged(); setAsk(false); toast('Photo removed. Your initials show instead.'); }
    catch (x) { toast((x as Error).message, true); } finally { setBusy(false); }
  }

  return <div className="profile-photo">
    <button type="button" className="profile-photo-btn" onClick={p.avatarUrl ? () => setEdit({ kind: 'recrop' }) : pick} aria-label={p.avatarUrl ? 'Crop your photo' : 'Add a photo'} title={p.avatarUrl ? 'Crop your photo' : 'Add a photo'}>
      <Avatar className="avatar profile-avatar" name={p.name} src={p.avatarUrl} />
      <span className="profile-photo-cam" aria-hidden="true"><Icon n={p.avatarUrl ? 'image' : 'plus'} width={13} height={13} /></span>
    </button>
    <div className="profile-photo-actions">
      <button type="button" className="btn btn-sm" onClick={pick}>{p.avatarUrl ? 'Replace' : 'Add photo'}</button>
      {p.avatarUrl && <><button type="button" className="btn btn-sm btn-ghost" onClick={() => setEdit({ kind: 'recrop' })}>Crop</button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAsk(true)}>Remove</button></>}
    </div>
    <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif" hidden onChange={(e) => chosen(e.target.files?.[0])} />
    {edit && <AvatarCropper key={edit.kind === 'new' ? edit.url : 'recrop'} title={edit.kind === 'new' ? 'Crop your new photo' : 'Crop your photo'}
      src={edit.kind === 'new' ? edit.url : `/studio/api/me/avatar/original?v=${encodeURIComponent(p.avatarUrl ?? '')}`}
      initial={edit.kind === 'recrop' ? p.avatarCrop : null} busy={busy} error={err}
      onCancel={() => { if (!busy) { setEdit(null); setErr(''); } }} onSave={save} onReplace={pick} />}
    {ask && <Modal size="sm" title="Remove your photo?" onClose={() => setAsk(false)}><div className="modal-b"><p>Studio shows your initials instead. You can add a photo again at any time.</p></div>
      <div className="modal-f"><button type="button" className="btn" onClick={() => setAsk(false)}>Cancel</button><button type="button" className="btn btn-danger" disabled={busy} onClick={remove}>{busy ? 'Removing…' : 'Remove photo'}</button></div></Modal>}
  </div>;
}
