// Event check-in pages for participants and guests (/checkin/v1, outside /studio: no session, no cookie, no script).
//   /checkin/v1/p/<token>   a person's own page: the event, "I'm coming" / "I can't come", and their QR code
//   /checkin/v1/qr/<token>.png   that QR code as an image, for the email
//   /checkin/v1/g/<key>     guest registration (the private link staff share)
//   /checkin/v1/v/<key>     self check-in at the venue (the QR code on the welcome desk), event day only
//   /checkin/v1/t/<token>   the lead of a team application adds team members' missing emails (team.ts)
// Opening a link changes nothing: answers are sent with the page's buttons (POST), so mail scanners can't reply for
// anyone. Pages are never indexed and show only the person's own details.
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { clientIp, type Env } from '../../http.ts';
import * as CI from './checkin.ts';
import * as TM from './team.ts';

type L = CI.Lng;
export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const W = {
  en: { date: 'Date', time: 'Time', venue: 'Venue', address: 'Address', map: 'Open the map', hello: 'Hello {n}', q: 'Are you coming?', arrival: 'What time do you expect to arrive? (optional)',
    coming: 'I’m coming', notComing: 'I can’t come', saved: 'Thank you, your answer is saved.', youCome: 'You’re coming', youComeAt: 'You’re coming, arriving around {t}', youNot: 'You told us you can’t come',
    change: 'Change my answer', closed: 'The event has started: answers can no longer be changed here.', qr: 'Checking in on the day', venueHow: 'At the welcome desk, scan the QR code you find there with your phone and enter the email address you received our message on.', qrHelp: 'Show this code on your phone (or printed) when you arrive. We scan it to check you in.',
    inAt: 'You’re checked in ({t}). Welcome!', gone: 'This link no longer works', goneText: 'It may have been replaced, or you are no longer on the list for this event. If you think this is a mistake, reply to the email you received.',
    choose: 'Choose one of the two buttons.',
    gTitle: 'Guest registration', gIntro: 'Register to attend as a guest. The organisers confirm each registration.', gIntroOpen: 'Register to attend as a guest.', name: 'Full name', email: 'Email', phone: 'Phone (optional)', org: 'Organisation (optional)',
    register: 'Register', gPending: 'Thank you, your registration is received', gPendingText: 'The organisers will review it. Once it is confirmed, you will receive an email with your personal check-in code before the event.',
    gDone: 'You’re registered', gDoneText: 'You will receive an email with your personal check-in code before the event. Show it when you arrive.', gClosed: 'Registration is closed', gClosedText: 'Guest registration for this event is not open.',
    gFull: 'The guest list is full', gFullText: 'Thank you for your interest. There are no more places for guests.', gExists: 'This email is already registered', gExistsText: 'Look for the check-in email we sent you, or contact the organisers.',
    gInvalid: { name: 'Write your full name.', email: 'Check your email address.', phone: 'Check your phone number.', organization: 'Shorten the organisation’s name.', lang: 'Choose a language.', '': 'Check the form.' } as Record<string, string>,
    vTitle: 'Welcome', vIntro: 'Check in with the email address you were invited with.', vButton: 'Check in', vDone: 'Welcome, {n}!', vDoneText: 'You’re checked in. Enjoy the event.', vAlready: 'You’re already checked in, {n}.',
    vNotFound: 'We could not find this email on the list. Check it, or ask at the welcome desk.', vInvalid: 'Check your email address.', vOff: 'Self check-in is not open. Please go to the welcome desk.',
    vNotToday: 'Self check-in opens on the day of the event.', slow: 'Too many tries. Wait a few minutes and try again.' },
  fr: { date: 'Date', time: 'Heure', venue: 'Lieu', address: 'Adresse', map: 'Ouvrir la carte', hello: 'Bonjour {n}', q: 'Serez-vous présent(e) ?', arrival: 'À quelle heure pensez-vous arriver ? (facultatif)',
    coming: 'Je serai présent(e)', notComing: 'Je ne pourrai pas venir', saved: 'Merci, votre réponse est enregistrée.', youCome: 'Vous serez présent(e)', youComeAt: 'Vous serez présent(e), arrivée vers {t}', youNot: 'Vous nous avez indiqué ne pas pouvoir venir',
    change: 'Modifier ma réponse', closed: 'L’événement a commencé : la réponse ne peut plus être modifiée ici.', qr: 'L’enregistrement le jour J', venueHow: 'À l’accueil, scannez avec votre téléphone le code QR que vous y trouverez et saisissez l’adresse e-mail sur laquelle vous avez reçu notre message.', qrHelp: 'Présentez ce code sur votre téléphone (ou imprimé) à votre arrivée. Nous le scannons pour vous enregistrer.',
    inAt: 'Vous êtes enregistré(e) ({t}). Bienvenue !', gone: 'Ce lien ne fonctionne plus', goneText: 'Il a peut-être été remplacé, ou vous ne figurez plus sur la liste de cet événement. S’il s’agit d’une erreur, répondez à l’e-mail reçu.',
    choose: 'Choisissez l’un des deux boutons.',
    gTitle: 'Inscription des invités', gIntro: 'Inscrivez-vous pour participer en tant qu’invité(e). Les organisateurs confirment chaque inscription.', gIntroOpen: 'Inscrivez-vous pour participer en tant qu’invité(e).', name: 'Nom complet', email: 'E-mail', phone: 'Téléphone (facultatif)', org: 'Organisation (facultatif)',
    register: 'M’inscrire', gPending: 'Merci, votre inscription est reçue', gPendingText: 'Les organisateurs vont l’examiner. Une fois confirmée, vous recevrez avant l’événement un e-mail avec votre code d’enregistrement personnel.',
    gDone: 'Vous êtes inscrit(e)', gDoneText: 'Vous recevrez avant l’événement un e-mail avec votre code d’enregistrement personnel. Présentez-le à votre arrivée.', gClosed: 'Les inscriptions sont fermées', gClosedText: 'L’inscription des invités à cet événement n’est pas ouverte.',
    gFull: 'La liste des invités est complète', gFullText: 'Merci de votre intérêt. Il n’y a plus de places pour les invités.', gExists: 'Cet e-mail est déjà inscrit', gExistsText: 'Cherchez l’e-mail d’enregistrement que nous vous avons envoyé, ou contactez les organisateurs.',
    gInvalid: { name: 'Indiquez votre nom complet.', email: 'Vérifiez votre adresse e-mail.', phone: 'Vérifiez votre numéro de téléphone.', organization: 'Raccourcissez le nom de l’organisation.', lang: 'Choisissez une langue.', '': 'Vérifiez le formulaire.' } as Record<string, string>,
    vTitle: 'Bienvenue', vIntro: 'Enregistrez-vous avec l’adresse e-mail à laquelle vous avez été invité(e).', vButton: 'M’enregistrer', vDone: 'Bienvenue, {n} !', vDoneText: 'Vous êtes enregistré(e). Bon événement.', vAlready: 'Vous êtes déjà enregistré(e), {n}.',
    vNotFound: 'Cet e-mail ne figure pas sur la liste. Vérifiez-le, ou adressez-vous à l’accueil.', vInvalid: 'Vérifiez votre adresse e-mail.', vOff: 'L’enregistrement autonome n’est pas ouvert. Merci de vous présenter à l’accueil.',
    vNotToday: 'L’enregistrement autonome ouvre le jour de l’événement.', slow: 'Trop de tentatives. Patientez quelques minutes et réessayez.' },
  ar: { date: 'التاريخ', time: 'الوقت', venue: 'المكان', address: 'العنوان', map: 'فتح الخريطة', hello: 'مرحبًا {n}', q: 'هل ستحضر؟', arrival: 'في أي ساعة تتوقع الوصول؟ (اختياري)',
    coming: 'سأحضر', notComing: 'لا أستطيع الحضور', saved: 'شكرًا، تم حفظ ردك.', youCome: 'ستحضر', youComeAt: 'ستحضر، والوصول حوالي {t}', youNot: 'أخبرتنا أنك لا تستطيع الحضور',
    change: 'تغيير ردي', closed: 'بدأت الفعالية: لم يعد بالإمكان تغيير الرد هنا.', qr: 'تسجيل الحضور يوم الفعالية', venueHow: 'عند مكتب الاستقبال، امسح بهاتفك رمز QR الموجود هناك وأدخل عنوان البريد الإلكتروني الذي وصلتك عليه رسالتنا.', qrHelp: 'أظهر هذا الرمز على هاتفك (أو مطبوعًا) عند وصولك. سنمسحه لتسجيل حضورك.',
    inAt: 'تم تسجيل حضورك ({t}). مرحبًا بك!', gone: 'هذا الرابط لم يعد يعمل', goneText: 'ربما تم استبداله، أو لم تعد ضمن قائمة هذه الفعالية. إذا كان هذا خطأ، يرجى الرد على الرسالة التي توصلت بها.',
    choose: 'اختر أحد الزرين.',
    gTitle: 'تسجيل الضيوف', gIntro: 'سجّل للحضور كضيف. يؤكد المنظمون كل تسجيل.', gIntroOpen: 'سجّل للحضور كضيف.', name: 'الاسم الكامل', email: 'البريد الإلكتروني', phone: 'الهاتف (اختياري)', org: 'المؤسسة (اختياري)',
    register: 'التسجيل', gPending: 'شكرًا، توصلنا بتسجيلك', gPendingText: 'سيطّلع عليه المنظمون. بعد التأكيد، ستتوصل قبل الفعالية برسالة فيها رمز تسجيل حضورك الشخصي.',
    gDone: 'تم تسجيلك', gDoneText: 'ستتوصل قبل الفعالية برسالة فيها رمز تسجيل حضورك الشخصي. أظهره عند وصولك.', gClosed: 'التسجيل مغلق', gClosedText: 'تسجيل الضيوف في هذه الفعالية غير مفتوح.',
    gFull: 'قائمة الضيوف مكتملة', gFullText: 'شكرًا لاهتمامك. لم تعد هناك أماكن للضيوف.', gExists: 'هذا البريد مسجل مسبقًا', gExistsText: 'ابحث عن رسالة تسجيل الحضور التي أرسلناها إليك، أو تواصل مع المنظمين.',
    gInvalid: { name: 'اكتب اسمك الكامل.', email: 'تحقق من بريدك الإلكتروني.', phone: 'تحقق من رقم هاتفك.', organization: 'اختصر اسم المؤسسة.', lang: 'اختر لغة.', '': 'تحقق من الاستمارة.' } as Record<string, string>,
    vTitle: 'مرحبًا بك', vIntro: 'سجّل حضورك بالبريد الإلكتروني الذي دُعيت به.', vButton: 'تسجيل الحضور', vDone: 'مرحبًا {n}!', vDoneText: 'تم تسجيل حضورك. نتمنى لك فعالية ممتعة.', vAlready: 'سبق تسجيل حضورك، {n}.',
    vNotFound: 'لم نجد هذا البريد في القائمة. تحقق منه، أو توجه إلى مكتب الاستقبال.', vInvalid: 'تحقق من بريدك الإلكتروني.', vOff: 'التسجيل الذاتي غير مفتوح. يرجى التوجه إلى مكتب الاستقبال.',
    vNotToday: 'يفتح التسجيل الذاتي يوم الفعالية.', slow: 'محاولات كثيرة. انتظر بضع دقائق ثم أعد المحاولة.' },
} as const;

