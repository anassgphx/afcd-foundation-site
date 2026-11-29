// One list of every website page Studio edits, whatever editor it uses (Pages › directory).
//
// A read model only: nothing is copied. Each row is read from the record that already owns the page:
//  - the Homepage, Contact and Get Involved pages: `page_contents` (TEXT_PAGES; marked text of src/pages/<file>);
//  - Our Story, Mission & Vision, Strategy, Our Team and the Partners page: `about_pages` (structured content);
//  - pages made with the visual builder: `pages`.
// A page appears once, under the address the public website uses for it (lib/urls.mjs).
import { pages, pageContents, aboutPages } from '../../db/schema.ts';
import type { DB } from '../../db/client.ts';
import type { Config } from '../../config.ts';
import { can, type Permission, type Role } from '../../rbac.ts';
import { TEXT_PAGES } from '../home/service.ts';
import { ABOUT_KEYS, ABOUT_META, type AboutKey } from '../about/service.ts';
import { pillarStems, prettyPath } from '../../../../../lib/urls.mjs';

/** What kind of page it is, in staff words: the homepage, one of the website's fixed pages, or a page built from blocks. */
export type PageType = 'homepage' | 'site' | 'custom';
/** Which Studio editor opens it. */
export type EditorType = 'homepage' | 'page-text' | 'structured' | 'builder';
/** Whether the page is on the public website. */
export type Published = 'published' | 'unpublished' | 'archived';
/** Edits waiting to go live. */
export type Working = 'none' | 'draft' | 'changes_requested' | 'in_review' | 'approved';
/** What the public website shows for a published page: the last version published from Studio, or the text written in
 *  the website source (a fixed page whose edits were never published, or were unpublished). */
export type LiveSource = 'studio' | 'original' | null;
export type PageAction = 'open' | 'edit' | 'preview' | 'submit' | 'withdraw' | 'approve' | 'publish' | 'unpublish' | 'archive' | 'restore' | 'import';

export type PageItem = {
  id: string;            // stable: "builder:<uuid>", "text:<file>", "site:<key>"
  title: string; file: string; route: string;
  type: PageType; typeLabel: string; editor: EditorType;
  editorHref: string;    // the admin address of its editor
  api: string;           // the base API path of its record (transition, publish, preview…)
  published: Published; live: LiveSource; working: Working;
  updatedAt: string | null; publishedAt: string | null;
  /** Things the page cannot do yet, e.g. a fixed page whose content was never imported into Studio. */
  note: string | null;
  actions: PageAction[];
};

export const TYPE_LABEL: Record<PageType, string> = { homepage: 'Homepage', site: 'Website page', custom: 'Custom page' };

const workingOf = (status: string, hasDraft = true): Working =>
  !hasDraft ? 'none' : status === 'published' || status === 'archived' || status === 'scheduled' ? 'none' : (status as Working);

