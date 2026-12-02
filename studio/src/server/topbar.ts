// The header's top-bar placeholders ({{opps_href}}, {{pubs_link}}) for Studio's live canvases, filled exactly like
// build.mjs does (lib/topbar.mjs), so a canvas never shows a raw placeholder.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Config } from './config.ts';
import { fillTopbar, topbarValues } from '../../../lib/topbar.mjs';

export function fillSiteTopbar(cfg: Config, html: string) {
  const file = resolve(cfg.siteRoot, 'src/data/menu.json');
  let menu = null;
  try { menu = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; } catch { /* the build would fail on it too; no menu here */ }
  return fillTopbar(html, topbarValues(resolve(cfg.siteRoot, 'src'), menu));
}