export const guess = (c: Context<Env>): L => { const q = c.req.query('lang'); if (q === 'en' || q === 'fr' || q === 'ar') return q; const m = (c.req.header('accept-language') ?? '').toLowerCase().match(/\b(ar|fr|en)\b/); return CI.lng(m?.[1]); };
const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w)\}/g, (_, k: string) => v[k] ?? '');

type Notice = { tone: 'ok' | 'warn' | 'info'; text: string };
export function shell(l: L, title: string, inner: string, langLinks = '') {
  const rtl = l === 'ar';
  return `<!doctype html><html lang="${l}"${rtl ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer"><title>${esc(title)} · AFCD</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:flex-start;justify-content:center;padding:28px 16px;background:#0A0A0A;color:#fff;
font:16px/1.55 ${rtl ? "'Noto Sans Arabic','Segoe UI',Tahoma," : ''}-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif}
.card{width:100%;max-width:520px;padding:32px 26px;border-radius:26px;background:linear-gradient(160deg,#1a1a1a,#0f0f0f);border:1px solid rgba(255,255,255,.08)}
.k{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:13px;color:rgba(255,255,255,.6)}.k a{color:rgba(255,255,255,.6);margin-inline-start:10px;text-decoration:none}.k a[aria-current]{color:#fff;font-weight:600}
h1{margin:16px 0 6px;font-size:26px;line-height:1.2;letter-spacing:${rtl ? '0' : '-.02em'};font-weight:650}h2{margin:26px 0 8px;font-size:17px}p{margin:0 0 10px;color:rgba(255,255,255,.72)}
dl{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;margin:18px 0 0;padding:16px;border-radius:16px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07)}dt{color:rgba(255,255,255,.55);font-size:14px}dd{margin:0}
dd a{color:#fff}label{display:block;margin:14px 0 6px;font-size:14px;color:rgba(255,255,255,.75)}
input{width:100%;min-height:48px;padding:10px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.18);background:#111;color:#fff;font:inherit}input:focus{outline:2px solid #fff;outline-offset:1px}
.row{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px}button{flex:1 1 180px;min-height:50px;padding:0 22px;border:0;border-radius:999px;background:#fff;color:#000;font:inherit;font-weight:650;cursor:pointer}
button.alt{background:transparent;color:#fff;border:1px solid rgba(255,255,255,.35)}button:focus-visible,a:focus-visible{outline:2px solid #fff;outline-offset:3px}
.n{margin:18px 0 0;padding:12px 14px;border-radius:12px;font-size:15px}.n.ok{background:rgba(74,222,128,.12);color:#bbf7d0}.n.warn{background:rgba(251,191,36,.12);color:#fde68a}.n.info{background:rgba(255,255,255,.06);color:#e5e5e5}
.qr{margin:12px auto 0;width:min(100%,280px);padding:14px;border-radius:18px;background:#fff}.qr svg{display:block;width:100%;height:auto}.c{text-align:center}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}a.plain{color:rgba(255,255,255,.75);font-size:14px}
</style></head><body><main class="card"><div class="k"><span>AFCD</span><span>${langLinks}</span></div>${inner}</main></body></html>`;
}
export const notice = (n?: Notice) => (n ? `<p class="n ${n.tone}" role="${n.tone === 'warn' ? 'alert' : 'status'}">${esc(n.text)}</p>` : '');
function details(l: L, ev: { date: string; time: string; venue: string; address: string; mapUrl: string }, tz: string) {
  const w = W[l], t = CI.eventText(ev, tz, l);
  return `<dl><dt>${w.date}</dt><dd>${esc(t.date)}</dd><dt>${w.time}</dt><dd>${esc(t.time)}</dd><dt>${w.venue}</dt><dd>${esc(ev.venue)}</dd>${ev.address ? `<dt>${w.address}</dt><dd>${esc(ev.address)}</dd>` : ''}${ev.mapUrl ? `<dt></dt><dd><a href="${esc(ev.mapUrl)}" target="_blank" rel="noopener noreferrer">${w.map}</a></dd>` : ''}</dl>`;
}
export const switcher = (path: string, l: L) => (['en', 'fr', 'ar'] as const).map((x) => `<a href="${esc(path)}?lang=${x}"${x === l ? ' aria-current="true"' : ''}>${x === 'en' ? 'EN' : x === 'fr' ? 'FR' : 'ع'}</a>`).join('');

