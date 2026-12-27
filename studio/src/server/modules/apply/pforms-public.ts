// The follow-up forms selected people answer (no session, no cookie, no script; the look is in pforms-page.ts).
//   /checkin/v1/f/<token>          a person's own list of forms
//   /checkin/v1/f/<token>/<form>   one form
//   /checkin/v1/s/<key>            a form opened with the QR code in the room: the person gives their email address
// Opening a link changes nothing (answers are sent with POST). The room page never shows earlier answers and never
// replaces them: an email address alone does not prove who is answering.
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import type { PFQuestion } from '../../db/schema.ts';
import { clientIp, type Env } from '../../http.ts';
import { esc, guess, switcher } from './checkin-public.ts';
import { finished, listItem, page } from './pforms-page.ts';
import { lng } from './checkin.ts';
import type { Lng } from './pf-defaults.ts';
import * as PF from './pforms.ts';

const W = {
  en: { gone: 'This link does not work', goneText: 'Use the link in your latest email from us, or write to the team.', hello: 'Hello', yours: 'Your forms', none: 'There is no form for you at the moment.', open: 'Open', done: 'Answered',
    closed: 'This form is closed. It no longer takes answers.', low: 'Lowest', high: 'Highest', count: (n: number) => `${n} question${n === 1 ? '' : 's'}`, yes: 'Yes', no: 'No', optional: 'optional', send: 'Send my answers', thanks: 'Thank you, your answers are saved.', change: 'Change my answers',
    missing: 'Please check the questions marked below.', need: 'Please answer this question.', pick: 'Choose', many: 'You can choose more than one.', named: 'The AFCD team sees your answers with your name.', hidden: 'The AFCD team does not see your name with your answers.',
    email: 'Your email address', emailHelp: 'The address you used for your application.', bad: 'Check your email address.', unknown: 'We don’t find this address for this form. Use the one from your application, or ask the team.', already: 'You already answered this form. Thank you.', busy: 'Too many tries. Wait a few minutes.', all: 'All my forms' },
  fr: { gone: 'Ce lien ne fonctionne pas', goneText: 'Utilisez le lien de notre dernier email, ou écrivez à l’équipe.', hello: 'Bonjour', yours: 'Vos formulaires', none: 'Il n’y a pas de formulaire pour vous pour le moment.', open: 'Ouvrir', done: 'Répondu',
    closed: 'Ce formulaire est fermé. Il n’accepte plus de réponses.', low: 'Le plus bas', high: 'Le plus haut', count: (n: number) => `${n} question${n < 2 ? '' : 's'}`, yes: 'Oui', no: 'Non', optional: 'facultatif', send: 'Envoyer mes réponses', thanks: 'Merci, vos réponses sont enregistrées.', change: 'Modifier mes réponses',
    missing: 'Vérifiez les questions signalées ci-dessous.', need: 'Merci de répondre à cette question.', pick: 'Choisir', many: 'Plusieurs choix possibles.', named: 'L’équipe AFCD voit vos réponses avec votre nom.', hidden: 'L’équipe AFCD ne voit pas votre nom avec vos réponses.',
    email: 'Votre adresse email', emailHelp: 'L’adresse utilisée pour votre candidature.', bad: 'Vérifiez votre adresse email.', unknown: 'Nous ne trouvons pas cette adresse pour ce formulaire. Utilisez celle de votre candidature, ou demandez à l’équipe.', already: 'Vous avez déjà répondu à ce formulaire. Merci.', busy: 'Trop d’essais. Attendez quelques minutes.', all: 'Tous mes formulaires' },
  ar: { gone: 'هذا الرابط لا يعمل', goneText: 'استعمل الرابط الموجود في آخر رسالة منا، أو راسل الفريق.', hello: 'مرحبًا', yours: 'استماراتك', none: 'لا توجد استمارة لك في الوقت الحالي.', open: 'فتح', done: 'تمت الإجابة',
    closed: 'هذه الاستمارة مغلقة ولم تعد تستقبل الإجابات.', low: 'الأدنى', high: 'الأعلى', count: (n: number) => (n === 1 ? 'سؤال واحد' : n === 2 ? 'سؤالان' : n <= 10 ? `${n} أسئلة` : `${n} سؤالًا`), yes: 'نعم', no: 'لا', optional: 'اختياري', send: 'إرسال إجاباتي', thanks: 'شكرًا، تم حفظ إجاباتك.', change: 'تعديل إجاباتي',
    missing: 'يرجى مراجعة الأسئلة المشار إليها أدناه.', need: 'يرجى الإجابة عن هذا السؤال.', pick: 'اختر', many: 'يمكنك اختيار أكثر من إجابة.', named: 'يرى فريق AFCD إجاباتك مع اسمك.', hidden: 'لا يرى فريق AFCD اسمك مع إجاباتك.',
    email: 'بريدك الإلكتروني', emailHelp: 'العنوان الذي استعملته في طلبك.', bad: 'تحقق من بريدك الإلكتروني.', unknown: 'لم نجد هذا العنوان ضمن هذه الاستمارة. استعمل عنوان طلبك أو اسأل الفريق.', already: 'لقد أجبت عن هذه الاستمارة من قبل. شكرًا.', busy: 'محاولات كثيرة. انتظر بضع دقائق.', all: 'كل استماراتي' },
} as const;

