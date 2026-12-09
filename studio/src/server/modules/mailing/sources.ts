// "Insert from the website": published News & Stories, upcoming Events, open calls (AFCD Apply), Opportunities and
// Publications, as ready-made newsletter cards (photo, title, short text, link to the live page in the email's
// language). Only what is live on the website is offered. Also the starting points (templates) that fill a campaign,
// including "This month at AFCD", which assembles the latest items. Template wording exists in English, French and
// Arabic; website items keep their own text (calls use their French/Arabic texts when the call has them).
import { inArray } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { media } from '../../db/schema.ts';
import type { Publisher } from '../publish/service.ts';
import { articleFile } from '../news/render.ts';
import { eventFile, isUpcoming, todayMorocco } from '../events/render.ts';
import { opportunityFile, oppState } from '../opportunities/render.ts';
import { publicationFile } from '../publications/render.ts';
import { applyFile } from '../apply/render.ts';
import { listItems } from '../apply/listing.ts';
import { brand } from '../settings/email-layout.ts';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadRow } from '../translations/service.ts';
import { prettyPath } from '../../../../../lib/urls.mjs';
import type { Block, CardSource } from './blocks.ts';
import type { Lang } from './i18n.ts';

export type SourceItem = { source: CardSource; refId: string; title: string; text: string; meta: string; url: string; mediaId: string | null; alt: string; date: string; thumb?: string };

