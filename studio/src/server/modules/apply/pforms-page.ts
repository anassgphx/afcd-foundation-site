// The participant pages' look (pforms-public.ts): the programme's logo, AFCD's logo and the programme's poster on white.
// Everything else is black, white and grey, so the poster is the only colour. No script, no web font.
import type { Lng } from './pf-defaults.ts';
import { esc } from './checkin-public.ts';

const TICK = (w: number) => `<path d="M7.5 12.4l3.1 3.1 6-6.6" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const CSS = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;background:#fff;color:#000;font:400 17px/1.5 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
[dir=rtl] body{font-family:"Noto Sans Arabic","SF Arabic","Geeza Pro","Segoe UI",Tahoma,sans-serif;line-height:1.7}
a{color:inherit;text-underline-offset:4px}:focus-visible{outline:3px solid #000;outline-offset:3px}
.logos{display:flex;align-items:center;justify-content:space-between;gap:18px;min-height:92px;padding:14px 20px}.logos img{display:block;width:auto;height:auto}
.prog{max-width:min(50%,200px);max-height:64px}.afcd{max-width:min(45%,176px);max-height:34px}.afcd.solo{max-width:210px;max-height:40px}
.hero{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:0 18px;padding:10px 20px 26px;border-bottom:1px solid #E5E5E5}.hero.no{grid-template-columns:1fr}.poster{display:block;width:clamp(116px,34vw,168px);height:auto;aspect-ratio:1;object-fit:cover;border-radius:14px;box-shadow:0 0 0 1px #E5E5E5}
.lang{display:flex;gap:2px;justify-content:flex-end;margin:0 20px 14px;padding-top:2px}.lang a{display:grid;place-items:center;min-width:44px;min-height:36px;padding:0 10px;border-radius:99px;font-size:15px;text-decoration:none}.lang a[aria-current]{background:#000;color:#fff;font-weight:600}
.hero h1{margin:0;max-width:15ch;font-size:clamp(29px,8vw,44px);line-height:1.06;letter-spacing:-.035em;font-weight:750;text-wrap:balance;overflow-wrap:break-word}
[dir=rtl] .hero h1{line-height:1.3;letter-spacing:0}.hero p{margin:10px 0 0;color:#404040;max-width:34ch}.hero .in{margin-top:18px}
main{max-width:640px;margin:0 auto;padding:0 20px 56px}
.q{margin:0;padding:34px 0 0;border:0;min-width:0}legend,.t{display:block;float:left;width:100%;margin:0;padding:0;font-size:21px;line-height:1.3;font-weight:650;letter-spacing:-.015em;text-wrap:pretty}legend+*,.t+*{clear:both}
[dir=rtl] :is(legend,.t){letter-spacing:0;line-height:1.55}.q i{font-style:normal;font-weight:400;font-size:16px;letter-spacing:0;color:#5C5C5C}.hint{margin:0;padding-top:4px;font-size:16px;color:#5C5C5C}
.sc,.op{padding-top:14px;display:grid;gap:8px}.sc{grid-template-columns:repeat(5,1fr);gap:6px}.op.two{grid-template-columns:1fr 1fr}
.sc label,.op label{position:relative;display:flex;align-items:center;cursor:pointer;border-radius:14px;box-shadow:inset 0 0 0 1.5px #949494;transition:background-color .15s,transform .1s}.sc label:active,.op label:active{transform:scale(.97)}
.sc input,.op input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.sc label{justify-content:center;height:66px;font-size:24px;font-weight:650;font-variant-numeric:tabular-nums}.sc label:has(~label input:checked){background:#E8E8E8;box-shadow:none}.sc label:has(:checked){background:#000;color:#fff;box-shadow:none}
.ends{display:flex;justify-content:space-between;margin:8px 2px 0;font-size:15px;color:#5C5C5C}
.op label{gap:14px;min-height:58px;padding:12px 16px}.op label::before{content:"";flex:none;width:22px;height:22px;border-radius:50%;box-shadow:inset 0 0 0 1.5px #767676;background:#fff}.op.many label::before{border-radius:6px}
.op label:has(:checked){background:#F5F5F5;box-shadow:inset 0 0 0 2.5px #000;font-weight:600}.op label:has(:checked)::before{box-shadow:inset 0 0 0 7px #000}
.op.many label:has(:checked)::before{box-shadow:none;background:#000 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 22 22' fill='none' stroke='%23fff' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 11.5l3.4 3.4L16 8'/%3E%3C/svg%3E")}
label:has(:focus-visible){outline:3px solid #000;outline-offset:3px}
.f{display:block;width:100%;min-height:58px;margin-top:0;padding:14px 16px;border:0;border-radius:14px;box-shadow:inset 0 0 0 1.5px #949494;background:#fff;color:#000;font:inherit}.f:focus{outline:0;box-shadow:inset 0 0 0 2.5px #000}textarea.f{min-height:128px;resize:vertical;field-sizing:content}.fw{padding-top:14px}
.er{display:flex;gap:8px;margin:0;padding-top:8px;font-size:16px;font-weight:550;color:#B42318}.er::before{content:"!";flex:none;display:grid;place-items:center;width:20px;height:20px;margin-top:2px;border-radius:50%;background:#B42318;color:#fff;font-size:13px;font-weight:700;line-height:1}.q.e :is(.sc label,.op label,.f){box-shadow:inset 0 0 0 2px #B42318}
.n{margin:20px 0 0;padding:14px 16px;border-radius:14px;background:#F2F2F2}.n.warn{background:#FEECEB;color:#8A1C13;font-weight:550}
.go{padding-top:40px}.b{display:grid;place-items:center;width:100%;min-height:62px;padding:12px 24px;border:0;border-radius:99px;background:#000;color:#fff;font:inherit;font-size:18px;font-weight:650;text-decoration:none;cursor:pointer;transition:transform .1s}.b:active{transform:scale(.98)}.b.alt{background:#fff;color:#000;box-shadow:inset 0 0 0 1.5px #000}.b[disabled]{cursor:default}
.pv{margin:14px 0 0;font-size:15px;color:#5C5C5C;text-align:center}
.acts{display:grid;gap:10px;padding-top:28px}
.end{padding:44px 0 0;text-align:center}.end svg{display:block;width:92px;height:92px;margin:0 auto}.end p{margin:22px auto 0;max-width:22ch;font-size:26px;line-height:1.2;font-weight:700;letter-spacing:-.025em;text-wrap:balance}[dir=rtl] .end p{letter-spacing:0;line-height:1.45}
.l{list-style:none;margin:0;padding:0}.l li{border-bottom:1px solid #E5E5E5}.l a{display:flex;align-items:center;gap:16px;min-height:80px;padding:14px 0;text-decoration:none;font-size:19px;font-weight:650;line-height:1.25;letter-spacing:-.01em}
.l span{flex:1;min-width:0;overflow-wrap:anywhere}.l em{flex:none;padding:10px 20px;border-radius:99px;background:#000;color:#fff;font-style:normal;font-size:16px;font-weight:600;letter-spacing:0}.l .d span{font-weight:450;color:#5C5C5C}.l .d em{display:flex;align-items:center;gap:7px;padding:0;background:none;color:#5C5C5C;font-weight:450}.l svg{width:18px;height:18px}
@media (prefers-reduced-motion:no-preference){.end path{stroke-dasharray:60;animation:tick .45s .1s cubic-bezier(.3,.8,.3,1) both}@keyframes tick{from{stroke-dashoffset:60}}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
@media (min-width:920px){.page{display:grid;grid-template-columns:minmax(380px,5fr) 7fr;min-height:100vh}.side{position:sticky;top:0;display:flex;flex-direction:column;height:100vh;padding:0 40px 40px;border-inline-end:1px solid #E5E5E5}
.logos{min-height:116px;padding:18px 0}.prog{max-height:76px}.afcd{max-height:38px}.lang{order:3;justify-content:flex-start;margin:22px -10px 0;padding:0}.hero{flex:1;min-height:0;display:flex;flex-direction:column-reverse;justify-content:flex-end;gap:26px;padding:0;border:0}.hero h1{font-size:clamp(36px,3.6vw,52px)}
.poster{flex:0 1 auto;min-height:0;width:auto;max-width:100%;max-height:52vh;align-self:flex-start;border-radius:20px}.hero.no{justify-content:center}
main{width:100%;padding:64px 48px 80px}form>input+.q{padding-top:0}.end{padding-top:18vh}}
@media (forced-colors:active){.sc label,.op label,.f{border:1px solid}.sc label:has(:checked),.op label:has(:checked){outline:3px solid Highlight}}
`;

