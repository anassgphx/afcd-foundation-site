// AFCD Apply → which questions ask who someone is or how to reach them: name, email, phone (the applicant's or anyone
// else's, such as a second participant). Their answers are read in the application only: never charted, never sent to the
// Analytics tab. Decided from the question's type, its "applicant" marking, its ID and its wording in all three languages,
// because a form can ask for a phone number in a plain text question.
import { applicantField, type Field, type FormDef } from './engine.ts';

const CONTACT = /e-?mail|courriel|adresse [ée]lectronique|بريد|إيميل|ايميل|\b(tele)?phones?\b|\bt[ée]l(?:[ée]phone)?(?![a-zà-ÿ])|\b(mobile|cell) (number|no)\b|whats ?app|\bgsm\b|num[ée]ro (de )?portable|هاتف|جوال|واتساب|رقم (الاتصال|التواصل|النقال)/i;
const NAME = /\b(sur|fore)?names?\b|\bnoms?\b|\bpr[ée]noms?\b|اسم|إسم|أسماء|النسب(?!ة)|اللقب/i;
/** the name of a thing, not of a person: "Team name", "Nom du projet", "اسم الفريق" */
const THING = /team|project|idea|organi[sz]ation|company|business|school|universit|college|association|cooperative|co-op|institut|start-?up|program|group|club|brand|city|town|village|product|[ée]quipe|projet|id[ée]e|entreprise|soci[ée]t[ée]|[ée]cole|[ée]tablissement|coop[ée]rative|structure|ville|commune|produit|فريق|مشروع|فكرة|مؤسسة|جمعية|شركة|منظمة|مدرسة|جامعة|تعاونية|نادي|مدينة|قرية|مجموعة|برنامج/i;
const PERSON = /(full|first|last|family|given|your) names?|members?|participants?|persons?|people|leader|contact|referee|guardian|parent|team ?mate|membre|personne|responsable|nom complet|pr[ée]nom|r[ée]f[ée]rent|tuteur|الكامل|الشخصي|العائلي|أعضاء|عضو|المشارك|مسؤول|قائد/i;
const HOW_MANY = /how many|number of|combien|nombre de|كم عدد|عدد/i;

export function isPersonal(f: Field, def: FormDef): boolean {
  if (f.type === 'email' || f.type === 'phone') return true;
  const text = f.type === 'short_text' || f.type === 'long_text';
  if (!text && f.type !== 'number') return false;                        // a choice or a date says nothing that names someone
  if (f.applicant === 'name' || f.applicant === 'email' || f.applicant === 'phone') return true;
  for (const role of ['name', 'phone'] as const) if (applicantField(def, role)?.id === f.id && applicantField(def, 'city')?.id !== f.id) return true;
  for (const s of [f.label?.en, f.label?.fr, f.label?.ar, f.id.replace(/_/g, ' ')]) {
    if (!s) continue;
    const contact = CONTACT.test(s), name = NAME.test(s);
    if (f.type === 'number') { if (contact && !HOW_MANY.test(s)) return true; continue; }
    // a long answer is private only when the question is about people's details, not when it merely mentions email
    if (f.type === 'long_text') { if ((contact && (name || PERSON.test(s) || s.length <= 40)) || (name && PERSON.test(s))) return true; continue; }
    if (contact || (name && (!THING.test(s) || PERSON.test(s)))) return true;
  }
  return false;
}
/** A short answer that is itself an email address or a phone number (written in the wrong question): never a chart label. */
export const PERSONAL_VALUE = String.raw`(@[^ ]+\.)|(^[+0-9][0-9 ().-]{7,}$)`;
