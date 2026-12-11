// The website's visitor-counting tag, as SEO → Integrations shows it. The values are part of the General settings, so saving
// keeps a draft with its history, and "Publish settings" puts it on the website together with any other unpublished setting
// (listed in `pending`, so nothing goes live unseen).
import { z } from 'zod';
import type { DB } from '../../db/client.ts';
import type { Actor } from '../../audit.ts';
import { AppError } from '../../http.ts';
import type { Role } from '../../rbac.ts';
import * as S from './service.ts';

const pick = (g: S.Values['general']) => ({ mode: g.tagMode, analyticsId: g.analyticsId, gtmId: g.gtmId });

export async function view(db: DB) {
  const rows = await S.loadRows(db); const g = rows.general;
  return {
    saved: pick(g.draft), live: pick(g.published ?? S.DEFAULTS.general),
    // publishing with the preview build would ask search engines to ignore the whole site
    hidesSite: g.draft.environment === 'preview',
    pending: S.SITE_CATEGORIES.flatMap((c) => S.changedKeys((rows[c].published ?? S.DEFAULTS[c]) as Record<string, unknown>, rows[c].draft as Record<string, unknown>).map((k) => ({ key: `${c}.${k}` }))),
  };
}

const schema = z.object({ mode: z.enum(['analytics', 'gtm']), analyticsId: z.string(), gtmId: z.string() }).strict();
export async function save(db: DB, me: NonNullable<Actor>, role: Role, raw: unknown) {
  const r = schema.safeParse(raw);
  if (!r.success) throw new AppError(422, 'Choose Analytics or Tag Manager and check the ID.');
  const { general } = await S.loadRows(db);
  await S.save(db, me, role, 'general', { ...general.draft, tagMode: r.data.mode, analyticsId: r.data.analyticsId, gtmId: r.data.gtmId });
}

/** Refuses to publish anything but the changes the administrator was shown, or a build that hides the whole website. */
export async function checkPublish(db: DB, raw: unknown) {
  const r = z.object({ changes: z.array(z.string().max(80)).max(60) }).safeParse(raw);
  if (!r.success) throw new AppError(422, 'Reload the page and try again.');
  const v = await view(db);
  if (v.hidesSite) throw new AppError(409, 'The saved settings would hide the whole website from Google. Change “Build environment” to Production in Settings first.');
  if (JSON.stringify(v.pending.map((p) => p.key).sort()) !== JSON.stringify([...r.data.changes].sort())) throw new AppError(409, 'The settings changed in the meantime. Close this and look at the list again.');
}
