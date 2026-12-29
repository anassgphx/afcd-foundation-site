// AFCD Apply communications: email to applicants through Studio's SMTP (inbox/mail.ts deliver + the branded compose),
// always through a queue. One email per applicant (never a shared recipient list), a unique key per purpose so nothing
// is queued twice, retries with backoff, delivery status kept on each message. Texts hold the light markup of
// settings/email-markup.ts (links, buttons, pictures) with a fixed list of {{variables}}; values are filled in as
// text and escaped by compose() when the HTML version is built.
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyCalls, applyDecisions, applyMailRules, applyMessageBatches, applyMessages, applyMessageTemplates, applySubmissionEvents, applySubmissions, applyThreads, media, users, type MessageVariant } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { deliver, mailSettings, mailPaused, MailServerDown } from '../inbox/mail.ts';
import { STATUS_BUTTON, statusUrl } from './status.ts';
import { compose } from '../settings/email-layout.ts';
import { within } from './access.ts';
import { checkFormButtons, formChoices, inDecisionEmail, ownFormLinks } from './pforms.ts';
import { literal, plain, refs } from '../settings/email-markup.ts';
import { design as loadDesign, senderVars } from '../settings/templates.ts';
import { emailJpeg, imgUrl } from '../mailing/images.ts';
import { answerButtons, answerClosed, answerUrl, fits, isQuestion, QUESTION, type Audience, type Question } from './comms-shared.ts';
import { mailExtras } from './comms-files.ts';
import { brakes, inHours, nextAllowed, type Brakes } from './brakes.ts';

type Me = NonNullable<Actor>;
type Lang = 'en' | 'fr' | 'ar';
type Sub = typeof applySubmissions.$inferSelect;
type Call = typeof applyCalls.$inferSelect;
const uuid = z.string().uuid();

export const VARIABLES: Record<string, string> = {
  applicant_name: 'The applicant’s name', call_title: 'The call’s title', reference: 'The application reference', contact_email: 'The call’s contact email', submitted_date: 'The date the application was submitted',
};
export const KEYS = ['receipt', 'stage_eligibility_review', 'missing_documents', 'stage_under_evaluation', 'stage_shortlisted', 'stage_interview', 'reminder', 'stage_withdrawn',
  'decision_selected', 'decision_waitlisted', 'decision_not_selected', 'participant_info', 'participant_change', 'participant_reminder', 'participant_thanks'] as const;
export type Key = (typeof KEYS)[number];
/** The follow-up to people who started and did not submit (followups.ts). Its text is edited with the others, but it is
 *  not one of KEYS: those are for applications, and this one needs a personal link only followups.ts can make. */
export const UNFINISHED = 'unfinished';
/** The event check-in emails to selected participants and approved guests (checkin.ts): like the follow-up, they carry a
 *  personal link only checkin.ts can make, so they are not KEYS either. */
export const CHECKIN_INVITE = 'checkin_invite', CHECKIN_REMINDER = 'checkin_reminder';
/** To the lead of a team application: a private link to add the team members' missing emails (team.ts). */
export const TEAM_EMAILS = 'team_emails';
type LinkKey = typeof UNFINISHED | typeof CHECKIN_INVITE | typeof CHECKIN_REMINDER | typeof TEAM_EMAILS;
export type TextKey = Key | LinkKey;
const TEXT_KEYS: readonly TextKey[] = [UNFINISHED, ...KEYS, CHECKIN_INVITE, CHECKIN_REMINDER, TEAM_EMAILS];
const isTextKey = (k: string): k is TextKey => (TEXT_KEYS as readonly string[]).includes(k);
export const UNFINISHED_VARIABLES: Record<string, string> = {
  applicant_name: 'The person’s name, as they typed it', call_title: VARIABLES.call_title, deadline: 'The call’s deadline', contact_email: VARIABLES.contact_email, continue_link: 'Their personal link (message only)',
};
export const CHECKIN_VARIABLES: Record<string, string> = {
  applicant_name: 'The person’s name', call_title: VARIABLES.call_title, event_date: 'The event’s date', event_time: 'The event’s start time', venue: 'The hotel or venue',
  address: 'The venue’s address', contact_email: VARIABLES.contact_email, checkin_link: 'Their personal check-in link (message only)',
  checkin_how: 'How they check in on the day: the venue’s QR code, or their own (follows the event’s settings)',
};
export const TEAM_VARIABLES: Record<string, string> = {
  applicant_name: 'The lead’s name', call_title: VARIABLES.call_title, reference: 'The application reference', missing: 'How many team members have no email',
  contact_email: VARIABLES.contact_email, team_link: 'Their private link to add the emails (message only)',
};
/** Emails with a personal link: a title and a button besides subject and message, and the link kept out of the subject. */
export const LINK_KEYS: Record<LinkKey, { variables: Record<string, string>; link: string }> = {
  unfinished: { variables: UNFINISHED_VARIABLES, link: 'continue_link' },
  checkin_invite: { variables: CHECKIN_VARIABLES, link: 'checkin_link' },
  checkin_reminder: { variables: CHECKIN_VARIABLES, link: 'checkin_link' },
  team_emails: { variables: TEAM_VARIABLES, link: 'team_link' },
};
const linkKey = (k: TextKey): k is LinkKey => k in LINK_KEYS;
export const KEY_LABEL: Record<TextKey, string> = {
  unfinished: 'Follow-up to unfinished applications', checkin_invite: 'Event check-in email', checkin_reminder: 'Event check-in reminder', team_emails: 'Team members’ emails (to the lead)',
  receipt: 'Application received', stage_eligibility_review: 'Eligibility check started', missing_documents: 'Missing documents or information', stage_under_evaluation: 'Application in review', stage_shortlisted: 'Shortlisted',
  stage_interview: 'Invitation to interview', reminder: 'Reminder', stage_withdrawn: 'Withdrawal confirmed',
  decision_selected: 'Decision: selected', decision_waitlisted: 'Decision: waitlisted', decision_not_selected: 'Decision: not selected',
  participant_info: 'Practical information', participant_change: 'Change of date, time or place', participant_reminder: 'Reminder to participants', participant_thanks: 'Thank you for taking part',
};
/** Where each template belongs in the applicant's journey (the editor groups them this way). */
export const KEY_GROUP: Record<TextKey, 'unfinished' | 'received' | 'review' | 'decision' | 'participants' | 'event'> = {
  unfinished: 'unfinished', checkin_invite: 'event', checkin_reminder: 'event', team_emails: 'received',
  receipt: 'received', stage_eligibility_review: 'review', missing_documents: 'review', stage_under_evaluation: 'review', stage_shortlisted: 'review', stage_interview: 'review', reminder: 'review', stage_withdrawn: 'review',
  decision_selected: 'decision', decision_waitlisted: 'decision', decision_not_selected: 'decision',
  participant_info: 'participants', participant_change: 'participants', participant_reminder: 'participants', participant_thanks: 'participants',
};
/** Stage emails: the application status each one is written for. It can only be sent to applications at that stage. */
export const STAGE_KEYS = { stage_eligibility_review: 'eligibility_review', stage_under_evaluation: 'under_evaluation', stage_shortlisted: 'shortlisted', stage_interview: 'interview', stage_withdrawn: 'withdrawn' } as const;
type StageKey = keyof typeof STAGE_KEYS;

