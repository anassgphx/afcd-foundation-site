// AFCD Apply public form (built to ../assets/apply.js by `npm run build:apply`). Renders the call's published form with
// the same engine the server runs, saves a draft as the applicant types, and never says "submitted" unless the server
// answered with a reference. Plain DOM, text nodes only: nothing from the form or the server is inserted as HTML.
import { applicantField, evaluate, FIELD_TYPES, FILE_TYPES, formMinutes, gridPair, optionLabel, otherOptionOf, scaleRange, t, teamLimits, validate, wordCount, type Answers, type Field, type FileRef, type FormDef, type Lang } from '../server/modules/apply/engine.ts';

import { daysLeftText } from './days-left.ts';
import { legalLinks, legalParts, unnamed, type LegalKind } from './legal.ts';
type Lng = 'en' | 'fr' | 'ar';
type DraftView = { id: string; rev: number; page: string | null; lang: Lng; answers: Answers; expiresAt: string; files: (FileRef & { field: string })[];
  call: { slug: string; title: string; state: string | null; closesAt: string | null; timeZone: string; contactEmail: string };
  version: { id: string; number: number; definition: FormDef }; editing?: { reference: string } | null; reminder?: boolean };

const UI: Record<string, Record<Lng, string>> = {
  start: { en: 'Start my application', fr: 'Commencer ma candidature', ar: 'ابدأ طلبي' },
  intro: { en: 'Your answers are saved as you go, in this browser. You can stop and come back later.', fr: 'Vos réponses sont enregistrées au fur et à mesure dans ce navigateur. Vous pouvez reprendre plus tard.', ar: 'تُحفظ إجاباتك تلقائيًا في هذا المتصفح. يمكنك التوقف والعودة لاحقًا.' },
  next: { en: 'Next', fr: 'Suivant', ar: 'التالي' }, back: { en: 'Back', fr: 'Retour', ar: 'رجوع' },
  review: { en: 'Review my answers', fr: 'Vérifier mes réponses', ar: 'مراجعة إجاباتي' }, reviewTitle: { en: 'Check your answers', fr: 'Vérifiez vos réponses', ar: 'تحقق من إجاباتك' },
  edit: { en: 'Change', fr: 'Modifier', ar: 'تعديل' }, submit: { en: 'Submit my application', fr: 'Envoyer ma candidature', ar: 'إرسال طلبي' },
  step: { en: 'Step {n} of {m}', fr: 'Étape {n} sur {m}', ar: 'الخطوة {n} من {m}' },
  saving: { en: 'Saving…', fr: 'Enregistrement…', ar: 'جارٍ الحفظ…' }, saved: { en: 'Saved', fr: 'Enregistré', ar: 'تم الحفظ' },
  offline: { en: 'Not saved yet: we will try again.', fr: 'Pas encore enregistré : nouvel essai bientôt.', ar: 'لم يُحفظ بعد: سنحاول مجددًا.' },
  conflict: { en: 'This application was changed in another window or device. Reload the page to continue with the latest answers.', fr: 'Cette candidature a été modifiée dans une autre fenêtre ou sur un autre appareil. Rechargez la page pour continuer.', ar: 'تم تعديل هذا الطلب في نافذة أو جهاز آخر. أعد تحميل الصفحة للمتابعة.' },
  reload: { en: 'Reload', fr: 'Recharger', ar: 'إعادة التحميل' },
  fix: { en: 'Please check these answers:', fr: 'Veuillez vérifier ces réponses :', ar: 'يرجى التحقق من هذه الإجابات:' },
  lgPrivacy: { en: 'Privacy Notice', fr: 'Avis de confidentialité', ar: 'إشعار الخصوصية' }, lgTerms: { en: 'Terms and Conditions', fr: 'Conditions générales', ar: 'الشروط والأحكام' },
  lgRead: { en: 'Read:', fr: 'À lire :', ar: 'للاطلاع:' }, lgNewTab: { en: '(opens in a new tab)', fr: '(s’ouvre dans un nouvel onglet)', ar: '(تُفتح في علامة تبويب جديدة)' },
  other: { en: 'Other:', fr: 'Autre :', ar: 'أخرى:' }, otherPh: { en: 'Please specify', fr: 'Précisez', ar: 'يرجى التحديد' }, otherChoice: { en: 'Other…', fr: 'Autre…', ar: 'أخرى…' },
  loading: { en: 'Loading…', fr: 'Chargement…', ar: 'جارٍ التحميل…' },
  trkTitle: { en: 'Your application', fr: 'Votre candidature', ar: 'طلبك' }, trkRef: { en: 'Reference', fr: 'Référence', ar: 'المرجع' },
  trkReceived: { en: 'Received', fr: 'Reçue', ar: 'تم الاستلام' }, trkReview: { en: 'Under review', fr: 'En cours d’examen', ar: 'قيد الدراسة' }, trkDecision: { en: 'Decision', fr: 'Décision', ar: 'القرار' },
  trkMsgReceived: { en: 'We have your application. The team reviews applications after the deadline.', fr: 'Nous avons bien reçu votre candidature. L’équipe examine les candidatures après la date limite.', ar: 'لقد توصلنا بطلبك. يدرس الفريق الطلبات بعد الموعد النهائي.' },
  trkMsgReview: { en: 'The team is reviewing your application. You will get an email when there is a decision.', fr: 'L’équipe examine votre candidature. Vous recevrez un e-mail dès qu’une décision sera prise.', ar: 'يدرس الفريق طلبك. ستتوصل برسالة إلكترونية عند اتخاذ القرار.' },
  trkMsgSelected: { en: 'Congratulations: you have been selected. The details are in the email we sent you.', fr: 'Félicitations : vous avez été retenu·e. Les détails figurent dans l’e-mail que nous vous avons envoyé.', ar: 'تهانينا: لقد تم اختيارك. التفاصيل في الرسالة الإلكترونية التي أرسلناها إليك.' },
  trkMsgWaitlisted: { en: 'You are on the waiting list. We will contact you if a place becomes available.', fr: 'Vous êtes sur la liste d’attente. Nous vous contacterons si une place se libère.', ar: 'أنت في لائحة الانتظار. سنتواصل معك إذا أصبح مكان متاحًا.' },
  trkMsgNotSelected: { en: 'Your application was not selected this time. Thank you for applying.', fr: 'Votre candidature n’a pas été retenue cette fois. Merci d’avoir postulé.', ar: 'لم يتم اختيار طلبك هذه المرة. شكرًا على مشاركتك.' },
  trkMsgWithdrawn: { en: 'This application was withdrawn.', fr: 'Cette candidature a été retirée.', ar: 'تم سحب هذا الطلب.' },
  trkSent: { en: 'Sent on {date}', fr: 'Envoyée le {date}', ar: 'أُرسل في {date}' }, trkAsk: { en: 'Questions? Write to {email}.', fr: 'Des questions ? Écrivez à {email}.', ar: 'أسئلة؟ راسلنا على {email}.' },
  yes: { en: 'Yes', fr: 'Oui', ar: 'نعم' }, no: { en: 'No', fr: 'Non', ar: 'لا' }, choose: { en: 'Choose…', fr: 'Choisir…', ar: 'اختر…' },
  optional: { en: 'Optional', fr: 'Facultatif', ar: 'اختياري' }, typeHere: { en: 'Write your answer here…', fr: 'Écrivez votre réponse ici…', ar: 'اكتب إجابتك هنا…' }, chars: { en: '{n} / {m} characters', fr: '{n} / {m} caractères', ar: '{n} / {m} حرفًا' }, remove: { en: 'Remove', fr: 'Retirer', ar: 'إزالة' }, uploading: { en: 'Uploading…', fr: 'Envoi…', ar: 'جارٍ الرفع…' },
  laterTitle: { en: 'Need more time? Finish later', fr: 'Besoin de plus de temps ? Terminez plus tard', ar: 'تحتاج إلى مزيد من الوقت؟ أكمل لاحقًا' },
  laterText: { en: 'Your answers are saved. We can email you a link to come back to them, on this or another device. It works once, for 72 hours.', fr: 'Vos réponses sont enregistrées. Nous pouvons vous envoyer un lien pour y revenir, sur cet appareil ou un autre. Il est valable une fois, pendant 72 heures.', ar: 'إجاباتك محفوظة. يمكننا أن نرسل إليك رابطًا للعودة إليها من هذا الجهاز أو من جهاز آخر. الرابط صالح مرة واحدة لمدة 72 ساعة.' },
  remind: { en: 'Also send me one reminder before the deadline. We use this address only for that and then delete the reminder.', fr: 'Envoyez-moi aussi un seul rappel avant la date limite. L’adresse ne sert qu’à cela, puis le rappel est supprimé.', ar: 'أرسلوا لي أيضًا تذكيرًا واحدًا قبل آخر أجل. يُستخدم العنوان لهذا الغرض فقط ثم يُحذف التذكير.' },
  send: { en: 'Email me a link', fr: 'M’envoyer un lien', ar: 'أرسل لي رابطًا' }, email: { en: 'Email', fr: 'E-mail', ar: 'البريد الإلكتروني' },
  sent: { en: 'If the address is valid, a link is on its way. Check your inbox (and spam folder).', fr: 'Si l’adresse est valide, un lien est en route. Vérifiez votre boîte (et les indésirables).', ar: 'إذا كان العنوان صحيحًا فالرابط في الطريق. تحقق من بريدك (ومجلد الرسائل غير المرغوب فيها).' },
  noConnect: { en: 'Online applications are not available on this copy of the website.', fr: 'Les candidatures en ligne ne sont pas disponibles sur cette copie du site.', ar: 'التقديم عبر الإنترنت غير متاح في هذه النسخة من الموقع.' },
  error: { en: 'Something went wrong. Your saved answers are kept; please try again.', fr: 'Une erreur est survenue. Vos réponses enregistrées sont conservées ; réessayez.', ar: 'حدث خطأ. إجاباتك المحفوظة باقية؛ حاول مرة أخرى.' },
  closed: { en: 'Applications for this call are closed.', fr: 'Les candidatures pour cet appel sont closes.', ar: 'باب الترشح لهذه الدعوة مغلق.' },
  paused: { en: 'Applications are paused for a moment. Your answers are kept; please come back later.', fr: 'Les candidatures sont suspendues un moment. Vos réponses sont conservées.', ar: 'تم إيقاف الترشح مؤقتًا. إجاباتك محفوظة؛ يرجى العودة لاحقًا.' },
  done: { en: 'Application received', fr: 'Candidature reçue', ar: 'تم استلام الطلب' }, ref: { en: 'Your reference', fr: 'Votre référence', ar: 'رقمك المرجعي' },
  deadline: { en: 'Deadline: {d}', fr: 'Date limite : {d}', ar: 'آخر أجل: {d}' },
  thanks: { en: 'Thank you. We have your application.', fr: 'Merci. Nous avons bien reçu votre candidature.', ar: 'شكرًا. لقد استلمنا طلبك.' },
  keepRef: { en: 'Keep this reference: it identifies your application if you contact us.', fr: 'Gardez cette référence : elle identifie votre candidature si vous nous écrivez.', ar: 'احتفظ بهذا الرقم المرجعي: يعرّف طلبك إذا تواصلت معنا.' },
  copy: { en: 'Copy', fr: 'Copier', ar: 'نسخ' }, copied: { en: 'Copied', fr: 'Copié', ar: 'تم النسخ' },
  next2: { en: 'What happens next', fr: 'La suite', ar: 'ماذا بعد' },
  askUs: { en: 'Questions? Write to', fr: 'Des questions ? Écrivez à', ar: 'أسئلة؟ اكتب إلى' },
  tl1: { en: 'Received', fr: 'Reçue', ar: 'تم الاستلام' }, tl1s: { en: 'Today', fr: 'Aujourd’hui', ar: 'اليوم' },
  tl2: { en: 'In review', fr: 'En examen', ar: 'قيد الدراسة' }, tl2s: { en: 'Our team reviews your application', fr: 'Notre équipe examine votre candidature', ar: 'يدرس فريقنا طلبك' },
  tl3: { en: 'Decision', fr: 'Décision', ar: 'القرار' }, tl3s: { en: 'We’ll email you the result', fr: 'Nous vous enverrons le résultat par e-mail', ar: 'سنرسل إليك النتيجة عبر البريد الإلكتروني' },
  backCall: { en: 'Back to the call', fr: 'Retour à l’appel', ar: 'العودة إلى الدعوة' }, more: { en: 'Other opportunities', fr: 'Autres opportunités', ar: 'فرص أخرى' },
  reviewStep: { en: 'Review', fr: 'Vérification', ar: 'المراجعة' },
  minutes: { en: 'Takes about {n} minutes', fr: 'Environ {n} minutes', ar: 'حوالي {n} دقيقة' }, minute: { en: 'Takes about 1 minute', fr: 'Environ 1 minute', ar: 'حوالي دقيقة واحدة' },
  words: { en: '{n} words · {r} asked', fr: '{n} mots · {r} demandés', ar: '{n} كلمة · المطلوب {r}' },
  full: { en: 'This call has received as many applications as it can take. Applications are closed.', fr: 'Cet appel a reçu autant de candidatures qu’il peut en accepter. Les candidatures sont closes.', ar: 'تلقّت هذه الدعوة العدد الأقصى من الطلبات. باب الترشح مغلق.' },
  changeTitle: { en: 'Already applied? Change your application', fr: 'Déjà candidat ? Modifier votre candidature', ar: 'هل قدّمت طلبك؟ عدّل طلبك' },
  changeText: { en: 'Enter the email address you applied with and your reference. We email a link that works once, for 72 hours, until the deadline.', fr: 'Saisissez l’adresse e-mail utilisée et votre référence. Nous envoyons un lien valable une fois, 72 heures, jusqu’à la date limite.', ar: 'أدخل البريد الإلكتروني الذي قدّمت به ورقمك المرجعي. نرسل رابطًا صالحًا مرة واحدة لمدة 72 ساعة حتى آخر أجل.' },
  changeSent: { en: 'If these match an application, a link is on its way to the address it was made with. Check your inbox (and spam folder).', fr: 'Si ces informations correspondent à une candidature, un lien est envoyé à l’adresse utilisée. Vérifiez votre boîte (et les indésirables).', ar: 'إذا طابقت هذه المعلومات طلبًا، فالرابط في الطريق إلى العنوان المستخدم. تحقق من بريدك (ومجلد الرسائل غير المرغوب فيها).' },
  sendChange: { en: 'Email me a link', fr: 'M’envoyer un lien', ar: 'أرسل لي رابطًا' },
  editing: { en: 'You are changing your application {r}. It stays as it was until you submit your changes.', fr: 'Vous modifiez votre candidature {r}. Elle reste inchangée tant que vous n’envoyez pas vos modifications.', ar: 'أنت تعدّل طلبك {r}. يبقى كما هو حتى ترسل تعديلاتك.' },
  saveChanges: { en: 'Submit my changes', fr: 'Envoyer mes modifications', ar: 'إرسال تعديلاتي' },
  changed: { en: 'Changes received', fr: 'Modifications reçues', ar: 'تم استلام التعديلات' },
  changedLead: { en: 'Thank you. Your application now has your new answers.', fr: 'Merci. Votre candidature contient maintenant vos nouvelles réponses.', ar: 'شكرًا. يتضمن طلبك الآن إجاباتك الجديدة.' },
};