export function registerCheckinPublicRoutes(app: Hono<Env>, db: DB, cfg: Config) {
  const html = (c: Context<Env>, body: string, status: 200 | 404 | 429 = 200) => {
    c.header('Cache-Control', 'no-store'); c.header('X-Robots-Tag', 'noindex, nofollow'); c.header('Referrer-Policy', 'no-referrer');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    return c.html(body, status);
  };
  const limit = bodyLimit({ maxSize: 8 * 1024 });
  const form = async (c: Context<Env>) => { const b = await c.req.parseBody().catch(() => ({} as Record<string, unknown>)); return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 400) : ''])); };
  // tries per address in 10 minutes, on the guest and venue forms (they accept anyone's input)
  const hits = new Map<string, { n: number; at: number }>();
  const recent = (k: string) => { const h = hits.get(k); return h && Date.now() - h.at <= 10 * 60_000 ? h : null; };
  const count = (c: Context<Env>, what: string) => {
    const k = `${what}:${clientIp(c)}`, h = recent(k);
    if (h) return ++h.n;
    if (hits.size > 5000) hits.clear();
    hits.set(k, { n: 1, at: Date.now() }); return 1;
  };
  // At the venue a whole room shares one address (its Wi-Fi), so people who check in are not held back. What is limited
  // is emails that are not on the list: the answer says so, and a script could use it to find out who takes part.
  const venueFull = (c: Context<Env>) => (recent(`v-miss:${clientIp(c)}`)?.n ?? 0) >= 60 || count(c, 'v') > 600;

  // ---------------------------------------------------------------- a person's page
  const personal = async (c: Context<Env>, t: string, n?: Notice, changing = false, lang?: L) => {
    const r = await CI.byToken(db, t);
    const l = lang ?? (r ? (c.req.query('lang') ? guess(c) : CI.lng(r.a.lang)) : guess(c)), w = W[l];
    if (!r?.ok) return html(c, shell(l, w.gone, `<h1>${w.gone}</h1><p>${w.goneText}</p>`), 404);
    const { a, c: call, ev } = r;
    const now = new Date(), start = CI.startOf(ev, call.timeZone), open = !!start && start > now;
    const first = a.name.trim().split(/\s+/)[0] ?? '';
    const ask = open && (a.rsvp === 'pending' || changing);
    const state = a.rsvp === 'coming' ? (a.arrival ? fill(w.youComeAt, { t: a.arrival }) : w.youCome) : a.rsvp === 'not_coming' ? w.youNot : '';
    const checked = a.checkedInAt ? new Intl.DateTimeFormat(l === 'ar' ? 'ar-MA' : l === 'fr' ? 'fr-FR' : 'en-GB', { timeZone: call.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(a.checkedInAt) : '';
    const inner = `<h1>${esc(call.title)}</h1><p>${esc(fill(w.hello, { n: first }))}</p>${details(l, ev, call.timeZone)}${notice(n)}
${checked ? `<p class="n ok" role="status">${esc(fill(w.inAt, { t: checked }))}</p>` : ''}
${ask ? `<h2>${w.q}</h2><form method="post" action="${esc(c.req.path)}"><input type="hidden" name="lang" value="${l}"><label for="arr">${w.arrival}</label><input id="arr" name="arrival" type="time" value="${esc(a.arrival)}">
<div class="row"><button type="submit" name="answer" value="coming">${w.coming}</button><button type="submit" name="answer" value="not_coming" class="alt">${w.notComing}</button></div></form>`
      : state ? `<p class="n ${a.rsvp === 'coming' ? 'ok' : 'info'}" role="status">${esc(state)}</p>${open ? `<p><a class="plain" href="${esc(c.req.path)}?change=1&lang=${l}">${w.change}</a></p>` : ''}` : ''}
${!open && !checked && a.rsvp === 'pending' ? `<p class="n info">${w.closed}</p>` : ''}
${a.rsvp === 'not_coming' || checked ? '' : ev.selfCheckIn ? `<h2>${w.qr}</h2><p>${w.venueHow}</p>` : `<h2>${w.qr}</h2><p>${w.qrHelp}</p><div class="qr" role="img" aria-label="${esc(w.qr)}">${CI.qrSvg(CI.personalUrl(cfg, t))}</div>`}`;
    return html(c, shell(l, call.title, inner, switcher(c.req.path, l)));
  };
  app.get('/checkin/v1/p/:token', (c) => personal(c, c.req.param('token'), undefined, c.req.query('change') === '1'));
  app.post('/checkin/v1/p/:token', limit, async (c) => {
    const t = c.req.param('token'), b = await form(c), l = CI.lng(b.lang), w = W[l];
    const r = await CI.reply(db, t, { answer: b.answer, arrival: b.arrival });
    if ('error' in r) return personal(c, t, r.error === 'closed' ? { tone: 'info', text: w.closed } : r.error === 'choose' ? { tone: 'warn', text: w.choose } : undefined, r.error === 'choose', l);
    return personal(c, t, { tone: 'ok', text: w.saved }, false, l);
  });
  app.get('/checkin/v1/qr/:file', async (c) => {
    const m = /^([A-Za-z0-9_-]+)\.png$/.exec(c.req.param('file'));
    const png = m ? await CI.qrPng(db, cfg, m[1]) : null;
    if (!png) return c.body(null, 404);
    c.header('Content-Type', 'image/png'); c.header('Cache-Control', 'private, max-age=86400'); c.header('Cross-Origin-Resource-Policy', 'cross-origin'); c.header('X-Robots-Tag', 'noindex');
    return c.body(new Uint8Array(png));
  });

  // ---------------------------------------------------------------- guest registration
  const guestPage = async (c: Context<Env>, k: string, o: { notice?: Notice; done?: 'pending' | 'approved'; values?: Record<string, string> } = {}) => {
    const r = await CI.byKey(db, 'guest', k), l = o.values?.lang ? CI.lng(o.values.lang) : guess(c), w = W[l];
    if (!r) return html(c, shell(l, w.gone, `<h1>${w.gone}</h1><p>${w.gClosedText}</p>`), 404);
    const head = `<h1>${esc(r.c.title)}</h1>${details(l, r.ev, r.c.timeZone)}`;
    if (o.done) return html(c, shell(l, w.gTitle, `${head}<p class="n ok" role="status">${o.done === 'pending' ? w.gPending : w.gDone}</p><p>${o.done === 'pending' ? w.gPendingText : w.gDoneText}</p>`));
    const st = await CI.guestState(db, r.ev, r.c);
    if (st !== 'open') return html(c, shell(l, w.gTitle, `${head}<h2>${st === 'full' ? w.gFull : w.gClosed}</h2><p>${st === 'full' ? w.gFullText : w.gClosedText}</p>`, switcher(c.req.path, l)));
    const v = o.values ?? {};
    const field = (n: string, label: string, type: string, req: boolean, auto: string) => `<label for="f-${n}">${label}</label><input id="f-${n}" name="${n}" type="${type}" autocomplete="${auto}"${req ? ' required' : ''} maxlength="${n === 'email' ? 200 : n === 'phone' ? 40 : 160}" value="${esc(v[n] ?? '')}">`;
    const inner = `${head}<h2>${w.gTitle}</h2><p>${r.ev.guestsApprove ? w.gIntro : w.gIntroOpen}</p>${notice(o.notice)}<form method="post" action="${esc(c.req.path)}"><input type="hidden" name="lang" value="${l}">
${field('name', w.name, 'text', true, 'name')}${field('email', w.email, 'email', true, 'email')}${field('phone', w.phone, 'tel', false, 'tel')}${field('organization', w.org, 'text', false, 'organization')}
<div class="hp" aria-hidden="true"><label for="f-website">Website</label><input id="f-website" name="website" tabindex="-1" autocomplete="off"></div>
<div class="row"><button type="submit">${w.register}</button></div></form>`;
    return html(c, shell(l, w.gTitle, inner, switcher(c.req.path, l)));
  };
  app.get('/checkin/v1/g/:key', (c) => guestPage(c, c.req.param('key')));
  app.post('/checkin/v1/g/:key', limit, async (c) => {
    const k = c.req.param('key'), b = await form(c), l = CI.lng(b.lang), w = W[l];
    if (count(c, 'g') > 20) return guestPage(c, k, { notice: { tone: 'warn', text: w.slow }, values: b });
    const r = await CI.registerGuest(db, k, b);
    if ('ok' in r) return guestPage(c, k, { done: r.pending ? 'pending' : 'approved', values: { lang: l } });
    if (r.error === 'invalid') return guestPage(c, k, { notice: { tone: 'warn', text: w.gInvalid[r.field] ?? w.gInvalid[''] }, values: b });
    if (r.error === 'exists') return guestPage(c, k, { notice: { tone: 'info', text: `${w.gExists}. ${w.gExistsText}` }, values: b });
    return guestPage(c, k, { values: { lang: l } });
  });

  // ---------------------------------------------------------------- a team lead adds missing emails
  const T = {
    en: { title: 'Your team members', intro: 'Add the email of each team member we cannot write to yet. You can only fill in what is missing; to change anything else, reply to our email.', member: 'Team member',
      email: 'Email', phone: 'Phone (optional)', save: 'Save', saved: 'Thank you, the emails are saved.', bad: 'Some answers were not saved: check the emails and phone numbers.', none: 'Every team member has an email. Nothing more is needed. Thank you!', ref: 'Application' },
    fr: { title: 'Les membres de votre équipe', intro: 'Ajoutez l’e-mail de chaque membre à qui nous ne pouvons pas encore écrire. Vous ne pouvez compléter que ce qui manque ; pour toute autre modification, répondez à notre e-mail.', member: 'Membre de l’équipe',
      email: 'E-mail', phone: 'Téléphone (facultatif)', save: 'Enregistrer', saved: 'Merci, les e-mails sont enregistrés.', bad: 'Certaines réponses n’ont pas été enregistrées : vérifiez les e-mails et numéros.', none: 'Chaque membre a un e-mail. Rien d’autre n’est nécessaire. Merci !', ref: 'Candidature' },
    ar: { title: 'أعضاء فريقك', intro: 'أضف البريد الإلكتروني لكل عضو لا يمكننا مراسلته بعد. يمكنك فقط إكمال ما ينقص؛ لأي تغيير آخر، رد على رسالتنا.', member: 'عضو الفريق',
      email: 'البريد الإلكتروني', phone: 'الهاتف (اختياري)', save: 'حفظ', saved: 'شكرًا، تم حفظ العناوين.', bad: 'لم تُحفظ بعض الإجابات: تحقق من العناوين والأرقام.', none: 'لكل عضو بريد إلكتروني. لا حاجة لشيء آخر. شكرًا!', ref: 'الطلب' },
  } as const;
  const teamPage = async (c: Context<Env>, token: string, o: { notice?: Notice; lang?: L } = {}) => {
    const s = await TM.byTeamToken(db, cfg, token);
    const l = o.lang ?? (c.req.query('lang') ? guess(c) : CI.lng(s?.lang ?? '')), w = W[l], t = T[l];
    if (!s) return html(c, shell(l, w.gone, `<h1>${esc(w.gone)}</h1><p>${esc(w.goneText)}</p>`, switcher(c.req.path, l)), 404);
    const gaps = s.team.filter((m) => !m.email || !m.phone);
    const rows = s.team.map((m, i) => `<h2>${esc(t.member)} ${i + 2}: ${esc(m.name || '—')}</h2>${m.email ? `<p>${esc(t.email)}: ${esc(m.email)}</p>`
      : `<label for="e_${esc(m.key)}">${esc(t.email)}</label><input id="e_${esc(m.key)}" name="email_${esc(m.key)}" type="email" autocomplete="off" maxlength="200">`}${m.phone ? '' : `<label for="p_${esc(m.key)}">${esc(t.phone)}</label><input id="p_${esc(m.key)}" name="phone_${esc(m.key)}" type="tel" autocomplete="off" maxlength="40">`}`).join('');
    const missing = s.team.some((m) => !m.email);
    const inner = `<h1>${esc(t.title)}</h1><p>${esc(s.title)} · ${esc(t.ref)} ${esc(s.reference)}</p>${notice(o.notice)}${!missing && !o.notice ? notice({ tone: 'ok', text: t.none }) : ''}
      ${gaps.length ? `<p>${esc(t.intro)}</p><form method="post"><input type="hidden" name="lang" value="${l}">${rows}<div class="row"><button type="submit">${esc(t.save)}</button></div></form>` : ''}`;
    return html(c, shell(l, t.title, inner, switcher(c.req.path, l)));
  };
  app.get('/checkin/v1/t/:token', (c) => teamPage(c, c.req.param('token')));
  app.post('/checkin/v1/t/:token', limit, async (c) => {
    const k = c.req.param('token'), b = await form(c), l = CI.lng(b.lang), t = T[l];
    if (count(c, 't') > 20) return teamPage(c, k, { notice: { tone: 'warn', text: W[l].slow }, lang: l });
    if (!(await TM.byTeamToken(db, cfg, k))) return teamPage(c, k, { lang: l });
    const r = await TM.leadFills(db, cfg, k, b);
    return teamPage(c, k, { notice: r.bad ? { tone: 'warn', text: t.bad } : { tone: 'ok', text: r.missing ? t.saved : `${t.saved} ${t.none}` }, lang: l });
  });

  // ---------------------------------------------------------------- self check-in at the venue
  const venuePage = async (c: Context<Env>, k: string, o: { notice?: Notice; done?: { first: string; already: boolean }; lang?: L; email?: string } = {}) => {
    const r = await CI.byKey(db, 'venue', k), l = o.lang ?? guess(c), w = W[l];
    if (!r) return html(c, shell(l, w.gone, `<h1>${w.gone}</h1><p>${w.vOff}</p>`), 404);
    const head = `<h1>${esc(r.c.title)}</h1>`;
    if (o.done) return html(c, shell(l, w.vTitle, `${head}<p class="n ok" role="status">${esc(fill(o.done.already ? w.vAlready : w.vDone, { n: o.done.first }))}</p>${o.done.already ? '' : `<p>${w.vDoneText}</p>`}`));
    const inner = `${head}<h2>${w.vTitle}</h2><p>${w.vIntro}</p>${notice(o.notice)}<form method="post" action="${esc(c.req.path)}"><input type="hidden" name="lang" value="${l}">
<label for="f-email">${w.email}</label><input id="f-email" name="email" type="email" autocomplete="email" required maxlength="200" value="${esc(o.email ?? '')}"><div class="row"><button type="submit">${w.vButton}</button></div></form>`;
    return html(c, shell(l, w.vTitle, inner, switcher(c.req.path, l)));
  };
  app.get('/checkin/v1/v/:key', (c) => venuePage(c, c.req.param('key')));
  app.post('/checkin/v1/v/:key', limit, async (c) => {
    const k = c.req.param('key'), b = await form(c), l = CI.lng(b.lang), w = W[l];
    if (venueFull(c)) return venuePage(c, k, { notice: { tone: 'warn', text: w.slow }, lang: l, email: b.email });
    const r = await CI.selfCheckIn(db, k, b);
    if ('error' in r && r.error === 'not_found') count(c, 'v-miss');
    if ('ok' in r) return venuePage(c, k, { done: { first: r.first ?? '', already: !!r.already }, lang: l });
    const text = r.error === 'off' ? w.vOff : r.error === 'not_today' ? w.vNotToday : r.error === 'invalid' ? w.vInvalid : r.error === 'not_found' ? w.vNotFound : w.vOff;
    return venuePage(c, k, { notice: { tone: 'warn', text }, lang: l, email: b.email });
  });
}
