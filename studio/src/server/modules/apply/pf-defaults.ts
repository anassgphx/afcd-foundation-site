// AFCD Apply → participant follow-up: the forms Studio starts people off with (every question can be changed or removed)
// and the built-in email texts, in the three languages of the applications.
import type { L10n, PFQuestion, PFTiming } from '../../db/schema.ts';

export const KINDS = ['logistics', 'pre', 'session', 'post'] as const;
export type Kind = (typeof KINDS)[number];
export type Lng = 'en' | 'fr' | 'ar';
export const LANGS = ['en', 'fr', 'ar'] as const;
type Q = Omit<PFQuestion, 'id'> & { id?: string };
const l = (en: string, fr: string, ar: string): L10n => ({ en, fr, ar });
const o = (id: string, en: string, fr: string, ar: string) => ({ id, label: l(en, fr, ar) });

/** The logistics question Studio understands: someone who answers "No" is flagged for the team. */
export const COMING = 'coming';

const session: Q[] = [
  { type: 'scale', label: l('How useful was this session?', 'Cette session vous a-t-elle été utile ?', 'ما مدى فائدة هذه الحصة؟'), required: true },
  { type: 'scale', label: l('How clear was the trainer?', 'Le formateur était-il clair ?', 'ما مدى وضوح المدرب؟'), required: true },
  { type: 'long', label: l('What should we improve?', 'Que devrions-nous améliorer ?', 'ما الذي ينبغي أن نحسنه؟') },
];
export const DEFAULTS: Record<Kind, { title: L10n; timing: PFTiming; questions: Q[] }> = {
  logistics: { title: l('Logistics form', 'Formulaire logistique', 'استمارة التنظيم'), timing: { on: 'selected' }, questions: [
    { id: COMING, type: 'yesno', label: l('Will you come?', 'Serez-vous présent(e) ?', 'هل ستحضر؟'), required: true },
    { type: 'text', label: l('Emergency contact (name and phone)', 'Contact en cas d’urgence (nom et téléphone)', 'شخص للاتصال به في حالة الطوارئ (الاسم والهاتف)'), required: true },
    { type: 'choice', label: l('Food', 'Alimentation', 'الطعام'), options: [o('none', 'No restriction', 'Aucune restriction', 'لا قيود'), o('vegetarian', 'Vegetarian', 'Végétarien', 'نباتي'), o('allergy', 'Allergy', 'Allergie', 'حساسية')] },
    { type: 'text', label: l('If you have an allergy or a health need, tell us', 'Si vous avez une allergie ou un besoin de santé, précisez', 'إذا كانت لديك حساسية أو حاجة صحية، فأخبرنا') },
    { type: 'yesno', label: l('Do you need transport?', 'Avez-vous besoin d’un transport ?', 'هل تحتاج إلى وسيلة نقل؟') },
    { type: 'choice', label: l('T-shirt size', 'Taille de T-shirt', 'مقاس القميص'), options: ['S', 'M', 'L', 'XL'].map((x) => o(x.toLowerCase(), x, x, x)) }] },
  pre: { title: l('Pre-evaluation', 'Évaluation avant le programme', 'التقييم القبلي'), timing: { on: 'before', days: 7, time: '09:00' }, questions: [
    { type: 'scale', label: l('How well do you know the subject of this programme?', 'Connaissez-vous bien le sujet de ce programme ?', 'ما مدى معرفتك بموضوع هذا البرنامج؟'), required: true, repeat: true },
    { type: 'scale', label: l('How confident are you to lead a project?', 'Vous sentez-vous capable de mener un projet ?', 'ما مدى ثقتك في قدرتك على قيادة مشروع؟'), required: true, repeat: true },
    { type: 'long', label: l('What do you expect from the programme?', 'Qu’attendez-vous du programme ?', 'ماذا تنتظر من البرنامج؟') }] },
  session: { title: l('New session', 'Nouvelle session', 'حصة جديدة'), timing: { on: 'manual' }, questions: session },
  post: { title: l('Post-evaluation', 'Évaluation après le programme', 'التقييم البعدي'), timing: { on: 'after', days: 0, time: '17:00' }, questions: [
    { type: 'scale', label: l('How satisfied are you with the whole programme?', 'Êtes-vous satisfait(e) de l’ensemble du programme ?', 'ما مدى رضاك عن البرنامج كله؟'), required: true },
    { type: 'long', label: l('What was the best part?', 'Quel a été le meilleur moment ?', 'ما أفضل ما في البرنامج؟') },
    { type: 'long', label: l('What should we improve?', 'Que devrions-nous améliorer ?', 'ما الذي ينبغي أن نحسنه؟') }] },
};
/** The short form before a session, when staff add a session "before and after". */
export const SESSION_BEFORE: Q[] = [
  { type: 'scale', label: l('How well do you know the subject of this session?', 'Connaissez-vous bien le sujet de cette session ?', 'ما مدى معرفتك بموضوع هذه الحصة؟'), required: true, repeat: true },
];

