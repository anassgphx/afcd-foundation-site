// Share images: the picture WhatsApp, Facebook, LinkedIn and others show when a page's link is shared (og:image).
// Studio suggests one per page (its own photo, or its project's); nothing changes on the website until an administrator
// approves it. Approved choices live in seo_settings ('seo:share') and are written to src/data/share.json, which
// build.mjs reads. A picture set in Page settings (seo.json) wins over this one. Without share.json every page keeps
// the general picture. The files are 1200 × 630 JPEGs in assets/share/ (some apps do not show WebP previews).
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import sharp, { type Sharp } from 'sharp';
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { media, seoSettings } from '../../db/schema.ts';
import { AppError } from '../../http.ts';
import { articleFile, type ArticleSnapshot } from '../news/render.ts';
import { eventFile } from '../events/render.ts';
import type { EventSnapshot } from '../events/service.ts';
import { opportunityFile } from '../opportunities/render.ts';
import { publicationFile } from '../publications/render.ts';
import { derivativeWidths, type MediaRow } from '../media/service.ts';
import { attr, decode, meta } from './engine.ts';
import { owners, type Owner } from './service.ts';

export const KEY = 'seo:share';
export const WIDTH = 1200, HEIGHT = 630;
const MIN_W = 600, MIN_H = 315;
export const SHARE_DIR = 'assets/share';
const SHARE_FILE = /^[a-z0-9]+-[0-9a-f]{8}\.jpg$/;
const PAGE = /^[a-z0-9][a-z0-9-]*\.html$/;
/** Pages whose photos are portraits, logos or nothing to show: no photo is suggested for them (one can still be picked). */
const NO_SUGGESTION = new Set(['team.html', 'partners.html', 'privacy-policy.html', 'careers.html']);

/** One approved page: its picture (null = keep the general one) and what Studio suggested then, to notice a new photo. */
export type Choice = { mediaId: string | null; suggested?: string | null; by?: string; at?: string };
export type Choices = Record<string, Choice>;
export const publishSchema = z.object({
  pages: z.record(z.string().regex(PAGE), z.object({ mediaId: z.string().uuid().nullable() }).strict()).refine((p) => Object.keys(p).length > 0, 'Choose at least one page.'),
}).strict();

