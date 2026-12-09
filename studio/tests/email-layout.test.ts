// Branded email layout (Settings → Email templates): escaping, safe links, parts, text version, and templates with the new parts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OFFICES, SOCIAL, STRIPE, parseBody, renderEmail, safeUrl, type Brand } from '../src/server/modules/settings/email-layout.ts';
import { DESIGN_DEFAULTS } from '../src/server/modules/settings/templates.ts';
import { makeApp, addUser, client } from './helpers.ts';

const B: Brand = { siteName: 'AFCD Foundation', siteUrl: 'https://afcdfoundation.com/', logoUrl: 'https://afcdfoundation.com/assets/brand/afcd-logo.png',
  email: 'contact@afcdteam.com', phone: '+212 663 618 536', social: [{ label: 'Facebook', url: 'https://www.facebook.com/afcd.foundation' }], offices: OFFICES };

describe('email layout', () => {
  it('escapes text, keeps only https/mailto links, and renders every part', () => {
    const { html, text } = renderEmail({
      subject: 'Hi <b>', heading: 'Welcome <script>', preheader: 'Short preview', body: 'Hello <img src=x onerror=1>\n\nSee https://afcdfoundation.com/events.html.\n\n> quoted line',
      button: { label: 'Open', url: 'javascript:alert(1)' }, details: { title: 'Your event', rows: [{ label: 'Date', value: '12 Dec' }] }, signature: 'Amina',
    }, B, DESIGN_DEFAULTS);
    expect(html).not.toContain('<script>'); expect(html).not.toContain('<img src=x');
    expect(html).toContain('Welcome &lt;script&gt;');
    expect(html).not.toContain('javascript:');                                   // unsafe button dropped
    expect(html).toContain('<a href="https://afcdfoundation.com/events.html"');  // links are clickable, trailing dot kept outside
    expect(html).toMatch(/>Date<\/td><td [^>]*>12 Dec<\/td>/);
    expect(html).toContain('Short preview'); expect(html).toContain('Facebook'); expect(html).toContain('Executive office');
    expect(text).toContain('Your event\nDate: 12 Dec'); expect(text).not.toContain('Open:');
    expect(renderEmail({ subject: 's', body: 'b', button: { label: 'Go', url: 'https://afcdfoundation.com/' } }, B, DESIGN_DEFAULTS).text).toContain('Go: https://afcdfoundation.com/');
    expect(safeUrl('mailto:a@b.org')).toBe('mailto:a@b.org'); expect(safeUrl('http://x.org')).toBe('');
  });
  it('sets apart the greeting, the sign-off and the quoted original message, without the "---" line', () => {
    const body = 'Hello Anass,\n\nThank you for contacting AFCD Foundation.\n\nthank you for your email\n\nBest regards,\nAFCD Foundation\n\n---\nOn 29 Nov 2026, 10:07, Anass MOUATIK wrote:\n> sss\n> \n> second <line>';
    const { html, text } = renderEmail({ subject: 'Re: hi', body }, B, DESIGN_DEFAULTS);
    expect(parseBody(body).map((p) => p.kind)).toEqual(['greeting', 'p', 'p', 'signoff', 'quote']);
    expect(parseBody(body)[4]).toMatchObject({ attribution: 'On 29 Nov 2026, 10:07, Anass MOUATIK wrote:', lines: ['sss', '', 'second <line>'] });
    expect(html).not.toMatch(/>-{3}</); expect(html).not.toContain('&gt; sss');
    expect(html).toContain('border-left:2px solid'); expect(html).toContain('second &lt;line&gt;');
    expect(html).toContain('Thank you for contacting AFCD Foundation.&#847;');                       // preview line from the first paragraph
    expect(text).toContain('---\nOn 29 Nov 2026');                                                  // the text version keeps the usual quoting
    expect(parseBody('a\n\n---\n\nb').map((p) => p.kind)).toEqual(['p', 'rule', 'p']);            // a rule elsewhere stays
  });
  it('lays out Arabic right to left, translates the default footer note, and keeps numbers left to right', () => {
    const ar = renderEmail({ subject: 's', body: 'مرحبًا أنس،\n\nشكرًا.', lang: 'ar' }, B, DESIGN_DEFAULTS).html;
    expect(ar).toContain('<html lang="ar" dir="rtl"'); expect(ar).toContain('text-align:right');
    expect(ar).toContain('تصلك هذه الرسالة'); expect(ar).toContain('<span dir="ltr"');
    expect(ar).toContain('class="e-ink" style="margin:0 0 18px');                                   // the greeting
    const fr = renderEmail({ subject: 's', body: 'b', lang: 'fr' }, B, DESIGN_DEFAULTS).html;
    expect(fr).toContain('<html lang="fr"'); expect(fr).toContain('Vous recevez cet e-mail');
    expect(renderEmail({ subject: 's', body: 'b', lang: 'fr' }, B, { ...DESIGN_DEFAULTS, footerNote: 'Our own note' }).html).toContain('Our own note');
  });
  it('is email-client safe: preview line, sized images with alt text, dark logo only where supported', () => {
    const { html } = renderEmail({ subject: 's', body: 'b', preheader: 'Given preview' }, { ...B, logoDarkUrl: 'https://afcdfoundation.com/assets/brand/afcd-logo-white.png' }, DESIGN_DEFAULTS);
    expect(html).toContain('Given preview');
    expect(html.match(/<img [^>]*>/g)!.every((t) => /width="\d+"/.test(t) && /height="\d+"/.test(t) && /alt="AFCD Foundation"/.test(t))).toBe(true);
    expect(html).toMatch(/class="e-logod" style="display:none;max-height:0;overflow:hidden;mso-hide:all"/);
    expect(html).toContain('prefers-color-scheme:dark'); expect(html).not.toMatch(/fonts\.googleapis|@import|@font-face/);
  });
  it('hides the office addresses and social links when the design says so', () => {
    const { html, text } = renderEmail({ subject: 's', body: 'b' }, B, { ...DESIGN_DEFAULTS, showContact: false, showSocial: false });
    expect(html).not.toContain('Rue Arsat Bata'); expect(html).not.toContain('Facebook');
    expect(text).not.toContain('Rue Arsat Bata'); expect(html).toContain('>afcdfoundation.com</a>');   // the website link stays
    expect(html).not.toContain('contact@afcdteam.com'); expect(html).not.toContain('+212'); expect(text).not.toContain('+212');
    expect(html).toContain('>AFCD Foundation</p>');                                                 // the name stays
  });
  it('has the footer: website, the four social profiles and both offices, in the email language', () => {
    const b = { ...B, siteUrl: 'https://afcdfoundation.org/', social: SOCIAL };
    const { html, text } = renderEmail({ subject: 's', body: 'b' }, b, DESIGN_DEFAULTS);
    expect(html).toContain('href="https://afcdfoundation.org/"'); expect(html).toContain('>afcdfoundation.org</a>');
    for (const u of ['https://x.com/afcd_foundation', 'https://www.facebook.com/afcdfoundation/', 'https://www.instagram.com/afcdfoundation/', 'https://ma.linkedin.com/company/afcd-foundation'])
      { expect(html).toContain(`href="${u}"`); expect(text).toContain(u); }
    expect(html).toContain('Rue Arsat Bata N°3, Avenue Prince Moulay Abdellah, bureau N°14, 3e étage, Marrakech, Maroc');
    expect(html).toContain('Lotissement Anass, immeuble B, 3e étage, appartement 13, Aït Ourir, Al Haouz, Marrakech, Morocco');
    expect(html).toContain('>Executive office<'); expect(html).toContain('>Registered office<'); expect(html).toContain('>Follow us<');
    expect(text).toContain('Registered office: Lotissement Anass');
    expect(html).toMatch(/<p class="e-ink"[^>]*font-weight:700[^>]*>AFCD Foundation<\/p>/);       // the name, then website · email · phone
    expect(html).toContain('href="mailto:contact@afcdteam.com"'); expect(html).toContain('>contact@afcdteam.com</a>');
    expect(html).toContain('href="tel:+212663618536"'); expect(html).toContain('>+212 663 618 536</a>');
    expect(text).toContain('AFCD Foundation\nhttps://afcdfoundation.org/\ncontact@afcdteam.com · +212 663 618 536');
    const fr = renderEmail({ subject: 's', body: 'b', lang: 'fr' }, b, DESIGN_DEFAULTS).html;
    expect(fr).toContain('>Bureau exécutif<'); expect(fr).toContain('>Siège social<'); expect(fr).toContain('>Suivez-nous<');
    const ar = renderEmail({ subject: 's', body: 'b', lang: 'ar' }, b, DESIGN_DEFAULTS).html;
    expect(ar).toContain('>المكتب التنفيذي<'); expect(ar).toContain('>المقر الاجتماعي<'); expect(ar).toContain('>تابعونا<');
    expect(ar).toMatch(/<p class="e-tx" dir="ltr"[^>]*>Rue Arsat Bata/);                         // the addresses read left to right
    expect(STRIPE).toHaveLength(32); expect(STRIPE.every((c) => /^#[0-9A-F]{6}$/.test(c))).toBe(true);
    expect(STRIPE[0]).toBe('#567BF2'); expect(STRIPE[31]).toBe('#68C26B');                        // the site's gradient, blue → green
    expect(html).toContain(`<table role="presentation" dir="ltr"`);                               // same direction in Arabic
    expect(html).toMatch(new RegExp(STRIPE.map((c) => `bgcolor="${c}"`).join('[\\s\\S]*')));
  });
  it('links email addresses, and keeps references, dates and links left to right in Arabic', () => {
    const en = renderEmail({ subject: 's', body: 'Write to contact@afcdteam.com.' }, B, DESIGN_DEFAULTS).html;
    expect(en).toContain('<a href="mailto:contact@afcdteam.com" style="color:#0C0A09;text-decoration:underline;white-space:nowrap">contact@afcdteam.com</a>.');
    const ar = renderEmail({ subject: 's', body: 'مرحبًا،\n\nرقمك المرجعي هو AFCD-2026-008-0142. التاريخ 29/11/2026. راسلنا على contact@afcdteam.com.', lang: 'ar' }, B, DESIGN_DEFAULTS).html;
    expect(ar).toContain('<span dir="ltr" style="unicode-bidi:isolate"><span style="white-space:nowrap">AFCD-2026-008-0142</span></span>.');
    expect(ar).toContain('<span dir="ltr" style="unicode-bidi:isolate"><span style="white-space:nowrap">29/11/2026</span></span>');
    expect(ar).toMatch(/<span dir="ltr" style="unicode-bidi:isolate"><a href="mailto:contact@afcdteam.com"[^>]*>contact@afcdteam.com<\/a><\/span>\./);
    const btn = (lang: 'en' | 'ar') => renderEmail({ subject: 's', body: 'b', lang, button: { label: 'Go', url: 'https://afcdfoundation.org/' } }, B, DESIGN_DEFAULTS).html;
    expect(btn('ar')).toContain('Go&nbsp;&nbsp;&larr;</a>'); expect(btn('en')).toContain('Go&nbsp;&nbsp;&rarr;</a>');   // the arrow follows the reading direction
  });
});

describe('templates with layout parts', () => {
  let h: Awaited<ReturnType<typeof makeApp>>;
  beforeEach(async () => { h = await makeApp(); });
  afterEach(async () => { await h?.close(); });
  it('saves the parts and the design, refuses unsafe links and unknown variables, and previews HTML', async () => {
    await addUser(h.db, 'seo@afcd.test', 'seo_manager'); const u = await client(h.app, 'seo@afcd.test');
    const tpl = { name: 'Event', subject: 'Your place', heading: 'See you, {{contact_first_name}}', preheader: '', body: 'Hello {{contact_first_name}}',
      button: { label: 'Event page', url: 'https://afcdfoundation.com/events.html' }, details: { title: 'Details', rows: [{ label: 'Topic', value: '{{topic}}' }] } };
    expect((await u.put('/settings/templates', { templates: [{ ...tpl, button: { label: 'x', url: 'javascript:alert(1)' } }] })).status).toBe(422);
    expect((await u.put('/settings/templates', { templates: [{ ...tpl, heading: '{{contact_email}}' }] })).status).toBe(422);
    const design = { ...DESIGN_DEFAULTS, signature: '{{sender_name}}\n{{organization}}' };
    const ok = await u.put('/settings/templates', { templates: [tpl], design });
    expect(ok.status).toBe(200);
    expect(ok.body.changed).toEqual(expect.arrayContaining(['Event', 'Email design']));
    const got = await u.get('/settings/templates');
    expect(got.body.design).toEqual(design);
    expect(got.body.templates[0]).toMatchObject({ heading: 'See you, {{contact_first_name}}', button: tpl.button });
    const pv = await u.post('/settings/templates/preview', { ...tpl, design: { ...design, showSocial: false } });
    expect(pv.body.heading).toBe('See you, Amina');
    expect(pv.body.html).toContain('Event page'); expect(pv.body.html).toContain('Studio User');
    expect(pv.body.html).not.toContain('>Facebook<');
  });
});
