// Types for lib/i18n-apply.mjs (French and Arabic for the Open calls page; used by Studio's tests).
export const APPLY_STRINGS: Record<'fr' | 'ar', Record<string, string>>;
export const ANNOUNCE_STRINGS: Record<'fr' | 'ar', Record<string, string>>;
export const CALL_PAGE_STRINGS: Record<'fr' | 'ar', Record<string, string>>;
export const TOPBAR_STRINGS: Record<'fr' | 'ar', Record<string, string>>;
export const COMMUNITY_LINK_STRINGS: Record<'fr' | 'ar', Record<string, string>>;
export const COMMUNITY_STRINGS: Record<'fr' | 'ar', Record<string, string>>;
export function ownWords(html: string, lang: 'fr' | 'ar'): string;
