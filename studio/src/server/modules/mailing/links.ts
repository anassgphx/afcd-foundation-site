// Mailing list: how many times each link of a newsletter was clicked. Totals only: every recipient gets the same
// /mail/v1/l/<id> link, and a click adds one to a counter (no person, IP or time is kept). Only links inside sent HTML
// emails; unsubscribe links, mailto:, tests, previews and the text version are left as they are.
import { and, desc, eq, sql } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { newsletterLinks as L } from '../../db/schema.ts';

const A_HREF = /(<a\b[^>]*?\shref=")(https:\/\/[^"]{1,2000})(")/gi;
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** `known` (url → link id) is kept by the caller for a batch, so a campaign's links are looked up once. */
export async function trackLinks(db: DB, cfg: Config, campaignId: string, html: string, known: Map<string, string>) {
  const urls = new Set([...html.matchAll(A_HREF)].map((m) => unesc(m[2])).filter((u) => !u.startsWith(`${cfg.origin}/mail/`)));
  for (const url of urls) {
    if (known.has(url)) continue;
    await db.insert(L).values({ campaignId, url }).onConflictDoNothing();
    const [row] = await db.select({ id: L.id }).from(L).where(and(eq(L.campaignId, campaignId), eq(L.url, url)));
    if (row) known.set(url, row.id);
  }
  return html.replace(A_HREF, (all, a: string, href: string, z: string) => { const u = unesc(href), id = urls.has(u) ? known.get(u) : undefined; return id ? `${a}${cfg.origin}/mail/v1/l/${id}${z}` : all; });
}

/** Where a link goes (null when unknown); counts the click unless it is only a check (HEAD). */
export async function openLink(db: DB, id: string, counted: boolean) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return null;
  const [row] = counted ? await db.update(L).set({ clicks: sql`${L.clicks} + 1` }).where(eq(L.id, id)).returning() : await db.select().from(L).where(eq(L.id, id));
  return row && /^https:\/\//.test(row.url) ? row.url : null;
}
export const campaignLinks = (db: DB, campaignId: string) =>
  db.select({ url: L.url, clicks: L.clicks }).from(L).where(eq(L.campaignId, campaignId)).orderBy(desc(L.clicks), L.url);
