// Privacy Policy and Terms & Conditions: two ordinary builder pages (Pages module), so they have the same draft → review →
// publish workflow, revisions and SEO settings as every other page. `ensureLegalPages` creates them once, as unpublished
// drafts, with a starter text written only from what this website and Studio actually do (contact form, newsletter,
// AFCD Apply, browser storage, Google Fonts, YouTube, the Studio mailer). It states no law, registration number, address
// or email that the site does not already show: what AFCD must supply is left as [[…]] gaps, which the "Legal text"
// block highlights, and the block shows a "Draft for review" notice until it is switched off.
// The footer links to both pages once they are published (lib/legal-links.mjs).
import { inArray } from 'drizzle-orm';
import type { DB } from '../../db/client.ts';
import { pages } from '../../db/schema.ts';
import { audit, type Actor } from '../../audit.ts';
import { DOC_VERSION, type Doc } from './blocks.ts';
import { newId } from './service.ts';

type Section = { heading: string; body: string };
type LegalPage = { slug: string; title: string; description: string; lead: string; sections: Section[] };

const EMAIL = '[contact@afcdteam.com](mailto:contact@afcdteam.com)';

export const PRIVACY: LegalPage = {
  slug: 'privacy-policy',
  title: 'Privacy Policy',
  description: 'How AFCD Foundation collects, uses and protects personal information sent through its website, newsletter and application forms.',
  lead: 'How we collect, use and protect the personal information you share with us through this website.',
  sections: [
    { heading: 'Who we are', body: `AFCD Foundation (“AFCD”, “we”) runs this website. Our main office is in Marrakech, Morocco. [[Full legal name, registration details and postal address of AFCD Foundation]]

For any question about this policy or your personal information, write to us at ${EMAIL}.` },
    { heading: 'What this policy covers', body: `This policy explains how we handle personal information that you give us through:

- this website, including the contact form and the newsletter sign-up;
- our application forms for calls, programmes and opportunities;
- the emails we send you.

It does not cover other websites that we link to. They have their own policies.` },
    { heading: 'Information we collect', body: `**Contact form.** Your name, your email address and your message, the subject you choose, and, if you add them, your phone number and organisation. You confirm that you agree to how we use these details before you send the form.

**Newsletter.** Your email address and the language of the page you signed up on.

**Applications.** The answers you give in an application form and any documents you upload. The questions are different for each call and are shown on its form.

**Technical information.** To protect our forms from abuse, we keep a one-way, salted code made from your internet (IP) address, not the address itself. [[What the web server logs record, and for how long]]` },
    { heading: 'How we use your information', body: `- To reply to your message.
- To send you our newsletter, only after you have confirmed your subscription.
- To review your application, contact you about it and, if you are selected, organise your participation.
- To keep this website and our forms secure.

We do not sell your personal information. [[The legal basis for each use, and the data-protection law that applies, to be confirmed by AFCD’s legal adviser]]` },
    { heading: 'Newsletter', body: `We add you to our newsletter only after you click the confirmation link in the email we send you when you sign up. Every newsletter has a link to unsubscribe, and you can unsubscribe at any time.` },
    { heading: 'Who can see your information', body: `Only authorised members of the AFCD team can see the messages, sign-ups and applications you send us, in our content management system. Access to them is recorded. People who assess a call can see the applications to that call.

Some calls copy part of their application answers to a Google spreadsheet in AFCD’s Google account, to help the team review them. Answers to sensitive questions are never copied there.

We use service providers to run the website and send emails: [[name and country of the website host, and of any email service]]. We do not share your information with anyone else unless the law requires it. [[Any other organisations, such as programme partners or funders, that may receive applicants’ information, and when]]` },
    { heading: 'How long we keep it', body: `- **Contact messages:** deleted automatically after [[the period set in Studio, by default 365 days]].
- **Newsletter:** your address is kept while you are subscribed. [[What happens to it after you unsubscribe]]
- **Applications:** kept for [[12 months]] after the call’s deadline. If you are selected, for [[5 years]].

[[Confirm these periods]]` },
    { heading: 'Cookies and browser storage', body: `This website does not use advertising or analytics cookies, and it does not track you from site to site.

It saves a few small items in your browser:

- while you fill in an application, a key that lets you come back to your draft;
- how you prefer to view the list of open calls;
- for AFCD staff only, a note that shows an “Edit this page” button.

Our pages use fonts from Google Fonts, so your browser connects to Google’s servers to download them. Videos from YouTube are shown in YouTube’s privacy-enhanced mode, and YouTube may set its own cookies when you play one.` },
    { heading: 'How we protect your information', body: `Documents you upload with an application are stored privately. They are never published on the website and have no public address. Only the AFCD team can open them, after signing in. [[Any other security measures AFCD wishes to describe]]` },
    { heading: 'Your rights', body: `You can ask us to show you the personal information we hold about you, to correct it or to delete it, or object to how we use it, by writing to ${EMAIL}. [[The rights that apply under the relevant law, how quickly AFCD will reply, and the authority people can complain to]]` },
    { heading: 'Children and young people', body: `[[Whether AFCD programmes accept applicants under 18, and how the consent of a parent or guardian is obtained]]` },
    { heading: 'Changes to this policy', body: `We may update this policy. The date at the top of this page shows when it last changed.` },
    { heading: 'Contact us', body: `AFCD Foundation, Marrakech, Morocco. [[Full postal address]]

Email: ${EMAIL}` },
  ],
};

