// AFCD Apply → "Compare versions" in the form builder: what changed between two published versions, or between a
// version and the working form, in words (compare.ts). Questions are matched by their ID, so renames show as renames.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import type { FormDef } from '../../server/modules/apply/engine.ts';
import { compareForms, type Change } from '../../server/modules/apply/compare.ts';

type V = { number: number; createdAt: string; note: string };
const WHAT: Record<Change['what'], string> = { page: 'Pages', question: 'Questions', rule: 'Rules', settings: 'Settings' };
const KIND: Record<Change['kind'], string> = { added: 'Added', removed: 'Removed', changed: 'Changed' };

export function VersionCompare({ callId, versions, working }: { callId: string; versions: V[]; working: FormDef }) {
  const [from, setFrom] = useState(String(versions[0]?.number ?? ''));
  const [to, setTo] = useState('working');
  const [defs, setDefs] = useState<Record<string, FormDef>>({ working });
  const [err, setErr] = useState('');
  useEffect(() => {
    for (const k of [from, to]) if (k && k !== 'working' && !defs[k])
      api<{ definition: FormDef }>(`/apply/calls/${callId}/form/versions/${k}`).then((v) => setDefs((d) => ({ ...d, [k]: v.definition }))).catch((e) => setErr(e.message));
  }, [from, to]);
  const a = defs[from], b = defs[to];
  const changes = useMemo(() => (a && b ? compareForms(a, b) : null), [a, b]);
  const opt = (v: V) => <option key={v.number} value={v.number}>Version {v.number}</option>;
  const groups = (['page', 'question', 'rule', 'settings'] as const).map((w) => [w, (changes ?? []).filter((c) => c.what === w)] as const).filter(([, l]) => l.length);
  return <div className="vc">
    <div className="vc-pick">
      <label className="field"><span>From</span><select className="select" value={from} onChange={(e) => setFrom(e.target.value)}>{versions.map(opt)}</select></label>
      <span aria-hidden="true" className="vc-arrow">→</span>
      <label className="field"><span>To</span><select className="select" value={to} onChange={(e) => setTo(e.target.value)}><option value="working">The working form (saved)</option>{versions.map(opt)}</select></label>
    </div>
    {err && <div className="notice n-warn"><div>{err}</div></div>}
    {!changes ? <p className="muted">Loading…</p> : !changes.length ? <p className="muted">No difference: these two are the same form.</p>
      : groups.map(([w, list]) => <section key={w} className="vc-g"><h4>{WHAT[w]} <small>{list.length}</small></h4>
        <ul>{list.map((c, i) => <li key={`${c.kind}:${c.id}:${i}`} className={`vc-${c.kind}`}><span className="vc-tag">{KIND[c.kind]}</span><div><b>{c.label}</b>{c.id && c.what === 'question' && <code>{c.id}</code>}
          {c.details.length > 0 && <ul>{c.details.map((d, j) => <li key={j}>{d}</li>)}</ul>}</div></li>)}</ul></section>)}
  </div>;
}
