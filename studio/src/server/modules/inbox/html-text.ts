// The words of an email that came as HTML only (some phones and Outlook send no plain text). One pass over the text, no
// nested patterns, so a hostile email cannot slow it down. The result is text and is always shown as text: nothing of the
// HTML is kept, no link target, no picture, no script or style.
const BREAK = new Set(['p', 'div', 'tr', 'table', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'section', 'article', 'hr', 'pre']);
const SKIP = new Set(['script', 'style', 'head', 'title', 'noscript', 'template', 'svg', 'object', 'iframe']);
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', laquo: '«', raquo: '»', hellip: '…', ndash: '–', mdash: '—', euro: '€', copy: '©', bull: '•', zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f',
  agrave: 'à', acirc: 'â', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë', icirc: 'î', iuml: 'ï', ocirc: 'ô', ugrave: 'ù', ucirc: 'û', uuml: 'ü', oelig: 'œ', Agrave: 'À', Eacute: 'É', Egrave: 'È', Ecirc: 'Ê', Ccedil: 'Ç' };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, e: string) => {
  if (e[0] !== '#') return NAMED[e] ?? all;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ' ';
});

export function htmlText(html: string) {
  const h = html.slice(0, 1_000_000), out: string[] = [];
  let line = '', quote = 0, i = 0;
  const flush = () => { const l = line.replace(/[ \t\u00a0]+/g, ' ').trim(); if (l || (out.length && out.at(-1) !== '')) out.push(l && quote ? `> ${l}` : l); line = ''; };
  while (i < h.length) {
    const lt = h.indexOf('<', i);
    if (lt < 0) { line += decode(h.slice(i)).replace(/\s+/g, ' '); break; }
    line += decode(h.slice(i, lt)).replace(/\s+/g, ' ');
    if (h.startsWith('<!--', lt)) { const e = h.indexOf('-->', lt + 4); if (e < 0) break; i = e + 3; continue; }
    const gt = h.indexOf('>', lt);
    if (gt < 0) break;
    const m = /^<(\/?)([a-z][a-z0-9]*)/i.exec(h.slice(lt, lt + 24));
    i = gt + 1;
    if (!m) { if (h[lt + 1] !== '!' && h[lt + 1] !== '?' && h[lt + 1] !== '/') { line += '<'; i = lt + 1; } continue; }
    const close = m[1] === '/', tag = m[2].toLowerCase();
    if (SKIP.has(tag) && !close && h[gt - 1] !== '/') { const end = new RegExp(`</${tag}`, 'gi'); end.lastIndex = i; const e = end.exec(h)?.index ?? -1; if (e < 0) break; const g = h.indexOf('>', e); i = g < 0 ? h.length : g + 1; continue; }
    if (tag === 'br') { const l = line.replace(/[ \t\u00a0]+/g, ' ').trim(); out.push(l && quote ? `> ${l}` : l); line = ''; }
    else if (BREAK.has(tag)) { if (line.trim()) { flush(); } if (tag === 'blockquote') quote = Math.max(0, quote + (close ? -1 : 1)); if (close && /^(p|h\d|ul|ol|blockquote)$/.test(tag)) flush(); }
    else if (tag === 'li') { if (line.trim()) flush(); if (!close) line = '- '; }
    else if (tag === 'td' || tag === 'th') line += ' ';
  }
  if (line.trim()) flush();
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