const V = (subject: string, body: string): MessageVariant => ({ subject, body });
export const BUILT_IN: Record<TextKey, Record<Lang, MessageVariant>> = {
  unfinished: {
    en: { subject: 'Finish your application: {{call_title}}', heading: 'Finish your application', button: 'Continue my application',
      body: 'You started an application for “{{call_title}}” but have not submitted it yet. Your answers are saved.\n\nDeadline: {{deadline}}.\n\nThe button opens your application where you left off. The link is personal and works once, so please do not forward this email.\n\nIf you no longer wish to apply, you can ignore this email. We will not send another reminder like this one.\n\nIf the button does not work, copy this address into your browser:\n{{continue_link}}' },
    fr: { subject: 'Terminez votre candidature : {{call_title}}', heading: 'Terminez votre candidature', button: 'Continuer ma candidature',
      body: 'Vous avez commencé une candidature à « {{call_title}} », mais vous ne l’avez pas encore envoyée. Vos réponses sont enregistrées.\n\nDate limite : {{deadline}}.\n\nLe bouton ouvre votre candidature là où vous vous êtes arrêté(e). Le lien est personnel et valable une seule fois : merci de ne pas transférer cet e-mail.\n\nSi vous ne souhaitez plus postuler, vous pouvez ignorer cet e-mail. Nous ne vous enverrons pas d’autre rappel de ce type.\n\nSi le bouton ne fonctionne pas, copiez cette adresse dans votre navigateur :\n{{continue_link}}' },
    ar: { subject: 'أكمل طلبك: {{call_title}}', heading: 'أكمل طلبك', button: 'متابعة طلبي',
      body: 'بدأت طلبًا إلى «{{call_title}}» ولم ترسله بعد. إجاباتك محفوظة.\n\nآخر أجل: {{deadline}}.\n\nيفتح الزر طلبك من حيث توقفت. الرابط شخصي وصالح مرة واحدة، لذا يرجى عدم إعادة توجيه هذه الرسالة.\n\nإذا لم تعد ترغب في التقديم، يمكنك تجاهل هذه الرسالة. لن نرسل إليك تذكيرًا آخر من هذا النوع.\n\nإذا لم يعمل الزر، انسخ هذا العنوان في متصفحك:\n{{continue_link}}' },
  },
  checkin_invite: {
    en: { subject: 'Check in for {{call_title}}: {{event_date}}', heading: 'See you soon', button: 'Confirm my attendance',
      body: 'Dear {{applicant_name}},\n\nWe look forward to welcoming you to “{{call_title}}”.\n\nDate: {{event_date}}\nTime: {{event_time}}\nVenue: {{venue}}\nAddress: {{address}}\n\nPlease confirm now whether you are coming, using the button below. It takes a few seconds.\n\n{{checkin_how}}\n\nThis link is personal: please do not forward this email. If you have a question, write to {{contact_email}}.\n\nIf the button does not work, copy this address into your browser:\n{{checkin_link}}' },
    fr: { subject: 'Enregistrement pour {{call_title}} : {{event_date}}', heading: 'À très bientôt', button: 'Confirmer ma présence',
      body: 'Bonjour {{applicant_name}},\n\nNous avons hâte de vous accueillir à « {{call_title}} ».\n\nDate : {{event_date}}\nHeure : {{event_time}}\nLieu : {{venue}}\nAdresse : {{address}}\n\nMerci de confirmer dès maintenant votre présence avec le bouton ci-dessous. Cela ne prend que quelques secondes.\n\n{{checkin_how}}\n\nCe lien est personnel : merci de ne pas transférer cet e-mail. Pour toute question, écrivez à {{contact_email}}.\n\nSi le bouton ne fonctionne pas, copiez cette adresse dans votre navigateur :\n{{checkin_link}}' },
    ar: { subject: 'تسجيل الحضور في {{call_title}}: {{event_date}}', heading: 'نراك قريبًا', button: 'أكّد حضوري',
      body: 'مرحبًا {{applicant_name}}،\n\nيسعدنا استقبالك في «{{call_title}}».\n\nالتاريخ: {{event_date}}\nالوقت: {{event_time}}\nالمكان: {{venue}}\nالعنوان: {{address}}\n\nيرجى تأكيد حضورك الآن بالضغط على الزر أدناه. لن يستغرق ذلك سوى ثوانٍ.\n\n{{checkin_how}}\n\nهذا الرابط شخصي: يرجى عدم إعادة توجيه هذه الرسالة. لأي سؤال، راسلنا على {{contact_email}}.\n\nإذا لم يعمل الزر، انسخ هذا العنوان في متصفحك:\n{{checkin_link}}' },
  },
  team_emails: {
    en: { subject: 'Your team’s emails for {{call_title}}', heading: 'Add your team members’ emails', button: 'Add the emails',
      body: 'Dear {{applicant_name}},\n\nThank you for applying to “{{call_title}}” as a team (reference {{reference}}). We do not have an email address for {{missing}} of your team members, so we cannot write to them.\n\nThe button opens a short page where you can add them. The link is private: please do not share it.\n\nIf the button does not work, copy this address into your browser:\n{{team_link}}\n\nQuestions: {{contact_email}}' },
    fr: { subject: 'Les e-mails de votre équipe pour {{call_title}}', heading: 'Ajoutez les e-mails de votre équipe', button: 'Ajouter les e-mails',
      body: 'Bonjour {{applicant_name}},\n\nMerci pour votre candidature en équipe à « {{call_title}} » (référence {{reference}}). Il nous manque l’adresse e-mail de {{missing}} membre(s) de votre équipe : nous ne pouvons pas leur écrire.\n\nLe bouton ouvre une courte page pour les ajouter. Le lien est personnel : merci de ne pas le partager.\n\nSi le bouton ne fonctionne pas, copiez cette adresse dans votre navigateur :\n{{team_link}}\n\nQuestions : {{contact_email}}' },
    ar: { subject: 'عناوين البريد الإلكتروني لفريقك في {{call_title}}', heading: 'أضف بريد أعضاء فريقك', button: 'أضف العناوين',
      body: 'مرحبًا {{applicant_name}}،\n\nشكرًا على ترشحكم كفريق في «{{call_title}}» (المرجع {{reference}}). ليس لدينا عنوان بريد إلكتروني لـ {{missing}} من أعضاء فريقك، لذا لا يمكننا مراسلتهم.\n\nيفتح الزر صفحة قصيرة لإضافتها. الرابط خاص: يرجى عدم مشاركته.\n\nإذا لم يعمل الزر، انسخ هذا العنوان في متصفحك:\n{{team_link}}\n\nللأسئلة: {{contact_email}}' },
  },
  checkin_reminder: {
    en: { subject: 'Reminder: please confirm for {{call_title}}', heading: 'Are you coming?', button: 'Confirm my attendance',
      body: 'Dear {{applicant_name}},\n\nWe have not yet received your answer for “{{call_title}}” on {{event_date}} at {{event_time}}, at {{venue}}.\n\nPlease tell us whether you are coming, using the button below, so we can prepare your welcome.\n\n{{checkin_how}}\n\nIf you have a question, write to {{contact_email}}.\n\nIf the button does not work, copy this address into your browser:\n{{checkin_link}}' },
    fr: { subject: 'Rappel : merci de confirmer pour {{call_title}}', heading: 'Serez-vous présent(e) ?', button: 'Confirmer ma présence',
      body: 'Bonjour {{applicant_name}},\n\nNous n’avons pas encore reçu votre réponse pour « {{call_title}} », le {{event_date}} à {{event_time}}, à {{venue}}.\n\nMerci de nous dire si vous serez présent(e), avec le bouton ci-dessous, afin que nous préparions votre accueil.\n\n{{checkin_how}}\n\nPour toute question, écrivez à {{contact_email}}.\n\nSi le bouton ne fonctionne pas, copiez cette adresse dans votre navigateur :\n{{checkin_link}}' },
    ar: { subject: 'تذكير: يرجى تأكيد حضورك في {{call_title}}', heading: 'هل ستحضر؟', button: 'أكّد حضوري',
      body: 'مرحبًا {{applicant_name}}،\n\nلم نتوصل بعد بردك بخصوص «{{call_title}}» يوم {{event_date}} على الساعة {{event_time}} في {{venue}}.\n\nيرجى إخبارنا بحضورك بالضغط على الزر أدناه، حتى نستعد لاستقبالك.\n\n{{checkin_how}}\n\nلأي سؤال، راسلنا على {{contact_email}}.\n\nإذا لم يعمل الزر، انسخ هذا العنوان في متصفحك:\n{{checkin_link}}' },
  },
  receipt: {
    en: V('We received your application: {{call_title}}', 'Dear {{applicant_name}},\n\nThank you for applying to “{{call_title}}”. We received your application on {{submitted_date}}.\n\nYour reference is {{reference}}. Please keep it for any question about your application.\n\nWe will contact you by email once the selection is complete. If you have a question, write to {{contact_email}}.'),
    fr: V('Nous avons reçu votre candidature : {{call_title}}', 'Bonjour {{applicant_name}},\n\nMerci d’avoir postulé à « {{call_title}} ». Nous avons reçu votre candidature le {{submitted_date}}.\n\nVotre référence est {{reference}}. Conservez-la pour toute question sur votre candidature.\n\nNous vous contacterons par e-mail à la fin de la sélection. Pour toute question, écrivez à {{contact_email}}.'),
    ar: V('توصلنا بطلبك: {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nشكرًا لتقديم طلبك في «{{call_title}}». توصلنا بطلبك بتاريخ {{submitted_date}}.\n\nرقمك المرجعي هو {{reference}}. يرجى الاحتفاظ به لأي استفسار حول طلبك.\n\nسنتواصل معك عبر البريد الإلكتروني بعد انتهاء الانتقاء. لأي سؤال، راسلنا على {{contact_email}}.'),
  },
  stage_eligibility_review: {
    en: V('Your application to {{call_title}} is being checked', 'Dear {{applicant_name}},\n\nWe are now checking that your application to “{{call_title}}” (reference {{reference}}) meets the conditions of the call.\n\nThere is nothing you need to do for now. If we need more information, we will write to you.\n\nIf you have a question, write to {{contact_email}}.'),
    fr: V('Votre candidature à {{call_title}} est en cours de vérification', 'Bonjour {{applicant_name}},\n\nNous vérifions actuellement que votre candidature à « {{call_title}} » (référence {{reference}}) répond aux conditions de l’appel.\n\nVous n’avez rien à faire pour le moment. Si nous avons besoin d’informations complémentaires, nous vous écrirons.\n\nPour toute question, écrivez à {{contact_email}}.'),
    ar: V('طلبك في {{call_title}} قيد التحقق', 'مرحبًا {{applicant_name}}،\n\nنقوم حاليًا بالتحقق من استيفاء طلبك في «{{call_title}}» (المرجع {{reference}}) لشروط الدعوة.\n\nلا يلزمك القيام بأي شيء في الوقت الحالي. إذا احتجنا إلى معلومات إضافية، سنراسلك.\n\nلأي سؤال، راسلنا على {{contact_email}}.'),
  },
  missing_documents: {
    en: V('Information needed for your application to {{call_title}}', 'Dear {{applicant_name}},\n\nThank you for your application to “{{call_title}}” (reference {{reference}}). To continue reviewing it, we need the following from you:\n\n[List the missing documents or information]\n\nPlease reply to this email with them, or write to {{contact_email}}, quoting your reference.'),
    fr: V('Informations nécessaires pour votre candidature à {{call_title}}', 'Bonjour {{applicant_name}},\n\nMerci pour votre candidature à « {{call_title}} » (référence {{reference}}). Pour poursuivre son examen, nous avons besoin des éléments suivants :\n\n[Indiquez les documents ou informations manquants]\n\nMerci de répondre à cet e-mail en les joignant, ou d’écrire à {{contact_email}} en rappelant votre référence.'),
    ar: V('معلومات مطلوبة لطلبك في {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nشكرًا لتقديم طلبك في «{{call_title}}» (المرجع {{reference}}). لمواصلة دراسته، نحتاج منك ما يلي:\n\n[اذكر الوثائق أو المعلومات الناقصة]\n\nيرجى الرد على هذه الرسالة بإرفاقها، أو مراسلتنا على {{contact_email}} مع ذكر رقمك المرجعي.'),
  },
  stage_under_evaluation: {
    en: V('Your application to {{call_title}} is in review', 'Dear {{applicant_name}},\n\nGood news: your application to “{{call_title}}” (reference {{reference}}) has passed the first check and is now being reviewed by our team.\n\nWe will let you know the result by email. If you have a question, write to {{contact_email}}.'),
    fr: V('Votre candidature à {{call_title}} est en cours d’examen', 'Bonjour {{applicant_name}},\n\nBonne nouvelle : votre candidature à « {{call_title}} » (référence {{reference}}) a passé la première vérification et est maintenant examinée par notre équipe.\n\nNous vous communiquerons le résultat par e-mail. Pour toute question, écrivez à {{contact_email}}.'),
    ar: V('طلبك في {{call_title}} قيد الدراسة', 'مرحبًا {{applicant_name}}،\n\nخبر سار: اجتاز طلبك في «{{call_title}}» (المرجع {{reference}}) التحقق الأولي، وهو الآن قيد الدراسة من طرف فريقنا.\n\nسنخبرك بالنتيجة عبر البريد الإلكتروني. لأي سؤال، راسلنا على {{contact_email}}.'),
  },
  stage_shortlisted: {
    en: V('You are shortlisted: {{call_title}}', 'Dear {{applicant_name}},\n\nWe are pleased to tell you that your application to “{{call_title}}” (reference {{reference}}) has been shortlisted.\n\nThis is not yet a final decision. We will write to you soon with the next step. If you have a question, write to {{contact_email}}.'),
    fr: V('Vous êtes présélectionné(e) : {{call_title}}', 'Bonjour {{applicant_name}},\n\nNous avons le plaisir de vous annoncer que votre candidature à « {{call_title}} » (référence {{reference}}) a été présélectionnée.\n\nIl ne s’agit pas encore d’une décision finale. Nous vous écrirons bientôt pour la prochaine étape. Pour toute question, écrivez à {{contact_email}}.'),
    ar: V('تم اختيارك في اللائحة الأولية: {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nيسعدنا إخبارك بأن طلبك في «{{call_title}}» (المرجع {{reference}}) ضمن اللائحة الأولية للمرشحين.\n\nهذا ليس قرارًا نهائيًا بعد. سنراسلك قريبًا بالخطوة التالية. لأي سؤال، راسلنا على {{contact_email}}.'),
  },
  stage_interview: {
    en: V('Invitation to an interview: {{call_title}}', 'Dear {{applicant_name}},\n\nThank you for your application to “{{call_title}}” (reference {{reference}}). We would like to meet you for a short interview.\n\nWe will contact you shortly to agree on the date, time and place. If you have a question or a constraint, write to {{contact_email}}.'),
    fr: V('Invitation à un entretien : {{call_title}}', 'Bonjour {{applicant_name}},\n\nMerci pour votre candidature à « {{call_title}} » (référence {{reference}}). Nous souhaitons vous rencontrer pour un court entretien.\n\nNous vous contacterons très prochainement pour convenir de la date, de l’heure et du lieu. Pour toute question ou contrainte, écrivez à {{contact_email}}.'),
    ar: V('دعوة إلى مقابلة: {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nشكرًا لتقديم طلبك في «{{call_title}}» (المرجع {{reference}}). نود لقاءك في مقابلة قصيرة.\n\nسنتواصل معك قريبًا للاتفاق على التاريخ والساعة والمكان. لأي سؤال أو مانع، راسلنا على {{contact_email}}.'),
  },
  reminder: {
    en: V('Reminder: {{call_title}}', 'Dear {{applicant_name}},\n\nThis is a reminder about your application to “{{call_title}}” (reference {{reference}}):\n\n[What the reminder is about: the date, time and place, or what to send and by when]\n\nIf you cannot make it or have a question, write to {{contact_email}}, quoting your reference.'),
    fr: V('Rappel : {{call_title}}', 'Bonjour {{applicant_name}},\n\nCeci est un rappel concernant votre candidature à « {{call_title}} » (référence {{reference}}) :\n\n[L’objet du rappel : la date, l’heure et le lieu, ou ce qu’il faut envoyer et avant quand]\n\nSi vous ne pouvez pas être présent(e) ou pour toute question, écrivez à {{contact_email}} en rappelant votre référence.'),
    ar: V('تذكير: {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nهذا تذكير بخصوص طلبك في «{{call_title}}» (المرجع {{reference}}):\n\n[موضوع التذكير: التاريخ والوقت والمكان، أو ما يجب إرساله وقبل أي تاريخ]\n\nإذا تعذر عليك الحضور أو كان لديك سؤال، راسلنا على {{contact_email}} مع ذكر رقمك المرجعي.'),
  },
  stage_withdrawn: {
    en: V('Your application to {{call_title}} was withdrawn', 'Dear {{applicant_name}},\n\nThis confirms that your application to “{{call_title}}” (reference {{reference}}) has been withdrawn. It will not be considered further.\n\nIf this is a mistake, write to {{contact_email}} as soon as possible.'),
    fr: V('Votre candidature à {{call_title}} a été retirée', 'Bonjour {{applicant_name}},\n\nNous vous confirmons que votre candidature à « {{call_title}} » (référence {{reference}}) a été retirée. Elle ne sera plus examinée.\n\nS’il s’agit d’une erreur, écrivez au plus vite à {{contact_email}}.'),
    ar: V('تم سحب طلبك في {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nنؤكد لك أن طلبك في «{{call_title}}» (المرجع {{reference}}) قد تم سحبه، ولن تتم دراسته بعد الآن.\n\nإذا كان ذلك عن طريق الخطأ، راسلنا في أقرب وقت على {{contact_email}}.'),
  },
  decision_selected: {
    en: V('Your application to {{call_title}}: selected', 'Dear {{applicant_name}},\n\nWe are pleased to tell you that your application to “{{call_title}}” (reference {{reference}}) has been selected.\n\nWe will write to you soon with the next steps. If you have a question, write to {{contact_email}}.'),
    fr: V('Votre candidature à {{call_title}} : retenue', 'Bonjour {{applicant_name}},\n\nNous avons le plaisir de vous annoncer que votre candidature à « {{call_title}} » (référence {{reference}}) a été retenue.\n\nNous vous écrirons bientôt pour les prochaines étapes. Pour toute question, écrivez à {{contact_email}}.'),
    ar: V('طلبك في {{call_title}}: تم قبوله', 'مرحبًا {{applicant_name}}،\n\nيسعدنا إخبارك بأن طلبك في «{{call_title}}» (المرجع {{reference}}) قد تم قبوله.\n\nسنراسلك قريبًا بالخطوات التالية. لأي سؤال، راسلنا على {{contact_email}}.'),
  },
  decision_waitlisted: {
    en: V('Your application to {{call_title}}: waiting list', 'Dear {{applicant_name}},\n\nThank you for applying to “{{call_title}}” (reference {{reference}}). Your application is on our waiting list: if a place becomes available, we will contact you.\n\nIf you have a question, write to {{contact_email}}.'),
    fr: V('Votre candidature à {{call_title}} : liste d’attente', 'Bonjour {{applicant_name}},\n\nMerci d’avoir postulé à « {{call_title}} » (référence {{reference}}). Votre candidature est sur notre liste d’attente : si une place se libère, nous vous contacterons.\n\nPour toute question, écrivez à {{contact_email}}.'),
    ar: V('طلبك في {{call_title}}: لائحة الانتظار', 'مرحبًا {{applicant_name}}،\n\nشكرًا لتقديم طلبك في «{{call_title}}» (المرجع {{reference}}). طلبك في لائحة الانتظار: إذا توفر مكان سنتواصل معك.\n\nلأي سؤال، راسلنا على {{contact_email}}.'),
  },
  decision_not_selected: {
    en: V('Your application to {{call_title}}', 'Dear {{applicant_name}},\n\nThank you for your interest in “{{call_title}}” and for the time you gave to your application (reference {{reference}}). After careful review, we are not able to offer you a place this time.\n\nWe hope to see you apply to future calls. If you have a question, write to {{contact_email}}.'),
    fr: V('Votre candidature à {{call_title}}', 'Bonjour {{applicant_name}},\n\nMerci de votre intérêt pour « {{call_title}} » et du temps consacré à votre candidature (référence {{reference}}). Après un examen attentif, nous ne pouvons pas vous proposer de place cette fois-ci.\n\nNous espérons vous revoir lors de prochains appels. Pour toute question, écrivez à {{contact_email}}.'),
    ar: V('طلبك في {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nشكرًا لاهتمامك بـ«{{call_title}}» وللوقت الذي خصصته لطلبك (المرجع {{reference}}). بعد دراسة متأنية، لا يمكننا أن نقترح عليك مكانًا هذه المرة.\n\nنأمل أن نراك في دعوات قادمة. لأي سؤال، راسلنا على {{contact_email}}.'),
  },
  participant_info: {
    en: V('Practical information: {{call_title}}', 'Dear {{applicant_name}},\n\nHere is what you need to know before “{{call_title}}”.\n\nDate and time: [Date and time]\nPlace: [Place and address]\nWhat to bring: [What to bring]\n\nIf you can no longer come or have a question, write to {{contact_email}}.\n\nWe look forward to seeing you.'),
    fr: V('Informations pratiques : {{call_title}}', 'Bonjour {{applicant_name}},\n\nVoici ce qu’il faut savoir avant « {{call_title}} ».\n\nDate et heure : [Date et heure]\nLieu : [Lieu et adresse]\nÀ apporter : [Ce qu’il faut apporter]\n\nSi vous ne pouvez plus venir ou pour toute question, écrivez à {{contact_email}}.\n\nAu plaisir de vous retrouver.'),
    ar: V('معلومات عملية: {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nإليك ما تحتاج إلى معرفته قبل «{{call_title}}».\n\nالتاريخ والوقت: [التاريخ والوقت]\nالمكان: [المكان والعنوان]\nما يجب إحضاره: [ما يجب إحضاره]\n\nإذا تعذر عليك الحضور أو كان لديك سؤال، راسلنا على {{contact_email}}.\n\nنتطلع إلى لقائك.'),
  },
  participant_change: {
    en: V('Change of plan: {{call_title}}', 'Dear {{applicant_name}},\n\nSomething has changed for “{{call_title}}”:\n\n[What changes: the new date, time or place]\n\nEverything else stays the same. If this is a problem for you, write to {{contact_email}} as soon as possible.'),
    fr: V('Changement de programme : {{call_title}}', 'Bonjour {{applicant_name}},\n\nIl y a un changement pour « {{call_title}} » :\n\n[Ce qui change : la nouvelle date, l’heure ou le lieu]\n\nLe reste ne change pas. Si cela vous pose un problème, écrivez au plus vite à {{contact_email}}.'),
    ar: V('تغيير في البرنامج: {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nهناك تغيير بخصوص «{{call_title}}»:\n\n[ما الذي تغير: التاريخ أو الوقت أو المكان الجديد]\n\nيبقى كل شيء آخر كما هو. إذا كان هذا يطرح لك مشكلة، راسلنا في أقرب وقت على {{contact_email}}.'),
  },
  participant_reminder: {
    en: V('Reminder: {{call_title}}', 'Dear {{applicant_name}},\n\nA short reminder about “{{call_title}}”:\n\n[What the reminder is about]\n\nIf you can no longer come or have a question, write to {{contact_email}}.'),
    fr: V('Rappel : {{call_title}}', 'Bonjour {{applicant_name}},\n\nUn petit rappel concernant « {{call_title}} » :\n\n[L’objet du rappel]\n\nSi vous ne pouvez plus venir ou pour toute question, écrivez à {{contact_email}}.'),
    ar: V('تذكير: {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nتذكير قصير بخصوص «{{call_title}}»:\n\n[موضوع التذكير]\n\nإذا تعذر عليك الحضور أو كان لديك سؤال، راسلنا على {{contact_email}}.'),
  },
  participant_thanks: {
    en: V('Thank you for taking part in {{call_title}}', 'Dear {{applicant_name}},\n\nThank you for taking part in “{{call_title}}”. We were glad to have you with us.\n\nIf you have a question or would like to share a thought, write to {{contact_email}}.'),
    fr: V('Merci pour votre participation à {{call_title}}', 'Bonjour {{applicant_name}},\n\nMerci d’avoir participé à « {{call_title}} ». Nous avons été heureux de vous avoir parmi nous.\n\nPour toute question ou pour partager une remarque, écrivez à {{contact_email}}.'),
    ar: V('شكرًا على مشاركتك في {{call_title}}', 'مرحبًا {{applicant_name}}،\n\nشكرًا على مشاركتك في «{{call_title}}». سعدنا بوجودك معنا.\n\nلأي سؤال أو ملاحظة، راسلنا على {{contact_email}}.'),
  },
};

