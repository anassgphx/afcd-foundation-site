// Branded email layout (Settings → Email templates): escaping, safe links, parts, text version, and templates with the new parts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseBody, renderEmail, safeUrl, type Brand } from '../src/server/modules/settings/email-layout.ts';
import { DESIGN_DEFAULTS } from '../src/server/modules/settings/templates.ts';
import { makeApp, addUser, client } from './helpers.ts';

const B: Brand = { siteName: 'AFCD Foundation', siteUrl: 'https://afcdfoundation.com/', logoUrl: 'https://afcdfoundation.com/assets/brand/afcd-logo.png',
  email: 'contact@afcdteam.com', phone: '+212 663 618 536', social: [{ label: 'Facebook', url: 'https://www.facebook.com/afcd.foundation' }] };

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
    expect(html).toContain('Short preview'); expect(html).toContain('Facebook'); expect(html).toContain('contact@afcdteam.com');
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
  it('hides contact and social links when the design says so', () => {
    const { html } = renderEmail({ subject: 's', body: 'b' }, B, { ...DESIGN_DEFAULTS, showContact: false, showSocial: false });
    expect(html).not.toContain('contact@afcdteam.com'); expect(html).not.toContain('Facebook');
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
