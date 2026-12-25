// French and Arabic for the fixed wording of the "Open calls" page (apply.html, written by Studio's Apply module).
// lib/i18n.mjs uses these only where the site's translations (src/i18n/<lang>.json, managed in Studio → Translations)
// have no entry of their own: a translation set in Studio always wins. Keys are the English segments exactly as the
// page shows them (tests/apply-listing.test.ts checks that each one is used and the French and Arabic pages have no
// English wording left). Call titles, summaries and places are the editor's text and are translated in Studio.
export const APPLY_STRINGS = {
  fr: {
    'Home': 'Accueil', 'Breadcrumb': 'Fil d’Ariane', 'Get Involved': 'S’engager',
    'Open calls · Apply · AFCD Foundation': 'Appels ouverts · Postuler · AFCD Foundation',
    'Calls for applications from the AFCD Foundation in Morocco: programmes, trainings and opportunities you can apply to now.':
      'Appels à candidatures de l’AFCD Foundation au Maroc : programmes, formations et opportunités auxquels vous pouvez postuler dès maintenant.',
    'Open calls': 'Appels ouverts',
    'Calls for applications': 'Appels à candidatures',
    'Programmes, trainings and opportunities you can apply to now. Read the call, check who can apply, then apply online.':
      'Programmes, formations et opportunités auxquels vous pouvez postuler dès maintenant. Lisez l’appel, vérifiez qui peut postuler, puis postulez en ligne.',
    'Open now': 'Ouverts maintenant',
    'Coming soon': 'Bientôt',
    'Open': 'Ouvert',
    'Paused': 'En pause',
    'Opening soon': 'Ouverture prochaine',
    'Deadline': 'Date limite',
    'Opens': 'Ouverture',
    'Format': 'Format',
    'In person': 'En présentiel',
    'Online': 'En ligne',
    'In person and online': 'En présentiel et en ligne',
    'Apply now': 'Postuler',
    'View the call': 'Voir l’appel',
    'Read the call': 'Lire l’appel',
    'Grid': 'Grille',
    'List': 'Liste',
    'Places': 'Places',
    'No call is open right now': 'Aucun appel n’est ouvert pour le moment',
    'New calls for applications are announced in our newsletter first. Sign up and we will tell you when the next one opens.':
      'Les nouveaux appels à candidatures sont d’abord annoncés dans notre lettre d’information. Inscrivez-vous et nous vous préviendrons à l’ouverture du prochain.',
    'Get the newsletter': 'Recevoir la lettre d’information',
    'See other opportunities': 'Voir les autres opportunités',
    'Youth programme': 'Programme jeunesse', 'Fellowship': 'Bourse de leadership', 'Training': 'Formation', 'Volunteering': 'Bénévolat',
    'Recruitment': 'Recrutement', 'Grant': 'Subvention', 'Start-up / incubation': 'Start-up / incubation', 'Event participation': 'Participation à un événement',
    'Call for experts': 'Appel à experts', 'Organisations': 'Organisations', 'Other': 'Autre',
  },
  ar: {
    'Home': 'الرئيسية', 'Breadcrumb': 'مسار التنقل', 'Get Involved': 'شارك معنا',
    'Open calls · Apply · AFCD Foundation': 'دعوات مفتوحة · قدّم الآن · AFCD Foundation',
    'Calls for applications from the AFCD Foundation in Morocco: programmes, trainings and opportunities you can apply to now.':
      'دعوات الترشح من مؤسسة AFCD بالمغرب: برامج وتكوينات وفرص يمكنك التقدم إليها الآن.',
    'Open calls': 'دعوات مفتوحة',
    'Calls for applications': 'دعوات الترشح',
    'Programmes, trainings and opportunities you can apply to now. Read the call, check who can apply, then apply online.':
      'برامج وتكوينات وفرص يمكنك التقدم إليها الآن. اقرأ الدعوة، وتحقق من شروط الترشح، ثم قدّم طلبك عبر الإنترنت.',
    'Open now': 'مفتوحة الآن',
    'Coming soon': 'قريبًا',
    'Open': 'مفتوحة',
    'Paused': 'متوقفة مؤقتًا',
    'Opening soon': 'تُفتح قريبًا',
    'Deadline': 'آخر أجل',
    'Opens': 'تاريخ الفتح',
    'Format': 'الصيغة',
    'In person': 'حضوريًا',
    'Online': 'عبر الإنترنت',
    'In person and online': 'حضوريًا وعبر الإنترنت',
    'Apply now': 'قدّم الآن',
    'View the call': 'اطّلع على الدعوة',
    'Read the call': 'اقرأ الدعوة',
    'Grid': 'شبكة',
    'List': 'قائمة',
    'Places': 'عدد المقاعد',
    'No call is open right now': 'لا توجد دعوة مفتوحة حاليًا',
    'New calls for applications are announced in our newsletter first. Sign up and we will tell you when the next one opens.':
      'نعلن عن دعوات الترشح الجديدة أولًا في نشرتنا الإخبارية. اشترك وسنخبرك عند فتح الدعوة القادمة.',
    'Get the newsletter': 'اشترك في النشرة الإخبارية',
    'See other opportunities': 'اطّلع على فرص أخرى',
    'Youth programme': 'برنامج للشباب', 'Fellowship': 'زمالة', 'Training': 'تكوين', 'Volunteering': 'تطوع',
    'Recruitment': 'توظيف', 'Grant': 'منحة', 'Start-up / incubation': 'مقاولة ناشئة / احتضان', 'Event participation': 'مشاركة في حدث',
    'Call for experts': 'دعوة للخبراء', 'Organisations': 'منظمات', 'Other': 'أخرى',
  },
};