export type Picture = { src: string; alt: string; srcset?: string };
/** A programme's own pictures (Studio → Projects); each is left out when it has none. */
export type Art = { logo: Picture | null; poster: Picture | null };
/** The whole page. `langs` are the language links (none while answers would be lost). */
export function page(l: Lng, o: { title: string; heading: string; sub?: string; intro?: string; art: Art | null; langs?: string; body: string }) {
  const { logo, poster } = o.art ?? { logo: null, poster: null };
  return `<!doctype html><html lang="${l}"${l === 'ar' ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light"><meta name="theme-color" content="#ffffff"><title>${esc(o.title)} · AFCD</title><style>${CSS}</style></head>
<body><div class="page"><header class="side"><div class="logos">${logo ? `<img class="prog" src="${esc(logo.src)}" alt="${esc(logo.alt)}">` : ''}<img class="afcd${logo ? '' : ' solo'}" src="/studio/brand/afcd-logo.png" width="640" height="122" alt="AFCD Foundation"></div>
${o.langs ? `<nav class="lang" aria-label="Language">${o.langs}</nav>` : ''}<div class="hero${poster ? '' : ' no'}"><div><h1>${o.heading}</h1>${o.sub ? `<p>${o.sub}</p>` : ''}${o.intro ?? ''}</div>${poster ? `<img class="poster" src="${esc(poster.src)}"${poster.srcset ? ` srcset="${esc(poster.srcset)}" sizes="(min-width:920px) 480px, 168px"` : ''} width="480" height="480" alt="${esc(poster.alt)}">` : ''}</div></header><main>${o.body}</main></div></body></html>`;
}
export const finished = (text: string, actions = '') => `<div class="end" role="status"><svg viewBox="0 0 24 24" color="#fff" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#000"/>${TICK(2)}</svg><p>${esc(text)}</p></div>${actions ? `<div class="acts">${actions}</div>` : ''}`;
export const listItem = (href: string, title: string, done: boolean, word: string) => `<li${done ? ' class="d"' : ''}><a href="${esc(href)}"><span>${title}</span><em>${done ? `<svg viewBox="4 4 16 16" aria-hidden="true">${TICK(1.8)}</svg>` : ''}${word}</em></a></li>`;