export async function savedChoices(db: DB): Promise<Choices> {
  const [r] = await db.select({ p: seoSettings.published }).from(seoSettings).where(eq(seoSettings.key, KEY));
  return ((r?.p as { pages?: Choices } | null)?.pages) ?? {};
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** Why this image may not be used as a share image, or null when it may. */
export function imageProblem(m: MediaRow | undefined): string | null {
  if (!m) return 'The photo is no longer in the Media Library.';
  if (!m.rightsConfirmed) return 'Confirm the photo’s usage rights in the Media Library first.';
  if (m.rightsExpiresOn && m.rightsExpiresOn < today()) return 'The photo’s usage rights have ended.';
  if (m.width < MIN_W || m.height < MIN_H) return `The photo is too small (${m.width} × ${m.height}). It needs at least ${MIN_W} × ${MIN_H}.`;
  return null;
}

// ---------------------------------------------------------------- the picture itself
/** Named after everything that changes how it looks, so a new crop gets a new address (apps keep old previews). */
export const shareFile = (m: MediaRow) => `${m.storageKey}-${createHash('sha1').update(JSON.stringify([1, m.width, m.height, m.focalX, m.focalY, m.crop ?? null])).digest('hex').slice(0, 8)}.jpg`;

/** The JPEG for this image, made once and kept in Studio's data folder. Returns its path. */
export async function ensureShareImage(cfg: Config, m: MediaRow): Promise<string> {
  const dir = resolve(cfg.dataDir, 'share-img'), out = resolve(dir, shareFile(m));
  if (existsSync(out)) return out;
  const widths = derivativeWidths(m);
  const src = [...widths].reverse().map((w) => resolve(cfg.mediaDir, `${m.storageKey}-${w}.webp`)).find(existsSync);
  if (!src) throw new Error(`Missing image file for “${m.originalName}”. Upload it again.`);
  const buf = await renderShare(readFileSync(src), m.focalX, m.focalY);
  mkdirSync(dir, { recursive: true });
  const tmp = `${out}.${randomBytes(4).toString('hex')}.tmp`; writeFileSync(tmp, buf); renameSync(tmp, out);
  return out;
}

/** Wide photos are cropped around their focus point; posters and other tall pictures are shown whole on a blurred copy. */
export async function renderShare(bytes: Buffer, fx = 50, fy = 50): Promise<Buffer> {
  const flat = await sharp(bytes).flatten({ background: '#ffffff' }).toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = flat.info;
  const jpeg = (s: Sharp) => s.jpeg({ quality: 82, mozjpeg: true }).toBuffer();
  if (w / h < 1.25) {
    const back = await sharp(flat.data).resize(WIDTH, HEIGHT, { fit: 'cover' }).blur(40).modulate({ brightness: 0.8 }).toBuffer();
    const front = await sharp(flat.data).resize(WIDTH, HEIGHT - 48, { fit: 'inside' }).toBuffer();
    return jpeg(sharp(back).composite([{ input: front, gravity: 'centre' }]));
  }
  const ratio = WIDTH / HEIGHT;
  const cw = Math.min(w, Math.round(h * ratio)), ch = Math.min(h, Math.round(w / ratio));
  const at = (size: number, crop: number, focus: number) => Math.max(0, Math.min(size - crop, Math.round(size * focus / 100 - crop / 2)));
  return jpeg(sharp(flat.data).extract({ left: at(w, cw, fx), top: at(h, ch, fy), width: cw, height: ch }).resize(WIDTH, HEIGHT));
}

/** The general picture: Settings → Branding, else the site's own file. Returns the file's path on disk. */
export async function generalImage(db: DB, cfg: Config): Promise<string | null> {
  const [r] = await db.select({ p: seoSettings.published }).from(seoSettings).where(eq(seoSettings.key, 'settings:branding'));
  const id = (r?.p as { socialImageMediaId?: string | null } | null)?.socialImageMediaId;
  const [m] = id ? await db.select().from(media).where(eq(media.id, id)) : [];
  if (m) return ensureShareImage(cfg, m);
  const own = resolve(cfg.siteRoot, 'assets/img/og-default.jpg');
  return existsSync(own) ? own : null;
}

// ---------------------------------------------------------------- pages and suggestions
/** Every public page of the built site (redirect pages and the error page have no link preview to speak of). */
function sitePages(cfg: Config) {
  if (!existsSync(cfg.siteRoot)) return [];
  return readdirSync(cfg.siteRoot).filter((f) => PAGE.test(f) && f !== '404.html').sort()
    .map((file) => ({ file, html: readFileSync(resolve(cfg.siteRoot, file), 'utf8') })).filter((p) => !p.html.includes('<!-- studio-redirect -->'));
}
export const pageFiles = (cfg: Config) => new Set(sitePages(cfg).map((p) => p.file));

type ProjectEntry = { slug: string; file: string | null; detail: Record<string, unknown> };
export type LiveContent = {
  articles: { snap: ArticleSnapshot }[]; events: { snap: EventSnapshot }[]; projects: ProjectEntry[];
  publications: { snap: { slug: string; coverMediaId: string | null } }[]; opportunities: { snap: { slug: string; heroMediaId?: string | null } }[];
};
const idOf = (x: unknown) => (x as { id?: string } | null | undefined)?.id ?? null;
function projectPhotos(p: ProjectEntry): string[] {
  const d = p.detail ?? {};
  const list = (k: string) => (Array.isArray(d[k]) ? (d[k] as unknown[]).map(idOf) : []);
  return [idOf(d.hero), ...list('cover'), idOf(d.poster), ...list('gallery')].filter(Boolean) as string[];
}

type Candidate = { id: string; source: string };
/** Photos each page could use, best first, with where each comes from. */
function candidates(live: LiveContent) {
  const map = new Map<string, Candidate[]>();
  const set = (file: string | null, list: (Candidate | null)[]) => { if (file) map.set(file, list.filter(Boolean) as Candidate[]); };
  const own = (id: string | null | undefined, source: string) => (id ? { id, source } : null);
  const bySlug = new Map(live.projects.map((p) => [p.slug, projectPhotos(p)]));
  for (const p of live.projects) set(p.file, projectPhotos(p).map((id) => ({ id, source: 'Project photo' })));
  for (const { snap } of live.articles) set(articleFile(snap), [own(snap.heroMediaId, 'Story photo')]);
  for (const { snap } of live.events) set(eventFile(snap.slug), [own(snap.posterMediaId, 'Event poster'), ...(snap.projectSlug ? bySlug.get(snap.projectSlug) ?? [] : []).map((id) => ({ id, source: 'Photo of its project' }))]);
  for (const { snap } of live.publications) set(publicationFile(snap.slug), [own(snap.coverMediaId, 'Publication cover')]);
  for (const { snap } of live.opportunities) set(opportunityFile(snap.slug), [own(snap.heroMediaId, 'Opportunity photo')]);
  return map;
}
/** Media Library photos shown in the page's content, in order (pages without a record of their own). */
function photosIn(html: string) {
  const main = html.match(/<main[\s\S]*<\/main>/i)?.[0] ?? '';
  return [...new Set([...main.matchAll(/<img\b[^>]*>/gi)].map((m) => attr(m[0], 'src')?.match(/assets\/media\/([a-z0-9]+)-\d+\.webp/)?.[1]).filter(Boolean) as string[])];
}

export type ShareStatus = 'waiting' | 'nophoto' | 'photo' | 'general' | 'settings';
export type SharePage = {
  file: string; title: string; description: string; owner: Owner; status: ShareStatus;
  /** the approved picture that is on the site now (null = the general picture) */
  mediaId: string | null;
  suggestion: { mediaId: string; source: string } | null;
  /** why it waits again, or why no photo could be suggested */
  note: string | null;
};

export async function shareView(db: DB, cfg: Config, live: LiveContent, overridden: Set<string>): Promise<{ pages: SharePage[]; images: Record<string, string> }> {
  const choices = await savedChoices(db), own = await owners(db, cfg), cand = candidates(live);
  const pages = sitePages(cfg);
  const found = new Map(pages.map((p) => [p.file, photosIn(p.html)]));
  const keys = [...new Set([...found.values()].flat())];
  const byKey = new Map((keys.length ? await db.select().from(media).where(inArray(media.storageKey, keys)) : []).map((m) => [m.storageKey, m]));
  const ids = [...new Set([...[...cand.values()].flat().map((c) => c.id), ...Object.values(choices).map((c) => c.mediaId).filter(Boolean) as string[]])];
  const rows = new Map([...byKey.values(), ...(ids.length ? await db.select().from(media).where(inArray(media.id, ids)) : [])].map((m) => [m.id, m]));

  const out = pages.map(({ file, html }): SharePage => {
    const list: Candidate[] = cand.get(file) ?? (NO_SUGGESTION.has(file) ? [] : (found.get(file) ?? []).map((k) => byKey.get(k)).filter((m): m is MediaRow => !!m).map((m) => ({ id: m.id, source: 'Photo on the page' })));
    const pick = list.find((c) => !imageProblem(rows.get(c.id)));
    const suggestion = pick ? { mediaId: pick.id, source: pick.source } : null;
    const blocked = list[0] && list[0].id !== pick?.id ? imageProblem(rows.get(list[0].id)) : null;
    const title = meta(html, 'og:title', 'property') || decode(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim() || file;
    const base = { file, title, description: meta(html, 'og:description', 'property') || meta(html, 'description'), owner: own.get(file) ?? { kind: 'template', label: 'Website page' }, suggestion };
    if (overridden.has(file)) return { ...base, status: 'settings', mediaId: null, note: 'Its picture is set in Page settings.' };
    const c = choices[file];
    if (c) {
      const gone = c.mediaId ? imageProblem(rows.get(c.mediaId)) : null;
      if (gone) return { ...base, status: suggestion ? 'waiting' : 'nophoto', mediaId: null, note: gone };
      const fresh = suggestion && suggestion.mediaId !== (c.suggested ?? null) && suggestion.mediaId !== c.mediaId;
      if (fresh) return { ...base, status: 'waiting', mediaId: c.mediaId, note: 'This page has a new photo since you chose.' };
      return { ...base, status: c.mediaId ? 'photo' : 'general', mediaId: c.mediaId, note: null };
    }
    return { ...base, status: suggestion ? 'waiting' : 'nophoto', mediaId: null, note: blocked };
  });
  // a version per image, so the browser fetches the preview again after a new crop
  const images = Object.fromEntries([...rows.values()].map((m) => [m.id, shareFile(m).slice(-12, -4)]));
  return { pages: out, images };
}

// ---------------------------------------------------------------- the website
/** The picture of each approved page that can be used now; the rest keep the general one (never stops another delivery). */
export async function shareEntries(db: DB, cfg: Config, choices: Choices) {
  const ids = [...new Set(Object.values(choices).map((c) => c.mediaId).filter(Boolean) as string[])];
  const rows = new Map((ids.length ? await db.select().from(media).where(inArray(media.id, ids)) : []).map((m) => [m.id, m]));
  const paths = new Map<string, string>();
  for (const [id, m] of rows) if (!imageProblem(m)) { try { paths.set(id, await ensureShareImage(cfg, m)); } catch { /* keeps the general picture; the SEO page shows it as waiting */ } }
  const pages: Record<string, { src: string; w: number; h: number; alt: string }> = {};
  for (const [file, c] of Object.entries(choices)) if (c.mediaId && paths.has(c.mediaId)) {
    const m = rows.get(c.mediaId)!;
    pages[file] = { src: `${SHARE_DIR}/${shareFile(m)}`, w: WIDTH, h: HEIGHT, alt: m.alt };
  }
  return { pages, files: new Map([...paths].map(([id, p]) => [shareFile(rows.get(id)!), p])) };
}

/** Writes src/data/share.json and the pictures; pictures no page uses any more are removed. */
export async function writeShare(db: DB, cfg: Config, choices: Choices) {
  const json = resolve(cfg.siteRoot, 'src/data/share.json'), dir = resolve(cfg.siteRoot, SHARE_DIR);
  const { pages, files } = await shareEntries(db, cfg, choices);
  if (files.size) mkdirSync(dir, { recursive: true });
  for (const [name, path] of files) if (!existsSync(resolve(dir, name))) copyFileSync(path, resolve(dir, name));
  if (existsSync(dir)) for (const f of readdirSync(dir)) if (SHARE_FILE.test(f) && !files.has(f)) rmSync(resolve(dir, f));
  if (!Object.keys(pages).length) { if (existsSync(json)) rmSync(json); return pages; }
  mkdirSync(resolve(json, '..'), { recursive: true });
  const tmp = `${json}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, source: 'AFCD Studio', pages }, null, 2) + '\n'); renameSync(tmp, json);
  return pages;
}

/** Does this built page carry this share image (or, without one, the general picture)? */
export function showsShare(html: string, src?: string) {
  const og = [...html.matchAll(/<meta property="og:image" content="([^"]*)"/g)].map((m) => m[1]);
  return src ? og.some((x) => x.endsWith(`/${src}`)) : !og.some((x) => x.includes(`/${SHARE_DIR}/`));
}

/** Checks an approval and merges it with what is already approved. */
export async function mergeChoices(db: DB, cfg: Config, live: LiveContent, overridden: Set<string>, actorId: string, pages: Record<string, { mediaId: string | null }>) {
  const view = await shareView(db, cfg, live, overridden);
  const byFile = new Map(view.pages.map((p) => [p.file, p]));
  const ids = [...new Set(Object.values(pages).map((p) => p.mediaId).filter(Boolean) as string[])];
  const rows = new Map((ids.length ? await db.select().from(media).where(inArray(media.id, ids)) : []).map((m) => [m.id, m]));
  const bad: { path: string; message: string }[] = [];
  for (const [file, p] of Object.entries(pages)) {
    const page = byFile.get(file);
    if (!page) bad.push({ path: file, message: 'This page is not on the website.' });
    else if (page.status === 'settings') bad.push({ path: file, message: `“${page.title}”: its picture is set in Page settings. Change it there.` });
    else if (p.mediaId) { const why = imageProblem(rows.get(p.mediaId)); if (why) bad.push({ path: file, message: `“${page.title}”: ${why}` }); }
  }
  if (bad.length) throw new AppError(422, bad[0].message, bad);
  const before = await savedChoices(db), at = new Date().toISOString();
  // pages that left the website drop out; everything else stays as approved
  const next: Choices = Object.fromEntries(Object.entries(before).filter(([f]) => byFile.has(f)));
  for (const [file, p] of Object.entries(pages)) next[file] = { mediaId: p.mediaId, suggested: byFile.get(file)!.suggestion?.mediaId ?? null, by: actorId, at };
  // the website only needs a new build when a page does not show its picture yet (compared with the built page itself,
  // so a new crop, or a photo that became usable again, is delivered too)
  const entries = (await shareEntries(db, cfg, next)).pages;
  for (const [file, p] of Object.entries(pages)) if (p.mediaId && !entries[file]) throw new AppError(422, `“${byFile.get(file)!.title}”: the photo’s file is missing. Upload it again.`);
  const changed = Object.keys(pages).filter((f) => !showsShare(readFileSync(resolve(cfg.siteRoot, f), 'utf8'), entries[f]?.src));
  return { next, changed };
}

export async function saveChoices(db: Pick<DB, 'insert'>, actorId: string, pages: Choices) {
  const row = { published: { pages } as Record<string, unknown>, status: 'published' as const, updatedBy: actorId, updatedAt: new Date(), publishedAt: new Date() };
  await db.insert(seoSettings).values({ key: KEY, ...row }).onConflictDoUpdate({ target: seoSettings.key, set: row });
}
/** Pages whose general picture was chosen on purpose: the audit leaves them alone. */
export const generalOnPurpose = (c: Choices) => new Set(Object.entries(c).filter(([, x]) => x.mediaId === null).map(([f]) => f));
