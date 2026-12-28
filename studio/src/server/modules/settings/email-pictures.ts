// Pictures and links in emails written with the light markup (settings/email-markup.ts), for the Inbox's replies.
// The same rules as the application emails (apply/messages.ts): links that open nothing and pictures no longer in the
// media library are refused before sending; a sent email points at Studio's /mail/v1/img/ address, a preview carries the
// picture's own bytes so it shows before anything is sent.
import { inArray } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { media } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { refs } from './email-markup.ts';
import { emailJpeg, imgUrl } from '../mailing/images.ts';

export const PIC_W = 512;   // the width of the text in the email

/** Refuses dead links, form buttons (only application emails have them) and missing pictures. */
export async function checkParts(db: DB, body: string) {
  const r = refs(body);
  if (r.bad[0]) throw new AppError(422, `This link does not work: ${r.bad[0].slice(0, 120)}. A link starts with https://.`);
  if (r.forms.length) throw new AppError(422, 'A form button can only be used in emails to applicants.');
  if (r.images.length && (await db.select({ id: media.id }).from(media).where(inArray(media.id, r.images))).length !== r.images.length)
    throw new AppError(409, 'A picture in this email is no longer in the media library. Remove it or choose another.');
}

/** The pictures of a body: addresses on Studio for the email itself, or the picture's bytes inside a preview. */
export async function pictures(db: DB, cfg: Config, body: string, inside = false) {
  const ids = refs(body).images, out = new Map<string, { url: string; width: number }>();
  if (ids.length) for (const m of await db.select({ id: media.id, width: media.width }).from(media).where(inArray(media.id, ids))) {
    const jpg = inside ? await emailJpeg(db, cfg, m.id, PIC_W * 2).catch(() => null) : null;
    if (!inside || jpg) out.set(m.id, { url: jpg ? `data:image/jpeg;base64,${jpg.toString('base64')}` : imgUrl(cfg, m.id, PIC_W * 2), width: Math.min(PIC_W, m.width || PIC_W) });
  }
  return (id: string) => out.get(id) ?? null;
}

/** Small pictures for the editor, by media id (a draft reopened later shows the pictures it holds). */
export async function thumbs(db: DB, ids: string[]): Promise<Record<string, string>> {
  const want = [...new Set(ids)].filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 50);
  return want.length ? Object.fromEntries((await db.select({ id: media.id, key: media.storageKey }).from(media).where(inArray(media.id, want))).map((m) => [m.id, `/studio/media-file/${m.key}-480.webp`])) : {};
}
