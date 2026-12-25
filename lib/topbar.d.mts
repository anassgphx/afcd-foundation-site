// Types for lib/topbar.mjs (used by AFCD Studio's TypeScript code).
export type TopbarValues = { oppsHref: string; pubsLink: string; calls: 'open' | 'upcoming' | 'none' };
export function topbarValues(src: string, menu: { header?: { items?: { href?: string }[]; calls?: { label?: string; sub?: string; href?: string } } } | null | undefined): TopbarValues;
export function fillTopbar(html: string, values: TopbarValues): string;