// ---------------------------------------------------------------- Rendering
const VAR = /\{\{\s*([a-z_]+)\s*\}\}/g;
export function unknownVariables(text: string, known = VARIABLES) { return [...text.matchAll(VAR)].map((m) => m[1]).filter((v) => !(v in known)); }
/** Fills {{variables}} with plain text. Subjects lose line breaks; nothing is HTML here (compose() escapes later). */
export function render(text: string, vars: Record<string, string>, subject = false) {
  const out = text.replace(VAR, (_, k: string) => (k in vars ? vars[k] : ''));
  return subject ? out.replace(/[\r\n]+/g, ' ').trim().slice(0, 200) : out;
}
/** The same for a message, which has markup: the values stay plain text in it. */
export const renderBody = (text: string, vars: Record<string, string>) => render(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, literal(v)])));
/** Links and buttons that open nothing, and pictures no longer in the media library, are refused before sending. Returns the forms its buttons open. */
export async function checkParts(db: DB, bodies: string[]) {
  const all = bodies.map(refs), bad = all.flatMap((r) => r.bad)[0], ids = [...new Set(all.flatMap((r) => r.images))];
  if (bad) throw new AppError(422, `This link does not work: ${bad.slice(0, 120)}. A link starts with https://.`);
  if (ids.length && (await db.select({ id: media.id }).from(media).where(inArray(media.id, ids))).length !== ids.length) throw new AppError(409, 'A picture in this email is no longer in the media library. Remove it or choose another.');
  return [...new Set(all.flatMap((r) => r.forms))];
}
const PIC_W = 512;   // the width of the text in the email
/** The pictures of a body for the email itself (addresses on Studio), or inside a preview (the picture's own bytes). */
export async function pictures(db: DB, cfg: Config, body: string, inside = false) {
  const ids = refs(body).images, out = new Map<string, { url: string; width: number }>();
  if (ids.length) for (const m of await db.select({ id: media.id, width: media.width }).from(media).where(inArray(media.id, ids))) {
    const jpg = inside ? await emailJpeg(db, cfg, m.id, PIC_W * 2).catch(() => null) : null;
    if (!inside || jpg) out.set(m.id, { url: jpg ? `data:image/jpeg;base64,${jpg.toString('base64')}` : imgUrl(cfg, m.id, PIC_W * 2), width: Math.min(PIC_W, m.width || PIC_W) });
  }
  return (id: string) => out.get(id) ?? null;
}
/** Small pictures for the editor, by id, for those the texts already use. */
export async function thumbs(db: DB, bodies: string[]) {
  const ids = [...new Set(bodies.flatMap((b) => refs(b).images))];
  return ids.length ? Object.fromEntries((await db.select({ id: media.id, key: media.storageKey }).from(media).where(inArray(media.id, ids))).map((m) => [m.id, `/studio/media-file/${m.key}-480.webp`])) : {};
}
export function varsOf(s: Pick<Sub, 'applicantName' | 'reference' | 'submittedAt' | 'lang'>, c: Pick<Call, 'title' | 'contactEmail' | 'timeZone'>): Record<string, string> {
  const lang = (s.lang as Lang) || 'en';
  return {
    applicant_name: s.applicantName || (lang === 'fr' ? 'Madame, Monsieur' : lang === 'ar' ? 'السيدة، السيد' : 'applicant'),
    call_title: c.title, reference: s.reference, contact_email: c.contactEmail,
    submitted_date: new Intl.DateTimeFormat(lang === 'ar' ? 'ar-MA' : lang === 'fr' ? 'fr-FR' : 'en-GB', { timeZone: c.timeZone, dateStyle: 'long' }).format(s.submittedAt),
  };
}

