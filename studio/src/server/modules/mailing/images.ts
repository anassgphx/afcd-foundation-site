// Images in newsletters: /mail/v1/img/<media id>-<width>.jpg. The website only has WebP copies, which Outlook on
// Windows does not show, so Studio makes a JPEG (white background, metadata stripped) from the original and keeps it in
// the data folder. Only images used in a campaign, an application email or an Inbox reply are served; anything else is a 404, so the media library stays private.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { eq, sql } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { applyMessages, media, newsletterCampaigns, submissionEvents } from '../../db/schema.ts';

export const IMG_WIDTHS = [160, 208, 320, 416, 510, 1020, 1024] as const;
export const imgUrl = (cfg: Config, mediaId: string, width: number) => `${cfg.origin}/mail/v1/img/${mediaId}-${snap(width)}.jpg`;
const snap = (w: number) => IMG_WIDTHS.reduce((best, x) => (Math.abs(x - w) < Math.abs(best - w) ? x : best), IMG_WIDTHS[0] as number);

/** Is this image used by any campaign (draft, scheduled or sent)? */
export async function usedInCampaign(db: DB, mediaId: string) {
  const [r] = await db.select({ id: newsletterCampaigns.id }).from(newsletterCampaigns).where(sql`${newsletterCampaigns.content}::text like ${`%${mediaId}%`}`).limit(1);
  return !!r;
}
/** Or by an email to applicants or participants that was queued or sent (settings/email-markup.ts)? */
async function usedInMessage(db: DB, mediaId: string) {
  const [r] = await db.select({ id: applyMessages.id }).from(applyMessages).where(sql`${applyMessages.body} like ${`%](img:${mediaId}%`}`).limit(1);
  return !!r;
}

/** Or by a reply sent from the Inbox (written in the editor, inbox/mail.ts)? */
async function usedInReply(db: DB, mediaId: string) {
  const [r] = await db.select({ id: submissionEvents.id }).from(submissionEvents).where(sql`${submissionEvents.kind} = 'email_sent' and ${submissionEvents.body} like ${`%](img:${mediaId}%`}`).limit(1);
  return !!r;
}

/** The JPEG bytes for `<id>-<w>.jpg`, or null (unknown, not used in any email, or no file). */
export async function emailImage(db: DB, cfg: Config, file: string): Promise<Buffer | null> {
  const m = /^([0-9a-f-]{36})-(\d{2,4})\.jpg$/.exec(file);
  if (!m) return null;
  const [mediaId, w] = [m[1], Number(m[2])];
  if (!(IMG_WIDTHS as readonly number[]).includes(w)) return null;
  if (!(await usedInCampaign(db, mediaId)) && !(await usedInMessage(db, mediaId)) && !(await usedInReply(db, mediaId))) return null;
  return emailJpeg(db, cfg, mediaId, w);
}

/** The same bytes without that check, for Studio's own previews. */
export async function emailJpeg(db: DB, cfg: Config, mediaId: string, w: (typeof IMG_WIDTHS)[number] | number): Promise<Buffer | null> {
  const [row] = await db.select({ key: media.storageKey }).from(media).where(eq(media.id, mediaId));
  if (!row) return null;
  const dir = resolve(cfg.dataDir, 'mail-img');
  const out = resolve(dir, `${mediaId}-${w}.jpg`);
  if (existsSync(out)) return readFileSync(out);
  const files = existsSync(cfg.mediaDir) ? readdirSync(cfg.mediaDir).filter((f) => f.startsWith(`${row.key}.`) || f.startsWith(`${row.key}-`)) : [];
  const orig = files.find((f) => f.startsWith(`${row.key}.orig.`))
    ?? files.filter((f) => /-\d+\.webp$/.test(f)).sort((a, b) => Number(/-(\d+)\.webp$/.exec(b)![1]) - Number(/-(\d+)\.webp$/.exec(a)![1]))[0];
  if (!orig) return null;
  const buf = await sharp(resolve(cfg.mediaDir, orig)).rotate().resize({ width: w, withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
  mkdirSync(dir, { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`; writeFileSync(tmp, buf); renameSync(tmp, out);
  return buf;
}
