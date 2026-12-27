// Follow-up → Groups (who is in which group) and Answers (who answered what, form by form).
import { useEffect, useMemo, useState } from 'react';
import { api, del, post, put } from '../api.ts';
import { Icon, Link, Modal, useToast } from '../ui.tsx';
import { DataTable, EmptyState, TableSkeleton, type Column } from '../DataTable.tsx';
import { Attention, Empty } from './kit.tsx';
import { Menu } from './Menu.tsx';
import { printPage, type Act } from './FollowUp.tsx';
import { at, errText, KIND, people, plural, t, type FForm, type FPerson } from './followup-types.ts';

// ---------------------------------------------------------------- groups
export function GroupsView({ act }: { act: Act }) {
  const { d, can, run, base } = act; const [sel, setSel] = useState<Set<string>>(new Set()), [find, setFind] = useState(''), [name, setName] = useState<{ id: string; v: string } | null>(null), [gone, setGone] = useState<string | null>(null);
  const boxes: { id: string | null; name: string }[] = [...d.groups, ...(d.people.some((p) => !p.groupId) || !d.groups.length ? [{ id: null, name: d.groups.length ? 'Without a group' : 'Everyone' }] : [])];
  const q = find.trim().toLowerCase(), hit = (p: FPerson) => !q || `${p.name} ${p.email}`.toLowerCase().includes(q);
  const back = (ids: string[]) => { const m = new Map<string | null, string[]>(); for (const p of d.people) if (ids.includes(p.id)) m.set(p.groupId, [...(m.get(p.groupId) ?? []), p.id]); return [...m].map(([group, ps]) => ({ group, people: ps })); };
  async function move(group: string | null, ids = [...sel]) { const was = back(ids), to = group ? d.groups.find((g) => g.id === group)?.name : 'no group'; if (await run(() => post(`${base}/groups/move`, { moves: [{ people: ids, group }] }))) { setSel(new Set()); act.undo(`${people(ids.length)} moved to ${to}.`, () => post(`${base}/groups/move`, { moves: was })); } }
  async function split() { if (d.people.some((p) => p.groupId) && !confirm('Share everyone out again? The current groups are replaced.')) return; const was = back(d.people.map((p) => p.id)); if (await run(() => post(`${base}/groups/split`))) act.undo('Shared out equally. Teams stay together.', () => post(`${base}/groups/move`, { moves: was })); }
  const add = () => void run(() => post(`${base}/groups`), 'Group added.');
  if (!d.people.length && !d.groups.length) return <Empty icon="users" tone="info" title="Nobody is selected yet" action={can.plan && <button type="button" className="btn" onClick={add}><Icon n="plus" />Add a group</button>}>People appear here as soon as they are selected. Groups are optional.</Empty>;
  const g0 = d.groups.find((g) => g.id === gone), only = g0 ? d.forms.filter((f) => f.groups?.length === 1 && f.groups[0] === g0.id) : [];
  return <>
    <div className="fo-bar"><input className="input fo-find" type="search" placeholder="Find a person" aria-label="Find a person" value={find} onChange={(e) => setFind(e.target.value)} /><span className="fo-grow" />
      {can.plan && <>{d.groups.length > 1 && d.people.length > 0 && <button type="button" className="btn" onClick={() => void split()}>Split equally</button>}<button type="button" className="btn btn-primary" onClick={add}><Icon n="plus" />Add a group</button></>}</div>
    {!d.groups.length && <p className="fo-p">You don’t need groups: every form can go to everyone. Add them when parts of the programme are different, for example two groups of 20.</p>}
    <div className="fo-groups">{boxes.map((g) => { const ps = d.people.filter((p) => p.groupId === g.id), all = ps.filter(hit); return <section key={g.id ?? '-'} className="card fo-group" aria-label={g.name}>
      <header>{name?.id === g.id && g.id ? <form onSubmit={(e) => { e.preventDefault(); void run(() => put(`${base}/groups/${g.id}`, { name: name.v })).then((ok) => ok && setName(null)); }}><input className="input" autoFocus maxLength={60} aria-label="Group name" value={name.v} onChange={(e) => setName({ id: g.id!, v: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') setName(null); }} /><button type="submit" className="btn btn-sm">Save</button></form>
        : <><h3><bdi>{g.name}</bdi></h3><span className="fo-num">{ps.length}</span><span className="fo-grow" />
          {can.plan && all.length > 0 && <label className="fo-all"><input type="checkbox" aria-label={`Select everyone in ${g.name}`} checked={all.every((p) => sel.has(p.id))} onChange={(e) => setSel((s) => { const n = new Set(s); for (const p of all) e.target.checked ? n.add(p.id) : n.delete(p.id); return n; })} /></label>}
          {g.id && <Menu float button={{ className: 'btn btn-ghost icon-btn', 'aria-label': `Actions for ${g.name}`, children: '⋯' }} label={`Actions for ${g.name}`}>
            {can.mail && ps.length > 0 && d.forms.filter((f) => f.status === 'live' && f.toInvite > 0 && (!f.groups || f.groups.includes(g.id!))).map((f) => <button key={f.id} type="button" role="menuitem" onClick={() => act.open({ k: 'send', id: f.id, mail: 'send', people: ps.map((p) => p.id), who: g.name })}><Icon n="mail" />Send “{t(f.title)}”</button>)}
            {can.plan && <><button type="button" role="menuitem" onClick={() => setName({ id: g.id!, v: g.name })}><Icon n="edit" />Rename</button>
              <button type="button" role="menuitem" onClick={() => void run(() => post(`${base}/groups`, { copyOf: g.id }), 'Copied with the same forms, without its people.')}><Icon n="layers" />Duplicate</button>
              <button type="button" role="menuitem" className="fo-danger" onClick={() => setGone(g.id)}><Icon n="x" />Delete</button></>}</Menu>}</>}</header>
      <ul>{all.map((p) => <li key={p.id}><label className={sel.has(p.id) ? 'on' : ''}>{can.plan && <input type="checkbox" checked={sel.has(p.id)} onChange={(e) => setSel((s) => { const n = new Set(s); e.target.checked ? n.add(p.id) : n.delete(p.id); return n; })} />}<span><b dir="auto">{p.name}</b><small>{p.email || 'No email'}{p.teamMember ? ' · team member' : ''}</small></span></label></li>)}
        {!all.length && <li className="fo-none">{q && ps.length ? 'Nobody matches.' : 'Nobody yet.'}</li>}</ul></section>; })}</div>
    {sel.size > 0 && <div className="fo-sel" role="region" aria-label="Selected people"><b>{sel.size} selected</b><span>Move to</span>{d.groups.map((g) => <button key={g.id} type="button" className="btn btn-sm" onClick={() => void move(g.id)}>{g.name}</button>)}{d.groups.length > 0 ? <button type="button" className="btn btn-sm" onClick={() => void move(null)}>No group</button> : <span>(add a group first)</span>}<button type="button" className="btn btn-sm btn-ghost" onClick={() => setSel(new Set())}>Clear</button></div>}
    {g0 && <Modal size="sm" title={`Delete “${g0.name}”?`} onClose={() => setGone(null)} footer={<><button type="button" className="btn" onClick={() => setGone(null)}>Cancel</button><button type="button" className="btn btn-danger" onClick={() => void run(() => del(`${base}/groups/${g0.id}`)).then((ok) => { if (ok) { setGone(null); act.undo(`“${g0.name}” deleted.`, () => post(`${base}/groups/${g0.id}/restore`)); } })}>Delete</button></>}><div className="modal-b">
      <p>Its {people(d.people.filter((p) => p.groupId === g0.id).length)} stay in the programme, without a group, and their answers are kept.{only.length ? ` ${only.map((f) => `“${t(f.title)}”`).join(', ')} ${only.length === 1 ? 'is' : 'are'} only for this group: nobody will be asked until you choose another.` : ''}</p></div></Modal>}
  </>;
}

// ---------------------------------------------------------------- answers
type Cell = string | number;
type Row = { id: string | null; name: string; group: string | null; groupId: string | null; at: string | null; values: Record<string, Cell> };
type Wait = { id: string; name: string; group: string | null; noEmail: boolean; invitedAt: string | null; remindedAt: string | null };
type Ans = { form: { id: string; title: string; hideNames: boolean }; few: boolean; min: number; answered: number; asked: number; rows: Row[]; waiting: Wait[]; columns: { id: string; label: string; type: string; repeated: boolean }[] };

export function AnswersView({ act, form, setForm }: { act: Act; form: string; setForm: (id: string) => void }) {
  const { d } = act, live = d.forms.filter((f) => f.status !== 'draft'), f = live.find((x) => x.id === form) ?? live[0];
  if (!f) return <Empty icon="log" tone="info" title="No form is on yet">Turn a form on in the Plan. Who answered, and what, appears here.</Empty>;
  const cols = [...d.groups.map((g) => ({ id: g.id as string | null, name: g.name })), ...(d.groups.length && d.people.some((p) => !p.groupId) ? [{ id: null, name: 'Without a group' }] : [])];
  return <>
    <div className="card fo-board"><table><thead><tr><th scope="col">Form</th><th scope="col">All</th>{cols.map((c) => <th key={c.id ?? '-'} scope="col">{c.name}</th>)}<th /></tr></thead><tbody>{live.map((x) => <tr key={x.id} className={x.id === f.id ? 'on' : ''}>
      <th scope="row"><button type="button" onClick={() => setForm(x.id)} aria-pressed={x.id === f.id}><i style={{ background: KIND[x.kind].colour }} /><bdi>{t(x.title)}</bdi></button></th><td><Frac a={x.answered} n={x.asked} /></td>
      {cols.map((c) => { const g = x.byGroup.find((y) => y.id === c.id); return <td key={c.id ?? '-'}>{g?.on ? <Frac a={g.answered} n={g.asked} /> : <span className="muted" title="Not asked">–</span>}</td>; })}
      <td>{act.can.mail && x.status === 'live' && x.toRemind > 0 && <button type="button" className="btn btn-sm" onClick={() => act.open({ k: 'send', id: x.id, mail: 'remind' })}>Remind {x.toRemind}</button>}</td></tr>)}</tbody></table></div>
    <FormAnswers key={f.id} act={act} f={f} />
  </>;
}
const Frac = ({ a, n }: { a: number; n: number }) => <span className={`fo-frac${n && a === n ? ' is-full' : ''}`}><b>{a}</b> / {n}<i className="fo-meter"><i style={{ width: `${n ? (a / n) * 100 : 0}%` }} /></i></span>;

function FormAnswers({ act, f }: { act: Act; f: FForm }) {
  const { base, d } = act, tz = d.call.timeZone, toast = useToast(); const [a, setA] = useState<Ans | null>(null), [err, setErr] = useState(''), [who, setWho] = useState<string | null>(null), [view, setView] = useState<'yes' | 'no'>('yes');
  useEffect(() => { api<Ans>(`${base}/forms/${f.id}/answers`).then((x) => { setA(x); setErr(''); }).catch((e) => setErr(errText(e))); }, [base, f.id, f.answered, f.asked, f.invited, f.sending]);
  const columns = useMemo<Column<Row>[]>(() => (a ? [
    { key: 'name', header: 'Person', sort: (r) => r.name.toLowerCase(), csv: (r) => r.name, render: (r) => <b className="fo-nm" dir="auto">{r.name}</b> },
    ...(a.form.hideNames ? [] : [{ key: 'group', header: 'Group', sort: (r: Row) => r.group ?? '', csv: (r: Row) => r.group ?? '', filter: { type: 'set' as const, get: (r: Row) => r.group ?? 'Without a group' }, render: (r: Row) => <span className="sub">{r.group ?? '—'}</span> }]),
    ...a.columns.map((c): Column<Row> => ({ key: `q_${c.id}`, header: c.label, sort: (r) => r.values[c.id] ?? '', csv: (r) => String(r.values[c.id] ?? ''), ...(['choice', 'yesno', 'multi', 'scale'].includes(c.type) ? { filter: { type: 'set' as const, get: (r: Row) => String(r.values[c.id] || 'No answer') } } : {}),
      render: (r) => { const v = r.values[c.id]; return v === '' || v === undefined ? <span className="muted">—</span> : c.type === 'scale' ? <span className={`fo-sc s${v}`}>{v}</span> : <span className="fo-cell" dir="auto" title={String(v)}>{v}</span>; } })),
  ] : []), [a]);
  if (err) return <Attention tone="bad" icon="alert" title="The answers could not be loaded">{err}</Attention>;
  if (!a) return <div className="card"><TableSkeleton /></div>;
  const printIt = async () => { try { await post(`${base}/printed`, { form: f.id }); } catch (e) { toast(errText(e), true); return; }
    printPage(`${a.form.title} · ${d.call.reference}`, (doc, body) => { const el = (tag: string, s: string) => { const x = doc.createElement(tag); x.textContent = s; x.dir = 'auto'; return x; };
      if (a.columns.length > 3) body.className = 'wide'; const table = doc.createElement('table'), head = doc.createElement('thead'), tr = doc.createElement('tr'), tb = doc.createElement('tbody'), named = !a.form.hideNames;
      tr.append(el('th', 'Person'), ...(named && d.groups.length ? [el('th', 'Group')] : []), ...a.columns.map((c) => el('th', c.label))); head.append(tr);
      for (const r of a.rows) { const x = doc.createElement('tr'); x.append(el('td', r.name), ...(named && d.groups.length ? [el('td', r.group ?? '')] : []), ...a.columns.map((c) => el('td', String(r.values[c.id] ?? '')))); tb.append(x); }
      table.append(head, tb); body.append(el('h1', a.form.title), el('p', `${d.call.title} · ${a.answered} of ${a.asked} answered`), table); }); };
  return <section className="fo-ans"><div className="fo-bar"><h2><bdi>{a.form.title}</bdi></h2><div className="seg" role="group" aria-label="Show"><button type="button" className={view === 'yes' ? 'on' : ''} aria-pressed={view === 'yes'} onClick={() => setView('yes')}>Answered {a.answered}</button><button type="button" className={view === 'no' ? 'on' : ''} aria-pressed={view === 'no'} onClick={() => setView('no')}>Not yet {a.waiting.length}</button></div><span className="fo-grow" />
      {view === 'yes' && act.can.export && a.rows.length > 0 && <button type="button" className="btn" onClick={() => void printIt()}>Print</button>}</div>
    {a.form.hideNames && <p className="fo-p"><Icon n="eyeoff" /> Names are hidden on this form{a.few ? `. Answers appear once ${a.min} people answered.` : '. The order is mixed, so it tells nothing.'}</p>}
    {view === 'yes' ? <div className="card"><DataTable<Row> id="follow-up-answers" rows={a.rows} total={a.rows.length} rowKey={(r) => r.id ?? r.name} columns={columns} onOpen={a.form.hideNames ? undefined : (r) => setWho(r.id)} csvName={undefined}
        empty={<EmptyState icon="log" text={a.few && a.answered ? 'Not enough answers to show yet' : 'Nobody has answered yet'} />} /></div>
      : <ul className="card fo-wait">{a.waiting.map((w) => <li key={w.id}><button type="button" onClick={() => setWho(w.id)}><b dir="auto">{w.name}</b></button><span className="sub">{w.group ?? ''}</span><span className="sub">{w.noEmail ? 'No email address' : w.remindedAt ? `Reminded ${at(w.remindedAt, tz)}` : w.invitedAt ? `Sent ${at(w.invitedAt, tz)}` : 'Not sent yet'}</span></li>)}{!a.waiting.length && <li className="fo-none">Everyone answered.</li>}</ul>}
    {who && <PersonDialog act={act} id={who} onClose={() => setWho(null)} />}</section>;
}
type Detail = { name: string; email: string; phone: string; submissionId: string | null; reference: string | null; group: string | null; forms: { id: string; title: string; answeredAt: string | null; invitedAt: string | null; hidden: boolean; answers: { label: string; value: string }[] }[] };
export function PersonDialog({ act, id, onClose }: { act: { base: string; d?: { call: { timeZone: string } } }; id: string; onClose: () => void }) {
  const [p, setP] = useState<Detail | null>(null), toast = useToast(), tz = act.d?.call.timeZone ?? 'Africa/Casablanca';
  useEffect(() => { api<Detail>(`${act.base}/people/${id}`).then(setP).catch((e) => { toast(errText(e), true); onClose(); }); }, [id]);
  return <Modal size="sm" title={p?.name ?? 'Loading…'} onClose={onClose}><div className="modal-b stack">{p ? <><p className="fo-p">{[p.group, p.email, p.phone].filter(Boolean).join(' · ')}{p.submissionId && <> · <Link to={`/studio/apply/submissions/${p.submissionId}`}>{p.reference}</Link></>}</p>
    {p.forms.map((f) => <section key={f.id} className="fo-pf"><h3><bdi>{f.title}</bdi><small>{f.answeredAt ? `Answered ${at(f.answeredAt, tz)}` : f.invitedAt ? 'Not answered' : 'Not sent'}</small></h3>{f.hidden && f.answeredAt ? <p className="muted">Names are hidden on this form.</p> : f.answers.length > 0 && <dl>{f.answers.map((x, i) => <div key={i}><dt dir="auto">{x.label}</dt><dd dir="auto">{x.value || '—'}</dd></div>)}</dl>}</section>)}{!p.forms.length && <p className="muted">{plural(0, 'form')} asked so far.</p>}</> : <div className="skeleton" style={{ height: 200 }} />}</div></Modal>;
}
