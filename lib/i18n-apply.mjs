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
