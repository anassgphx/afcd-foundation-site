// Profile photos: each user can upload, crop, re-crop, replace or remove their own. The upload is kept as a reduced
// original (<hex>-orig.webp, rotated upright, no metadata such as GPS) so it can be re-cropped later; the square the user
// chose is cut from it into a small WebP (<hex>.webp, a new name on every crop so pages pick it up). Both live in
// <data>/avatars and are only ever served to signed-in Studio users. Nothing here is copied to the public website.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { users } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { audit, type Actor } from '../../audit.ts';

type Me = NonNullable<Actor>;
export type Crop = { x: number; y: number; size: number };   // x, y: fractions of width / height; size: of the shorter side
type Stored = Crop & { orig: string };

export const AVATAR_MAX_BYTES = 8 * 1024 * 1024;
const SIZE = 320;        // shown at up to 80 px: sharp on 4x screens
const ORIG_MAX = 1600;   // the kept original, enough to re-crop a face
const ALLOWED = new Set(['jpeg', 'png', 'webp', 'avif', 'heif']);
export const AVATAR_FILE = /^[0-9a-f]{24}\.webp$/;
const ORIG_FILE = /^[0-9a-f]{24}$/;

export const avatarDir = (cfg: Config) => resolve(cfg.dataDir, 'avatars');
export const avatarUrl = (key: string | null | undefined) => (key && AVATAR_FILE.test(key) ? `/studio/avatar/${key}` : null);
const origPath = (cfg: Config, orig: string) => resolve(avatarDir(cfg), `${orig}-orig.webp`);
const hex = () => randomBytes(12).toString('hex');

export const cropSchema = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), size: z.number().gt(0).max(1) }).strict();
/** The crop from a form field (JSON text); a missing one means "the centred square". */
export function parseCrop(raw: unknown): Crop | null {
  if (raw === undefined || raw === null || raw === '') return null;
  let v: unknown;
  try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { throw new AppError(422, 'The crop is not valid.'); }
  const r = cropSchema.safeParse(v);
  if (!r.success) throw new AppError(422, 'The crop is not valid.');
  return r.data;
}

function unlink(p: string) { try { if (existsSync(p)) unlinkSync(p); } catch { /* a leftover file is harmless */ } }
function removeFiles(cfg: Config, key: string | null, crop: Stored | null, keepOrig = false) {
  if (key && AVATAR_FILE.test(key)) unlink(resolve(avatarDir(cfg), key));
  if (!keepOrig && crop?.orig && ORIG_FILE.test(crop.orig)) unlink(origPath(cfg, crop.orig));
}

/** Cuts the square from the kept original (pixels clamped inside the picture) and writes a new small file. */
async function cut(cfg: Config, orig: string, c: Crop | null) {
  const img = sharp(origPath(cfg, orig));
  const { width: W = 0, height: H = 0 } = await img.metadata();
  if (!W || !H) throw new AppError(409, 'The original photo is missing. Upload it again.');
  const short = Math.min(W, H);
  const crop = c ?? { x: (W - short) / 2 / W, y: (H - short) / 2 / H, size: 1 };
  const side = Math.max(16, Math.min(short, Math.round(crop.size * short)));
  const left = Math.max(0, Math.min(W - side, Math.round(crop.x * W)));
  const top = Math.max(0, Math.min(H - side, Math.round(crop.y * H)));
  const key = `${hex()}.webp`;
  await img.extract({ left, top, width: side, height: side }).resize(SIZE, SIZE).webp({ quality: 82, effort: 5 })
    .toFile(resolve(avatarDir(cfg), key));
  return { key, crop: { x: left / W, y: top / H, size: side / short } };
}

async function current(db: DB, id: string) {
  const [u] = await db.select({ avatarKey: users.avatarKey, avatarCrop: users.avatarCrop }).from(users).where(eq(users.id, id));
  return { key: u?.avatarKey ?? null, crop: (u?.avatarCrop as Stored | null) ?? null };
}