// ---------------------------------------------------------------- Templates
async function stored(db: DB, callId: string | null, key: TextKey) {
  const [r] = await db.select().from(applyMessageTemplates).where(and(callId ? eq(applyMessageTemplates.callId, callId) : isNull(applyMessageTemplates.callId), eq(applyMessageTemplates.key, key)));
  return r ?? null;
}
/** The template in effect: the call's own version, else the Studio-wide one, else the built-in text. */
export async function effective(db: DB, callId: string | null, key: TextKey) {
  const own = callId ? await stored(db, callId, key) : null;
  const global = await stored(db, null, key);
  const pick = own ?? global;
  return { key, label: KEY_LABEL[key], group: KEY_GROUP[key], stage: (STAGE_KEYS as Record<string, string>)[key] ?? null, variants: { ...BUILT_IN[key], ...(pick?.variants ?? {}) } as Record<Lang, MessageVariant>,
    source: own ? 'call' : global ? 'default' : 'built-in', rev: own?.rev ?? 0, defaultRev: global?.rev ?? 0 };
}
export async function listTemplates(db: DB, callId: string | null) {
  if (callId && !uuid.safeParse(callId).success) throw new AppError(404, 'Call not found.');
  const templates = await Promise.all(TEXT_KEYS.map(async (k) => ({ ...(await effective(db, callId, k)), ...(linkKey(k) ? { variables: LINK_KEYS[k].variables } : {}) })));
  return { variables: VARIABLES, templates, pictures: await thumbs(db, templates.flatMap((t) => Object.values(t.variants).map((v) => v.body))) };
}