const LOCALE: Record<Lang, string> = { en: 'en-GB', fr: 'fr-FR', ar: 'ar-MA' };
const day = (iso: string | null | undefined, lang: Lang) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString(LOCALE[lang], { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
const short = (s: string, max = 220) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`; };

const WORDS = {
  en: { news: 'News', event: 'Event', call: 'Open call', opportunity: 'Opportunity', publication: 'Publication', deadline: 'Apply by', opens: 'Opens', readMore: 'Read more', apply: 'Apply now', online: 'Online' },
  fr: { news: 'Actualité', event: 'Événement', call: 'Appel ouvert', opportunity: 'Opportunité', publication: 'Publication', deadline: 'Candidatures jusqu’au', opens: 'Ouverture le', readMore: 'Lire la suite', apply: 'Postuler', online: 'En ligne' },
  ar: { news: 'خبر', event: 'فعالية', call: 'دعوة مفتوحة', opportunity: 'فرصة', publication: 'منشور', deadline: 'آخر أجل', opens: 'يفتح في', readMore: 'اقرأ المزيد', apply: 'ترشّح الآن', online: 'عن بُعد' },
} as const;
export const readMoreIn = (lang: Lang) => WORDS[lang].readMore;

/** Live website items for the "Insert from the website" panel, newest / soonest first. */
export async function sources(db: DB, cfg: Config, publisher: Publisher, lang: Lang, now = new Date()) {
  const site = { url: await siteBase(db) }, pre = await langPrefix(db, cfg, lang);
  const link = (file: string) => `${site.url}${pre}${prettyPath(file)}`;
  const w = WORDS[lang], today = todayMorocco(now);
  const out: SourceItem[] = [];

  for (const { id, snap: s } of (await publisher.liveArticles()).slice(0, 12)) {
    const file = articleFile(s);
    out.push({ source: 'news', refId: id, title: s.title, text: short(s.excerpt), meta: [w.news, day(s.publishDate, lang)].filter(Boolean).join(' · '), url: s.externalUrl || (file ? link(file) : ''), mediaId: s.heroMediaId, alt: '', date: s.publishDate });
  }
  const events = (await publisher.liveEvents()).filter((e) => isUpcoming(e.snap, today)).sort((a, b) => a.snap.startDate.localeCompare(b.snap.startDate));
  for (const { id, snap: s } of events.slice(0, 12)) {
    const when = [day(s.startDate, lang), s.endDate && s.endDate !== s.startDate ? day(s.endDate, lang) : ''].filter(Boolean).join(' – ');
    out.push({ source: 'event', refId: id, title: s.title, text: short(s.summary), meta: [w.event, when, s.online ? w.online : s.location].filter(Boolean).join(' · '), url: link(eventFile(s.slug)), mediaId: s.posterMediaId ?? null, alt: '', date: s.startDate });
  }
  for (const it of (await listItems(db, now)).filter((x) => x.state === 'open' || x.state === 'upcoming').slice(0, 12)) {
    const c = it.call, tr = lang === 'en' ? undefined : c.i18n?.[lang];
    const deadline = c.closesAt ? `${w.deadline} ${day(c.closesAt.toISOString(), lang)}` : '';
    const opens = it.state === 'upcoming' && c.opensAt ? `${w.opens} ${day(c.opensAt.toISOString(), lang)}` : '';
    out.push({ source: 'call', refId: c.id, title: tr?.title || c.title, text: short(tr?.summary || c.summary), meta: [w.call, opens || deadline].filter(Boolean).join(' · '), url: link(applyFile(c.slug)), mediaId: c.heroMediaId ?? null, alt: '', date: (c.closesAt ?? c.opensAt ?? now).toISOString() });
  }
  for (const { id, snap: s } of (await publisher.liveOpportunities()).filter((o) => oppState(o.snap, today) !== 'closed').slice(0, 12)) {
    out.push({ source: 'opportunity', refId: id, title: s.title, text: short(s.summary), meta: [w.opportunity, s.deadline ? `${w.deadline} ${day(s.deadline, lang)}` : ''].filter(Boolean).join(' · '), url: link(opportunityFile(s.slug)), mediaId: s.heroMediaId ?? null, alt: '', date: s.deadline ?? '' });
  }
  const pubs = (await publisher.livePublications()).sort((a, b) => (b.snap.publishedOn ?? '').localeCompare(a.snap.publishedOn ?? ''));
  for (const { id, snap: s } of pubs.slice(0, 12)) {
    out.push({ source: 'publication', refId: id, title: s.title, text: short(s.summary), meta: [w.publication, day(s.publishedOn, lang)].filter(Boolean).join(' · '), url: s.externalUrl || link(publicationFile(s.slug)), mediaId: s.coverMediaId ?? null, alt: '', date: s.publishedOn ?? '' });
  }
  // the image's own alt text from the media library
  const ids = [...new Set(out.map((x) => x.mediaId).filter(Boolean))] as string[];
  const rows = ids.length ? await db.select({ id: media.id, alt: media.alt, key: media.storageKey }).from(media).where(inArray(media.id, ids)) : [];
  const byId = new Map(rows.map((m) => [m.id, m]));
  for (const x of out) { const m = x.mediaId ? byId.get(x.mediaId) : undefined; x.alt = m ? (m.alt || x.title) : ''; if (m) x.thumb = `/studio/media-file/${m.key}-480.webp`; else x.mediaId = null; }
  return out.filter((x) => x.title && x.url);
}

/** Is French / Arabic public on the live website ("Public on the live site" in Studio → Translations, as published)?
 *  English always is. While a language is switched off its /fr or /ar pages don't exist, so newsletter links in that
 *  language go to the English pages. */
export async function siteLangLive(db: DB, cfg: Config, lang: Lang): Promise<boolean> {
  if (lang === 'en') return true;
  const row = await loadRow(db, lang);
  const pub = row?.published as { live?: boolean } | null | undefined;
  if (pub && typeof pub.live === 'boolean') return pub.live;
  const f = resolve(cfg.siteRoot, 'src/i18n', `${lang}.json`);
  try { return existsSync(f) && JSON.parse(readFileSync(f, 'utf8')).status === 'approved'; } catch { return false; }
}
/** Path prefix for website links in a language: '/fr', '/ar', or '' (English, or a language switched off). */
export const langPrefix = async (db: DB, cfg: Config, lang: Lang) => (lang !== 'en' && (await siteLangLive(db, cfg, lang)) ? `/${lang}` : '');
/** Website links to /fr/… or /ar/… pages turned into the English page (for a language switched off on the site). */
export function toEnglishLinks(s: string, base: string, lang: Lang) {
  if (lang === 'en') return s;
  const b = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return s.replace(new RegExp(`${b}/${lang}(?=/|"|'|\\s|\\)|<|$)`, 'g'), base);
}

/** The website's address from Settings (canonical URL), without the trailing slash. */
export const siteBase = async (db: DB) => (await brand(db)).siteUrl.replace(/\/+$/, '');

const bid = () => Math.random().toString(36).slice(2, 10);
export const cardOf = (x: SourceItem, layout: 'full' | 'compact' = 'compact'): Block => ({ id: bid(), type: 'card', source: x.source, refId: x.refId, title: x.title, text: x.text, meta: x.meta, url: x.url, mediaId: x.mediaId, alt: x.alt, cta: '', layout });

// ---------------------------------------------------------------- Starting points
export const TEMPLATES = ['monthly', 'call', 'event', 'thanks'] as const;
export type TemplateKey = (typeof TEMPLATES)[number];
export const TEMPLATE_LABEL: Record<TemplateKey, { title: string; hint: string }> = {
  monthly: { title: 'This month at AFCD', hint: 'The latest news, upcoming events and open calls from the website, ready to edit.' },
  call: { title: 'Open call announcement', hint: 'Invite people to apply to an open call, with its deadline and an Apply button.' },
  event: { title: 'Event invitation', hint: 'Invite people to the next event: date, place and a short programme.' },
  thanks: { title: 'Thank-you / impact update', hint: 'Thank your community with a result, a photo and a quote.' },
};
type T = { subject: string; preheader: string; heading: string; intro: string; more?: string; button: string; outro?: string };
const COPY: Record<TemplateKey, Record<Lang, T>> = {
  monthly: {
    en: { subject: 'This month at AFCD', preheader: 'News, events and open calls from Ait Ourir and across Morocco.', heading: 'This month at AFCD', intro: 'Hello,\n\nHere is what happened at AFCD this month, and what is coming next.', more: 'Coming up', button: 'Visit our website', outro: 'Thank you for being part of our community.' },
    fr: { subject: 'Ce mois-ci à l’AFCD', preheader: 'Actualités, événements et appels ouverts d’Aït Ourir et de tout le Maroc.', heading: 'Ce mois-ci à l’AFCD', intro: 'Bonjour,\n\nVoici ce qui s’est passé à l’AFCD ce mois-ci, et ce qui arrive bientôt.', more: 'À venir', button: 'Visiter notre site', outro: 'Merci de faire partie de notre communauté.' },
    ar: { subject: 'هذا الشهر في AFCD', preheader: 'أخبار وفعاليات ودعوات مفتوحة من آيت أورير ومن مختلف أنحاء المغرب.', heading: 'هذا الشهر في AFCD', intro: 'مرحبًا،\n\nإليك ما حدث في AFCD هذا الشهر، وما ينتظرنا قريبًا.', more: 'قريبًا', button: 'زر موقعنا', outro: 'شكرًا لكونك جزءًا من مجتمعنا.' },
  },
  call: {
    en: { subject: 'Applications are open', preheader: 'A new call is open. Apply before the deadline.', heading: 'Applications are open', intro: 'Hello,\n\nWe are looking for participants for our next programme. Read who can apply and how, and share it with someone who should hear about it.', button: 'Apply now' },
    fr: { subject: 'Les candidatures sont ouvertes', preheader: 'Un nouvel appel est ouvert. Postulez avant la date limite.', heading: 'Les candidatures sont ouvertes', intro: 'Bonjour,\n\nNous recherchons des participantes et participants pour notre prochain programme. Découvrez qui peut postuler et comment, et partagez l’appel autour de vous.', button: 'Postuler' },
    ar: { subject: 'الترشيحات مفتوحة', preheader: 'دعوة جديدة مفتوحة. ترشّح قبل آخر أجل.', heading: 'الترشيحات مفتوحة', intro: 'مرحبًا،\n\nنبحث عن مشاركات ومشاركين في برنامجنا القادم. تعرّف على من يمكنه الترشح وكيف، وشارك الدعوة مع من يهمه الأمر.', button: 'ترشّح الآن' },
  },
  event: {
    en: { subject: 'You’re invited', preheader: 'Join us at our next event.', heading: 'You’re invited', intro: 'Hello,\n\nWe would love to see you at our next event. Here are the details.', button: 'See the event', outro: 'Programme\n\n**10:00** Welcome\n**10:30** …\n**12:00** …' },
    fr: { subject: 'Vous êtes invité·e', preheader: 'Rejoignez-nous à notre prochain événement.', heading: 'Vous êtes invité·e', intro: 'Bonjour,\n\nNous serions ravis de vous voir à notre prochain événement. Voici les détails.', button: 'Voir l’événement', outro: 'Programme\n\n**10h00** Accueil\n**10h30** …\n**12h00** …' },
    ar: { subject: 'أنت مدعو', preheader: 'انضم إلينا في فعاليتنا القادمة.', heading: 'أنت مدعو', intro: 'مرحبًا،\n\nيسعدنا حضورك في فعاليتنا القادمة. إليك التفاصيل.', button: 'تفاصيل الفعالية', outro: 'البرنامج\n\n**10:00** الاستقبال\n**10:30** …\n**12:00** …' },
  },
  thanks: {
    en: { subject: 'Thank you: here is what we did together', preheader: 'A short update on what your support made possible.', heading: 'Thank you', intro: 'Hello,\n\nBecause of you, **[number] young people** took part in our programmes this year. Here is one of their stories.', button: 'Read more stories', outro: '“Write a short quote from a participant here.”' },
    fr: { subject: 'Merci : voici ce que nous avons fait ensemble', preheader: 'Un court bilan de ce que votre soutien a rendu possible.', heading: 'Merci', intro: 'Bonjour,\n\nGrâce à vous, **[nombre] jeunes** ont participé à nos programmes cette année. Voici l’une de leurs histoires.', button: 'Lire d’autres histoires', outro: '« Écrivez ici une courte citation d’une participante ou d’un participant. »' },
    ar: { subject: 'شكرًا لكم: هذا ما أنجزناه معًا', preheader: 'لمحة قصيرة عمّا جعله دعمكم ممكنًا.', heading: 'شكرًا لكم', intro: 'مرحبًا،\n\nبفضلكم، شارك **[العدد] من الشباب** في برامجنا هذه السنة. إليكم إحدى قصصهم.', button: 'اقرأ قصصًا أخرى', outro: '«اكتب هنا اقتباسًا قصيرًا لأحد المشاركين.»' },
  },
};

/** A filled campaign version for one template and language (website items pulled live). */
export async function starter(db: DB, cfg: Config, publisher: Publisher, key: TemplateKey, lang: Lang, now = new Date()) {
  const t = COPY[key][lang], site = { url: await siteBase(db) }, pre = await langPrefix(db, cfg, lang);
  const home = `${site.url}${pre}/`;
  const items = await sources(db, cfg, publisher, lang, now);
  const of = (s: CardSource) => items.filter((x) => x.source === s);
  const text = (s: string): Block => ({ id: bid(), type: 'text', text: s });
  const blocks: Block[] = [text(t.intro)];
  if (key === 'monthly') {
    const news = of('news').slice(0, 3), next = [...of('call').slice(0, 2), ...of('event').slice(0, 2), ...of('opportunity').slice(0, 1)];
    news.forEach((n, i) => blocks.push(cardOf(n, i === 0 && n.mediaId ? 'full' : 'compact')));
    if (next.length) { blocks.push({ id: bid(), type: 'heading', text: t.more! }); next.forEach((n) => blocks.push(cardOf(n))); }
    blocks.push({ id: bid(), type: 'divider' }, text(t.outro!), { id: bid(), type: 'button', label: t.button, url: home });
  } else if (key === 'call') {
    const c = of('call')[0];
    if (c) blocks.push(cardOf(c, c.mediaId ? 'full' : 'compact'));
    blocks.push({ id: bid(), type: 'button', label: t.button, url: c?.url ?? `${site.url}${pre}/apply` });
  } else if (key === 'event') {
    const e = of('event')[0];
    if (e) blocks.push(cardOf(e, e.mediaId ? 'full' : 'compact'));
    blocks.push(text(t.outro!), { id: bid(), type: 'button', label: t.button, url: e?.url ?? `${site.url}${pre}${prettyPath('events.html')}` });
  } else {
    const story = of('news')[0];
    if (story) blocks.push(cardOf(story, story.mediaId ? 'full' : 'compact'));
    blocks.push({ id: bid(), type: 'quote', text: t.outro!.replace(/^[“«]|[”»]$/g, ''), cite: '' }, { id: bid(), type: 'button', label: t.button, url: `${site.url}${pre}${prettyPath('news.html')}` });
  }
  return { subject: t.subject, preheader: t.preheader, heading: t.heading, body: '', buttonLabel: '', buttonUrl: '', blocks };
}