/** A new photo (or a replacement): keeps a reduced original and saves the chosen square. */
export async function setOwn(db: DB, cfg: Config, me: Me, file: { name: string; bytes: Uint8Array }, crop: Crop | null) {
  if (file.bytes.byteLength === 0) throw new AppError(422, 'The file is empty.');
  if (file.bytes.byteLength > AVATAR_MAX_BYTES) throw new AppError(422, 'The photo is larger than 8 MB.');
  let fmt: string | undefined;
  try { fmt = (await sharp(file.bytes, { limitInputPixels: 50_000_000 }).metadata()).format; }
  catch { throw new AppError(422, 'This file is not a supported image. Use a JPEG, PNG or WebP photo.'); }
  if (!fmt || !ALLOWED.has(fmt)) throw new AppError(422, 'Use a JPEG, PNG or WebP photo.');
  const orig = hex();
  mkdirSync(avatarDir(cfg), { recursive: true });
  try {
    // upright like the camera meant it, flattened on white, reduced; sharp drops EXIF/GPS unless asked to keep it
    const out = await sharp(file.bytes, { limitInputPixels: 50_000_000 }).rotate().flatten({ background: '#ffffff' })
      .resize(ORIG_MAX, ORIG_MAX, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85, effort: 4 }).toBuffer();
    writeFileSync(origPath(cfg, orig), out);
  } catch { throw new AppError(422, 'This photo could not be read. Try another file.'); }
  const made = await cut(cfg, orig, crop);
  const before = await current(db, me.id);
  await db.update(users).set({ avatarKey: made.key, avatarCrop: { orig, ...made.crop }, updatedAt: new Date() }).where(eq(users.id, me.id));
  removeFiles(cfg, before.key, before.crop);
  await audit(db, me, before.key ? 'account.photo_replaced' : 'account.photo_added', { type: 'user', id: me.id }, me.email);
  return { ok: true, avatarUrl: avatarUrl(made.key), crop: made.crop };
}

/** Re-crops your photo from its kept original. */
export async function recropOwn(db: DB, cfg: Config, me: Me, raw: unknown) {
  const crop = parseCrop(raw);
  if (!crop) throw new AppError(422, 'The crop is not valid.');
  const before = await current(db, me.id);
  if (!before.key || !before.crop?.orig || !ORIG_FILE.test(before.crop.orig) || !existsSync(origPath(cfg, before.crop.orig))) throw new AppError(409, 'Add a photo first.');
  const made = await cut(cfg, before.crop.orig, crop);
  await db.update(users).set({ avatarKey: made.key, avatarCrop: { orig: before.crop.orig, ...made.crop }, updatedAt: new Date() }).where(eq(users.id, me.id));
  removeFiles(cfg, before.key, before.crop, true);
  await audit(db, me, 'account.photo_cropped', { type: 'user', id: me.id }, me.email);
  return { ok: true, avatarUrl: avatarUrl(made.key), crop: made.crop };
}

/** The kept original of your own photo, for the crop tool. */
export async function originalOwn(db: DB, cfg: Config, me: Me) {
  const { crop } = await current(db, me.id);
  if (!crop?.orig || !ORIG_FILE.test(crop.orig) || !existsSync(origPath(cfg, crop.orig))) return null;
  return readFileSync(origPath(cfg, crop.orig));
}

/** Removes your photo and its original; the initials show again. */
export async function removeOwn(db: DB, cfg: Config, me: Me) {
  const before = await current(db, me.id);
  if (!before.key && !before.crop) return { ok: true, avatarUrl: null };
  await db.update(users).set({ avatarKey: null, avatarCrop: null, updatedAt: new Date() }).where(eq(users.id, me.id));
  removeFiles(cfg, before.key, before.crop);
  await audit(db, me, 'account.photo_removed', { type: 'user', id: me.id }, me.email);
  return { ok: true, avatarUrl: null };
}

/** The crop to show in the profile (without the internal file name). */
export const publicCrop = (c: unknown): Crop | null => { const s = c as Stored | null; return s ? { x: s.x, y: s.y, size: s.size } : null; };
