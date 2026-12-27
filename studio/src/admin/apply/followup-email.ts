// The built-in email texts, shared with the server (pf-defaults.ts has no server code in it).
import { EMAILS, type Kind, type Lng } from '../../server/modules/apply/pf-defaults.ts';
export const DEFAULT_EMAIL = (kind: Kind, lang: Lng) => EMAILS[kind][lang];
export const dirOf = (lang: Lng) => (lang === 'ar' ? 'rtl' as const : 'ltr' as const);