// The popup announcing an open call on every page (src/partials/announce.html, written by Studio's Apply module):
// its fixed wording in French and Arabic, used on every page where the site's translations have no entry of their own.
// the popup's call-type line reuses the Apply list's wording for the types (not the generic "Other", which it does not show)
const TYPE_KEYS = ['Youth programme', 'Fellowship', 'Training', 'Volunteering', 'Recruitment', 'Grant', 'Start-up / incubation', 'Event participation', 'Call for experts', 'Organisations'];
const typeWords = (lang) => Object.fromEntries(TYPE_KEYS.map((k) => [k, APPLY_STRINGS[lang][k]]));
export const ANNOUNCE_STRINGS = {
  fr: {
    ...typeWords('fr'),
    'Call for applications': 'Appel à candidatures',
    'Deadline': 'Date limite',
    'Apply now': 'Postuler',
    'See all open calls': 'Voir tous les appels ouverts',
    'Close': 'Fermer',
  },
  ar: {
    ...typeWords('ar'),
    'Call for applications': 'دعوة لتقديم الطلبات',
    'Deadline': 'آخر أجل',
    'Apply now': 'قدّم الآن',
    'See all open calls': 'عرض جميع الدعوات المفتوحة',
    'Close': 'إغلاق',
  },
};

// A call's own page (apply-<slug>.html, written by Studio's Apply module): its fixed wording in French and Arabic, used on
// call pages where the site's translations have no entry of their own. The call's title, summary, description and
// criteria are the editor's text. Dates and "x days left" are put in the page's language by assets/apply.js.
const pick = (lang, keys) => Object.fromEntries(keys.map((k) => [k, APPLY_STRINGS[lang][k]]));
const SHARED = ['Home', 'Breadcrumb', 'Get Involved', 'Open calls', 'Open', 'Paused', 'Opening soon', 'Deadline', 'Format', 'In person', 'Online', 'In person and online', 'Places', 'Apply now'];
export const CALL_PAGE_STRINGS = {
  fr: {
    ...typeWords('fr'), ...pick('fr', SHARED),
    'Call for applications': 'Appel à candidatures',
    'Closed': 'Clos',
    'Morocco time': 'heure du Maroc',
    'Language': 'Langue',
    'English': 'Anglais', 'French': 'Français', 'Arabic': 'Arabe', 'Several languages': 'Plusieurs langues',
    'About this call': 'À propos de cet appel',
    'Who can apply': 'Qui peut postuler',
    'Key dates': 'Dates clés',
    'Applications open': 'Ouverture des candidatures',
    'Application deadline': 'Date limite de candidature',
    'Data and terms': 'Données et conditions',
    'How we use your data': 'Comment nous utilisons vos données',
    'Terms of participation': 'Conditions de participation',
    'Questions?': 'Des questions ?',
    'Reference': 'Référence',
    'Apply': 'Postuler',
    'AFCD Foundation': 'AFCD Foundation',
    'Call details': 'Détails de l’appel',
    'The application form needs JavaScript. Write to us:': 'Le formulaire de candidature nécessite JavaScript. Écrivez-nous :',
    'Loading the application form…': 'Chargement du formulaire de candidature…',
    'Privacy Policy': 'Politique de confidentialité',
    'Terms &amp; Conditions': 'Conditions générales',
    'Applications are paused for a moment. Drafts are kept; please come back later.': 'Les candidatures sont momentanément suspendues. Les brouillons sont conservés ; revenez plus tard.',
    'Applications are not open yet.': 'Les candidatures ne sont pas encore ouvertes.',
    'Applications for this call are closed. Thank you to everyone who applied.': 'Les candidatures pour cet appel sont closes. Merci à toutes les personnes qui ont postulé.',
  },
  ar: {
    ...typeWords('ar'), ...pick('ar', SHARED),
    'Call for applications': 'دعوة لتقديم الطلبات',
    'Closed': 'مغلقة',
    'Morocco time': 'بتوقيت المغرب',
    'Language': 'اللغة',
    'English': 'الإنجليزية', 'French': 'الفرنسية', 'Arabic': 'العربية', 'Several languages': 'عدة لغات',
    'About this call': 'حول هذه الدعوة',
    'Who can apply': 'من يمكنه التقدم',
    'Key dates': 'تواريخ مهمة',
    'Applications open': 'فتح باب الترشح',
    'Application deadline': 'آخر أجل للترشح',
    'Data and terms': 'البيانات والشروط',
    'How we use your data': 'كيف نستخدم بياناتك',
    'Terms of participation': 'شروط المشاركة',
    'Questions?': 'لديك أسئلة؟',
    'Reference': 'المرجع',
    'Apply': 'التقديم',
    'AFCD Foundation': 'AFCD Foundation',
    'Call details': 'تفاصيل الدعوة',
    'The application form needs JavaScript. Write to us:': 'يتطلب نموذج الترشح تفعيل JavaScript. راسلنا على:',
    'Loading the application form…': 'جارٍ تحميل نموذج الترشح…',
    'Privacy Policy': 'سياسة الخصوصية',
    'Terms &amp; Conditions': 'الشروط والأحكام',
    'Applications are paused for a moment. Drafts are kept; please come back later.': 'تم إيقاف استقبال الطلبات مؤقتًا. تُحفظ المسودات؛ يُرجى العودة لاحقًا.',
    'Applications are not open yet.': 'لم يُفتح باب الترشح بعد.',
    'Applications for this call are closed. Thank you to everyone who applied.': 'تم إغلاق باب الترشح لهذه الدعوة. شكرًا لكل من تقدّم بطلبه.',
  },
};

// The Get Involved page sends people to the Open calls page and shares its wording (src/content.py involved()), so it
// uses the same French and Arabic, again only where the site's translations have no entry of their own.
const INVOLVED_KEYS = ['Calls for applications from the AFCD Foundation in Morocco: programmes, trainings and opportunities you can apply to now.',
  'Programmes, trainings and opportunities you can apply to now. Read the call, check who can apply, then apply online.'];
export const INVOLVED_STRINGS = { fr: pick('fr', INVOLVED_KEYS), ar: pick('ar', INVOLVED_KEYS) };

// The top bar's "Open calls" button while no call is open (lib/topbar.mjs): on every page, so on every page's dictionary.
export const TOPBAR_STRINGS = { fr: pick('fr', ['Calls for applications', 'Opening soon']), ar: pick('ar', ['Calls for applications', 'Opening soon']) };