type Vals = Record<string, string | number | string[]>;
/** French puts a space before ? ! : ; — it must not let the mark fall onto the next line. */
const tight = (s: string) => s.replace(/ ([?!:;»])/g, '\u00a0$1');
function question(q: PFQuestion, l: Lng, v: Vals[string] | undefined, bad: boolean) {
  const w = W[l], n = `q_${q.id}`, id = `i_${q.id}`, label = tight(esc(PF.inLang(q.label, l))), opt = q.required ? '' : ` <i>(${w.optional})</i>`;
  const err = bad ? `<p class="er" id="${id}_e">${w.need}</p>` : '', inv = bad ? ` aria-invalid="true" aria-describedby="${id}_e"` : '';
  const pick = (type: 'radio' | 'checkbox', os: { id: string; label: string; name?: string }[]) => os.map((o) => `<label><input type="${type}" name="${n}" value="${esc(o.id)}"${o.name ? ` aria-label="${esc(o.name)}"` : ''}${(Array.isArray(v) ? v.includes(o.id) : String(v ?? '') === o.id) ? ' checked' : ''}><span>${esc(o.label)}</span></label>`).join('');
  const set = (hint: string, inner: string) => `<fieldset class="q${bad ? ' e' : ''}"${bad ? ` aria-describedby="${id}_e"` : ''}><legend>${label}${opt}</legend>${hint ? `<p class="hint">${hint}</p>` : ''}${err}${inner}</fieldset>`;
  const options = (q.options ?? []).map((o) => ({ id: o.id, label: PF.inLang(o.label, l) }));
  if (q.type === 'scale') return set('', `<div class="sc">${pick('radio', [1, 2, 3, 4, 5].map((x) => ({ id: String(x), label: String(x), name: x === 1 ? `1, ${w.low}` : x === 5 ? `5, ${w.high}` : undefined })))}</div><div class="ends" aria-hidden="true"><span>${w.low}</span><span>${w.high}</span></div>`);
  if (q.type === 'yesno') return set('', `<div class="op two">${pick('radio', [{ id: 'yes', label: w.yes }, { id: 'no', label: w.no }])}</div>`);
  if (q.type === 'choice') return set('', `<div class="op${options.length % 2 === 0 && options.every((o) => o.label.length <= 12) ? ' two' : ''}">${pick('radio', options)}</div>`);
  if (q.type === 'multi') return set(w.many, `<div class="op many">${pick('checkbox', options)}</div>`);
  const val = esc(String(v ?? ''));
  return `<div class="q${bad ? ' e' : ''}"><label class="t" for="${id}">${label}${opt}</label>${err}<div class="fw">${q.type === 'long' ? `<textarea class="f" id="${id}" name="${n}" maxlength="3000"${inv}>${val}</textarea>`
    : `<input class="f" id="${id}" name="${n}" type="${q.type === 'date' ? 'date' : 'text'}"${q.type === 'number' ? ' inputmode="decimal"' : ''} maxlength="300" value="${val}"${inv}>`}</div></div>`;
}
type FormRow = { title: PFQuestion['label']; intro: PFQuestion['label']; hideNames: boolean };
const heading = (f: Pick<FormRow, 'title'>, l: Lng) => tight(esc(PF.inLang(f.title, l)));
const introOf = (f: FormRow, qs: PFQuestion[], l: Lng) => { const t = PF.inLang(f.intro, l); return `${t ? t.split(/\n+/).map((x) => `<p class="in">${tight(esc(x))}</p>`).join('') : ''}<p>${W[l].count(qs.length)}</p>`; };
function formBody(f: FormRow, qs: PFQuestion[], l: Lng, o: { action: string; values?: Vals; bad?: string[]; top?: string; wrong?: boolean; preview?: boolean }) {
  const w = W[l];
  return `${o.wrong ? `<p class="n warn" role="alert">${w.missing}</p>` : ''}<form method="post" action="${esc(o.action)}" novalidate><input type="hidden" name="lang" value="${l}">${o.top ?? ''}${qs.map((q) => question(q, l, o.values?.[q.id], !!o.bad?.includes(q.id))).join('')}
<div class="go"><button class="b" type="submit"${o.preview ? ' disabled' : ''}>${w.send}</button><p class="pv">${f.hideNames ? w.hidden : w.named}</p></div></form>`;
}
/** Studio's preview of the page, exactly as people see it. */
export async function previewPage(db: DB, cfg: Config, callId: string, id: string, lang?: string) {
  const { c, f, questions } = await PF.formForPreview(db, callId, id), l = lng(lang), title = PF.inLang(f.title, l);
  return PF.withPictures(db, cfg, page(l, { title, heading: heading(f, l), sub: esc(c.title), intro: introOf(f, questions, l), art: await PF.programmeArt(db, cfg, c), body: formBody(f, questions, l, { action: '#', preview: true }) }));
}
export function registerPformsPublicRoutes(app: Hono<Env>, db: DB, cfg: Config) {
  const html = (c: Context<Env>, body: string, status: 200 | 404 | 422 | 429 = 200) => {
    c.header('Cache-Control', 'no-store'); c.header('X-Robots-Tag', 'noindex, nofollow'); c.header('Referrer-Policy', 'no-referrer');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    return c.html(body, status);
  };
  const limit = bodyLimit({ maxSize: 256 * 1024 });
  const form = async (c: Context<Env>) => {
    const b = await c.req.parseBody({ all: true }).catch(() => ({} as Record<string, unknown>));
    return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 40) : typeof v === 'string' ? v : ''])) as Record<string, string | string[]>;
  };
  const langOf = (c: Context<Env>, own?: string | null): Lng => (c.req.query('lang') || !own ? guess(c) : lng(own));
  const draw = async (l: Lng, call: PF.ArtOf | null, o: Omit<Parameters<typeof page>[1], 'art'>) => page(l, { ...o, art: call ? await PF.programmeArt(db, cfg, call) : null });
  const gone = async (c: Context<Env>, l: Lng) => html(c, await draw(l, null, { title: W[l].gone, heading: W[l].gone, body: `<p class="n">${W[l].goneText}</p>` }), 404);
  // a whole room shares one address on the venue's Wi-Fi, so the limit is wide; it only stops scripts
  const hits = new Map<string, { n: number; at: number }>();
  const tooMany = (c: Context<Env>) => {
    const k = clientIp(c) ?? 'unknown', now = Date.now(), h = hits.get(k);
    if (!h || now - h.at > 10 * 60_000) { if (hits.size > 5000) hits.clear(); hits.set(k, { n: 1, at: now }); return false; }
    return ++h.n > 400;
  };

  // the programme's logo and poster, for these pages and the emails that lead to them (nothing else in the library is served)
  app.get('/checkin/v1/img/:name', async (c) => {
    const x = await PF.artFile(db, cfg, c.req.param('name'));
    if (!x) return c.notFound();
    c.header('Content-Type', x.type); c.header('Cache-Control', 'public, max-age=86400'); c.header('Cross-Origin-Resource-Policy', 'cross-origin'); c.header('X-Robots-Tag', 'noindex'); c.header('X-Content-Type-Options', 'nosniff');
    return c.body(new Uint8Array(x.body));
  });

  app.get('/checkin/v1/f/:token', async (c) => {
    const r = await PF.myForms(db, c.req.param('token')), l = langOf(c, r?.p.lang), w = W[l];
    if (!r) return gone(c, l);
    const items = r.forms.map(({ f, done }) => listItem(`${c.req.path}/${f.id}?lang=${l}`, heading(f, l), done, done ? w.done : w.open)).join('');
    return html(c, await draw(l, r.c, { title: w.yours, heading: w.yours, sub: esc(r.c.title), intro: `<p>${w.hello} <bdi>${esc(r.p.name)}</bdi></p>`, langs: switcher(c.req.path, l), body: items ? `<ul class="l">${items}</ul>` : `<p class="n">${w.none}</p>` }));
  });

  const one = async (c: Context<Env>, t: string, id: string, o: { lang?: Lng; saved?: boolean; values?: Vals; bad?: string[] } = {}) => {
    const r = await PF.myForm(db, t, id), l = o.lang ?? langOf(c, r?.p.lang), w = W[l];
    if (!r) return gone(c, l);
    const all = `<a class="b alt" href="/checkin/v1/f/${esc(t)}?lang=${l}">${w.all}</a>`, wrong = !!o.bad;
    const show = (body: string, langs = true, intro = '') => draw(l, r.c, { title: PF.inLang(r.f.title, l), heading: heading(r.f, l), sub: esc(r.c.title), intro, langs: langs ? switcher(c.req.path, l) : '', body });
    if (r.f.status !== 'live') return html(c, await show(r.done ? finished(w.thanks, all) : `<p class="n">${w.closed}</p><div class="acts">${all}</div>`));
    if (o.saved || (r.done && !o.bad && c.req.query('change') !== '1')) return html(c, await show(finished(w.thanks, `${all}<a class="b alt" href="${esc(c.req.path)}?change=1&lang=${l}">${w.change}</a>`)));
    return html(c, await show(formBody(r.f, r.questions, l, { action: c.req.path, values: o.values ?? r.answers, bad: o.bad, wrong }), !wrong, introOf(r.f, r.questions, l)), wrong ? 422 : 200);
  };
  app.get('/checkin/v1/f/:token/:form', (c) => one(c, c.req.param('token'), c.req.param('form')));
  app.post('/checkin/v1/f/:token/:form', limit, async (c) => {
    const t = c.req.param('token'), id = c.req.param('form'), b = await form(c), r = await PF.myForm(db, t, id), lang = lng(String(b.lang || r?.p.lang || ''));
    if (!r || r.f.status !== 'live') return one(c, t, id, { lang });
    const { values, bad } = PF.readAnswers(r.questions, b);
    if (bad.length) return one(c, t, id, { lang, values, bad });
    await PF.saveAnswers(db, r.f, r.p, values, 'link');
    return one(c, t, id, { lang, saved: true });
  });

  const roomPage = async (c: Context<Env>, k: string, o: { lang?: Lng; values?: Vals; bad?: string[]; email?: string; problem?: string; done?: string } = {}) => {
    const r = await PF.room(db, k), l = o.lang ?? guess(c), w = W[l];
    if (!r) return gone(c, l);
    const show = (body: string, langs = true, intro = '') => draw(l, r.c, { title: PF.inLang(r.f.title, l), heading: heading(r.f, l), sub: esc(r.c.title), intro, langs: langs ? switcher(c.req.path, l) : '', body });
    if (!r.open) return html(c, await show(`<p class="n">${w.closed}</p>`));
    if (o.done) return html(c, await show(finished(o.done)));
    const top = `<div class="q${o.problem ? ' e' : ''}"><label class="t" for="em">${w.email}</label><p class="hint" id="em_h">${w.emailHelp}</p>${o.problem ? `<p class="er" id="em_e">${o.problem}</p>` : ''}<div class="fw"><input class="f" id="em" name="email" type="email" autocomplete="email" dir="ltr" maxlength="200" value="${esc(o.email ?? '')}" aria-describedby="${o.problem ? 'em_e ' : ''}em_h"${o.problem ? ' aria-invalid="true"' : ''}></div></div>`;
    const wrong = !!o.problem || !!o.bad?.length;
    return html(c, await show(formBody(r.f, r.questions, l, { action: c.req.path, top, values: o.values, bad: o.bad, wrong }), !wrong, introOf(r.f, r.questions, l)), wrong ? 422 : 200);
  };
  app.get('/checkin/v1/s/:key', (c) => roomPage(c, c.req.param('key')));
  app.post('/checkin/v1/s/:key', limit, async (c) => {
    const k = c.req.param('key'), b = await form(c), lang = lng(String(b.lang ?? '')), w = W[lang];
    if (tooMany(c)) return html(c, await draw(lang, null, { title: w.busy, heading: w.busy, body: '' }), 429);
    const email = String(b.email ?? '').slice(0, 200), r = await PF.room(db, k, email);
    if (!r?.open) return roomPage(c, k, { lang });
    const { values, bad } = PF.readAnswers(r.questions, b), problem = r.who === 'invalid' ? w.bad : r.who === 'unknown' ? w.unknown : undefined;
    if (r.who === 'done') return roomPage(c, k, { lang, done: w.already });
    if (problem || bad.length || !r.person) return roomPage(c, k, { lang, values, bad, email, problem });
    return roomPage(c, k, { lang, done: (await PF.saveAnswers(db, r.f, r.person, values, 'qr')) ? w.thanks : w.already });
  });
}
