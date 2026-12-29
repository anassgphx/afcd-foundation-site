// The page behind the Yes / No buttons of an email (no session, no cookie, no script; the look is pforms-page.ts).
//   /checkin/v1/a/<token>   the question, with both answers; the one that was pressed is offered first
// Opening the page changes nothing: mail programs and scanners open links by themselves. The answer is the POST.
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { clientIp, type Env } from '../../http.ts';
import { esc, guess, switcher } from './checkin-public.ts';
import { finished, page } from './pforms-page.ts';
import { programmeArt, type ArtOf } from './pforms.ts';
import { answer, asked } from './comms.ts';
import { dateText, QUESTION, readAnswerToken, type Lang } from './comms-shared.ts';

const W = {
  en: { gone: 'This link does not work', goneText: 'Use the button in your latest email from us, or write to the team.', coming: 'Are you coming?', place: 'A place is free. Do you want it?', hello: 'Hello', by: 'You can answer until', closed: 'It is no longer possible to answer here. Write to us if something has changed:',
    yes_coming: 'Thank you. We are expecting you.', no_coming: 'Thank you for telling us. We are sorry you can’t come.', yes_place: 'Thank you. The team has your answer and will confirm your place by email.', no_place: 'Thank you for telling us. We will offer the place to someone else.', change: 'Change my answer', now: 'Your answer', confirm: 'Press the button to confirm your answer.', choose: 'Choose an answer.' },
  fr: { gone: 'Ce lien ne fonctionne pas', goneText: 'Utilisez le bouton de notre dernier email, ou écrivez à l’équipe.', coming: 'Serez-vous présent·e ?', place: 'Une place s’est libérée. La voulez-vous ?', hello: 'Bonjour', by: 'Vous pouvez répondre jusqu’au', closed: 'Il n’est plus possible de répondre ici. Écrivez-nous si quelque chose a changé :',
    yes_coming: 'Merci. Nous vous attendons.', no_coming: 'Merci de nous avoir prévenus. Nous regrettons que vous ne puissiez pas venir.', yes_place: 'Merci. L’équipe a bien reçu votre réponse et confirmera votre place par email.', no_place: 'Merci de nous avoir prévenus. Nous proposerons la place à une autre personne.', change: 'Changer ma réponse', now: 'Votre réponse', confirm: 'Appuyez sur le bouton pour confirmer votre réponse.', choose: 'Choisissez une réponse.' },
  ar: { gone: 'هذا الرابط لا يعمل', goneText: 'استعمل الزر الموجود في آخر رسالة منا، أو راسل الفريق.', coming: 'هل ستحضر؟', place: 'أصبح هناك مقعد متاح. هل تريده؟', hello: 'مرحبًا', by: 'يمكنك الإجابة حتى', closed: 'لم يعد بالإمكان الإجابة هنا. راسلنا إذا تغيّر شيء:',
    yes_coming: 'شكرًا. نحن في انتظارك.', no_coming: 'شكرًا على إخبارنا. نأسف لعدم تمكنك من الحضور.', yes_place: 'شكرًا. توصل الفريق بإجابتك وسيؤكد مقعدك عبر البريد الإلكتروني.', no_place: 'شكرًا على إخبارنا. سنعرض المقعد على شخص آخر.', change: 'تغيير إجابتي', now: 'إجابتك', confirm: 'اضغط على الزر لتأكيد إجابتك.', choose: 'اختر إجابة.' },
} as const;