// ---------------------------------------------------------------- emails. {{name}}, {{programme}}, {{form}}
export const EMAIL_VARS = { name: 'The person’s name', programme: 'The call’s title', form: 'The form’s name', contact_email: 'The call’s contact email' } as const;
const e = (subject: string, body: string) => ({ subject, body });
export const EMAILS: Record<Kind | 'reminder', Record<Lng, { subject: string; body: string }>> = {
  logistics: {
    en: e('{{programme}}: please fill in this form', 'Dear {{name}},\n\nSo that we can prepare your participation in “{{programme}}”, please fill in this short form: {{form}}.\n\nIf you have a question, write to {{contact_email}}.'),
    fr: e('{{programme}} : merci de remplir ce formulaire', 'Bonjour {{name}},\n\nPour préparer votre participation à « {{programme}} », merci de remplir ce court formulaire : {{form}}.\n\nPour toute question, écrivez à {{contact_email}}.'),
    ar: e('{{programme}}: يرجى ملء هذه الاستمارة', 'مرحبًا {{name}}،\n\nحتى نحضّر لمشاركتك في «{{programme}}»، يرجى ملء هذه الاستمارة القصيرة: {{form}}.\n\nلأي سؤال، راسلنا على {{contact_email}}.') },
  pre: {
    en: e('{{programme}}: a short form before you come', 'Dear {{name}},\n\n“{{programme}}” starts soon. Before you come, please take a few minutes to tell us where you stand today. There are no right or wrong answers.\n\nIf you have a question, write to {{contact_email}}.'),
    fr: e('{{programme}} : un court formulaire avant votre venue', 'Bonjour {{name}},\n\n« {{programme}} » commence bientôt. Avant votre venue, prenez quelques minutes pour nous dire où vous en êtes aujourd’hui. Il n’y a pas de bonne ou de mauvaise réponse.\n\nPour toute question, écrivez à {{contact_email}}.'),
    ar: e('{{programme}}: استمارة قصيرة قبل حضورك', 'مرحبًا {{name}}،\n\nسيبدأ برنامج «{{programme}}» قريبًا. قبل حضورك، خصص بضع دقائق لتخبرنا أين أنت اليوم. لا توجد إجابات صحيحة أو خاطئة.\n\nلأي سؤال، راسلنا على {{contact_email}}.') },
  session: {
    en: e('How was it? {{form}}', 'Dear {{name}},\n\nPlease tell us about “{{form}}”. It takes about one minute and helps us improve the next sessions.'),
    fr: e('Votre avis : {{form}}', 'Bonjour {{name}},\n\nDonnez-nous votre avis sur « {{form}} ». Cela prend environ une minute et nous aide à améliorer les prochaines sessions.'),
    ar: e('رأيك يهمنا: {{form}}', 'مرحبًا {{name}}،\n\nأخبرنا برأيك في «{{form}}». لن يستغرق ذلك أكثر من دقيقة تقريبًا، ويساعدنا على تحسين الحصص القادمة.') },
  post: {
    en: e('{{programme}}: tell us what changed for you', 'Dear {{name}},\n\nThank you for taking part in “{{programme}}”. Please take a few minutes to tell us what changed for you and what you thought of it.\n\nIf you have a question, write to {{contact_email}}.'),
    fr: e('{{programme}} : dites-nous ce qui a changé pour vous', 'Bonjour {{name}},\n\nMerci d’avoir participé à « {{programme}} ». Prenez quelques minutes pour nous dire ce qui a changé pour vous et ce que vous en avez pensé.\n\nPour toute question, écrivez à {{contact_email}}.'),
    ar: e('{{programme}}: أخبرنا بما تغيّر لديك', 'مرحبًا {{name}}،\n\nشكرًا لمشاركتك في «{{programme}}». خصص بضع دقائق لتخبرنا بما تغيّر لديك وبرأيك في البرنامج.\n\nلأي سؤال، راسلنا على {{contact_email}}.') },
  reminder: {
    en: e('Reminder: {{form}}', 'Dear {{name}},\n\nWe have not received your answers to “{{form}}” ({{programme}}) yet. It only takes a few minutes.\n\nIf you have a question, write to {{contact_email}}.'),
    fr: e('Rappel : {{form}}', 'Bonjour {{name}},\n\nNous n’avons pas encore reçu vos réponses à « {{form}} » ({{programme}}). Cela ne prend que quelques minutes.\n\nPour toute question, écrivez à {{contact_email}}.'),
    ar: e('تذكير: {{form}}', 'مرحبًا {{name}}،\n\nلم نتوصل بعد بإجاباتك عن «{{form}}» ({{programme}}). لن يستغرق ذلك سوى بضع دقائق.\n\nلأي سؤال، راسلنا على {{contact_email}}.') },
};
export const BUTTON: Record<Lng, string> = { en: 'Open the form', fr: 'Ouvrir le formulaire', ar: 'فتح الاستمارة' };
/** Added to the "you are selected" email when a form is sent at that moment. */
export const IN_DECISION: Record<Lng, string> = {
  en: 'Next step: please fill in “{{form}}” with the button below.', fr: 'Prochaine étape : merci de remplir « {{form}} » avec le bouton ci-dessous.', ar: 'الخطوة التالية: يرجى ملء «{{form}}» بالزر أدناه.',
};