function boot() {
  const rootEl = document.getElementById('apply-app');
  const data = document.getElementById('apply-data');
  if (!rootEl || !data) return;
  const root: HTMLElement = rootEl;
  let embedded: { slug: string; title: string; closesAt: string | null; timeZone: string; contactEmail: string; version: { id: string; number: number; definition: FormDef } };
  try { embedded = JSON.parse(data.textContent || '{}'); } catch { return; }
  const meta = document.querySelector('meta[name="afcd-forms"]') as HTMLMetaElement | null;
  let api = '';
  try { if (meta?.content) api = `${new URL(meta.content).origin}/apply/v1`; } catch { api = ''; }
  const docLang = (document.documentElement.lang || 'en').slice(0, 2) as Lng;
  const slug = embedded.slug;
  const KEY = `afcd-apply:${slug}`;
  const store = { get: () => { try { return localStorage.getItem(KEY); } catch { return null; } }, set: (v: string | null) => { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch { /* private mode: the draft still works until the tab closes */ } } };

  let def = embedded.version.definition;
  let lang: Lng = def.settings.languages.includes(docLang) ? docLang : 'en';
  const u = (k: string, vars: Record<string, string | number> = {}) => (UI[k]?.[lang] ?? UI[k]?.en ?? k).replace(/\{(\w+)\}/g, (_, x) => String(vars[x] ?? ''));
  let token: string | null = null;
  let draft: DraftView | null = null;
  let answers: Answers = {};
  let page = '';
  let errors: Record<string, Lang> = {};
  let linkSent = false;   // a link was emailed in this visit: the "Finish later" box goes back to its quiet place
  let saveTimer = 0, saving: Promise<void> | null = null, dirty = false, frozen = false;
  const started = Date.now();

  // Application mode: "Apply now" turns the call page into just the banner and the form (#apply in the address);
  // "Call details" or the browser's Back button returns to the full page. Without JavaScript the page is unchanged.
  const html = document.documentElement;
  const focusOn = () => { html.classList.add('ap-focus'); window.scrollTo({ top: 0 }); };
  const focusOff = () => { html.classList.remove('ap-focus'); };
  document.querySelectorAll<HTMLAnchorElement>('a[href="#apply"]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); if (location.hash !== '#apply') history.pushState(null, '', '#apply'); focusOn(); }));
  document.querySelector('[data-ap-exit]')?.addEventListener('click', (e) => { e.preventDefault(); if (location.hash.startsWith('#apply')) history.back(); else focusOff(); setTimeout(() => window.scrollTo({ top: 0 }), 0); });
  const focusHash = () => /^#(apply|resume=|status=)/.test(location.hash);
  window.addEventListener('popstate', () => { if (focusHash()) focusOn(); else focusOff(); });
  if (focusHash()) focusOn();

  // ---------------------------------------------------------------- DOM helpers (text only)
  function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | boolean | number | undefined | null | EventListener> = {}, ...kids: (Node | string | null | undefined | false)[]) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
      else if (k === 'className') el.className = String(v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(typeof c === 'string' ? document.createTextNode(c) : c);
    return el;
  }
  const put = (...k: (Node | string | null | undefined | false)[]) => root.append(...k.filter((x): x is Node | string => x !== null && x !== undefined && x !== false));
  const clear = () => { while (root.firstChild) root.removeChild(root.firstChild); root.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr'); root.setAttribute('lang', lang); };
  const status = h('p', { className: 'ap-save', role: 'status', 'aria-live': 'polite' });
  const banner = (text: string, tone: 'info' | 'warn' | 'bad' = 'info', action?: HTMLElement) => h('div', { className: `ap-msg ap-${tone}`, role: tone === 'bad' ? 'alert' : 'status' }, h('p', {}, text), action);
  /** A label written in two languages in one line ("Why are you applying? / لماذا…"): the language being read comes first,
   *  the other one on a quieter second line. Text with one language (or two Latin ones) is shown as it is. */
  const AR = /[\u0600-\u06FF]/, LATIN = /[A-Za-z]/;
  function biParts(text: string): [string, string] | null {
    for (const sep of [' / ', ' · ', ' | ', ' – ', ' - ']) {
      const i = text.lastIndexOf(sep); if (i < 0) continue;
      const left = text.slice(0, i).trim(), right = text.slice(i + sep.length).trim();
      if (!left || !right) continue;
      const lAr = AR.test(left) && !LATIN.test(left.replace(/PUM|AFCD/g, '')), rAr = AR.test(right) && !LATIN.test(right.replace(/PUM|AFCD/g, ''));
      if (LATIN.test(left) && rAr && !AR.test(left)) return lang === 'ar' ? [right, left] : [left, right];
      if (LATIN.test(right) && lAr && !AR.test(right)) return lang === 'ar' ? [left, right] : [right, left];
    }
    return null;
  }
  const bi = (text: string) => { const b = biParts(text); return b ? [h('span', { className: 'ap-main' }, b[0]), h('span', { className: 'ap-alt', dir: 'auto' }, b[1])] : [text]; };
  const mainOf = (text: string) => biParts(text)?.[0] ?? text;
  const fmtDate = (iso: string | null) => (iso ? new Intl.DateTimeFormat(lang === 'ar' ? 'ar-MA' : lang === 'fr' ? 'fr-FR' : 'en-GB', { timeZone: embedded.timeZone, dateStyle: 'long', timeStyle: 'short' }).format(new Date(iso)) : '');

  async function call<T>(method: string, path: string, body?: unknown, form?: FormData): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(api + path, { method, headers, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined), credentials: 'omit', mode: 'cors' });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(j.error || u('error')) as Error & { status: number; details?: { path: string; message: string }[] }; e.status = res.status; e.details = j.details; throw e; }
    return j as T;
  }

  // ---------------------------------------------------------------- saving
  function scheduleSave() { dirty = true; status.textContent = ''; clearTimeout(saveTimer); saveTimer = window.setTimeout(() => void save(), 1200); }
  async function save(): Promise<void> {
    if (frozen || !draft) return;
    if (saving) { await saving; if (!dirty) return; }
    clearTimeout(saveTimer);
    dirty = false; status.textContent = u('saving');
    saving = (async () => {
      try {
        const r = await call<{ rev: number }>('PUT', '/drafts/me', { answers, page, rev: draft!.rev, lang });
        draft!.rev = r.rev; status.textContent = u('saved');
      } catch (e) {
        const err = e as Error & { status?: number; details?: { path: string; message: string }[] };
        if (err.status === 409 && err.details?.[0]?.path === 'rev') { frozen = true; status.textContent = ''; root.prepend(banner(u('conflict'), 'bad', h('button', { type: 'button', className: 'ap-btn', onclick: () => location.reload() }, u('reload')))); }
        else if (err.status === 409) { frozen = true; status.textContent = ''; root.prepend(banner(err.message, 'warn')); root.querySelectorAll('input,select,textarea,button.ap-next').forEach((x) => ((x as HTMLInputElement).disabled = true)); }
        else { dirty = true; status.textContent = u('offline'); saveTimer = window.setTimeout(() => void save(), 5000); }
      } finally { saving = null; }
    })();
    return saving;
  }
  window.addEventListener('beforeunload', (e) => { if (dirty && !frozen) { void save(); e.preventDefault(); } });

  // ---------------------------------------------------------------- the applicant's status (private link)
  async function statusPage(t: string) {
    clear(); put(h('p', { className: 'ap-save' }, u('loading')));
    type St = { reference: string; submittedAt: string; lang: Lng; step: 'received' | 'review' | 'decision' | 'withdrawn'; outcome: string | null; contactEmail: string; title: Record<Lng, string> };
    let r: St;
    try { r = await call<St>('POST', '/status', { token: t }); } catch (e) { clear(); put(banner((e as Error).message, 'warn')); return; }
    if (['en', 'fr', 'ar'].includes(r.lang)) lang = r.lang;
    clear();
    const at = r.step === 'received' ? 0 : r.step === 'review' ? 1 : r.step === 'decision' ? 2 : -1;
    const msg = r.step === 'received' ? 'trkMsgReceived' : r.step === 'review' ? 'trkMsgReview' : r.step === 'withdrawn' ? 'trkMsgWithdrawn'
      : r.outcome === 'selected' ? 'trkMsgSelected' : r.outcome === 'waitlisted' ? 'trkMsgWaitlisted' : 'trkMsgNotSelected';
    const tone = r.step === 'decision' ? (r.outcome === 'selected' ? ' ap-trk-good' : r.outcome === 'waitlisted' ? ' ap-trk-wait' : ' ap-trk-end') : '';
    put(h('section', { className: 'ap-trk', 'aria-labelledby': 'ap-trk-h' },
      h('p', { className: 'ap-trk-k' }, u('trkTitle')), h('h2', { id: 'ap-trk-h' }, r.title[lang] || r.title.en),
      h('p', { className: 'ap-trk-ref' }, `${u('trkRef')}: `, h('b', {}, r.reference), ` · ${u('trkSent', { date: fmtDate(r.submittedAt) })}`),
      at >= 0 ? h('ol', { className: 'ap-trk-steps' }, ...(['trkReceived', 'trkReview', 'trkDecision'] as const).map((k, i) => h('li', { className: i < at ? 'done' : i === at ? 'now' : '', 'aria-current': i === at ? 'step' : undefined },
        h('span', { className: 'ap-trk-dot', 'aria-hidden': 'true' }, i < at ? '✓' : String(i + 1)), u(k)))) : null,
      h('div', { className: `ap-trk-msg${tone}`, role: 'status' }, u(msg)),
      r.contactEmail ? h('p', { className: 'ap-trk-ask' }, u('trkAsk', { email: r.contactEmail })) : null));
  }

  // ---------------------------------------------------------------- start / resume
  async function start() {
    if (!api) { clear(); put(banner(u('noConnect'), 'warn')); return; }
    // the private status link from the receipt email: where the application is (three steps), nothing to fill in
    const st = /#status=([0-9a-f-]{36}\.[A-Za-z0-9_-]{32})/i.exec(location.hash);
    if (st) return statusPage(st[1]);
    const hash = /#resume=([A-Za-z0-9_-]{43})/.exec(location.hash);
    if (hash) {
      history.replaceState(null, '', location.pathname + location.search + '#apply');
      try { const r = await call<{ token: string; draft: DraftView }>('POST', '/resume', { token: hash[1] }); token = r.token; store.set(token); return open(r.draft); }
      catch (e) { clear(); put(banner((e as Error).message, 'warn')); }
    }
    token = store.get();
    if (token) {
      try { return open(await call<DraftView>('GET', '/drafts/me')); }
      catch { token = null; store.set(null); }
    }
    let live: { call: { state: string | null; closesAt: string | null }; version: { definition: FormDef } | null } | null = null;
    try { live = await call('GET', `/calls/${slug}`); } catch { /* keep the page's copy */ }
    if (live?.version) def = live.version.definition;
    const state = live?.call.state ?? 'open';
    root.querySelector('[data-ap-loading]')?.remove();
    clear();
    const allowEdits = !!(live?.call as { allowEdits?: boolean } | undefined)?.allowEdits;
    if (state !== 'open') { put(banner(u(state === 'paused' ? 'paused' : state === 'full' ? 'full' : 'closed'), 'warn'), allowEdits ? changeBox() : null); return; }
    const begin = h('button', { type: 'button', className: 'ap-btn ap-primary' }, u('start'));
    const err = h('div');
    begin.addEventListener('click', async () => {
      (begin as HTMLButtonElement).disabled = true;
      try { const r = await call<{ token: string; draft: DraftView }>('POST', `/calls/${slug}/drafts`, { lang, t: Date.now() - started }); token = r.token; store.set(token); open(r.draft); }
      catch (e) { err.replaceChildren(banner((e as Error).message, 'bad')); (begin as HTMLButtonElement).disabled = false; }
    });
    const mins = formMinutes(def);
    put(h('div', { className: 'ap-intro' }, live?.call.closesAt || embedded.closesAt ? h('p', { className: 'ap-deadline' }, u('deadline', { d: fmtDate(live?.call.closesAt ?? embedded.closesAt) })) : null,
      h('p', { className: 'ap-time' }, mins === 1 ? u('minute') : u('minutes', { n: mins })), h('p', {}, u('intro')), begin, err), allowEdits ? changeBox() : null);
  }

  /** "Already applied?": asks for a link to change a submitted application. The answer is the same whether or not it matched. */
  function changeBox() {
    const out = h('p', { className: 'ap-help', role: 'status' });
    const email = h('input', { type: 'email', className: 'ap-input', id: 'ap-change-email', autocomplete: 'email', maxlength: 160, required: true }) as HTMLInputElement;
    const ref = h('input', { type: 'text', className: 'ap-input', id: 'ap-change-ref', maxlength: 40, autocomplete: 'off', spellcheck: 'false', required: true }) as HTMLInputElement;
    const trap = h('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', className: 'ap-hp', 'aria-hidden': 'true' }) as HTMLInputElement;
    const btn = h('button', { type: 'submit', className: 'ap-btn' }, u('sendChange')) as HTMLButtonElement;
    const form = h('form', { className: 'ap-change-f', novalidate: true },
      h('label', { for: 'ap-change-email', className: 'ap-label' }, u('email')), email, h('label', { for: 'ap-change-ref', className: 'ap-label' }, u('ref')), ref, trap, btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); out.textContent = ''; btn.disabled = true;
      try { await call('POST', `/calls/${slug}/edit-link`, { email: email.value.trim(), reference: ref.value.trim(), website: trap.value }); out.textContent = u('changeSent'); }
      catch (x) { out.textContent = (x as Error).message; } finally { btn.disabled = false; }
    });
    return h('details', { className: 'ap-resume ap-change' }, h('summary', {}, u('changeTitle')), h('p', { className: 'ap-help' }, u('changeText')), form, out);
  }

  function open(d: DraftView) {
    draft = d; def = d.version.definition; answers = d.answers ?? {};
    if (def.settings.languages.includes(d.lang)) lang = d.lang;
    const ev = evaluate(def, answers);
    page = d.page && (d.page === 'review' || ev.path.includes(d.page)) ? d.page : ev.path[0];
    if (d.call.state !== 'open' && !(d.editing && d.call.state === 'full')) { frozen = true; }
    render();
  }

  // ---------------------------------------------------------------- pages
  /** "12 days left", on every page of the form. */
  const daysLeft = () => { const at = draft?.call.closesAt ? new Date(draft.call.closesAt) : null; return at && !frozen && at.getTime() > Date.now() ? h('p', { className: 'ap-left' }, daysLeftText(at, new Date(), lang)) : null; };

  function render() {
    clear(); errors = errors || {};
    if (frozen && draft?.call.state !== 'open') put(banner(u(draft?.call.state === 'paused' ? 'paused' : draft?.call.state === 'full' ? 'full' : 'closed'), 'warn'));
    if (draft?.editing) put(banner(u('editing', { r: draft.editing.reference }), 'info'));
    if (page === 'review') return renderReview();
    const ev = evaluate(def, answers);
    const p = def.pages.find((x) => x.id === page) ?? def.pages.find((x) => x.id === ev.path[0])!;
    page = p.id;
    const idx = Math.max(0, ev.path.indexOf(p.id)), total = ev.path.length + (def.settings.reviewStep ? 1 : 0);
    const langs = def.settings.languages.length > 1 ? h('div', { className: 'ap-langs', role: 'group', 'aria-label': 'Language' }, ...def.settings.languages.map((l) => h('button', { type: 'button', className: `ap-lang${l === lang ? ' on' : ''}`, 'aria-pressed': l === lang ? 'true' : 'false', lang: l, onclick: () => { lang = l; scheduleSave(); render(); } }, l === 'en' ? 'English' : l === 'fr' ? 'Français' : 'العربية'))) : null;
    const bar = h('div', { className: 'ap-progress', role: 'progressbar', 'aria-valuemin': 1, 'aria-valuemax': total, 'aria-valuenow': idx + 1, 'aria-label': u('step', { n: idx + 1, m: total }) }, h('span', { style: `width:${Math.round(((idx + 1) / total) * 100)}%` }));
    const heading = h('h3', { className: 'ap-page-title', tabindex: '-1' }, ...bi(t(p.title, lang)));
    const steps = stepList(ev.path, idx);
    const summary = h('div', { className: 'ap-summary' });
    const msgs = h('div', { className: 'ap-msgs' });
    const fields = h('div', { className: 'ap-fields' });
    const views = new Map<string, { wrap: HTMLElement; req: HTMLElement | null; out: HTMLElement | null; err: HTMLElement }>();
    for (const f of p.fields) { const v = fieldView(f, () => { refresh(); scheduleSave(); }); views.set(f.id, v); fields.append(v.wrap); }
    const back = h('button', { type: 'button', className: 'ap-btn', disabled: idx === 0, onclick: async () => { await save(); page = ev.path[Math.max(0, ev.path.indexOf(page) - 1)]; errors = {}; render(); focusTitle(); } }, u('back'));
    const next = h('button', { type: 'button', className: 'ap-btn ap-primary ap-next', disabled: frozen, onclick: () => void goNext() }, u('next'));
    function refresh() {
      const e2 = evaluate(def, answers);
      for (const f of p.fields) {
        const v = views.get(f.id)!;
        v.wrap.hidden = !e2.visibleFields.has(f.id);
        if (v.req) { const r = e2.required.has(f.id); v.req.textContent = r ? '' : u('optional'); v.req.hidden = r; v.wrap.querySelector('input:not([type=radio]):not([type=checkbox]),select,textarea,[role=radiogroup],[role=group]')?.setAttribute('aria-required', String(r)); }
        if (v.out) { const x = e2.values[f.id]; v.out.textContent = x === undefined ? '—' : `${Number(x).toLocaleString(lang === 'ar' ? 'ar-MA' : lang === 'fr' ? 'fr-FR' : 'en-GB', { maximumFractionDigits: f.config?.decimals ?? 2 })}${f.config?.unit ? ` ${f.config.unit}` : ''}`; }
      }
      msgs.replaceChildren(...e2.messages.filter((m) => !m.page || m.page === p.id).map((m) => banner(t(m.text, lang), m.tone === 'warning' ? 'warn' : 'info')));
      const last = !e2.next(p.id);
      next.textContent = last ? (def.settings.reviewStep ? u('review') : t(def.settings.submitLabel, lang) || u('submit')) : u('next');
      showErrors();
    }
    function showErrors() {
      for (const [id, v] of views) { const m = errors[id]; v.err.textContent = m ? t(m, lang) : ''; v.err.hidden = !m; v.wrap.classList.toggle('ap-bad', !!m); const inp = v.wrap.querySelector('input,select,textarea'); if (inp) { if (m) inp.setAttribute('aria-invalid', 'true'); else inp.removeAttribute('aria-invalid'); } }
      const list = Object.entries(errors).filter(([id]) => views.has(id));
      summary.replaceChildren(...(list.length ? [h('div', { className: 'ap-msg ap-bad', role: 'alert', tabindex: '-1' }, h('p', {}, u('fix')), h('ul', {}, ...list.map(([id, m]) => h('li', {}, h('a', { href: `#ap-${id}` }, `${t(def.pages.flatMap((x) => x.fields).find((x) => x.id === id)?.label, lang)}: ${t(m, lang)}`)))))] : []));
    }
    async function goNext() {
      const v = validate(def, answers, [p.id]);
      if (!v.ok) { errors = Object.fromEntries(v.errors.map((e) => [e.field, e.message])); showErrors(); (summary.firstChild as HTMLElement | null)?.focus(); return; }
      errors = {}; await save();
      const n = evaluate(def, answers).next(p.id);
      page = n ?? (def.settings.reviewStep ? 'review' : page);
      if (!n && !def.settings.reviewStep) return void submit();
      scheduleSave(); render(); focusTitle();
    }
    // a page that asks for writing is where people stop: there, "Finish later" is above the questions (open on
    // wide screens; one line on phones, so the questions stay in view)
    const writing = !linkSent && p.fields.some((f) => f.type === 'long_text' && evaluate(def, answers).visibleFields.has(f.id));
    put(h('section', { className: 'ap-sheet' }, bar,
      h('div', { className: 'ap-pagehead' }, h('div', { className: 'ap-head' }, h('p', { className: 'ap-step' }, u('step', { n: idx + 1, m: total })), daysLeft(), langs), steps, heading,
        p.description ? h('p', { className: 'ap-page-desc' }, t(p.description, lang)) : null), writing ? resumeBox(true) : null, summary, msgs, fields,
      h('div', { className: 'ap-nav' }, back, h('span', { className: 'ap-sp' }), status, next)), writing ? null : resumeBox());
    refresh();
  }
  /** The wizard's steps by name: done ones ticked, the current one highlighted; the review step last when the form has one. */
  function stepList(path: string[], at: number) {
    const names = path.map((pid) => mainOf(t(def.pages.find((x) => x.id === pid)?.title, lang)));
    if (def.settings.reviewStep) names.push(u('reviewStep'));
    if (names.length < 2) return null;
    return h('ol', { className: 'ap-steps' }, ...names.map((n, i) => h('li', { className: i < at ? 'done' : i === at ? 'on' : '', 'aria-current': i === at ? 'step' : undefined, title: n || undefined },
      h('span', { className: 'ap-steps-n', 'aria-hidden': 'true' }, i < at ? '✓' : String(i + 1)), h('span', { className: 'ap-steps-t' }, n || `${i + 1}`))));
  }
  const focusTitle = () => { (root.querySelector('.ap-page-title') as HTMLElement | null)?.focus(); root.scrollIntoView({ block: 'start', behavior: 'smooth' }); };

  function fieldView(f: Field, changed: () => void) {
    const id = `ap-${f.id}`, c = f.config ?? {}, a = f.appearance ?? {};
    const err = h('p', { className: 'ap-err', id: `${id}-err`, hidden: true });
    const help = f.help && t(f.help, lang) ? h('p', { className: 'ap-help', id: `${id}-help` }, t(f.help, lang)) : null;
    const describedby = [help ? `${id}-help` : '', `${id}-err`].filter(Boolean).join(' ');
    const req = FIELD_TYPES[f.type].input && f.type !== 'consent' ? h('span', { className: 'ap-req' }) : null;
    const lp = bi(t(f.label, lang)); const label = h('label', { className: 'ap-label', for: id, id: `${id}-l` }, lp[0], req, ...lp.slice(1));
    const set = (v: unknown) => { if (v === null || v === '' || (Array.isArray(v) && !v.length)) delete answers[f.id]; else answers[f.id] = v as never; changed(); };
    const val = answers[f.id];
    let control: HTMLElement | null = null, out: HTMLElement | null = null, extra: HTMLElement | null = null;
    const ph = t(a.placeholder, lang) || undefined;
    switch (f.type) {
      case 'short_text': case 'email': case 'phone': case 'url':
        control = h('input', { id, className: 'ap-input', type: f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : f.type === 'url' ? 'url' : 'text', maxlength: c.maxLength ?? 300, placeholder: ph, 'aria-describedby': describedby, autocomplete: f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : f.id === 'full_name' ? 'name' : 'off', value: typeof val === 'string' ? val : '' });
        control.addEventListener('input', (e) => set((e.target as HTMLInputElement).value)); break;
      case 'long_text':
        control = h('textarea', { id, className: 'ap-input', rows: a.rows ?? 5, maxlength: c.maxLength ?? 5000, placeholder: ph ?? u('typeHere'), 'aria-describedby': describedby }, typeof val === 'string' ? val : '');
        control.addEventListener('input', (e) => set((e.target as HTMLTextAreaElement).value));
        if (c.minWords || c.maxWords) {
          // a live word count next to the box, in the applicant's language
          const counter = h('p', { className: 'ap-words', 'aria-live': 'polite' });
          const show = () => { const n = wordCount((control as HTMLTextAreaElement).value); const ok = (!c.minWords || n >= c.minWords) && (!c.maxWords || n <= c.maxWords);
            counter.textContent = u('words', { n, r: c.minWords && c.maxWords ? `${c.minWords}–${c.maxWords}` : c.maxWords ? `≤ ${c.maxWords}` : `≥ ${c.minWords}` }); counter.classList.toggle('ok', ok && n > 0); };
          control.addEventListener('input', show); show(); extra = counter;
        } else {
          // no word limits: a quiet character count, so the size of the box says nothing about the length wanted
          const counter = h('p', { className: 'ap-words ap-chars' }); const max = c.maxLength ?? 5000;
          const show = () => { counter.textContent = u('chars', { n: (control as HTMLTextAreaElement).value.length, m: max }); };
          control.addEventListener('input', show); show(); extra = counter;
        }
        break;
      case 'number':
        control = h('input', { id, className: 'ap-input ap-short', type: 'number', inputmode: 'decimal', min: c.min, max: c.max, step: c.step ?? 'any', 'aria-describedby': describedby, value: typeof val === 'number' ? String(val) : '' });
        control.addEventListener('input', (e) => { const s = (e.target as HTMLInputElement).value; set(s === '' ? null : Number(s)); }); break;
      case 'date':
        control = h('input', { id, className: 'ap-input ap-short', type: 'date', min: c.minDate, max: c.maxDate, 'aria-describedby': describedby, value: typeof val === 'string' ? val : '' });
        control.addEventListener('change', (e) => set((e.target as HTMLInputElement).value || null)); break;
      case 'time':
        control = h('input', { id, className: 'ap-input ap-short', type: 'time', 'aria-describedby': describedby, value: typeof val === 'string' ? val : '' });
        control.addEventListener('change', (e) => set((e.target as HTMLInputElement).value || null)); break;
      case 'grid': {
        // a table: one row per statement, one radio per column; on a phone each row stacks its choices (CSS)
        const cur = new Map((Array.isArray(val) ? (val as string[]) : []).map((x) => [x.slice(0, x.indexOf(':')), x]));
        const save = () => set((c.rows ?? []).map((r) => cur.get(r.value)).filter(Boolean));
        control = h('div', { className: 'ap-gridwrap', id },
          h('table', { className: 'ap-grid', 'aria-describedby': describedby },
            h('thead', {}, h('tr', {}, h('td', {}), ...(c.options ?? []).map((o) => h('th', { scope: 'col' }, t(o.label, lang))))),
            h('tbody', {}, ...(c.rows ?? []).map((r) => h('tr', { role: 'radiogroup', 'aria-label': t(r.label, lang) }, h('th', { scope: 'row' }, t(r.label, lang)),
              ...(c.options ?? []).map((o) => { const pair = gridPair(r.value, o.value); const x = h('input', { type: 'radio', name: `${id}-${r.value}`, checked: cur.get(r.value) === pair, 'aria-label': `${t(r.label, lang)}: ${t(o.label, lang)}` });
                x.addEventListener('change', () => { cur.set(r.value, pair); save(); }); return h('td', { 'data-label': t(o.label, lang) }, h('label', { className: 'ap-grid-cell' }, x, h('span', { className: 'ap-grid-l' }, t(o.label, lang)))); }))))));
        break;
      }
      case 'team': {
        // one card per team member (the applicant leads and is not one of them): name and email, phone and age as asked
        type Row = { name: string; email: string; phone?: string; age?: string };
        const T = { en: ['Team member', 'Full name', 'Email', 'Phone', 'Age', '+ Add a team member', 'Remove', '(optional)'], fr: ['Membre de l’équipe', 'Nom complet', 'E-mail', 'Téléphone', 'Âge', '+ Ajouter un membre', 'Retirer', '(facultatif)'],
          ar: ['عضو الفريق', 'الاسم الكامل', 'البريد الإلكتروني', 'الهاتف', 'العمر', '+ إضافة عضو', 'إزالة', '(اختياري)'] }[lang === 'fr' || lang === 'ar' ? lang : 'en'];
        const [lo, hi] = teamLimits(f);
        let rows: Row[] = Array.isArray(val) ? (val as Row[]).map((r) => ({ ...r })) : [];
        if (!rows.length) rows = Array.from({ length: Math.max(1, lo) }, () => ({ name: '', email: '' }));
        const box = h('div', { className: 'ap-team', id, role: 'group', 'aria-labelledby': `${id}-l`, 'aria-describedby': describedby });
        const save = () => { const kept = rows.filter((r) => r.name.trim() || r.email.trim() || (r.phone ?? '').trim() || (r.age ?? '').trim()); set(kept.length ? kept.map((r) => ({ ...r })) : null); };
        const input = (i: number, k: keyof Row, label: string, type: string, auto: string, max: number) => {
          const x = h('input', { className: 'ap-input', id: `${id}-${i}-${k}`, type, autocomplete: auto, maxlength: max, value: rows[i][k] ?? '' }) as HTMLInputElement;
          x.addEventListener('input', () => { rows[i][k] = x.value; save(); });
          return h('div', { className: 'ap-team-f' }, h('label', { for: `${id}-${i}-${k}` }, label), x);
        };
        const draw = () => {
          box.replaceChildren(...[...rows.map((_, i) => h('fieldset', { className: 'ap-team-row' }, h('legend', {}, `${T[0]} ${i + 2}`),
            input(i, 'name', T[1], 'text', 'off', 200), input(i, 'email', T[2], 'email', 'off', 200),
            c.askPhone && c.askPhone !== 'off' ? input(i, 'phone', `${T[3]}${c.askPhone === 'optional' ? ` ${T[7]}` : ''}`, 'tel', 'off', 40) : null,
            c.askAge ? input(i, 'age', T[4], 'text', 'off', 40) : null,
            rows.length > Math.max(1, lo) ? h('button', { type: 'button', className: 'ap-btn ap-team-x', onclick: () => { rows.splice(i, 1); save(); draw(); } }, T[6]) : null)),
            rows.length < hi ? h('button', { type: 'button', className: 'ap-btn ap-team-add', onclick: () => { rows.push({ name: '', email: '' }); draw(); (box.querySelector(`#${CSS.escape(`${id}-${rows.length - 1}-name`)}`) as HTMLElement | null)?.focus(); } }, T[5]) : null].filter((x) => x !== null) as HTMLElement[]);
        };
        draw();
        control = box;
        break;
      }
      case 'linear_scale': case 'rating': {
        // one radio per whole number; a rating shows stars filled up to the choice
        const [lo, hi] = scaleRange(f), star = f.type === 'rating';
        const labels: HTMLLabelElement[] = [];
        const paint = (n: number | null) => labels.forEach((l, i) => l.classList.toggle('on', n !== null && (star ? lo + i <= n : lo + i === n)));
        for (let n = lo; n <= hi; n++) {
          const r = h('input', { type: 'radio', name: id, value: String(n), checked: val === n, 'aria-label': star ? `${n} / ${hi}` : String(n) });
          r.addEventListener('change', () => { set(n); paint(n); });
          labels.push(h('label', { className: 'ap-scale-o' }, r, h('span', { 'aria-hidden': 'true' }, star ? '★' : String(n))) as HTMLLabelElement);
        }
        control = h('div', { className: `ap-scale${star ? ' ap-stars' : ''}`, role: 'radiogroup', 'aria-labelledby': `${id}-l`, 'aria-describedby': describedby, id },
          !star && t(c.minLabel, lang) ? h('span', { className: 'ap-scale-end' }, t(c.minLabel, lang)) : null, ...labels,
          !star && t(c.maxLabel, lang) ? h('span', { className: 'ap-scale-end' }, t(c.maxLabel, lang)) : null);
        paint(typeof val === 'number' ? val : null);
        break;
      }
      case 'single_choice': {
        // "Other" (built in, or an option labelled "Other"): the applicant writes their own answer, which is the value saved
        const oo = otherOptionOf(f), opts = (c.options ?? []).filter((o) => o.value !== oo), hasOther = !!c.allowOther || !!oo;
        const otherWords = (): (Node | string)[] => (oo ? bi(t(c.options!.find((o) => o.value === oo)!.label, lang)) : [u('other')]);
        const picked = typeof val === 'string' && !opts.some((o) => o.value === val);   // "Other" is the current answer
        const own = picked && val !== oo ? (val as string) : '';
        const otherBox = (onType: (v: string) => void) => { const x = h('input', { type: 'text', className: 'ap-input ap-other-input', maxlength: 200, placeholder: u('otherPh'), value: own, 'aria-label': `${t(f.label, lang)}: ${u('otherPh')}` }) as HTMLInputElement;
          x.addEventListener('input', () => onType(x.value)); return x; };
        if (a.display === 'dropdown') {
          const sel = h('select', { id, className: 'ap-input', 'aria-describedby': describedby }, h('option', { value: '' }, u('choose')), ...opts.map((o) => h('option', { value: o.value, selected: val === o.value }, t(o.label, lang))),
            ...(hasOther ? [h('option', { value: '__other', selected: picked }, oo ? t(c.options!.find((o) => o.value === oo)!.label, lang) : u('otherChoice'))] : [])) as HTMLSelectElement;
          const box = hasOther ? otherBox((v) => set(v.trim() ? v : null)) : null;
          if (box) box.hidden = !picked;
          sel.addEventListener('change', () => { if (sel.value === '__other') { box!.hidden = false; set(box!.value.trim() ? box!.value : null); box!.focus(); } else { if (box) box.hidden = true; set(sel.value || null); } });
          control = box ? h('div', { className: 'ap-other-wrap' }, sel, box) : sel;
        } else {
          let ownBox: HTMLInputElement | null = null;
          const radios: HTMLElement[] = opts.map((o) => { const r = h('input', { type: 'radio', name: id, value: o.value, checked: val === o.value }); r.addEventListener('change', () => { set(o.value); if (ownBox) ownBox.hidden = true; }); return h('label', { className: 'ap-choice' }, r, h('span', {}, ...bi(t(o.label, lang)))); });
          if (hasOther) {
            const r = h('input', { type: 'radio', name: id, value: '__other', checked: picked }) as HTMLInputElement;
            const box = otherBox((v) => { r.checked = true; set(v.trim() ? v : null); });
            ownBox = box; box.hidden = !picked;   // the box shows once "Other" is picked
            r.addEventListener('change', () => { box.hidden = false; set(box.value.trim() ? box.value : null); box.focus(); });
            radios.push(h('label', { className: 'ap-choice ap-other' }, r, h('span', {}, ...otherWords()), box));
          }
          control = h('div', { className: `ap-choices${a.display === 'buttons' ? ' ap-row' : ''}`, role: 'radiogroup', 'aria-labelledby': `${id}-l`, 'aria-describedby': describedby, id }, ...radios);
        }
        break;
      }
      case 'multi_choice': {
        const oo = otherOptionOf(f), opts = (c.options ?? []).filter((o) => o.value !== oo), hasOther = !!c.allowOther || !!oo;
        // a single answer saved while the question took one choice counts as one ticked box
        const all = Array.isArray(val) ? (val as string[]) : typeof val === 'string' && val ? [val] : [];
        const cur = new Set(all.filter((x) => opts.some((o) => o.value === x)));
        const mine = all.find((x) => !opts.some((o) => o.value === x));
        let own = mine !== undefined && mine !== oo ? mine : '', ownOn = mine !== undefined;
        const push = () => set([...cur, ...(ownOn && own.trim() ? [own] : [])]);
        const boxes: HTMLElement[] = opts.map((o) => { const x = h('input', { type: 'checkbox', value: o.value, checked: cur.has(o.value) }); x.addEventListener('change', (e) => { if ((e.target as HTMLInputElement).checked) cur.add(o.value); else cur.delete(o.value); push(); }); return h('label', { className: 'ap-choice' }, x, h('span', {}, ...bi(t(o.label, lang)))); });
        if (hasOther) {
          const x = h('input', { type: 'checkbox', value: '__other', checked: ownOn }) as HTMLInputElement;
          const box = h('input', { type: 'text', className: 'ap-input ap-other-input', maxlength: 200, placeholder: u('otherPh'), value: own, 'aria-label': `${t(f.label, lang)}: ${u('otherPh')}` }) as HTMLInputElement;
          box.hidden = !ownOn;   // the box shows once "Other" is ticked
          x.addEventListener('change', () => { ownOn = x.checked; box.hidden = !ownOn; push(); if (ownOn) box.focus(); });
          box.addEventListener('input', () => { own = box.value; if (!ownOn && own.trim()) { ownOn = true; x.checked = true; } push(); });
          boxes.push(h('label', { className: 'ap-choice ap-other' }, x, h('span', {}, ...(oo ? bi(t(c.options!.find((o) => o.value === oo)!.label, lang)) : [u('other')])), box));
        }
        control = h('div', { className: 'ap-choices', role: 'group', 'aria-labelledby': `${id}-l`, 'aria-describedby': describedby, id }, ...boxes);
        break;
      }
      case 'yes_no':
        control = h('div', { className: 'ap-choices ap-row', role: 'radiogroup', 'aria-labelledby': `${id}-l`, 'aria-describedby': describedby, id },
          ...([true, false] as const).map((b) => { const r = h('input', { type: 'radio', name: id, checked: val === b }); r.addEventListener('change', () => set(b)); return h('label', { className: 'ap-choice' }, r, h('span', {}, u(b ? 'yes' : 'no'))); }));
        break;
      case 'consent': {
        const x = h('input', { type: 'checkbox', id, checked: val === true, 'aria-describedby': describedby });
        x.addEventListener('change', (e) => set((e.target as HTMLInputElement).checked ? true : null));
        // the Privacy Policy and Terms named in the text are links (new tab: the answers stay); one not named is offered below
        const links = legalLinks(document), kinds = (['privacy', 'terms'] as LegalKind[]).filter((k) => links[k]);
        const link = (k: LegalKind, text: string) => h('a', { className: 'ap-lg-a', href: links[k]!, target: '_blank', rel: 'noopener' }, text, h('span', { className: 'ap-lg-sr' }, ` ${u('lgNewTab')}`));
        const parts = legalParts(t(f.label, lang), kinds), extra = unnamed(parts, kinds);
        const more = extra.length ? h('p', { className: 'ap-lg-more' }, `${u('lgRead')} `, ...extra.flatMap((k, i) => [i ? ' · ' : '', link(k, u(k === 'privacy' ? 'lgPrivacy' : 'lgTerms'))])) : null;
        return { wrap: h('div', { className: 'ap-field ap-consent', id: `${id}-w` }, h('label', { className: 'ap-check' }, x, h('span', {}, ...parts.map((p) => (p.kind ? link(p.kind, p.text) : p.text)), h('span', { className: 'ap-req' }, f.required ? ' *' : ''))), more, c.text && t(c.text, lang) ? h('p', { className: 'ap-help' }, t(c.text, lang)) : null, help, err), req: null, out: null, err };
      }
      case 'file': return fileField(f, id, label, help, err, describedby, changed);
      case 'statement':
        return { wrap: h('div', { className: 'ap-field ap-statement' }, t(f.label, lang) ? h('h4', {}, t(f.label, lang)) : null, c.text ? h('p', {}, t(c.text, lang)) : null), req: null, out: null, err };
      case 'calculated':
        out = h('output', { id, className: 'ap-calc', 'aria-live': 'polite', for: '' }, '—');
        return { wrap: h('div', { className: 'ap-field', id: `${id}-w` }, h('p', { className: 'ap-label', id: `${id}-l` }, t(f.label, lang)), help, out, err), req: null, out, err };
    }
    return { wrap: h('div', { className: `ap-field${(a.width ?? 'full') === 'half' ? ' ap-half' : ''}`, id: `${id}-w` }, label, help, control, extra, err), req, out, err };
  }

  function fileField(f: Field, id: string, label: HTMLElement, help: HTMLElement | null, err: HTMLElement, describedby: string, changed: () => void) {
    const c = f.config ?? {};
    const kinds = (c.accept?.length ? c.accept : ['pdf']);
    const accept = kinds.flatMap((k) => FILE_TYPES[k]?.ext.map((e) => `.${e}`) ?? []).join(',');
    const list = h('ul', { className: 'ap-files' });
    const note = h('p', { className: 'ap-help' }, `${kinds.map((k) => FILE_TYPES[k]?.label).join(', ')} · ≤ ${c.maxMb ?? 10} MB${(c.maxFiles ?? 1) > 1 ? ` · ≤ ${c.maxFiles} files` : ''}`);
    const input = h('input', { type: 'file', id, accept, multiple: (c.maxFiles ?? 1) > 1, 'aria-describedby': describedby, className: 'ap-file' }) as HTMLInputElement;
    const current = () => (Array.isArray(answers[f.id]) ? (answers[f.id] as FileRef[]) : []);
    const draw = () => list.replaceChildren(...current().map((x) => h('li', {}, h('span', {}, `${x.name} (${Math.max(1, Math.round(x.bytes / 1024))} KB)`),
      h('button', { type: 'button', className: 'ap-link', disabled: frozen, onclick: async () => {
        try { await call('DELETE', `/drafts/me/files/${x.id}`); } catch (e) { if ((e as { status?: number }).status !== 404) { err.textContent = (e as Error).message; err.hidden = false; return; } }
        const left = current().filter((y) => y.id !== x.id); if (left.length) answers[f.id] = left; else delete answers[f.id]; draw(); changed();
      } }, u('remove')))));
    input.addEventListener('change', async () => {
      const files = [...(input.files ?? [])];
      input.value = '';
      for (const file of files) {
        err.hidden = true; const li = h('li', { className: 'ap-up' }, `${file.name}: ${u('uploading')}`); list.append(li);
        const fd = new FormData(); fd.append('field', f.id); fd.append('file', file);
        try { const ref = await call<FileRef & { field: string }>('POST', '/drafts/me/files', undefined, fd); const { field: _x, ...r } = ref; answers[f.id] = [...current(), r]; changed(); }
        catch (e) { err.textContent = `${file.name}: ${(e as Error).message}`; err.hidden = false; }
        li.remove(); draw();
      }
    });
    draw();
    return { wrap: h('div', { className: 'ap-field', id: `${id}-w` }, label, help, note, input, list, err), req: label.querySelector('.ap-req') as HTMLElement | null, out: null, err };
  }

  // ---------------------------------------------------------------- review and submit
  function renderReview() {
    const ev = evaluate(def, answers);
    const all = validate(def, answers);
    const show = (f: Field, v: unknown) => {
      if (v === undefined) return '—';
      if (typeof v === 'boolean') return u(v ? 'yes' : 'no');
      const opt = (x: string) => optionLabel(f, x, lang);
      if (f.type === 'team' && Array.isArray(v)) return (v as { name: string; email: string; phone?: string; age?: string }[]).map((r) => [r.name, r.email, r.phone, r.age].filter(Boolean).join(' · ')).join(' / ');
      if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? opt(x) : (x as FileRef).name)).join(', ');
      return typeof v === 'string' && f.config?.options ? opt(v) : String(v);
    };
    const msg = h('div');
    const submitBtn = h('button', { type: 'button', className: 'ap-btn ap-primary', disabled: !all.ok || frozen, onclick: () => void submit(msg, submitBtn as HTMLButtonElement) }, draft?.editing ? u('saveChanges') : t(def.settings.submitLabel, lang) || u('submit'));
    const rTotal = ev.path.length + 1;
    put(h('div', { className: 'ap-pagehead' }, h('div', { className: 'ap-head' }, h('p', { className: 'ap-step' }, u('step', { n: rTotal, m: rTotal })), daysLeft()),
      h('div', { className: 'ap-progress', role: 'progressbar', 'aria-valuemin': 1, 'aria-valuemax': rTotal, 'aria-valuenow': rTotal, 'aria-label': u('step', { n: rTotal, m: rTotal }) }, h('span', { style: 'width:100%' })),
      stepList(ev.path, ev.path.length), h('h3', { className: 'ap-page-title', tabindex: '-1' }, u('reviewTitle'))),
      ...ev.path.map((pid) => { const p = def.pages.find((x) => x.id === pid)!; return h('section', { className: 'ap-review' }, h('div', { className: 'ap-review-h' }, h('h4', {}, t(p.title, lang)), h('button', { type: 'button', className: 'ap-link', onclick: () => { page = pid; render(); focusTitle(); } }, u('edit'))),
        h('dl', {}, ...p.fields.filter((f) => ev.visibleFields.has(f.id) && (FIELD_TYPES[f.type].input || f.type === 'calculated')).map((f) => h('div', {}, h('dt', {}, t(f.label, lang)), h('dd', {}, show(f, ev.values[f.id])))))); }),
      !all.ok ? banner(`${u('fix')} ${all.errors.map((e) => t(def.pages.flatMap((x) => x.fields).find((x) => x.id === e.field)?.label, lang)).join(', ')}`, 'warn') : null,
      msg, h('div', { className: 'ap-nav' }, h('button', { type: 'button', className: 'ap-btn', onclick: () => { page = ev.path[ev.path.length - 1]; render(); focusTitle(); } }, u('back')), h('span', { className: 'ap-sp' }), status, submitBtn), resumeBox());
  }

  /** Only a reference number from the server means the application was received. */
  async function submit(msg?: HTMLElement, btn?: HTMLButtonElement) {
    if (btn) btn.disabled = true;
    try {
      await save();
      // the same key for every retry of this draft: the server returns the same reference instead of a second application
      const KK = `afcd-apply-key:${draft?.id}`;
      let key = ''; try { key = sessionStorage.getItem(KK) || ''; } catch { /* ignore */ }
      if (!key) { key = (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, ''); try { sessionStorage.setItem(KK, key); } catch { /* ignore */ } }
      let r: { reference?: string; edited?: boolean };
      try { r = await call<{ reference?: string; edited?: boolean }>('POST', '/drafts/me/submit', { idempotencyKey: key }); }
      catch (e) {
        const err = e as Error & { status?: number; details?: { path: string; message: string; messages?: Lang }[] };
        if (err.status === 422 && err.details?.length) {
          // the server found answers to fix: show them on their page
          errors = Object.fromEntries(err.details.map((x) => [x.path.split('.')[1], x.messages ?? { en: x.message }]));
          page = err.details[0].path.split('.')[0]; render(); focusTitle();
          (root.querySelector('.ap-summary .ap-msg') as HTMLElement | null)?.focus();
          return;
        }
        const dup = err.details?.find((x) => x.path === 'duplicate');
        if (dup) throw new Error(t(dup.messages, lang) || dup.message);
        throw e;
      }
      if (!r.reference) throw new Error(u('error'));
      store.set(null); dirty = false; frozen = true; clear();
      const ref = r.reference;
      const copyBtn = h('button', { type: 'button', className: 'ap-copy', 'aria-live': 'polite' }, u('copy'));
      copyBtn.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(ref); copyBtn.textContent = `✓ ${u('copied')}`; copyBtn.classList.add('is-copied'); setTimeout(() => { copyBtn.textContent = u('copy'); copyBtn.classList.remove('is-copied'); }, 2000); }
        catch { /* clipboard blocked: the reference stays selectable */ }
      });
      const tick = h('span', { className: 'ap-done-ico', 'aria-hidden': 'true' });
      tick.innerHTML = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
      // what happens next: received (done) → in review (now) → decision (later)
      const step = (n: number, label: string, sub: string, cls: string) => h('li', { className: cls, ...(cls === 'is-now' ? { 'aria-current': 'step' } : {}) },
        h('span', { className: 'ap-tl-dot', 'aria-hidden': 'true' }, n === 1 ? '✓' : String(n)), h('span', { className: 'ap-tl-t' }, h('b', {}, label), h('small', {}, sub)));
      const mail = embedded.contactEmail ? h('a', { href: `mailto:${embedded.contactEmail}` }, embedded.contactEmail) : null;
      const confirmation = t(def.settings.confirmation, lang);
      put(h('div', { className: 'ap-done', role: 'status' },
        tick,
        h('h3', { tabindex: '-1' }, u(r.edited ? 'changed' : 'done')), h('p', { className: 'ap-done-lead' }, u(r.edited ? 'changedLead' : 'thanks')),
        h('div', { className: 'ap-ref' }, h('span', { className: 'ap-ref-l' }, u('ref')), h('strong', { className: 'ap-ref-v' }, ref), copyBtn),
        h('p', { className: 'ap-help' }, u('keepRef')),
        h('div', { className: 'ap-next-box' }, h('h4', {}, u('next2')),
          h('ol', { className: 'ap-tl' }, step(1, u('tl1'), u('tl1s'), 'is-done'), step(2, u('tl2'), u('tl2s'), 'is-now'), step(3, u('tl3'), u('tl3s'), '')),
          confirmation ? h('p', { className: 'ap-next-note' }, confirmation) : null),
        mail ? h('p', { className: 'ap-help ap-ask' }, `${u('askUs')} `, mail, lang === 'ar' ? '' : '.') : null,
        h('div', { className: 'ap-done-actions' }, h('a', { className: 'ap-btn', href: '#top', 'data-ap-done-exit': '' }, u('backCall')), h('a', { className: 'ap-btn ap-primary', href: 'get-involved.html' }, u('more')))));
      root.querySelector('[data-ap-done-exit]')?.addEventListener('click', (e) => { e.preventDefault(); history.replaceState(null, '', location.pathname + location.search); focusOff(); window.scrollTo({ top: 0 }); });
      window.scrollTo({ top: 0 });
      (root.querySelector('.ap-done h3') as HTMLElement | null)?.focus();
    } catch (e) {
      (msg ?? root).prepend(banner((e as Error).message || u('error'), 'bad'));
      if (btn) btn.disabled = false;
    }
  }

  /** "Finish later": emails a link to this draft, with an optional single reminder before the deadline (never ticked for
   *  them). Offered only while there is time left to send one. */
  function resumeBox(openBox = false) {
    if (frozen || draft?.editing) return null;
    const out = h('p', { className: 'ap-help', role: 'status' });
    const email = h('input', { type: 'email', className: 'ap-input', id: 'ap-resume-email', autocomplete: 'email', maxlength: 160 }) as HTMLInputElement;
    const mine = applicantField(def, 'email'), typed = mine ? answers[mine.id] : undefined;
    if (typeof typed === 'string') email.value = typed.trim();
    const closes = draft?.call.closesAt ? new Date(draft.call.closesAt).getTime() : 0;
    const remind = closes - Date.now() > 48 * 3600_000 ? h('input', { type: 'checkbox', id: 'ap-resume-remind', checked: !!draft?.reminder }) as HTMLInputElement : null;
    const btn = h('button', { type: 'submit', className: 'ap-btn' }, u('send')) as HTMLButtonElement;
    const form = h('form', { className: 'ap-resume-f', novalidate: true }, h('label', { for: 'ap-resume-email', className: 'ap-label' }, u('email')), email, btn,
      remind ? h('label', { className: 'ap-remind' }, remind, h('span', {}, u('remind'))) : null);
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); out.textContent = ''; btn.disabled = true;
      try {
        await save();   // what they just typed must be there when they come back
        await call('POST', '/drafts/me/resume-link', { email: email.value.trim(), ...(remind ? { remind: remind.checked } : {}) });
        if (draft && remind) draft.reminder = remind.checked;
        linkSent = true; out.textContent = u('sent');
      } catch (x) { out.textContent = (x as Error).message; }
      finally { btn.disabled = false; }
    });
    return h('details', { className: `ap-resume${openBox ? ' ap-resume-in' : ''}`, open: openBox && window.matchMedia('(min-width: 768px)').matches }, h('summary', {}, u('laterTitle')), h('p', { className: 'ap-help' }, u('laterText')), form, out);
  }

  void start();
}

