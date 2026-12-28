// The editor for application emails: staff see bold, links, lists, pictures and buttons as they write, and what is kept
// is the light markup of settings/email-markup.ts. Variables ({{applicant_name}}) and [blanks to fill in] stay plain text.
import { createContext, useContext, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Node, mergeAttributes, type JSONContent } from '@tiptap/core';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, useEditorState, type Editor, type NodeViewProps } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import { Icon, useCan } from '../ui.tsx';
import { MediaPicker } from '../pages/Media.tsx';
import { FlatListItem } from '../story/nodes.tsx';
import { chunks, formOf, okHref, pieces } from '../../server/modules/settings/email-markup.ts';
import './email-editor.css';

export type EmailForm = { id: string; title: string; on: boolean };
export type EmailEditorHandle = { insert: (text: string) => void; focus: () => void };
const Ctx = createContext<{ pics: Record<string, string>; forms: EmailForm[] }>({ pics: {}, forms: [] });
const HOLE = /\[[^\]\n]{2,120}\](?!\()/;

/** What people type or paste as an address → one an email can open ('' when it is not an address). */
export function address(raw: string) {
  const u = raw.trim().replace(/\s/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
  if (!u) return '';
  if (/^[^\s@:/]+@[^\s@/]+\.[a-z]{2,}$/i.test(u)) return `mailto:${u}`;
  const full = /^http:\/\//i.test(u) ? `https://${u.slice(7)}` : /^[a-z][a-z0-9+.-]*:/i.test(u) ? u : `https://${u}`;
  return okHref(full) && (/^mailto:/i.test(full) || /^https:\/\/[^/]+\.[^/]{2,}/i.test(full)) ? full : '';
}

// ---------------------------------------------------------------- markup ⇄ editor
const line = (s: string): JSONContent[] => pieces(s).map((p) => ({ type: 'text', text: p.text, marks: [...(p.bold ? [{ type: 'bold' }] : []), ...(p.italic ? [{ type: 'italic' }] : []), ...(p.href ? [{ type: 'link', attrs: { href: p.href } }] : [])] }));
const lines = (s: string): JSONContent => { const c = s.split('\n').flatMap((l, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...line(l)]); return { type: 'paragraph', ...(c.length ? { content: c } : {}) }; };
export function toDoc(body: string): JSONContent {
  const content = chunks(body).flatMap((c): JSONContent[] => {
    if (c.kind === 'text') return c.text.split(/\n{2,}/).map((p) => (/^\s*-{3,}\s*$/.test(p) ? { type: 'horizontalRule' } : lines(p)));
    if (c.kind === 'heading') return [{ type: 'heading', attrs: { level: 2 }, content: line(c.text) }];
    if (c.kind === 'list') return [{ type: c.ordered ? 'orderedList' : 'bulletList', ...(c.ordered ? { attrs: { start: c.start } } : {}), content: c.items.map((x) => ({ type: 'listItem', content: [lines(x)] })) }];
    if (c.kind === 'image') return [{ type: 'emailImage', attrs: { id: c.id, alt: c.alt, href: c.href } }];
    return [{ type: 'emailButton', attrs: { label: c.label, target: c.target } }];
  });
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}
const label = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/[\\[\]]/g, '\\$&');
function textOf(nodes: JSONContent[] = []): string {
  let out = '', bold = false, italic = false, gap = '';
  const set = (b: boolean, i: boolean) => { if (italic && (!i || b !== bold)) { out += '*'; italic = false; } if (bold !== b) { out += '**'; bold = b; } if (i && !italic) { out += '*'; italic = true; } };
  for (const n of nodes) {
    if (n.type === 'hardBreak') { set(false, false); out = out.trimEnd() + '\n'; gap = ''; continue; }
    const has = (t: string) => n.marks?.find((m) => m.type === t), href = address(String(has('link')?.attrs?.href ?? '')), raw = n.text ?? '';
    // spaces go outside the stars, or the stars would show
    const [, before, core, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw)!;
    if (!core) { gap += raw; continue; }
    const b = !!has('bold'), i = !!has('italic');
    if (gap + before && (b !== bold || i !== italic)) { set(bold && b, italic && i && bold === b); out += gap + before; set(b, i); } else { out += gap + before; set(b, i); }
    out += href ? (href === core ? core : `[${label(core)}](${href})`) : core; gap = after;
  }
  set(false, false);
  return out.trim();
}
export function toMarkup(doc: JSONContent): string {
  return (doc.content ?? []).map((n): string => {
    const a = n.attrs ?? {};
    if (n.type === 'heading') { const t = textOf(n.content).replace(/\n/g, ' '); return t && `## ${t}`; }
    if (n.type === 'horizontalRule') return '---';
    if (n.type === 'bulletList' || n.type === 'orderedList') return (n.content ?? []).map((li, i) => ({ t: textOf(li.content?.[0]?.content), i })).filter((x) => x.t).map(({ t, i }) => `${n.type === 'orderedList' ? `${Number(a.start ?? 1) + i}.` : '-'} ${t.replace(/\n{2,}/g, '\n')}`).join('\n');
    if (n.type === 'emailImage') return `![${label(String(a.alt ?? ''))}](img:${a.id}${a.href ? ` ${a.href}` : ''})`;
    if (n.type === 'emailButton') return `[button: ${label(String(a.label ?? '')) || 'Button'}](${a.target ?? ''})`;
    return textOf(n.content);
  }).filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------- picture and button, edited in place
const Tools = ({ open, onEdit, onRemove, what }: { open: boolean; onEdit: () => void; onRemove: () => void; what: string }) => <span className="eme-tools">
  <button type="button" onClick={onEdit} aria-expanded={open}>{open ? 'Done' : 'Edit'}</button><button type="button" onClick={onRemove} aria-label={`Remove the ${what}`} title={`Remove the ${what}`}><Icon n="x" /></button></span>;
/** An address being typed: kept only once it works, so a half-typed one never reaches the email. */
function AddressInput({ value, onChange, optional, name }: { value: string; onChange: (v: string) => void; optional?: boolean; name: string }) {
  const [v, setV] = useState(value), bad = !!v.trim() && !address(v);
  return <label><span>{name}</span><input className="input" type="text" inputMode="url" value={v} placeholder="https://…" aria-invalid={bad} onChange={(e) => { setV(e.target.value); onChange(address(e.target.value)); }} />
    {bad ? <small className="bad">This is not a web or email address.</small> : !v.trim() && !optional ? <small>Paste the full address.</small> : null}</label>;
}
function ImageView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const { pics } = useContext(Ctx), [open, setOpen] = useState(!node.attrs.alt), src = pics[node.attrs.id];
  return <NodeViewWrapper className={`eme-block${selected ? ' sel' : ''}`} contentEditable={false}>
    <Tools what="picture" open={open} onEdit={() => setOpen(!open)} onRemove={deleteNode} />
    {src ? <img src={src} alt={node.attrs.alt} data-drag-handle /> : <p className="eme-gone">This picture is no longer in the media library.</p>}
    {open && <div className="eme-form"><label><span>Description, for people who can’t see it</span><input className="input" maxLength={200} value={node.attrs.alt} onChange={(e) => updateAttributes({ alt: e.target.value })} /></label>
      <AddressInput name="Opens this link when clicked (optional)" optional value={node.attrs.href} onChange={(href) => updateAttributes({ href })} /></div>}
  </NodeViewWrapper>;
}
function ButtonView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const { forms } = useContext(Ctx), form = formOf(node.attrs.target), f = forms.find((x) => x.id === form), [open, setOpen] = useState(!node.attrs.target), first = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!node.attrs.target) { const id = setTimeout(() => first.current?.focus(), 60); return () => clearTimeout(id); } }, []);   // a new button: write its text straight away
  return <NodeViewWrapper className={`eme-block${selected ? ' sel' : ''}`} contentEditable={false}>
    <Tools what="button" open={open} onEdit={() => setOpen(!open)} onRemove={deleteNode} />
    <div className="eme-btn-row" data-drag-handle><span className="eme-btn" dir="auto">{node.attrs.label || 'Button'}</span>
      <small className={(form ? !f?.on : !node.attrs.target) ? 'bad' : ''}>{form ? (f ? `Each person’s own “${f.title}” form${f.on ? '' : '. Turn it on in Follow-up first'}` : 'This form is not in this call') : node.attrs.target.replace(/^mailto:/, '') || 'Add its link'}</small></div>
    {open && <div className="eme-form"><label><span>Text on the button</span><input ref={first} className="input" maxLength={60} value={node.attrs.label} onChange={(e) => updateAttributes({ label: e.target.value })} dir="auto" /></label>
      {!form && <AddressInput name="Link" value={node.attrs.target} onChange={(target) => updateAttributes({ target })} />}</div>}
  </NodeViewWrapper>;
}
const fields = (names: string[]) => Object.fromEntries(names.map((n) => [n, { default: '', parseHTML: (e: HTMLElement) => e.getAttribute(`data-${n}`) ?? '', renderHTML: (a: Record<string, string>) => ({ [`data-${n}`]: a[n] }) }]));
const EmailImage = Node.create({ name: 'emailImage', group: 'block', atom: true, draggable: true, addAttributes: () => fields(['id', 'alt', 'href']),
  parseHTML: () => [{ tag: 'div[data-eme=image]' }], renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-eme': 'image' })], addNodeView: () => ReactNodeViewRenderer(ImageView) });
const EmailButton = Node.create({ name: 'emailButton', group: 'block', atom: true, draggable: true, addAttributes: () => fields(['label', 'target']),
  parseHTML: () => [{ tag: 'div[data-eme=button]' }], renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-eme': 'button' })], addNodeView: () => ReactNodeViewRenderer(ButtonView) });

// ---------------------------------------------------------------- the editor
const G = {
  ul: <path d="M7.5 5h9M7.5 10h9M7.5 15h9M3.6 5h.01M3.6 10h.01M3.6 15h.01" />, ol: <path d="M8.5 5h8M8.5 10h8M8.5 15h8M3 3.8l1.2-.6V7M3 11.2c.2-1.4 2.2-1.2 2 0-.1.7-2 1.8-2 1.8h2.1" />,
  link: <path d="M8.5 11.5a3 3 0 0 0 4.3 0l2.6-2.6a3 3 0 0 0-4.3-4.3l-.9.9M11.5 8.5a3 3 0 0 0-4.3 0l-2.6 2.6a3 3 0 0 0 4.3 4.3l.9-.9" />,
  image: <><rect x="3" y="4" width="14" height="12" rx="2" /><path d="m3.5 14 4-4 3 3 2.5-2.5 3.5 3.5M12.5 7.5h.01" /></>, button: <><rect x="2.5" y="6" width="15" height="8" rx="4" /><path d="M7 10h6" /></>,
  form: <><rect x="4" y="3" width="12" height="14" rx="2" /><path d="M7 7h6M7 10h6M7 13h3" /></>, rule: <path d="M3 10h14" />,
};
const Glyph = ({ n }: { n: keyof typeof G }) => <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{G[n]}</svg>;

export function EmailEditor({ value, onChange, dir, lang, name, pictures, forms = [], onFocus, max = 10000, handle }: {
  value: string; onChange: (v: string) => void; dir: 'ltr' | 'rtl'; lang: string; name: string; pictures: Record<string, string>; forms?: EmailForm[]; onFocus?: () => void; max?: number; handle?: Ref<EmailEditorHandle>;
}) {
  const can = useCan();
  const [added, setAdded] = useState<Record<string, string>>({}), [pop, setPop] = useState<null | 'link' | 'form'>(null), [picking, setPicking] = useState(false);
  const last = useRef(value), change = useRef(onChange), focused = useRef(onFocus), openLink = useRef(() => {}); change.current = onChange; focused.current = onFocus;
  const editor = useEditor({
    extensions: [StarterKit.configure({ heading: { levels: [2] }, code: false, codeBlock: false, strike: false, blockquote: false, listItem: false }), FlatListItem,
      Link.configure({ openOnClick: false, autolink: false, linkOnPaste: true, HTMLAttributes: { rel: null, target: null } }), Placeholder.configure({ placeholder: 'Write your message…' }), EmailImage, EmailButton],
    content: toDoc(value),
    editorProps: { attributes: { class: 'eme-doc', role: 'textbox', 'aria-multiline': 'true', 'aria-label': name, spellcheck: 'true', dir, lang },
      handleKeyDown: (_v, e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); openLink.current(); return true; }   // not Studio's search
      return false; } },
    onFocus: () => focused.current?.(),
    onUpdate: ({ editor: e }) => { const s = toMarkup(e.getJSON()); if (s !== last.current) { last.current = s; change.current(s); } },
  }, [dir, lang]);
  openLink.current = () => setPop('link');
  // another template or language: show its text (our own edits come back unchanged and are ignored)
  useEffect(() => { if (editor && value !== last.current) { last.current = value; setPop(null); editor.commands.setContent(toDoc(value), false); } }, [editor, value]);
  useImperativeHandle(handle, () => ({
    insert: (t) => { editor?.chain().focus().insertContent({ type: 'text', text: t }).run(); },
    // with a [blank to fill in], select it so people type straight over it
    focus: () => { if (!editor) return; let at: [number, number] | null = null; editor.state.doc.descendants((n, pos) => { const m = !at && n.isText ? n.text!.match(HOLE) : null; if (m) at = [pos + m.index!, pos + m.index! + m[0].length]; return !at; });
      editor.commands.focus(at ? undefined : 'start'); if (at) editor.chain().setTextSelection({ from: at[0], to: at[1] }).scrollIntoView().run(); },
  }), [editor]);
  if (!editor) return <div className="eme" />;
  // a picture or button goes below the paragraph being written (over a selected [blank], if any), with an empty line after it to go on writing
  const insert = (n: JSONContent) => { setPop(null); placeBlock(editor, n); };
  return <Ctx.Provider value={{ pics: { ...pictures, ...added }, forms }}>
    <div className="eme">
      <Bar editor={editor} pop={pop} setPop={setPop} forms={forms} onPicture={can('media.read') ? () => { setPop(null); setPicking(true); } : undefined} insert={insert} />
      {pop === 'link' && <LinkForm key={editor.state.selection.from} editor={editor} onClose={() => { setPop(null); editor.commands.focus(); }} />}
      {pop === 'form' && <div className="eme-pop" onKeyDown={(e) => { if (e.key === 'Escape') setPop(null); }}><p>A button that opens each person’s own form. Choose the form:</p>
        {forms.map((f) => <button key={f.id} type="button" className="eme-pick" disabled={!f.on} onClick={() => insert({ type: 'emailButton', attrs: { label: lang === 'fr' ? 'Remplir le formulaire' : lang === 'ar' ? 'املأ الاستمارة' : 'Fill in the form', target: `form:${f.id}` } })}><b dir="auto">{f.title}</b>{!f.on && <small>Off. Turn it on in Follow-up first.</small>}</button>)}</div>}
      <EditorContent editor={editor} className="eme-body" />
      {value.length > max * .9 && <small className={`eme-count${value.length > max ? ' bad' : ''}`}>{value.length} of {max} characters</small>}
    </div>
    {picking && <MediaPicker onClose={() => setPicking(false)} onPick={([m]) => { setPicking(false); if (!m) return; setAdded((x) => ({ ...x, [m.id]: m.url })); insert({ type: 'emailImage', attrs: { id: m.id, alt: m.alt, href: '' } }); }} />}
  </Ctx.Provider>;
}

export function placeBlock(editor: Editor, n: JSONContent) {
  if (!editor.state.selection.empty && !('node' in editor.state.selection)) editor.commands.deleteSelection();
  const { $to, to } = editor.state.selection, top = $to.depth ? $to.node(1) : null, blank = top?.type.name === 'paragraph' && !top.content.size;
  const from = top && blank ? $to.before(1) : top ? $to.after(1) : to, end = top ? $to.after(1) : to;
  const size = editor.schema.nodeFromJSON(n).nodeSize;
  editor.chain().insertContentAt({ from, to: end }, [n, { type: 'paragraph' }]).setTextSelection(from + size + 1).focus().scrollIntoView().run();
}
function Bar({ editor, pop, setPop, forms, onPicture, insert }: { editor: Editor; pop: string | null; setPop: (p: null | 'link' | 'form') => void; forms: EmailForm[]; onPicture?: () => void; insert: (n: JSONContent) => void }) {
  const on = useEditorState({ editor, selector: ({ editor: e }) => ({ b: e.isActive('bold'), i: e.isActive('italic'), h: e.isActive('heading'), ul: e.isActive('bulletList'), ol: e.isActive('orderedList'), link: e.isActive('link') }) });
  const run = () => editor.chain().focus();
  const T = (p: { l: string; on?: boolean; go: () => void; children: React.ReactNode }) => <button type="button" className={p.on ? 'on' : ''} aria-pressed={p.on} aria-label={p.l} title={p.l} onMouseDown={(e) => e.preventDefault()} onClick={p.go}>{p.children}</button>;
  const W = (p: { on?: boolean; go: () => void; n: keyof typeof G; l: string; t: string }) => <button type="button" className={`wide${p.on ? ' on' : ''}`} aria-expanded={p.on} title={p.t} onMouseDown={(e) => e.preventDefault()} onClick={p.go}><Glyph n={p.n} />{p.l}</button>;
  return <div className="eme-bar" role="toolbar" aria-label="Formatting">
    {T({ l: 'Bold', on: on.b, go: () => run().toggleBold().run(), children: <b>B</b> })}{T({ l: 'Italic', on: on.i, go: () => run().toggleItalic().run(), children: <i>I</i> })}{T({ l: 'Heading', on: on.h, go: () => run().toggleHeading({ level: 2 }).run(), children: <b>H</b> })}
    {T({ l: 'Bulleted list', on: on.ul, go: () => run().toggleBulletList().run(), children: <Glyph n="ul" /> })}{T({ l: 'Numbered list', on: on.ol, go: () => run().toggleOrderedList().run(), children: <Glyph n="ol" /> })}{T({ l: 'Line', go: () => run().setHorizontalRule().run(), children: <Glyph n="rule" /> })}
    <span className="eme-sep" />
    {W({ n: 'link', l: 'Link', t: 'Add a link', on: pop === 'link' || on.link, go: () => setPop(pop === 'link' ? null : 'link') })}
    {onPicture && W({ n: 'image', l: 'Picture', t: 'Add a picture from the media library', go: onPicture })}
    {W({ n: 'button', l: 'Button', t: 'Add a button that opens a link', go: () => insert({ type: 'emailButton', attrs: { label: '', target: '' } }) })}
    {forms.length > 0 && W({ n: 'form', l: 'Form button', t: 'Add a button that opens each person’s own form', on: pop === 'form', go: () => setPop(pop === 'form' ? null : 'form') })}
  </div>;
}

function LinkForm({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [start] = useState(() => { if (editor.isActive('link')) editor.commands.extendMarkRange('link'); const { from, to } = editor.state.selection; return { from, to, text: editor.state.doc.textBetween(from, to, ' '), href: String(editor.getAttributes('link').href ?? '') }; });
  const [text, setText] = useState(/^\[[^\]]+\]$/.test(start.text) ? start.text.slice(1, -1) : start.text),   // over a [blank], its words without the brackets
     [url, setUrl] = useState(start.href.replace(/^mailto:/, '')), href = address(url);
  const save = () => {
    if (!href) return;
    const c = editor.chain().focus().setTextSelection({ from: start.from, to: start.to });
    if (start.text && text === start.text) c.setLink({ href }).run();                       // keeps bold and italic inside
    else c.insertContent({ type: 'text', text: text.trim() || url.trim(), marks: [{ type: 'link', attrs: { href } }] }).unsetMark('link').run();
    onClose();
  };
  return <div className="eme-pop" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); save(); } }}>
    <label><span>Text</span><input className="input" autoFocus={!start.text} value={text} maxLength={200} dir="auto" onChange={(e) => setText(e.target.value)} placeholder="Join the WhatsApp group" /></label>
    <label><span>Link</span><input className="input" autoFocus={!!start.text} value={url} inputMode="url" onChange={(e) => setUrl(e.target.value)} placeholder="https://…" aria-invalid={!!url.trim() && !href} /></label>
    <div className="eme-pop-f">{url.trim() && !href && <small className="bad">This is not a web or email address.</small>}
      {start.href && <button type="button" className="btn btn-sm" onClick={() => { editor.chain().focus().setTextSelection({ from: start.from, to: start.to }).unsetLink().run(); onClose(); }}>Remove link</button>}
      <button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button><button type="button" className="btn btn-sm btn-primary" disabled={!href} onClick={save}>{start.href ? 'Save link' : 'Add link'}</button></div></div>;
}
