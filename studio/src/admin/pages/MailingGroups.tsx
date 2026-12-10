// Mailing list: folders (newsletters) and lists (people), shared by the Campaigns and Subscribers pages: the rail on
// the left, create / rename / recolor / delete, the list picker used in forms, and "move to a folder".
import { useCallback, useEffect, useState } from 'react';
import { api, del, patch, post } from '../api.ts';
import { Icon, Modal, useToast } from '../ui.tsx';
import { MoreMenu } from '../PageShell.tsx';

export type Group = { id: string; name: string; color: string; n?: number };
export type PeopleList = { id: string; name: string; color: string; subscribed: number; total: number };
type Kind = 'folder' | 'list';
const COLORS: [string, string][] = [['gray', 'Gray'], ['red', 'Red'], ['orange', 'Orange'], ['yellow', 'Yellow'], ['green', 'Green'], ['teal', 'Teal'], ['blue', 'Blue'], ['purple', 'Purple'], ['pink', 'Pink']];
const num = (x: number) => x.toLocaleString('en-GB');

export const GroupDot = ({ color }: { color: string }) => <i className={`nl-gdot g-${color}`} aria-hidden="true" />;

export function useLists() {
  const toast = useToast();
  const [lists, setLists] = useState<PeopleList[]>([]);
  const reload = useCallback(() => api<PeopleList[]>('/mailing/lists').then(setLists).catch((e) => toast(e.message, true)), []);
  useEffect(() => { reload(); }, [reload]);
  return [lists, reload] as const;
}

/** Create a folder or list, or rename and recolor one. */
export function GroupDialog({ kind, group, onClose, onDone }: { kind: Kind; group?: Group; onClose: () => void; onDone: (g: Group) => void }) {
  const toast = useToast();
  const [name, setName] = useState(group?.name ?? ''); const [color, setColor] = useState(group?.color ?? 'blue');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  async function go() {
    if (!name.trim() || busy) return;
    setBusy(true); setErr('');
    try {
      const g = group ? await patch<Group>(`/mailing/${kind}s/${group.id}`, { name, color }) : await post<Group>(`/mailing/${kind}s`, { name, color });
      toast(group ? 'Saved' : `${kind === 'folder' ? 'Folder' : 'List'} “${g.name}” created`); onClose(); onDone(g);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  return <Modal title={group ? `Edit ${kind}` : `New ${kind}`} size="sm" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!name.trim() || busy} onClick={go}>{group ? 'Save' : 'Create'}</button></>}>
    <div className="modal-b nl-form">
      <label className="field nl-span"><span>Name</span><input className="input" autoFocus value={name} maxLength={60} placeholder={kind === 'folder' ? 'Monthly news' : 'Partners'} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') go(); }} /></label>
      <div className="nl-span"><span className="nl-lbl">Color</span><div className="nl-swatches" role="radiogroup" aria-label="Color">
        {COLORS.map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={color === k} aria-label={l} title={l} className={color === k ? 'on' : ''} onClick={() => setColor(k)}><GroupDot color={k} /></button>)}
      </div></div>
      {err && <p className="nl-err nl-span" role="alert">{err}</p>}
    </div>
  </Modal>;
}

