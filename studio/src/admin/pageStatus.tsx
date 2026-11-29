// How a page's state reads everywhere in Pages (directory and editors): is it on the website, which version is live,
// and are there edits waiting. The same words as the server's page index (server/modules/pages/directory.ts).
import { Badge } from './ui.tsx';

export type Published = 'published' | 'unpublished' | 'archived';
export type Working = 'none' | 'draft' | 'changes_requested' | 'in_review' | 'approved';
export type LiveSource = 'studio' | 'original' | null;

export const PUBLISHED_LABEL: Record<Published, string> = { published: 'Published', unpublished: 'Unpublished', archived: 'Archived' };

/** The waiting edits, in words. A page that was never published has a "Draft", a live one has "Draft changes". */
export function workingLabel(w: Working, published: Published) {
  if (w === 'none') return null;
  if (w === 'draft') return published === 'published' ? 'Draft changes' : 'Draft';
  return { changes_requested: 'Changes requested', in_review: 'In review', approved: 'Approved, ready to publish' }[w];
}

/** One sentence on what the public website shows. */
export function liveLine(published: Published, live: LiveSource, publishedAt?: string | null) {
  if (published === 'archived') return 'Not on the website (archived)';
  if (published === 'unpublished') return 'Not on the website yet';
  if (live === 'original') return 'Live: the website’s original text';
  return publishedAt ? `Live: published ${new Date(publishedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Live: version published from Studio';
}

const BADGE: Record<Published, string> = { published: 'published', unpublished: 'draft', archived: 'archived' };
const WORK_BADGE: Record<Exclude<Working, 'none'>, string> = { draft: 'draft', changes_requested: 'changes_requested', in_review: 'in_review', approved: 'approved' };

/** Badges: whether the page is on the website, then its waiting edits (if any). */
export function PageState({ published, working, compact }: { published: Published; working: Working; compact?: boolean }) {
  const w = workingLabel(working, published);
  return <span className="pills">
    <Badge s={BADGE[published]} label={PUBLISHED_LABEL[published]} />
    {w && <Badge s={WORK_BADGE[working as Exclude<Working, 'none'>]} label={compact && working === 'approved' ? 'Approved' : w} />}
  </span>;
}

/** The state of a record that follows the editorial workflow (status + published revision), in page-index words. */
export function stateOf(status: string, live: boolean, opts: { alwaysOnSite?: boolean; hasDraft?: boolean } = {}): { published: Published; working: Working; live: LiveSource } {
  const published: Published = status === 'archived' ? 'archived' : live || opts.alwaysOnSite ? 'published' : 'unpublished';
  const working: Working = opts.hasDraft === false || ['published', 'archived', 'scheduled'].includes(status) ? 'none' : status as Working;
  return { published, working, live: live ? 'studio' : opts.alwaysOnSite ? 'original' : null };
}
