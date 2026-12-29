// The light markup application emails are written in. Staff use the visual editor (admin/apply/EmailEditor.tsx) and never
// see it; it is stored as plain text, so older plain emails read the same. No imports: the admin uses this file too.
//   **bold**  *italic*  [label](https://…)          inside a line
//   ## Heading        - item        1. item          on lines of their own
//   ![description](img:<media id> https://…)        a picture from the media library (the link is optional)
//   [button: Label](https://…)                       a button; [button: Label](form:<form id>) opens the person's own form
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const LABEL = '((?:\\\\.|[^\\]\\\\\\n]){1,200})';
const BUTTON = new RegExp(`^\\[button:\\s*${LABEL}\\]\\(([^)\\s]*)\\)$`, 'i');
const IMAGE = new RegExp(`^!\\[((?:\\\\.|[^\\]\\\\\\n]){0,250})\\]\\(img:(${UUID})(?: ([^)\\s]+))?\\)$`, 'i');
const HEADING = /^## +(\S.*)$/;
const BULLET = /^[-•] +(\S.*)$/, NUMBER = /^(\d{1,3})[.)] +(\S.*)$/;
const FORM = new RegExp(`^form:(${UUID})$`, 'i');

// (plain http only to this machine itself: a copy of Studio on a developer's computer)
export const okHref = (u: string) => /^(https:\/\/|http:\/\/localhost:\d+\/|mailto:)[^\s"'<>]+$/i.test(u);
export const formOf = (target: string) => FORM.exec(target)?.[1]?.toLowerCase() ?? null;
const unesc = (s: string) => s.replace(/\\([\\*[\]])/g, '$1');
/** A value filled in for a {{variable}} is text, whatever it contains: a name cannot add a link or bold to an email. */
export const literal = (s: string) => s.replace(/[\\*[\]]/g, '\\$&');

// ---------------------------------------------------------------- inside a line
export type Piece = { text: string; bold?: boolean; italic?: boolean; href?: string };
const INLINE = new RegExp(`\\\\([\\\\*[\\]])|\\[${LABEL}\\]\\(((?:https:\\/\\/|mailto:)[^\\s)<>"']{1,500})\\)|\\*\\*(?!\\s)((?:[^*\\n]|\\*(?!\\*)|\\*(?=\\*\\*(?!\\*)))+?)\\*\\*(?!\\*)|\\*(?![\\s*])([^*\\n]+?)(?<!\\s)\\*(?!\\*)`, 'g');
export function pieces(s: string, on: Omit<Piece, 'text'> = {}): Piece[] {
  const out: Piece[] = []; let last = 0;
  const add = (text: string) => { const p = out.at(-1); if (!text) return; if (p && !p.href && p.bold === on.bold && p.italic === on.italic) p.text += text; else out.push({ text, ...on }); };
  for (const m of s.matchAll(INLINE)) {
    add(s.slice(last, m.index)); last = m.index + m[0].length;
    if (m[1] !== undefined) add(m[1]);
    else if (m[2] !== undefined) out.push({ text: unesc(m[2]), ...on, href: m[3] });
    else if (m[4] !== undefined) out.push(...pieces(m[4], { ...on, bold: true }));
    else out.push(...pieces(m[5], { ...on, italic: true }));
  }
  add(s.slice(last));
  return out;
}

// ---------------------------------------------------------------- lines
export type Chunk =
  | { kind: 'text'; text: string }                                     // paragraphs, separated by blank lines
  | { kind: 'heading'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: string[] }  // an item may hold several lines
  | { kind: 'image'; alt: string; id: string; href: string }
  | { kind: 'button'; label: string; target: string };

export function chunks(body: string): Chunk[] {
  const out: Chunk[] = []; let buf: string[] = [];
  const flush = () => { const text = buf.join('\n').replace(/^\n+|\s+$/g, ''); buf = []; if (text) out.push({ kind: 'text', text }); };
  let list: Extract<Chunk, { kind: 'list' }> | null = null;            // goes on until a blank line
  for (const raw of body.replace(/\r\n?/g, '\n').split('\n')) {
    const l = raw.trim(); let m: RegExpExecArray | null;
    if (!l) { list = null; buf.push(''); continue; }
    if ((m = BUTTON.exec(l))) { flush(); list = null; out.push({ kind: 'button', label: unesc(m[1]).trim(), target: m[2] }); continue; }
    if ((m = IMAGE.exec(l))) { flush(); list = null; out.push({ kind: 'image', alt: unesc(m[1]), id: m[2].toLowerCase(), href: m[3] ?? '' }); continue; }
    if ((m = HEADING.exec(l))) { flush(); list = null; out.push({ kind: 'heading', text: m[1] }); continue; }
    const b = BULLET.exec(l), n = b ? null : NUMBER.exec(l);
    if (b || n) {
      if (!list || list.ordered !== !!n) { flush(); list = { kind: 'list', ordered: !!n, start: n ? Number(n[1]) : 1, items: [] }; out.push(list); }
      list.items.push(b ? b[1] : n![2]); continue;
    }
    if (list) { list.items[list.items.length - 1] += `\n${l}`; continue; }
    buf.push(raw);
  }
  flush();
  return out;
}

/** What an email refers to, and the links that would not work. */
export function refs(body: string) {
  const images = new Set<string>(), forms = new Set<string>(), bad = new Set<string>();
  for (const c of chunks(body)) {
    if (c.kind === 'image') { images.add(c.id); if (c.href && !okHref(c.href)) bad.add(c.href); }
    else if (c.kind === 'button') { const f = formOf(c.target); if (f) forms.add(f); else if (!okHref(c.target)) bad.add(c.target || c.label); }
  }
  for (const m of body.matchAll(/(?<!!)\[(?!button:)[^\]\n]{1,200}\]\(([^)\n]{0,500})\)/gi)) if (!okHref(m[1])) bad.add(m[1] || m[0]);
  return { images: [...images], forms: [...forms], bad: [...bad] };
}

const inText = (s: string) => pieces(s).map((p) => (p.href && p.href !== p.text ? `${p.text} (${p.href.replace(/^mailto:/i, '')})` : p.text)).join('');
/** The email as plain text (its text version, and wherever Studio shows a sent message). */
export function plain(body: string, form: (id: string) => string = () => 'their own form') {
  return chunks(body).map((c) => {
    if (c.kind === 'text') return c.text.split('\n').map(inText).join('\n');
    if (c.kind === 'heading') return inText(c.text);
    if (c.kind === 'list') return c.items.map((x, i) => `${c.ordered ? `${c.start + i}.` : '-'} ${x.split('\n').map(inText).join('\n')}`).join('\n');
    if (c.kind === 'image') return [c.alt && `[${c.alt}]`, c.href].filter(Boolean).join('\n');
    const f = formOf(c.target); return `${c.label}: ${f ? form(f) : c.target}`;
  }).filter(Boolean).join('\n\n');
}