/** The actions a role may take on a page in its current state. The routes check the same permissions again. */
function actionsFor(role: Role, it: Omit<PageItem, 'actions'>, perms: { read: Permission; update: Permission; approve: Permission; publish: Permission }): PageAction[] {
  const out: PageAction[] = [];
  const has = (p: Permission) => can(role, p);
  if (!has(perms.read)) return out;
  out.push('open');
  if (it.note) {   // not imported yet: only importing helps
    if (it.editor === 'structured' && has('about.publish')) out.push('import');
    return out;
  }
  const w = it.working;
  if (has(perms.update) && it.published !== 'archived' && w !== 'in_review') out.push('edit');
  out.push('preview');
  if (has(perms.update) && (w === 'draft' || w === 'changes_requested')) out.push('submit');
  if (has(perms.update) && (w === 'in_review' || w === 'approved')) out.push('withdraw');
  if (has(perms.approve) && w === 'in_review') out.push('approve');
  if (has(perms.publish) && w === 'approved') out.push('publish');
  // only custom pages can leave the website; a fixed page can only go back to the text written in the website source
  if (has(perms.publish) && it.type === 'custom' && it.published === 'published') out.push('unpublish');
  if (has(perms.publish) && it.type !== 'custom' && it.editor !== 'structured' && it.live === 'studio') out.push('unpublish');
  if (has(perms.update) && it.type === 'custom' && it.published === 'unpublished' && w !== 'in_review') out.push('archive');
  if (has(perms.update) && it.published === 'archived') out.push('restore');
  return out;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Every page the role may see, each once. */
export async function pageIndex(db: DB, cfg: Config, role: Role): Promise<PageItem[]> {
  const stems = pillarStems(cfg.siteRoot);
  const route = (file: string) => prettyPath(file, stems);
  const out: PageItem[] = [];
  const pagePerms = { read: 'page.read', update: 'page.update', approve: 'page.approve', publish: 'page.publish' } as const;
  const aboutPerms = { read: 'about.read', update: 'about.update', approve: 'about.approve', publish: 'about.publish' } as const;

  if (can(role, 'page.read')) {
    const contents = await db.select().from(pageContents);
    for (const [file, p] of Object.entries(TEXT_PAGES)) {
      const c = contents.find((x) => x.file === file);
      const type: PageType = file === 'index.html' ? 'homepage' : 'site';
      const base = {
        id: `text:${file}`, title: p.label.replace(/ page$/, ''), file, route: route(file), type, typeLabel: TYPE_LABEL[type],
        editor: (type === 'homepage' ? 'homepage' : 'page-text') as EditorType, editorHref: p.href, api: p.api,
        published: 'published' as Published, live: (c?.publishedRevisionId ? 'studio' : 'original') as LiveSource,
        working: c ? workingOf(c.status) : 'none' as Working, updatedAt: iso(c?.updatedAt), publishedAt: iso(c?.publishedAt), note: null,
      };
      out.push({ ...base, actions: actionsFor(role, base, pagePerms) });
    }
  }
  if (can(role, 'about.read')) {
    const rows = await db.select().from(aboutPages);
    for (const key of ABOUT_KEYS) {
      const r = rows.find((x) => x.key === key); if (!r) continue;
      const m = ABOUT_META[key as AboutKey];
      const imported = !!r.draft;
      const base = {
        id: `site:${key}`, title: m.title.replace(/ page$/, ''), file: m.file, route: route(m.file), type: 'site' as PageType, typeLabel: TYPE_LABEL.site,
        editor: 'structured' as EditorType, editorHref: `/studio/pages/site/${key}`, api: `/about/${key}`,
        published: 'published' as Published, live: (r.publishedRevisionId ? 'studio' : 'original') as LiveSource,
        working: workingOf(r.status, imported), updatedAt: iso(r.updatedAt), publishedAt: iso(r.publishedAt),
        note: imported ? null : 'Its content is not in Studio yet. Import the current website content to edit it.',
      };
      out.push({ ...base, actions: actionsFor(role, base, aboutPerms) });
    }
  }
  if (can(role, 'page.read')) {
    const seen = new Set(out.map((x) => x.file));
    for (const p of await db.select().from(pages)) {
      const file = `${p.slug}.html`;
      if (seen.has(file)) continue;   // a builder page never takes a fixed page's address (assertSlugAllowed); never list one twice
      seen.add(file);
      const published: Published = p.status === 'archived' ? 'archived' : p.publishedRevisionId ? 'published' : 'unpublished';
      const base = {
        id: `builder:${p.id}`, title: p.title, file, route: route(file), type: 'custom' as PageType, typeLabel: TYPE_LABEL.custom,
        editor: 'builder' as EditorType, editorHref: `/studio/pages/${p.id}`, api: `/pages/${p.id}`,
        published, live: (p.publishedRevisionId ? 'studio' : null) as LiveSource, working: workingOf(p.status),
        updatedAt: iso(p.updatedAt), publishedAt: iso(p.publishedAt), note: null,
      };
      out.push({ ...base, actions: actionsFor(role, base, pagePerms) });
    }
  }
  return out;
}

export type IndexQuery = { q?: string; status?: string; type?: string; sort?: string };
/** Status filter values: what is on the website, and what is waiting. "all" leaves archived pages out. */
export const STATUS_FILTERS = ['all', 'published', 'unpublished', 'archived', 'changes', 'in_review', 'approved'] as const;
export const SORTS = ['updated', 'title', 'route'] as const;

const fold = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

export function filterIndex(items: PageItem[], q: IndexQuery) {
  const status = (STATUS_FILTERS as readonly string[]).includes(q.status ?? '') ? q.status! : 'all';
  const type = ['homepage', 'site', 'custom'].includes(q.type ?? '') ? q.type! : 'all';
  const words = fold((q.q ?? '').trim()).split(/\s+/).filter(Boolean);
  const matchesText = (it: PageItem) => {
    const hay = fold(`${it.title} ${it.route} ${it.file}`);
    return words.every((w) => hay.includes(w));
  };
  const matchesStatus = (it: PageItem, s: string) =>
    s === 'all' ? it.published !== 'archived'
    : s === 'changes' ? it.working === 'draft' || it.working === 'changes_requested'
    : s === 'in_review' || s === 'approved' ? it.working === s
    : it.published === s;
  const base = items.filter((it) => matchesText(it) && (type === 'all' || it.type === type));
  const counts = Object.fromEntries(STATUS_FILTERS.map((s) => [s, base.filter((it) => matchesStatus(it, s)).length])) as Record<(typeof STATUS_FILTERS)[number], number>;
  const sort = (SORTS as readonly string[]).includes(q.sort ?? '') ? q.sort! : 'updated';
  // the homepage first in title order; pages never edited in Studio last when sorting by date
  const byTitle = (a: PageItem, b: PageItem) => (a.type === 'homepage' ? -1 : b.type === 'homepage' ? 1 : a.title.localeCompare(b.title, 'en'));
  const rows = base.filter((it) => matchesStatus(it, status)).sort(
    sort === 'title' ? byTitle
    : sort === 'route' ? (a, b) => a.route.localeCompare(b.route)
    : (a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || byTitle(a, b));
  return { rows, total: items.filter((it) => it.published !== 'archived').length, counts, query: { q: q.q ?? '', status, type, sort } };
}
