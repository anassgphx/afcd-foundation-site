// "x days left" on the Open calls page (/apply), in English, French or Arabic. Used by apply.ts; tested on its own.
export type Lng = 'en' | 'fr' | 'ar';
export function daysLeftText(closesAt: Date, now: Date, lang: Lng) {
  const ms = closesAt.getTime() - now.getTime();
  if (ms <= 0) return { en: 'Closed', fr: 'Clos', ar: 'مغلقة' }[lang];
  const h = Math.ceil(ms / 3_600_000);
  if (h <= 24) return lang === 'fr' ? (h === 1 ? 'Ferme dans moins d’une heure' : `Ferme dans ${h} heures`) : lang === 'ar' ? (h === 1 ? 'تُغلق خلال أقل من ساعة' : h === 2 ? 'تُغلق خلال ساعتين' : h <= 10 ? `تُغلق خلال ${h} ساعات` : `تُغلق خلال ${h} ساعة`) : (h === 1 ? 'Closes within the hour' : `Closes in ${h} hours`);
  const d = Math.ceil(ms / 86_400_000);
  if (lang === 'fr') return `Plus que ${d} jours`;
  if (lang === 'ar') return d === 2 ? 'بقي يومان' : d <= 10 ? `بقيت ${d} أيام` : `بقي ${d} يومًا`;
  return `${d} days left`;
}