export function registerCommsPublicRoutes(app: Hono<Env>, db: DB, cfg: Config) {
  const html = (c: Context<Env>, body: string, status: 200 | 404 | 422 | 429 = 200) => {
    c.header('Cache-Control', 'no-store'); c.header('X-Robots-Tag', 'noindex, nofollow'); c.header('Referrer-Policy', 'no-referrer');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    return c.html(body, status);
  };
  const draw = async (l: Lang, call: ArtOf | null, o: Omit<Parameters<typeof page>[1], 'art'>) => page(l, { ...o, art: call ? await programmeArt(db, cfg, call) : null });
  const gone = async (c: Context<Env>, l: Lang) => html(c, await draw(l, null, { title: W[l].gone, heading: W[l].gone, body: `<p class="n">${W[l].goneText}</p>` }), 404);
  const hits = new Map<string, { n: number; at: number }>();
  const tooMany = (c: Context<Env>) => {
    const k = clientIp(c) ?? 'unknown', now = Date.now(), h = hits.get(k);
    if (!h || now - h.at > 10 * 60_000) { if (hits.size > 5000) hits.clear(); hits.set(k, { n: 1, at: now }); return false; }
    return ++h.n > 400;
  };
  const show = async (c: Context<Env>, token: string, o: { pressed?: string; saved?: boolean; change?: boolean; choose?: boolean }) => {
    const id = readAnswerToken(cfg, token), a = id ? await asked(db, id) : null;
    const l: Lang = c.req.query('lang') || !a ? guess(c) : a.lang;
    if (!a) return gone(c, l);
    const w = W[l], q = QUESTION[a.question], path = `/checkin/v1/a/${token}`, title = w[a.question];
    const i18n = (a.call.i18n ?? {}) as Record<string, { title?: string }>, sub = esc((l !== 'en' && i18n[l]?.title) || a.call.title);
    const base = { title, heading: esc(title), sub, langs: switcher(path, l), intro: a.name ? `<p>${w.hello} ${esc(a.name)}</p>` : '' };
    const contact = `<a href="mailto:${esc(a.call.contactEmail)}">${esc(a.call.contactEmail)}</a>`;
    if (a.closed) return html(c, await draw(l, a.call, { ...base, body: `${a.answer ? `<p class="n"><b>${w.now}</b><br>${esc(q[a.answer][l])}</p>` : ''}<p class="n">${w.closed} ${contact}</p>` }));
    if (a.answer && !o.change && (o.saved || !o.pressed || o.pressed === a.answer)) return html(c, await draw(l, a.call, { ...base, body: finished(w[`${a.answer}_${a.question}`], `<a class="b alt" href="${esc(path)}?lang=${l}&amp;change=1">${w.change}</a>`) }));
    const first = o.pressed === 'no' ? 'no' : 'yes', other = first === 'yes' ? 'no' : 'yes';
    const btn = (v: 'yes' | 'no', main: boolean) => `<button class="b${main ? '' : ' alt'}" type="submit" name="answer" value="${v}">${esc(q[v][l])}</button>`;
    const by = a.answerBy ? `<p class="pv">${w.by} ${esc(dateText(a.answerBy, a.call.timeZone, l))}</p>` : '';
    return html(c, await draw(l, a.call, { ...base, body: `<form method="post" action="${esc(path)}?lang=${l}">${o.choose ? `<p class="n warn" role="alert">${w.choose}</p>` : o.pressed ? `<p class="n">${w.confirm}</p>` : ''}<div class="go"><div class="acts" style="padding:0">${btn(first, true)}${btn(other, false)}</div>${by}</div></form>` }), o.choose ? 422 : 200);
  };
  app.get('/checkin/v1/a/:token', async (c) => (tooMany(c) ? c.text('Too many requests', 429) : show(c, c.req.param('token'), { pressed: ['yes', 'no'].find((x) => x === c.req.query('a')), change: c.req.query('change') === '1' })));
  app.post('/checkin/v1/a/:token', bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
    if (tooMany(c)) return c.text('Too many requests', 429);
    const token = c.req.param('token'), id = readAnswerToken(cfg, token), b = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const r = id ? await answer(db, id, b.answer) : { error: 'gone' as const };
    return show(c, token, 'ok' in r ? { saved: true } : { choose: r.error === 'choose' });
  });
}
