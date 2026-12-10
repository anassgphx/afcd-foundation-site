// Mailing list: the automatic welcome email. One campaign of kind 'welcome', edited like any newsletter; status
// 'draft' = off, 'live' = on. Queued when someone confirms their sign-up while it is on, once per person (the unique
// index on campaign + subscriber). Switch it off to edit it.
import { and, eq } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { newsletterCampaigns as C, newsletterMessages as M, type CampaignLang, type CampaignVersion } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';
import { audienceCount, checklist, problems } from './campaigns.ts';

type Me = NonNullable<Actor>;
const START: Record<CampaignLang, [subject: string, preheader: string, heading: string, text: string]> = {
  en: ['Welcome to the AFCD newsletter', 'Thank you for joining us.', 'Welcome!', 'Thank you for confirming your subscription.\n\nWe’ll write to you when we have news to share: open calls, programs and stories from our work.'],
  fr: ['Bienvenue dans la newsletter de l’AFCD', 'Merci de nous rejoindre.', 'Bienvenue !', 'Merci d’avoir confirmé votre abonnement.\n\nNous vous écrirons lorsque nous aurons des nouvelles à partager : appels à candidatures, programmes et histoires de notre travail.'],
  ar: ['مرحبًا بك في النشرة الإخبارية لـ AFCD', 'شكرًا لانضمامك إلينا.', 'مرحبًا بك!', 'شكرًا لتأكيد اشتراكك.\n\nسنكتب إليك عندما تكون لدينا أخبار: دعوات الترشح والبرامج وقصص من عملنا.'],
};
const starter = () => Object.fromEntries(Object.entries(START).map(([l, [subject, preheader, heading, text]]) =>
  [l, { subject, preheader, heading, body: '', buttonLabel: '', buttonUrl: '', blocks: [{ id: 'welcome1', type: 'text', text }] }])) as Record<CampaignLang, CampaignVersion>;

export async function welcome(db: DB) {
  const [c] = await db.select().from(C).where(eq(C.kind, 'welcome'));
  return c ?? null;
}
/** The welcome email, written as a starting draft (off) the first time. */
export async function ensureWelcome(db: DB, me: Me) {
  const cur = await welcome(db);
  if (cur) return cur;
  const [c] = await db.insert(C).values({ kind: 'welcome', title: 'Welcome email', content: starter(), createdBy: me.id, updatedBy: me.id }).onConflictDoNothing().returning();
  if (c) await audit(db, me, 'mailing.campaign_create', { type: 'campaign', id: c.id }, 'Started the welcome email (off)');
  return (await welcome(db))!;
}
export async function switchWelcome(db: DB, cfg: Config, me: Me, on: boolean) {
  const c = await welcome(db);
  if (!c) throw new AppError(404, 'Write the welcome email first.');
  if ((c.status === 'live') === on) return c;
  if (on) {
    const bad = problems(c)[0] ?? (await checklist(db, cfg, c, await audienceCount(db, c.audience))).find((x) => x.required && !x.ok)?.detail;
    if (bad) throw new AppError(422, bad);
  }
  const [u] = await db.update(C).set({ status: on ? 'live' : 'draft', updatedBy: me.id }).where(and(eq(C.id, c.id), eq(C.status, c.status))).returning();
  if (!u) throw new AppError(409, 'Someone else just changed this. Reload the page.');
  await audit(db, me, 'mailing.welcome', { type: 'campaign', id: c.id }, on ? 'Switched the welcome email on' : 'Switched the welcome email off');
  return u;
}
/** Called when a person confirms their sign-up. */
export async function queueWelcome(db: DB, s: { id: string; email: string; lang: string }) {
  const c = await welcome(db);
  if (c?.status === 'live') await db.insert(M).values({ kind: 'welcome', campaignId: c.id, subscriberId: s.id, toEmail: s.email, lang: s.lang }).onConflictDoNothing();
}