export const TERMS: LegalPage = {
  slug: 'terms',
  title: 'Terms & Conditions',
  description: 'The terms for using the AFCD Foundation website, its forms and its application forms.',
  lead: 'The terms that apply when you use this website, its forms and our application forms.',
  sections: [
    { heading: 'About these terms', body: `This website is run by AFCD Foundation (“AFCD”, “we”). [[Full legal name and registration details of AFCD Foundation]] By using it, you accept these terms. If you do not accept them, please do not use the website.` },
    { heading: 'Using the website', body: `You may use this website to learn about AFCD and its work, contact us, subscribe to our newsletter and apply to our calls. You agree not to:

- use it for anything unlawful;
- send false, misleading or abusive information, or spam, through its forms;
- try to disrupt the website, overload it or reach parts of it that are not public.` },
    { heading: 'Content and intellectual property', body: `The text, photos, videos and logos on this website belong to AFCD or to their owners, who allow us to use them. Partner logos belong to the partners. [[Whether and how others may reuse AFCD content, for example with credit]]` },
    { heading: 'Forms and applications', body: `The information you send us must be accurate and yours to share. Each call can have its own rules, shown on its page and in its form. They apply in addition to these terms. Sending an application does not guarantee that you will be selected. [[How AFCD makes and communicates selection decisions]]

We handle the personal information you send us as described in our [Privacy Policy](privacy-policy.html).` },
    { heading: 'Newsletter', body: `You can subscribe to our newsletter on this website and unsubscribe at any time with the link in every email.` },
    { heading: 'Links to other websites', body: `This website links to other websites, such as those of our partners. We are not responsible for their content or their privacy practices.` },
    { heading: 'Accuracy and availability', body: `We work to keep the information on this website accurate and up to date, but it may change without notice. The website may sometimes be unavailable, for example during maintenance.` },
    { heading: 'Liability', body: `[[AFCD’s liability for the use of this website, to be written with a legal adviser]]` },
    { heading: 'Applicable law', body: `[[The law that applies to these terms and the courts that handle disputes, to be confirmed by a legal adviser]]` },
    { heading: 'Changes to these terms', body: `We may update these terms. The date at the top of this page shows when they last changed.` },
    { heading: 'Contact us', body: `For any question about these terms, write to ${EMAIL}.` },
  ],
};

export const LEGAL_STARTERS = [PRIVACY, TERMS];

/** The page document: the site's page header, then the Legal text block (draft notice and contents list on). */
export function legalDoc(p: LegalPage, updated: string): Doc {
  const block = (type: string, props: Record<string, unknown>) => ({ id: newId(), type, v: 1, hidden: false, props });
  return { version: DOC_VERSION, blocks: [
    block('page_header', { label: 'Legal', title: p.title, soft: '', lead: p.lead }),
    block('legal', { updated, draft: true, contents: true, sections: p.sections }),
  ] };
}

/** Creates the two pages as unpublished drafts, unless a page already uses their address. Safe to run again. */
export async function ensureLegalPages(db: DB, actor: Actor = null, updated = new Date().toISOString().slice(0, 10)) {
  const taken = new Set((await db.select({ slug: pages.slug }).from(pages).where(inArray(pages.slug, LEGAL_STARTERS.map((p) => p.slug)))).map((r) => r.slug));
  const created: string[] = [];
  for (const p of LEGAL_STARTERS) {
    if (taken.has(p.slug)) continue;
    const [row] = await db.insert(pages).values({ slug: p.slug, title: p.title, description: p.description, navSection: 'none', noindex: false, doc: legalDoc(p, updated), createdBy: actor?.id ?? null, updatedBy: actor?.id ?? null }).returning();
    await audit(db, actor, 'page.create', { type: 'page', id: row.id }, `Created page “${p.title}” (starter draft for legal review)`);
    created.push(p.slug);
  }
  return { created, skipped: LEGAL_STARTERS.map((p) => p.slug).filter((s) => !created.includes(s)) };
}