const variantSchema = z.object({ subject: z.string().trim().min(3).max(200).refine((v) => !/[\r\n]/.test(v), 'One line only.'), body: z.string().trim().min(10).max(10000) }).strict();
const line = (min: number, max: number) => z.string().trim().min(min).max(max).refine((v) => !/[\r\n]/.test(v), 'One line only.');
const unfinishedSchema = variantSchema.extend({ heading: line(3, 120), button: line(2, 60) }).strict();
export async function saveTemplate(db: DB, me: Me, callId: string | null, key: string, raw: unknown) {
  if (!isTextKey(key)) throw new AppError(404, 'Unknown template.');
  const lk = linkKey(key) ? LINK_KEYS[key] : null;
  const one = lk ? unfinishedSchema : variantSchema, known = lk ? lk.variables : VARIABLES;
  if (callId && !uuid.safeParse(callId).success) throw new AppError(404, 'Call not found.');
  const b = z.object({ variants: z.object({ en: one, fr: one.optional(), ar: one.optional() }).strict(), rev: z.number().int().min(0) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Check the template.', b.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const texts = Object.values(b.data.variants).filter((v): v is MessageVariant => !!v);
  const bad = texts.flatMap((v) => [v.subject, v.body, v.heading ?? ''].flatMap((t) => unknownVariables(t, known)));
  if (bad.length) throw new AppError(422, `Unknown variable${bad.length > 1 ? 's' : ''}: ${[...new Set(bad)].map((x) => `{{${x}}}`).join(', ')}.`);
  // the personal link opens someone's saved answers: it stays out of subjects, which show in notifications and lists
  if (lk && texts.some((v) => new RegExp(`\\{\\{\\s*${lk.link}\\s*\\}\\}`).test(`${v.subject} ${v.heading ?? ''}`))) throw new AppError(422, `Use {{${lk.link}}} in the message only, not in the subject or title.`);
  if (texts.some((v) => /\{\{/.test(v.button ?? ''))) throw new AppError(422, 'The button text can’t contain variables.');
  // a form belongs to one call, and is chosen when the email is written: a template has no form button
  if (!lk && (await checkParts(db, texts.map((v) => v.body))).length) throw new AppError(422, 'A template can’t hold a form button. Add it when you write the email.');
  const cur = await stored(db, callId, key);
  if ((cur?.rev ?? 0) !== b.data.rev) throw new AppError(409, 'Someone else saved this template after you opened it. Reload and try again.');
  if (cur) {
    const [u] = await db.update(applyMessageTemplates).set({ variants: b.data.variants, rev: cur.rev + 1, updatedBy: me.id, updatedAt: new Date() }).where(and(eq(applyMessageTemplates.id, cur.id), eq(applyMessageTemplates.rev, cur.rev))).returning();
    if (!u) throw new AppError(409, 'Someone else saved this template after you opened it. Reload and try again.');
  } else await db.insert(applyMessageTemplates).values({ callId, key, variants: b.data.variants, updatedBy: me.id });
  await audit(db, me, 'apply.template_email.save', { type: 'apply_call', id: callId ?? undefined }, `Saved email template “${KEY_LABEL[key]}”${callId ? ' for a call' : ' (Studio default)'}`);
  return { ok: true };
}
export async function resetTemplate(db: DB, me: Me, callId: string, key: string) {
  if (!uuid.safeParse(callId).success || !isTextKey(key)) throw new AppError(404, 'Template not found.');
  await db.delete(applyMessageTemplates).where(and(eq(applyMessageTemplates.callId, callId), eq(applyMessageTemplates.key, key)));
  await audit(db, me, 'apply.template_email.reset', { type: 'apply_call', id: callId }, `Call uses the default “${KEY_LABEL[key]}” again`);
  return { ok: true };
}

// ---------------------------------------------------------------- Queueing
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;
type Q = { call: Call; sub: Sub; kind: 'receipt' | 'decision' | 'stage' | 'custom' | 'rule' | 'reply'; dedupeKey: string; subject: string; body: string; decisionId?: string; batchId?: string; queuedBy: string | null; only?: Set<string>; extra?: Extra };
/** What the communication centre adds to a message: when it leaves, which group it is for, its answer buttons, what it answers. */
export type Extra = { createdAt?: Date; nextAttemptAt?: Date; audience?: Audience | null; question?: Question | null; answerBy?: Date | null; rootId?: string | null; ruleId?: string | null; replyToId?: string | null };
/** Queues one email (or nothing when the same purpose was already queued for this application). One that was cancelled
 *  never went out, so it does not count: it is queued again, with the text as it is now. Everything but the receipt also
 *  goes to each team member who has an email, greeted by their own name (one row each, so each is sent and retried on
 *  its own); `only` keeps some of them ('' = the applicant). Returns the applicant's own email, else the first team member's. */
export async function enqueue(db: DB, q: Q) {
  const people = [{ key: '', name: q.sub.applicantName, email: q.sub.applicantEmail },
    ...(q.kind === 'receipt' ? [] : (q.sub.team ?? []).map((m) => ({ key: m.key, name: m.name, email: m.email })))].filter((p) => EMAIL.test(p.email) && (!q.only || q.only.has(p.key)));
  const now = new Date();
  let first = null;
  for (const p of people) {
    const vars = varsOf({ ...q.sub, applicantName: p.name }, q.call);
    const row = { callId: q.call.id, submissionId: q.sub.id, decisionId: q.decisionId ?? null, batchId: q.batchId ?? null, kind: q.kind, dedupeKey: p.key ? `${q.dedupeKey}:${p.key}` : q.dedupeKey,
      toEmail: p.email, memberKey: p.key, lang: q.sub.lang, subject: render(q.subject, vars, true), body: renderBody(q.body, vars), queuedBy: q.queuedBy, nextAttemptAt: now, ...q.extra };
    const [m] = await db.insert(applyMessages).values(row).onConflictDoUpdate({ target: applyMessages.dedupeKey, setWhere: eq(applyMessages.status, 'cancelled'),
      set: { ...row, status: 'queued', attempts: 0, lastError: null, updatedAt: now } }).returning();
    first ??= m ?? null;
  }
  return first;
}
export const pickLang = (vs: Record<Lang, MessageVariant>, lang: string) => vs[(lang as Lang)] ?? vs.en;

/** Called inside the submit transaction when the call sends receipts. */
export async function queueReceipt(db: DB, call: Call, sub: Sub) {
  if (!call.receiptEnabled) return null;
  const t = await effective(db, call.id, 'receipt');
  const v = pickLang(t.variants, sub.lang);
  return enqueue(db, { call, sub, kind: 'receipt', dedupeKey: `receipt:${sub.id}`, subject: v.subject, body: v.body, queuedBy: null });
}

export async function setReceipt(db: DB, me: Me, callId: string, raw: unknown) {
  const b = z.object({ enabled: z.boolean() }).strict().safeParse(raw);
  if (!b.success || !uuid.safeParse(callId).success) throw new AppError(422, 'Say whether to send receipts.');
  const [c] = await db.update(applyCalls).set({ receiptEnabled: b.data.enabled }).where(eq(applyCalls.id, callId)).returning();
  if (!c) throw new AppError(404, 'Call not found.');
  await audit(db, me, 'apply.receipts', { type: 'apply_call', id: callId }, `Receipt emails ${b.data.enabled ? 'on' : 'off'} for ${c.reference}`);
  return { enabled: c.receiptEnabled };
}

/** How applications are taken: an optional cap, one per email address, and changes after submitting (until the deadline).
 *  Operational settings, like the confirmation email: they apply at once, without a new approval of the call. */
export async function setSubmissionSettings(db: DB, me: Me, callId: string, raw: unknown) {
  const b = z.object({ maxApplications: z.number().int().min(1).max(100000).nullable(), onePerEmail: z.boolean(), allowEdits: z.boolean() }).strict().safeParse(raw);
  if (!b.success || !uuid.safeParse(callId).success) throw new AppError(422, 'Use a whole number of at least 1 for the maximum, or leave it empty.');
  const [c] = await db.update(applyCalls).set({ ...b.data, updatedAt: new Date() }).where(eq(applyCalls.id, callId)).returning();
  if (!c) throw new AppError(404, 'Call not found.');
  const parts = [c.maxApplications ? `at most ${c.maxApplications} applications` : 'no maximum', c.onePerEmail ? 'one per email address' : 'several per email allowed', c.allowEdits ? 'changes allowed until the deadline' : 'no changes after submitting'];
  await audit(db, me, 'apply.submission_settings', { type: 'apply_call', id: callId }, `${c.reference}: ${parts.join(', ')}`);
  return { maxApplications: c.maxApplications, onePerEmail: c.onePerEmail, allowEdits: c.allowEdits };
}

/** Decision emails for APPROVED decisions that were not sent yet, one per applicant, after a confirmed count. */
export async function queueDecisionNotices(db: DB, me: Me, raw: unknown) {
  const b = z.object({ callId: z.string().uuid(), decisionIds: z.array(z.string().uuid()).min(1).max(1000), confirm: z.number().int() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose the decisions to send.');
  const ids = [...new Set(b.data.decisionIds)];
  if (b.data.confirm !== ids.length) throw new AppError(422, `Confirm the number of emails (${ids.length}).`);
  return db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const [call] = await t2.select().from(applyCalls).where(eq(applyCalls.id, b.data.callId));
    if (!call) throw new AppError(404, 'Call not found.');
    const ds = await t2.select().from(applyDecisions).where(and(inArray(applyDecisions.id, ids), eq(applyDecisions.callId, call.id)));
    if (ds.length !== ids.length) throw new AppError(404, 'Some decisions do not belong to this call.');
    if (ds.some((d) => d.status !== 'approved')) throw new AppError(409, 'Only approved decisions can be sent to applicants.');
    const already = await t2.select({ d: applyMessages.decisionId }).from(applyMessages).where(and(inArray(applyMessages.decisionId, ids), sql`${applyMessages.status} <> 'cancelled'`));
    const todo = ds.filter((d) => !d.notifiedAt && !already.some((a) => a.d === d.id));
    if (!todo.length) throw new AppError(409, 'These decisions were already sent or are already in the outbox.');
    const subs = await t2.select().from(applySubmissions).where(inArray(applySubmissions.id, todo.map((d) => d.submissionId)));
    const binned = subs.filter((s) => s.deletedAt);
    if (binned.length) throw new AppError(409, `In the bin: ${binned.map((s) => s.reference).join(', ')}. Restore first.`);
    const [batch] = await t2.insert(applyMessageBatches).values({ callId: call.id, kind: 'decision', count: todo.length, queuedBy: me.id }).returning();
    let queued = 0, noEmail = 0;
    for (const d of todo) {
      const s = subs.find((x) => x.id === d.submissionId)!;
      const t = await effective(t2, call.id, `decision_${d.outcome}` as Key);
      const v = pickLang(t.variants, s.lang);
      const m = await enqueue(t2, { call, sub: s, kind: 'decision', dedupeKey: `decision:${d.id}`, subject: v.subject, body: v.body, decisionId: d.id, batchId: batch.id, queuedBy: me.id });
      if (m) queued++; else noEmail++;
    }
    await t2.update(applyMessageBatches).set({ count: queued }).where(eq(applyMessageBatches.id, batch.id));
    await audit(tx, me, 'apply.messages.decisions', { type: 'apply_call', id: call.id }, `Queued ${queued} decision email(s) for ${call.reference}`, { batch: batch.id, skippedNoEmail: noEmail, alreadySent: ds.length - todo.length });
    return { queued, skippedAlreadySent: ds.length - todo.length, skippedNoEmail: noEmail };
  });
}

// ---------------------------------------------------------------- automatic stage emails (a call setting)
/** When an application moves to a stage whose email the call sends automatically, that email is queued in the same
 *  transaction, in the applicant's language. It uses the same once-per-stage key as sending it by hand, and is skipped
 *  if the composer already sent it, so nobody gets it twice. The sent email appears in the application's activity. */
export async function autoStageEmail(db: DB, me: Me, s: Sub, to: string) {
  const key = (Object.entries(STAGE_KEYS) as [StageKey, string][]).find(([, st]) => st === to)?.[0];
  if (!key) return null;
  const [call] = await db.select().from(applyCalls).where(eq(applyCalls.id, s.callId));
  if (!call?.autoStageEmails.includes(key)) return null;
  const [via] = await db.select({ id: applyMessages.id }).from(applyMessages).where(and(eq(applyMessages.submissionId, s.id),
    sql`${applyMessages.dedupeKey} like ${`tpl:${key}:%`}`, sql`${applyMessages.status} <> 'cancelled'`)).limit(1);
  if (via) return null;
  const t = await effective(db, call.id, key);
  const v = pickLang(t.variants, s.lang);
  return enqueue(db, { call, sub: s, kind: 'stage', dedupeKey: `stage:${key}:${s.id}`, subject: v.subject, body: v.body, queuedBy: me.id });
}

export async function setAutoStageEmails(db: DB, me: Me, callId: string, raw: unknown) {
  const b = z.object({ stages: z.array(z.enum(Object.keys(STAGE_KEYS) as [StageKey, ...StageKey[]])).max(10) }).strict().safeParse(raw);
  if (!b.success || !uuid.safeParse(callId).success) throw new AppError(422, 'Choose the stage emails to send automatically.');
  const stages = (Object.keys(STAGE_KEYS) as StageKey[]).filter((k) => b.data.stages.includes(k));
  const [c] = await db.update(applyCalls).set({ autoStageEmails: stages }).where(eq(applyCalls.id, callId)).returning();
  if (!c) throw new AppError(404, 'Call not found.');
  await audit(db, me, 'apply.auto_stage_emails', { type: 'apply_call', id: callId }, `${c.reference}: ${stages.length ? `stage emails sent automatically: ${stages.map((k) => KEY_LABEL[k]).join(', ')}` : 'no automatic stage email'}`);
  return { stages };
}

/** A stage email (in review, shortlisted, interview…) to chosen applications that are at that stage now, in each
 *  applicant's language, after a confirmed count. Each applicant gets each stage email at most once. */
export async function queueStage(db: DB, me: Me, raw: unknown) {
  const b = z.object({ callId: z.string().uuid(), key: z.enum(Object.keys(STAGE_KEYS) as [StageKey, ...StageKey[]]), submissionIds: z.array(z.string().uuid()).min(1).max(2000), confirm: z.number().int() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose the stage email and the applications.');
  const ids = [...new Set(b.data.submissionIds)];
  if (b.data.confirm !== ids.length) throw new AppError(422, `Confirm the number of applicants (${ids.length}).`);
  const stage = STAGE_KEYS[b.data.key];
  return db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const [call] = await t2.select().from(applyCalls).where(eq(applyCalls.id, b.data.callId));
    if (!call) throw new AppError(404, 'Call not found.');
    const subs = await t2.select().from(applySubmissions).where(and(inArray(applySubmissions.id, ids), eq(applySubmissions.callId, call.id)));
    if (subs.length !== ids.length) throw new AppError(404, 'Some applications do not belong to this call.');
    const binned = subs.filter((s) => s.deletedAt);
    if (binned.length) throw new AppError(409, `In the bin: ${binned.map((s) => s.reference).join(', ')}. Restore first.`);
    const moved = subs.filter((s) => s.status !== stage);
    if (moved.length) throw new AppError(409, `Not at this stage any more: ${moved.slice(0, 10).map((s) => s.reference).join(', ')}${moved.length > 10 ? '…' : ''}. Reload and try again.`);
    const t = await effective(t2, call.id, b.data.key);
    const [batch] = await t2.insert(applyMessageBatches).values({ callId: call.id, kind: 'stage', count: subs.length, subject: KEY_LABEL[b.data.key], queuedBy: me.id }).returning();
    // the same stage email already sent from the composer counts as sent
    const viaComposer = new Set((await t2.select({ s: applyMessages.submissionId }).from(applyMessages).where(and(inArray(applyMessages.submissionId, ids),
      sql`${applyMessages.dedupeKey} like ${`tpl:${b.data.key}:%`}`, sql`${applyMessages.status} <> 'cancelled'`))).map((r) => r.s));
    let queued = 0, noEmail = 0, already = 0;
    for (const s of subs) {
      if (!EMAIL.test(s.applicantEmail)) { noEmail++; continue; }
      if (viaComposer.has(s.id)) { already++; continue; }
      const v = pickLang(t.variants, s.lang);
      if (await enqueue(t2, { call, sub: s, kind: 'stage', dedupeKey: `stage:${b.data.key}:${s.id}`, subject: v.subject, body: v.body, batchId: batch.id, queuedBy: me.id })) queued++; else already++;
    }
    await t2.update(applyMessageBatches).set({ count: queued }).where(eq(applyMessageBatches.id, batch.id));
    await audit(tx, me, 'apply.messages.stage', { type: 'apply_call', id: call.id }, `Queued ${queued} “${KEY_LABEL[b.data.key]}” email(s) for ${call.reference}`, { batch: batch.id, skippedNoEmail: noEmail, alreadySent: already });
    return { queued, skippedAlreadySent: already, skippedNoEmail: noEmail };
  });
}

/** A message written by staff to chosen applications of one call: one email per applicant, after a confirmed count. */
export async function queueCustom(db: DB, me: Me, raw: unknown) {
  const b = z.object({ callId: z.string().uuid(), submissionIds: z.array(z.string().uuid()).min(1).max(2000), subject: variantSchema.shape.subject, body: variantSchema.shape.body, confirm: z.number().int() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Write the subject and the message.');
  if ((await checkParts(db, [b.data.body])).length) throw new AppError(422, 'Write to selected people from the composer to add a form button.');
  const bad = [...unknownVariables(b.data.subject), ...unknownVariables(b.data.body)];
  if (bad.length) throw new AppError(422, `Unknown variable: ${[...new Set(bad)].map((x) => `{{${x}}}`).join(', ')}.`);
  const ids = [...new Set(b.data.submissionIds)];
  if (b.data.confirm !== ids.length) throw new AppError(422, `Confirm the number of applicants (${ids.length}).`);
  return db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const [call] = await t2.select().from(applyCalls).where(eq(applyCalls.id, b.data.callId));
    if (!call) throw new AppError(404, 'Call not found.');
    const subs = await t2.select().from(applySubmissions).where(and(inArray(applySubmissions.id, ids), eq(applySubmissions.callId, call.id)));
    if (subs.length !== ids.length) throw new AppError(404, 'Some applications do not belong to this call.');
    const binned = subs.filter((s) => s.deletedAt);
    if (binned.length) throw new AppError(409, `In the bin: ${binned.map((s) => s.reference).join(', ')}. Restore first.`);
    const [batch] = await t2.insert(applyMessageBatches).values({ callId: call.id, kind: 'custom', count: ids.length, subject: b.data.subject, queuedBy: me.id }).returning();
    let queued = 0;
    for (const s of subs) if (await enqueue(t2, { call, sub: s, kind: 'custom', dedupeKey: `custom:${batch.id}:${s.id}`, subject: b.data.subject, body: b.data.body, batchId: batch.id, queuedBy: me.id })) queued++;
    await t2.update(applyMessageBatches).set({ count: queued }).where(eq(applyMessageBatches.id, batch.id));
    await audit(tx, me, 'apply.messages.custom', { type: 'apply_call', id: call.id }, `Queued ${queued} message(s) for ${call.reference}`, { batch: batch.id, skippedNoEmail: subs.length - queued });
    return { queued, skippedNoEmail: subs.length - queued };
  });
}

/** What an email will look like for one application (nothing is queued). */
export async function preview(db: DB, raw: unknown) {
  const b = z.object({ submissionId: z.string().uuid(), key: z.enum(KEYS).optional(), subject: z.string().max(200).optional(), body: z.string().max(10000).optional() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose an application.');
  const [s] = await db.select().from(applySubmissions).where(eq(applySubmissions.id, b.data.submissionId));
  if (!s) throw new AppError(404, 'Application not found.');
  const [c] = await db.select().from(applyCalls).where(eq(applyCalls.id, s.callId));
  const v = b.data.key ? pickLang((await effective(db, c.id, b.data.key)).variants, s.lang) : { subject: b.data.subject ?? '', body: b.data.body ?? '' };
  const vars = varsOf(s, c);
  return { to: s.applicantEmail, lang: s.lang, subject: render(v.subject, vars, true), body: plain(renderBody(v.body, vars)) };
}

// ---------------------------------------------------------------- The composer (Email button, one applicant or a selection)
export const DECISION_OF: Partial<Record<Key, 'selected' | 'waitlisted' | 'not_selected'>> = { decision_selected: 'selected', decision_waitlisted: 'waitlisted', decision_not_selected: 'not_selected' };
/** Text left in square brackets for staff to fill in, such as "[List the missing documents]". */
export const PLACEHOLDER = /\[[^\]\n]{2,120}\](?!\()/;
const idsSchema = z.array(z.string().uuid()).min(1).max(2000);
const kindOf = (key: Key | null): Q['kind'] => (!key ? 'custom' : key in DECISION_OF ? 'decision' : key in STAGE_KEYS ? 'stage' : key === 'receipt' ? 'receipt' : 'custom');

/** The Participants tab writes to people, not applications: "<application>:<team member key>" (nothing after the colon =
 *  the applicant). The application ids travel beside it, because access is checked on those (access.ts). */
const peopleSchema = z.array(z.string().regex(/^[0-9a-f-]{36}:[a-z0-9]{0,12}$/i)).min(1).max(5000).optional();
export function peopleOf(ids: string[], people: string[] | undefined) {
  if (!people) return null;
  const m = new Map<string, Set<string>>();
  for (const p of people) { const [id, key] = p.split(':'); m.set(id, (m.get(id) ?? new Set()).add(key)); }
  if (m.size !== ids.length || ids.some((id) => !m.has(id))) throw new AppError(422, 'The chosen people do not match the chosen applications.');
  return m;
}
/** The chosen people of one application, with their own name and email; someone no longer on its team is refused. */
export function personsOf(s: Sub, keys: Set<string>) {
  const all = [{ key: '', name: s.applicantName, email: s.applicantEmail }, ...(s.team ?? []).map((m) => ({ key: m.key, name: m.name, email: m.email }))];
  const got = all.filter((p) => keys.has(p.key));
  if (got.length !== keys.size) throw new AppError(409, `The team of ${s.reference} has changed. Reload and choose the people again.`);
  return got;
}
const TAKING_PART = ['selected', 'waitlisted'];

/** Which templates each application (or each person) already got (queued, sending, sent or failed; not cancelled), latest first. */
export async function sentHistory(db: DB, ids: string[], perPerson = false) {
  const rows = await db.select({ sub: applyMessages.submissionId, member: applyMessages.memberKey, key: applyMessages.dedupeKey, at: applyMessages.createdAt, outcome: applyDecisions.outcome })
    .from(applyMessages).leftJoin(applyDecisions, eq(applyDecisions.id, applyMessages.decisionId))
    .where(and(inArray(applyMessages.submissionId, ids), sql`${applyMessages.status} <> 'cancelled'`)).orderBy(desc(applyMessages.createdAt));
  const out = new Map<string, Record<string, string>>();
  for (const r of rows) {
    const [p, k] = r.key.split(':');
    const key = p === 'receipt' ? 'receipt' : p === 'stage' || p === 'tpl' ? k : p === 'decision' && r.outcome ? `decision_${r.outcome}` : null;
    if (!key || key === 'blank') continue;
    const who = perPerson ? `${r.sub}:${r.member}` : r.sub;
    const m = out.get(who) ?? {}; m[key] ??= r.at.toISOString(); out.set(who, m);
  }
  return out;
}

/** Everything the composer shows for the chosen applications: every template in effect (the call's own when they all
 *  belong to one call, else the Studio defaults), and per applicant its stage, approved decision and emails already sent. */
export async function composeContext(db: DB, raw: unknown) {
  const b = z.object({ submissionIds: idsSchema, people: peopleSchema }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose the applications.');
  const ids = [...new Set(b.data.submissionIds)];
  const subs = await db.select().from(applySubmissions).where(inArray(applySubmissions.id, ids));
  if (subs.length !== ids.length) throw new AppError(404, 'Some applications were not found.');
  const callIds = [...new Set(subs.map((s) => s.callId))];
  const calls = await db.select({ id: applyCalls.id, reference: applyCalls.reference, title: applyCalls.title }).from(applyCalls).where(inArray(applyCalls.id, callIds));
  const decided = await db.select({ sub: applyDecisions.submissionId, outcome: applyDecisions.outcome }).from(applyDecisions).where(and(inArray(applyDecisions.submissionId, ids), eq(applyDecisions.status, 'approved')));
  const people = peopleOf(ids, b.data.people);
  const sent = await sentHistory(db, ids, !!people);
  const one = callIds.length === 1 ? callIds[0] : null;
  const templates = await Promise.all(KEYS.map((k) => effective(db, one, k)));
  return {
    variables: VARIABLES, calls, sharedTemplates: !one, templates, pictures: await thumbs(db, templates.flatMap((t) => Object.values(t.variants).map((v) => v.body))),
    forms: one && subs.every((s) => s.status === 'selected') ? await formChoices(db, one) : [],   // only selected people have a form of their own
    recipients: subs.flatMap((s) => (people ? personsOf(s, people.get(s.id)!).map((p) => ({ ...p, id: `${s.id}:${p.key}` })) : [{ id: s.id, name: s.applicantName, email: s.applicantEmail }]).map((p) => ({ id: p.id, submissionId: s.id, reference: s.reference, name: p.name, email: p.email, validEmail: EMAIL.test(p.email), lang: (['en', 'fr', 'ar'].includes(s.lang) ? s.lang : 'en') as Lang,
      status: s.status, callId: s.callId, inBin: !!s.deletedAt, decision: decided.find((d) => d.sub === s.id)?.outcome ?? null, sent: sent.get(p.id) ?? {} }))),
  };
}

/** The real branded email for one applicant, from text being edited (nothing is queued). */
export async function composePreview(db: DB, cfg: Config, raw: unknown) {
  const b = z.object({ submissionId: z.string().uuid(), member: z.string().max(12).optional(), lang: z.enum(['en', 'fr', 'ar']).optional(), subject: z.string().max(200), body: z.string().max(10000) }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, 'Choose an application.');
  const [s] = await db.select().from(applySubmissions).where(eq(applySubmissions.id, b.data.submissionId));
  if (!s) throw new AppError(404, 'Application not found.');
  const [c] = await db.select().from(applyCalls).where(eq(applyCalls.id, s.callId));
  const [who] = personsOf(s, new Set([b.data.member ?? '']));
  const vars = varsOf({ ...s, applicantName: who.name }, c);
  const lang = b.data.lang ?? ((['en', 'fr', 'ar'] as const).find((l) => l === s.lang) ?? 'en');
  const subject = render(b.data.subject, vars, true), body = renderBody(b.data.body, vars);
  // the person's real form link stays out of the preview: opening it would answer in their name
  const rich = { image: await pictures(db, cfg, body, true), form: () => `${cfg.origin}/checkin/v1/f/their-own-link` };
  return { to: who.email, lang, subject, ...(await compose(db, { subject, body, lang, rich })), unknown: [...new Set([...unknownVariables(b.data.subject), ...unknownVariables(b.data.body)])] };
}

/** Sends the edited text to each chosen applicant, one email each, in their language when that version was written.
 *  A decision email only goes to an applicant whose approved decision matches it (and is linked to that decision).
 *  Sending the same template again is allowed: the composer warns, the server does not block it.
 *  With `people` it goes to exactly those people, who must still be selected (or on the waiting list). */
export async function composeSend(db: DB, me: Me, raw: unknown, centre?: Extra & { audience: Audience; callId: string }) {
  const variant = variantSchema.optional();
  const b = z.object({ key: z.enum(KEYS).nullable(), submissionIds: idsSchema, people: peopleSchema, variants: z.object({ en: variant, fr: variant, ar: variant }).strict(), confirm: z.number().int() }).strict().safeParse(raw);
  if (!b.success) throw new AppError(422, b.error.issues[0]?.message ?? 'Write the subject and the message.', b.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const vs = Object.fromEntries(Object.entries(b.data.variants).filter(([, v]) => v)) as Partial<Record<Lang, MessageVariant>>;
  if (!Object.keys(vs).length) throw new AppError(422, 'Write the subject and the message.');
  const texts = Object.values(vs).flatMap((v) => [v!.subject, v!.body]);
  const bad = texts.flatMap((t) => unknownVariables(t));
  if (bad.length) throw new AppError(422, `Unknown variable${bad.length > 1 ? 's' : ''}: ${[...new Set(bad)].map((x) => `{{${x}}}`).join(', ')}.`);
  const hole = texts.map((x) => x.match(PLACEHOLDER)?.[0]).find(Boolean);
  if (hole) throw new AppError(422, `Fill in or remove ${hole} before sending.`);
  const ids = [...new Set(b.data.submissionIds)];
  const people = peopleOf(ids, b.data.people), count = people ? [...people.values()].reduce((n, x) => n + x.size, 0) : ids.length;
  if (b.data.confirm !== count) throw new AppError(422, `Confirm the number of ${people ? 'people' : 'applicants'} (${count}).`);
  const key = b.data.key, forms = await checkParts(db, Object.values(vs).map((v) => v!.body));
  return db.transaction(async (tx) => {
    const t2 = tx as unknown as DB;
    const subs = await t2.select().from(applySubmissions).where(inArray(applySubmissions.id, ids));
    if (subs.length !== ids.length) throw new AppError(404, 'Some applications were not found.');
    const binned = subs.filter((s) => s.deletedAt);
    if (binned.length) throw new AppError(409, `In the bin: ${binned.map((s) => s.reference).join(', ')}. Restore first.`);
    if (centre && subs.some((s) => s.callId !== centre.callId)) throw new AppError(404, 'Some applications do not belong to this call.');
    const gone = centre ? subs.filter((s) => !fits(centre.audience, s.status)) : people ? subs.filter((s) => !TAKING_PART.includes(s.status)) : [];
    if (gone.length) throw new AppError(409, `${centre ? 'No longer in this group' : 'No longer selected'}: ${gone.slice(0, 10).map((s) => s.reference).join(', ')}${gone.length > 10 ? '…' : ''}. Reload and choose the people again.`);
    const outcome = key ? DECISION_OF[key] : undefined;
    const decisions = outcome ? await t2.select().from(applyDecisions).where(and(inArray(applyDecisions.submissionId, ids), eq(applyDecisions.status, 'approved'), eq(applyDecisions.outcome, outcome))) : [];
    if (outcome) {
      const missing = subs.filter((s) => !decisions.some((d) => d.submissionId === s.id));
      if (missing.length) throw new AppError(409, `“${KEY_LABEL[key!]}” only goes to applicants with that approved decision. Not for: ${missing.slice(0, 10).map((s) => s.reference).join(', ')}${missing.length > 10 ? '…' : ''}.`);
    }
    if (forms.length) {
      if (new Set(subs.map((s) => s.callId)).size > 1) throw new AppError(422, 'A form belongs to one call. Write to one call at a time to add its button.');
      const who = subs.flatMap((s) => personsOf(s, people?.get(s.id) ?? new Set(['', ...(s.team ?? []).map((m) => m.key)])).filter((p) => EMAIL.test(p.email)).map((p) => `${s.id}:${p.key}`));
      await checkFormButtons(t2, subs[0].callId, forms, who);
    }
    const before = await sentHistory(t2, ids, !!people);
    const pick = (lang: string) => vs[lang as Lang] ?? vs.en ?? Object.values(vs)[0]!;
    let queued = 0, noEmail = 0, again = 0;
    const batches: string[] = [];
    const byCall = new Map<string, Sub[]>(); for (const s of subs) byCall.set(s.callId, [...(byCall.get(s.callId) ?? []), s]);
    for (const [callId, list] of byCall) {
      const [call] = await t2.select().from(applyCalls).where(eq(applyCalls.id, callId));
      const [batch] = await t2.insert(applyMessageBatches).values({ callId, kind: kindOf(key), count: list.length, subject: key && !centre ? KEY_LABEL[key] : pick('en').subject, queuedBy: me.id,
        ...(centre ? { audience: centre.audience, question: centre.question ?? null, sendAt: centre.nextAttemptAt ?? null } : {}) }).returning();
      const { callId: _call, ...extra } = centre ?? { callId: '' };
      batches.push(batch.id);
      let n = 0;
      for (const s of list) {
        const chosen = people ? personsOf(s, people.get(s.id)!) : null, ok = chosen?.filter((p) => EMAIL.test(p.email)) ?? [];
        if (chosen) { noEmail += chosen.length - ok.length; if (!ok.length) continue; if (key) again += ok.filter((p) => before.get(`${s.id}:${p.key}`)?.[key]).length; }
        else { if (!EMAIL.test(s.applicantEmail)) { noEmail++; continue; } if (key && before.get(s.id)?.[key]) again++; }
        const v = pick(s.lang);
        const m = await enqueue(t2, { call, sub: s, kind: kindOf(key), dedupeKey: `tpl:${key ?? 'blank'}:${batch.id}:${s.id}`, subject: v.subject, body: v.body,
          decisionId: decisions.find((d) => d.submissionId === s.id)?.id, batchId: batch.id, queuedBy: me.id, ...(chosen ? { only: new Set(ok.map((p) => p.key)) } : {}), ...(centre ? { extra } : {}) });
        if (m) { queued += chosen ? ok.length : 1; n += chosen ? ok.length : 1; }
      }
      await t2.update(applyMessageBatches).set({ count: n }).where(eq(applyMessageBatches.id, batch.id));
      await audit(tx, me, 'apply.messages.compose', { type: 'apply_call', id: callId }, `Queued ${n} “${key ? KEY_LABEL[key] : 'Message'}” email(s) for ${call.reference}`, { batch: batch.id, template: key, sentBefore: again });
    }
    return { queued, skippedNoEmail: noEmail, sentBefore: again, batches };
  });
}

// ---------------------------------------------------------------- Sending (the queue worker)
const BACKOFF_MIN = [1, 5, 25, 60, 180];
const MAX_ATTEMPTS = 5;

/** An answer to one person is signed by the colleague who wrote it, above the email it answers (not at the very end). */
async function signedBy(db: DB, by: string | null) {
  const [u] = by ? await db.select({ name: users.name }).from(users).where(eq(users.id, by)) : [], vars = await senderVars(db, { name: u?.name ?? '' }), own = (await loadDesign(db)).signature;
  const text = /\{\{\s*sender_name\s*\}\}/.test(own) ? own.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => (vars as Record<string, string>)[k] ?? '') : [vars.sender_name, own.trim() ? own.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => (vars as Record<string, string>)[k] ?? '') : vars.organization].join('\n');
  return literal(text.trim());
}

/** Sends due messages, a few at a time. Does nothing while email sending is not set up (messages wait, visibly). */
export async function processQueue(db: DB, cfg: Config, now = new Date(), limit = 20) {
  if (!mailSettings(cfg).ready || mailPaused()) return { sent: 0, failed: 0, waiting: true };
  await db.update(applyMessages).set({ status: 'queued', updatedAt: now }).where(and(eq(applyMessages.status, 'sending'), lte(applyMessages.updatedAt, new Date(now.getTime() - 10 * 60_000))));
  const due = await db.select().from(applyMessages).where(and(eq(applyMessages.status, 'queued'), lte(applyMessages.nextAttemptAt, now))).orderBy(applyMessages.nextAttemptAt).limit(limit);
  let sent = 0, failed = 0; const held = new Map<string, { b: Brakes; tz: string }>();
  for (const m of due) {
    // an automatic email obeys the brakes until the moment it leaves: a pause or the end of the day also holds what is
    // already queued ("we have your email" may leave at any hour). One about a moment that has passed (the event, an email
    // received) is not sent at all once it was held back for a day.
    if (m.kind === 'rule') {
      let h = held.get(m.callId);
      if (!h) { const [c] = await db.select({ tz: applyCalls.timeZone }).from(applyCalls).where(eq(applyCalls.id, m.callId)); held.set(m.callId, h = { b: await brakes(db, m.callId), tz: c.tz }); }
      const free = !!m.replyToId, first = free ? m.createdAt : nextAllowed(h.b, h.tz, m.createdAt);
      const old = now.getTime() - first.getTime() > 24 * 3600_000, [r] = old && !free && m.ruleId ? await db.select({ t: applyMailRules.trigger }).from(applyMailRules).where(eq(applyMailRules.id, m.ruleId)) : [];
      if (old && (free || r?.t === 'event')) { await db.update(applyMessages).set({ status: 'cancelled', lastError: 'Not sent: it was held back for more than a day.', updatedAt: new Date() }).where(and(eq(applyMessages.id, m.id), eq(applyMessages.status, 'queued'))); continue; }
      const until = h.b.paused ? new Date(now.getTime() + 5 * 60_000) : free || inHours(h.b, h.tz, now) ? null : nextAllowed(h.b, h.tz, now);
      if (until) { await db.update(applyMessages).set({ nextAttemptAt: until }).where(and(eq(applyMessages.id, m.id), eq(applyMessages.status, 'queued'))); continue; }
    }
    const [claimed] = await db.update(applyMessages).set({ status: 'sending', attempts: m.attempts + 1, updatedAt: now }).where(and(eq(applyMessages.id, m.id), eq(applyMessages.status, 'queued'))).returning();
    if (!claimed) continue;
    // a decision email goes out only while its decision still stands and the application still carries that outcome:
    // a reopened, withdrawn or binned application must not get "you were selected" from an old queue entry (audit A-03)
    if (m.decisionId) {
      const [d] = await db.select({ status: applyDecisions.status, outcome: applyDecisions.outcome, sub: applySubmissions.status, bin: applySubmissions.deletedAt })
        .from(applyDecisions).innerJoin(applySubmissions, eq(applySubmissions.id, applyDecisions.submissionId)).where(eq(applyDecisions.id, m.decisionId));
      if (!d || d.status !== 'approved' || d.sub !== d.outcome || d.bin) {
        await db.update(applyMessages).set({ status: 'cancelled', lastError: 'Not sent: the decision no longer stands (reopened, withdrawn or in the bin).', updatedAt: new Date() }).where(eq(applyMessages.id, m.id));
        continue;
      }
    }
    // the same for a stage email queued by that stage (by hand or automatically): someone moved back, withdrawn or in the bin
    // must not be told they were shortlisted. One written in the composer (tpl:…) was chosen by a person and is sent.
    const stage = /^stage:([a-z_]+):/.exec(m.dedupeKey)?.[1];
    if (stage && stage in STAGE_KEYS) {
      const [s] = await db.select({ status: applySubmissions.status, bin: applySubmissions.deletedAt }).from(applySubmissions).where(eq(applySubmissions.id, m.submissionId));
      if (!s || s.bin || s.status !== STAGE_KEYS[stage as StageKey]) {
        await db.update(applyMessages).set({ status: 'cancelled', lastError: 'Not sent: the application is no longer at this stage.', updatedAt: new Date() }).where(eq(applyMessages.id, m.id));
        continue;
      }
    }
    // an email written for a group goes only to people still in it; a question only while it can still be answered, and a
    // reminder only while nobody answered. Whatever changed since it was planned, the wrong person is never written to.
    if (m.audience || m.question || m.kind === 'reply') {
      const [s] = await db.select({ status: applySubmissions.status, bin: applySubmissions.deletedAt }).from(applySubmissions).where(eq(applySubmissions.id, m.submissionId));
      const root = m.rootId ? (await db.select({ answer: applyMessages.answer, at: applyMessages.sentAt }).from(applyMessages).where(eq(applyMessages.id, m.rootId)))[0] : null;
      const wrote = root?.at && m.kind === 'rule' ? (await db.select({ at: applyThreads.lastInAt }).from(applyThreads).where(and(eq(applyThreads.submissionId, m.submissionId), eq(applyThreads.memberKey, m.memberKey))))[0]?.at : null;
      const why = !s || s.bin ? 'the application is in the bin' : m.audience && !fits(m.audience, s.status) ? 'the person is no longer in this group' : isQuestion(m.question) && s.status !== QUESTION[m.question].status ? 'the person is no longer in this group'
        : m.question && answerClosed(m, now) ? 'the time to answer is over' : root?.answer || (m.question && !m.decisionId && m.answer) ? 'the person has answered' : wrote && wrote > root!.at! ? 'the person wrote to you' : null;
      if (why) { await db.update(applyMessages).set({ status: 'cancelled', lastError: `Not sent: ${why}.`, updatedAt: new Date() }).where(eq(applyMessages.id, m.id)); continue; }
    }
    try {
      const lang = (['en', 'fr', 'ar'] as const).find((l) => l === m.lang) ?? 'en';
      // the receipt carries the applicant's private status link (status.ts)
      const [slug] = m.kind === 'receipt' ? await db.select({ slug: applyCalls.slug }).from(applyCalls).where(eq(applyCalls.id, m.callId)) : [];
      // "you are selected" carries the button of the forms sent at that moment (Follow-up tab); a problem there never stops the email
      const own = refs(m.body).forms, links = own.length ? await ownFormLinks(db, cfg, m.callId, m.submissionId, m.memberKey, own) : null;
      const rich = { image: await pictures(db, cfg, m.body), form: (id: string) => links?.url(id) ?? '' };
      const form = m.decisionId ? await inDecisionEmail(db, cfg, m.submissionId, m.memberKey, lang, own).catch((e) => { console.error('[apply] form button not added', (e as Error).message); return null; }) : null;
      // the answer it replies to (quoted under it, and named in its headers so mail apps keep the conversation together),
      // the files staff attached, and the Yes / No buttons of a question
      const more = await mailExtras(db, cfg, m, lang);
      const signed = m.kind === 'reply' ? await signedBy(db, m.queuedBy) : '';
      const body = [m.body.trimEnd(), isQuestion(m.question) ? answerButtons(answerUrl(cfg, m.id), m, m.question, lang, (await db.select({ tz: applyCalls.timeZone }).from(applyCalls).where(eq(applyCalls.id, m.callId)))[0]?.tz) : '', form ? literal(form.text) : '', signed, more.quote].filter(Boolean).join('\n\n');
      const msg = await compose(db, { subject: m.subject, body, lang, rich, ...(form ? { button: form.button } : {}), ...(slug ? { button: { label: STATUS_BUTTON[lang], url: statusUrl(cfg, slug.slug, m.submissionId) } } : {}), ...(signed ? { signature: '' } : {}) });
      const r = await deliver(cfg, { to: m.toEmail, subject: m.subject, ...msg, ...more.send });
      const at = new Date();
      await db.update(applyMessages).set({ status: 'sent', sentAt: at, providerMessageId: r.messageId.slice(0, 300), lastError: null, updatedAt: at }).where(eq(applyMessages.id, m.id));
      await links?.sent(at); await form?.sent(at);
      if (m.decisionId) await db.update(applyDecisions).set({ notifiedAt: at }).where(and(eq(applyDecisions.id, m.decisionId), isNull(applyDecisions.notifiedAt)));
      await db.insert(applySubmissionEvents).values({ submissionId: m.submissionId, actorId: m.queuedBy, kind: 'email', toValue: m.kind, body: m.subject, meta: { message: m.id } });
      sent++;
    } catch (e) {
      const err = String((e as Error)?.message ?? e).split('\n')[0].slice(0, 400);
      if (e instanceof MailServerDown) { await db.update(applyMessages).set({ status: 'queued', attempts: m.attempts, lastError: err, updatedAt: new Date() }).where(eq(applyMessages.id, m.id)); break; }
      const last = claimed.attempts >= MAX_ATTEMPTS;
      await db.update(applyMessages).set({ status: last ? 'failed' : 'queued', lastError: err, nextAttemptAt: new Date(Date.now() + BACKOFF_MIN[Math.min(claimed.attempts - 1, BACKOFF_MIN.length - 1)] * 60_000), updatedAt: new Date() }).where(eq(applyMessages.id, m.id));
      if (last) failed++;
    }
  }
  return { sent, failed, waiting: false };
}

export async function retry(db: DB, me: Me, id: string) {
  if (!uuid.safeParse(id).success) throw new AppError(404, 'Message not found.');
  const [m] = await db.update(applyMessages).set({ status: 'queued', attempts: 0, nextAttemptAt: new Date(), updatedAt: new Date() }).where(and(eq(applyMessages.id, id), eq(applyMessages.status, 'failed'))).returning();
  if (!m) throw new AppError(409, 'Only a failed message can be retried.');
  await audit(db, me, 'apply.messages.retry', { type: 'apply_submission', id: m.submissionId }, 'Retried a failed email');
  return { ok: true };
}
export async function cancel(db: DB, me: Me, id: string) {
  if (!uuid.safeParse(id).success) throw new AppError(404, 'Message not found.');
  const [m] = await db.update(applyMessages).set({ status: 'cancelled', updatedAt: new Date() }).where(and(eq(applyMessages.id, id), or(eq(applyMessages.status, 'queued'), eq(applyMessages.status, 'failed')))).returning();
  if (!m) throw new AppError(409, 'Only a queued or failed message can be cancelled.');
  await audit(db, me, 'apply.messages.cancel', { type: 'apply_submission', id: m.submissionId }, 'Cancelled an email');
  return { ok: true };
}

export async function listMessages(db: DB, q: { call?: string; status?: string; submission?: string }, calls: string[] | null = null) {
  const w = [within(applyMessages.callId, calls), q.call && uuid.safeParse(q.call).success ? eq(applyMessages.callId, q.call) : undefined, q.status ? eq(applyMessages.status, q.status) : undefined,
    q.submission && uuid.safeParse(q.submission).success ? eq(applyMessages.submissionId, q.submission) : undefined].filter(Boolean);
  return db.select({ id: applyMessages.id, kind: applyMessages.kind, toEmail: applyMessages.toEmail, subject: applyMessages.subject, status: applyMessages.status, attempts: applyMessages.attempts,
    lastError: applyMessages.lastError, sentAt: applyMessages.sentAt, createdAt: applyMessages.createdAt, nextAttemptAt: applyMessages.nextAttemptAt, reference: applySubmissions.reference, submissionId: applyMessages.submissionId, decisionId: applyMessages.decisionId })
    .from(applyMessages).innerJoin(applySubmissions, eq(applySubmissions.id, applyMessages.submissionId)).where(w.length ? and(...(w as never[])) : undefined).orderBy(desc(applyMessages.createdAt)).limit(500);
}

/** For the Participants tab: who among the selected (and the waiting list) got which email last, who was told the
 *  decision, and every sending with how it went. Automatic emails (receipts, stages) and other modules' are not listed. */
export async function participantEmails(db: DB, callId: string) {
  if (!uuid.safeParse(callId).success) throw new AppError(404, 'Call not found.');
  const rows = await db.select({ id: applyMessages.id, sub: applyMessages.submissionId, member: applyMessages.memberKey, batch: applyMessages.batchId, decision: applyMessages.decisionId, subject: applyMessages.subject, to: applyMessages.toEmail,
    status: applyMessages.status, error: applyMessages.lastError, sentAt: applyMessages.sentAt, at: applyMessages.createdAt, by: users.name, about: applyDecisions.outcome })
    .from(applyMessages).innerJoin(applySubmissions, eq(applySubmissions.id, applyMessages.submissionId)).leftJoin(users, eq(users.id, applyMessages.queuedBy)).leftJoin(applyDecisions, eq(applyDecisions.id, applyMessages.decisionId))
    .where(and(eq(applyMessages.callId, callId), inArray(applySubmissions.status, ['selected', 'waitlisted']), isNull(applySubmissions.deletedAt), inArray(applyMessages.kind, ['decision', 'custom'])))
    .orderBy(desc(applyMessages.createdAt));
  const last: Record<string, { id: string; subject: string; status: string; at: string }> = {}, told = new Set<string>(), informed = new Set<string>();
  type Batch = { id: string; message: string; subject: string; about: string | null; at: string; by: string | null; total: number; sent: number; waiting: number; failed: number; cancelled: number; problems: { id: string; to: string; error: string | null }[];
    people: { id: string; who: string; to: string; status: string; at: string | null; error: string | null; decision: boolean }[] };
  const batches = new Map<string, Batch>();
  for (const r of rows) {
    const who = `${r.sub}:${r.member}`;
    if (r.status !== 'cancelled') { last[who] ??= { id: r.id, subject: r.subject, status: r.status, at: (r.sentAt ?? r.at).toISOString() }; if (r.decision) told.add(who); if (r.decision && r.status === 'sent') informed.add(who); }
    const k = r.batch ?? r.id, b = batches.get(k) ?? { id: k, message: r.id, subject: r.subject, about: r.about ?? null, at: r.at.toISOString(), by: r.by, total: 0, sent: 0, waiting: 0, failed: 0, cancelled: 0, problems: [], people: [] };
    b.total++; b[r.status === 'sent' ? 'sent' : r.status === 'failed' ? 'failed' : r.status === 'cancelled' ? 'cancelled' : 'waiting']++;
    if (r.status === 'failed') b.problems.push({ id: r.id, to: r.to, error: r.error });
    b.people.push({ id: r.id, who, to: r.to, status: r.status, at: r.sentAt?.toISOString() ?? null, error: r.status === 'failed' ? r.error : null, decision: !!r.decision });
    batches.set(k, b);
  }
  return { last, /** the decision email is sent or on its way */ told: [...told], /** it has left */ informed: [...informed], sent: rows.filter((r) => r.status === 'sent').length, batches: [...batches.values()].slice(0, 200) };
}

export async function messageBody(db: DB, id: string) {
  if (!uuid.safeParse(id).success) throw new AppError(404, 'Message not found.');
  const [m] = await db.select().from(applyMessages).where(eq(applyMessages.id, id));
  if (!m) throw new AppError(404, 'Message not found.');
  return { id: m.id, to: m.toEmail, subject: m.subject, body: plain(m.body), status: m.status, lastError: m.lastError, sentAt: m.sentAt };
}

/** For the dashboard: emails waiting, failed, and whether sending is set up. */
export async function outboxSummary(db: DB, cfg: Config, calls: string[] | null = null) {
  const rows = await db.select({ s: applyMessages.status, n: sql<number>`count(*)::int` }).from(applyMessages).where(within(applyMessages.callId, calls)).groupBy(applyMessages.status);
  const by = Object.fromEntries(rows.map((r) => [r.s, r.n]));
  return { queued: (by.queued ?? 0) + (by.sending ?? 0), failed: by.failed ?? 0, sent: by.sent ?? 0, ready: mailSettings(cfg).ready };
}
