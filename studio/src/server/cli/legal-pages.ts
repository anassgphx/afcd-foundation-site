// tsx src/server/cli/legal-pages.ts — creates the Privacy Policy and Terms & Conditions pages in Studio → Pages as
// unpublished drafts with a starter text for AFCD's legal review (modules/pages/legal.ts). Safe to run again: a page
// whose address is already used is left as it is.
import { loadConfig } from '../config.ts';
import { openDb } from '../db/client.ts';
import { ensureLegalPages } from '../modules/pages/legal.ts';
const cfg = loadConfig();
const { db, close } = await openDb(cfg);
console.log(await ensureLegalPages(db));
await close();