/** The Open calls page (/apply): dates in the page's language and "x days left", worked out now, not when the page
 *  was built (it is rebuilt only when a call changes). Without JavaScript the English date stays and the line is empty. */
function openCalls() {
  ocView();
  const left = document.querySelectorAll<HTMLElement>('[data-ap-left]'), dates = document.querySelectorAll<HTMLTimeElement>('time[data-ap-date]');
  if (!left.length && !dates.length) return;
  const l = (document.documentElement.lang || 'en').slice(0, 2);
  const lang: Lng = l === 'fr' || l === 'ar' ? l : 'en';
  const now = new Date();
  for (const el of left) {
    const at = new Date(el.dataset.apLeft || ''); if (Number.isNaN(at.getTime())) continue;
    el.textContent = daysLeftText(at, now, lang);
    if (at.getTime() - now.getTime() < 7 * 86_400_000) el.classList.add('soon');
  }
  if (lang === 'en') return;
  for (const t of dates) {
    const at = new Date(t.dateTime); if (Number.isNaN(at.getTime())) continue;
    const short = t.hasAttribute('data-ap-short');
    try { t.textContent = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-MA' : 'fr-FR', { timeZone: t.dataset.apDate || undefined, ...(short ? { dateStyle: 'medium' } : { dateStyle: 'long', timeStyle: 'short' }) }).format(at); } catch { /* unknown time zone: keep the English date */ }
  }
}

/** The Open calls page: Grid or List (kept in this browser). */
function ocView() {
  const bars = document.querySelectorAll<HTMLElement>('[data-oc-view]'); if (!bars.length) return;
  const set = (v: string) => {
    for (const g of document.querySelectorAll('.oc-grid')) g.classList.toggle('is-list', v === 'list');
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-oc-view] button')) b.setAttribute('aria-pressed', String(b.dataset.v === v));
  };
  let v = 'list'; try { v = localStorage.getItem('afcd-oc-view') === 'grid' ? 'grid' : 'list'; } catch { /* storage off */ }
  set(v);
  for (const bar of bars) {
    bar.hidden = false;
    bar.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-v]'); if (!b) return;
      set(b.dataset.v!); try { localStorage.setItem('afcd-oc-view', b.dataset.v!); } catch { /* storage off */ }
    });
  }
}

/** A call's page: on phones, a bar with the call's title and "Apply now" once the hero's button has scrolled out
 *  of view (never over the form, never in application mode). */
function callPage() {
  const bar = document.querySelector<HTMLElement>('[data-cp-bar]'), cta = document.querySelector('[data-cp-hero-cta]');
  if (!bar || !cta || !('IntersectionObserver' in window)) return;
  let heroGone = false, formIn = false;
  const set = () => { bar.hidden = !heroGone || formIn; };
  new IntersectionObserver(([e]) => { heroGone = !e.isIntersecting && e.boundingClientRect.top < 0; set(); }).observe(cta);
  const form = document.getElementById('apply');
  if (form) new IntersectionObserver(([e]) => { formIn = e.isIntersecting; set(); }).observe(form);
}

function init() { openCalls(); callPage(); boot(); }
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