function DeleteGroupDialog({ kind, group, onClose, onDone }: { kind: Kind; group: Group; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const [err, setErr] = useState('');
  async function go() { try { await del(`/mailing/${kind}s/${group.id}`); toast(`“${group.name}” deleted`); onClose(); onDone(); } catch (e) { setErr((e as Error).message); } }
  return <Modal title={`Delete the ${kind} “${group.name}”?`} size="sm" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-danger" onClick={go}>Delete {kind}</button></>}>
    <div className="modal-b"><p>{kind === 'folder' ? 'The newsletters inside are kept: they move to Unfiled.' : 'The people on it stay in the mailing list. Only the list is removed.'}</p>{err && <p className="nl-err" role="alert">{err}</p>}</div>
  </Modal>;
}

/** The column of folders or lists. `top` are the fixed entries ('' = everything). */
export function GroupRail({ kind, title, top, groups, value, canEdit, onPick, onChange }: {
  kind: Kind; title: string; top: [string, string, number][]; groups: Group[]; value: string; canEdit: boolean; onPick: (id: string) => void; onChange: () => void;
}) {
  const [dialog, setDialog] = useState<null | { kind: 'new' | 'edit' | 'delete'; group?: Group }>(null);
  return <nav className="nl-rail card" aria-label={title}>
    <div className="nl-rail-h"><b>{title}</b>{canEdit && <button className="btn btn-ghost icon-btn btn-sm" title={`New ${kind}`} aria-label={`New ${kind}`} onClick={() => setDialog({ kind: 'new' })}><Icon n="plus" /></button>}</div>
    <ul>
      {top.map(([id, label, n]) => <li key={id || 'all'} className={value === id ? 'on' : ''}><button className="nl-rail-b" aria-current={value === id || undefined} onClick={() => onPick(id)}><Icon n={kind === 'folder' ? (id ? "folder" : "mail") : 'users'} /><span>{label}</span><em>{num(n)}</em></button></li>)}
      {groups.map((g) => <li key={g.id} className={value === g.id ? 'on' : ''}>
        <button className="nl-rail-b" aria-current={value === g.id || undefined} onClick={() => onPick(g.id)}><GroupDot color={g.color} /><span title={g.name} dir="auto">{g.name}</span><em>{num(g.n ?? 0)}</em></button>
        {canEdit && <MoreMenu className="btn btn-ghost icon-btn btn-sm nl-rail-m" label={`Actions for ${g.name}`} items={[
          { label: 'Rename or recolor', icon: 'edit', run: () => setDialog({ kind: 'edit', group: g }) },
          { label: `Delete ${kind}`, icon: 'x', danger: true, sep: true, run: () => setDialog({ kind: 'delete', group: g }) }]} />}
      </li>)}
    </ul>
    {canEdit && <button className="nl-rail-new" onClick={() => setDialog({ kind: 'new' })}><Icon n="plus" />New {kind}</button>}
    {dialog?.kind === 'new' && <GroupDialog kind={kind} onClose={() => setDialog(null)} onDone={(g) => { onChange(); onPick(g.id); }} />}
    {dialog?.kind === 'edit' && <GroupDialog kind={kind} group={dialog.group} onClose={() => setDialog(null)} onDone={onChange} />}
    {dialog?.kind === 'delete' && <DeleteGroupDialog kind={kind} group={dialog.group!} onClose={() => setDialog(null)} onDone={() => { if (value === dialog.group!.id) onPick(''); onChange(); }} />}
  </nav>;
}

/** Choose lists in a form (toggle chips, plus "New list"). */
export function ListPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const [lists, reload] = useLists();
  const [creating, setCreating] = useState(false);
  return <div className="nl-span"><span className="nl-lbl">Lists <small className="muted">optional</small></span><div className="nl-chips">
    {lists.map((l) => { const on = value.includes(l.id); return <button key={l.id} type="button" className={`nl-chip ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== l.id) : [...value, l.id])}><GroupDot color={l.color} />{l.name}</button>; })}
    <button type="button" className="nl-chip nl-chip-new" onClick={() => setCreating(true)}>+ New list</button>
  </div>
  {creating && <GroupDialog kind="list" onClose={() => setCreating(false)} onDone={(g) => { reload(); onChange([...value, g.id]); }} />}</div>;
}

/** Move newsletters to a folder (or out of one). */
export function MoveDialog({ ids, current, folders, onClose, onDone }: { ids: string[]; current: string | null; folders: Group[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  async function move(f: Group | null) {
    try { await post('/mailing/campaigns/move', { ids, folderId: f?.id ?? null }); toast(f ? `Moved to “${f.name}”` : 'Moved to Unfiled'); onClose(); onDone(); } catch (e) { toast((e as Error).message, true); }
  }
  if (creating) return <GroupDialog kind="folder" onClose={() => setCreating(false)} onDone={move} />;
  const here = (id: string | null) => ids.length === 1 && current === id;
  return <Modal title={ids.length === 1 ? 'Move to a folder' : `Move ${ids.length} campaigns to a folder`} size="sm" onClose={onClose} footer={<><button className="btn" onClick={() => setCreating(true)}><Icon n="plus" />New folder</button><span style={{ flex: 1 }} /><button className="btn" onClick={onClose}>Cancel</button></>}>
    <div className="modal-b nl-movelist">
      <button disabled={here(null)} onClick={() => move(null)}><Icon n="folder" /><span>Unfiled</span>{here(null) && <em>here now</em>}</button>
      {folders.map((f) => <button key={f.id} disabled={here(f.id)} onClick={() => move(f)}><GroupDot color={f.color} /><span dir="auto">{f.name}</span>{here(f.id) && <em>here now</em>}</button>)}
    </div>
  </Modal>;
}

/** Add people to a list, or take them off one. */
export function PeopleListDialog({ ids, remove, onClose, onDone }: { ids: string[]; remove: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const [lists] = useLists();
  const [creating, setCreating] = useState(false);
  async function go(l: Group) {
    try { const r = await post<{ changed: number }>(`/mailing/lists/${l.id}/members`, { ids, remove }); toast(r.changed ? `${num(r.changed)} ${r.changed === 1 ? 'person' : 'people'} ${remove ? 'taken off' : 'added to'} “${l.name}”` : remove ? 'Nobody selected is on that list' : 'Everyone selected is already on that list'); onClose(); onDone(); } catch (e) { toast((e as Error).message, true); }
  }
  if (creating) return <GroupDialog kind="list" onClose={() => setCreating(false)} onDone={go} />;
  return <Modal title={remove ? 'Take off a list' : 'Add to a list'} size="sm" onClose={onClose} footer={<>{!remove && <button className="btn" onClick={() => setCreating(true)}><Icon n="plus" />New list</button>}<span style={{ flex: 1 }} /><button className="btn" onClick={onClose}>Cancel</button></>}>
    <div className="modal-b nl-movelist">
      {lists.length === 0 && <p className="muted">No lists yet.</p>}
      {lists.map((l) => <button key={l.id} onClick={() => go(l)}><GroupDot color={l.color} /><span dir="auto">{l.name}</span><em>{num(l.total)}</em></button>)}
    </div>
  </Modal>;
}
