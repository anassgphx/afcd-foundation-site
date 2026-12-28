// The markup application emails are written in: what the visual editor keeps, what the email shows, and what cannot get in.
import { describe, it, expect } from 'vitest';
import { address, toDoc, toMarkup } from '../src/admin/apply/EmailEditor.tsx';
import { chunks, literal, pieces, plain, refs } from '../src/server/modules/settings/email-markup.ts';
import { renderEmail } from '../src/server/modules/settings/email-layout.ts';
import { DESIGN_DEFAULTS } from '../src/server/modules/settings/templates.ts';
import { BUILT_IN, KEYS, PLACEHOLDER } from '../src/server/modules/apply/messages.ts';

const ID = '00000000-0000-4000-8000-000000000001', FORM = '00000000-0000-4000-8000-0000000000f1';
const BODY = `Dear {{applicant_name}},

## What to do *now*

Please **confirm *today*** at [our page](https://example.org/a), or write to {{contact_email}}.
Second line.

1. Join the group:
https://chat.example.org/abc
2. Bring **your card**

- Dates: 7–10 January
- Venue: [Place]

---

![The *venue*](img:${ID} https://example.org/map)

[button: Open the map](https://example.org/map)

[button: Fill in the form](form:${FORM})

Best regards,
The team`;
const brand = { siteName: 'AFCD', siteUrl: 'https://example.org/', logoUrl: 'https://example.org/l.png', email: '', phone: '', social: [] };
const mail = (body: string, lang: 'en' | 'ar' = 'en') => renderEmail({ subject: 's', body, lang, rich: { image: (id) => (id === ID ? { url: 'https://studio.example.org/p.jpg', width: 512 } : null), form: (id) => `http://localhost/own/${id}` } }, brand, DESIGN_DEFAULTS);

describe('application emails: the editor and its markup', () => {
  it('keeps exactly what was written, for a full example and for every built-in text', () => {
    expect(toMarkup(toDoc(BODY))).toBe(BODY);
    for (const k of KEYS) for (const v of Object.values(BUILT_IN[k])) { const once = toMarkup(toDoc(v.body)); expect(toMarkup(toDoc(once))).toBe(once); expect(plain(once).replace(/\s+/g, ' ')).toBe(plain(v.body).replace(/\s+/g, ' ')); }
  });

  it('writes bold and italic without stray stars, wherever the spaces are', () => {
    const p = (...content: [string, ...string[]][]) => toMarkup({ type: 'doc', content: [{ type: 'paragraph', content: content.map(([text, ...m]) => ({ type: 'text', text, marks: m.map((type) => ({ type })) })) }] });
    expect(p(['A '], ['bold ', 'bold'], ['word'])).toBe('A **bold** word');
    expect(p(['a ', 'bold'], ['b', 'bold', 'italic'], [' c', 'bold'])).toBe('**a *b* c**');
    expect(p(['a', 'bold'], ['b', 'italic'])).toBe('**a***b*');
    expect(pieces('**a *b* c**').map((x) => [x.text, !!x.bold, !!x.italic])).toEqual([['a ', true, false], ['b', true, true], [' c', true, false]]);
    expect(pieces('**a *b***').map((x) => [x.text, !!x.italic])).toEqual([['a ', false], ['b', true]]); expect(pieces('***b***')).toEqual([{ text: 'b', bold: true, italic: true }]);
    expect(pieces('5 * 3 * 2 = 30')).toEqual([{ text: '5 * 3 * 2 = 30' }]);
  });

  it('puts headings, lists, the picture and the buttons where they were written', () => {
    const { html, text } = mail(BODY);
    const order = ['<h2', '<strong>confirm ', 'href="https://example.org/a"', '<ol', '<ul', 'https://studio.example.org/p.jpg', 'Open the map', `http://localhost/own/${FORM}`, 'The team'].map((x) => html.indexOf(x));
    expect(order.every((x) => x > 0)).toBe(true); expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('<a href="https://example.org/map" target="_blank" style="text-decoration:none"><img');
    expect(text).toContain('our page (https://example.org/a)'); expect(text).toContain('Open the map: https://example.org/map'); expect(text).toContain(`Fill in the form: http://localhost/own/${FORM}`); expect(text).not.toMatch(/\*\*|\]\(|img:/);
    expect(mail('مرحبا **بكم**\n\n- واحد', 'ar').html).toMatch(/<ul class="e-tx" style="[^"]*padding-right:26px/);
    expect(mail(`Hello there.\n\n![x](img:${FORM})`).html).not.toContain('alt="x"');                     // a picture that is gone leaves no broken image
  });

  it('a value, a script or a bad address cannot become a link, a tag or a button', () => {
    const name = '[click](https://evil.example) **x** <script>';
    const { html } = mail(`Dear ${literal(name)},\n\n[go](javascript:alert(1)) <img src=x onerror=alert(1)> [q](https://a.b/"onclick=x)`);
    expect(html).not.toContain('>click</a>'); expect(html).not.toContain('<strong>x');   // the address stays visible as typed, never behind other words
    expect(html).not.toContain('<script'); expect(html).not.toContain('<img src=x'); expect(html).not.toMatch(/href="javascript/i); expect(html).not.toContain('"onclick');
    expect(plain(`Dear ${literal(name)},`)).toBe(`Dear ${name},`);
    expect(refs('[a](http://x.org)\n\n[button: B](javascript:x)\n\n[button: C]()').bad).toEqual(['javascript:x', 'C', 'http://x.org']);
    expect(chunks('[button: B](javascript:x)')).toEqual([{ kind: 'button', label: 'B', target: 'javascript:x' }]); expect(mail('Hello.\n\n[button: Bad](javascript:x)').html).not.toContain('Bad');
  });

  it('completes addresses people type, and tells a blank to fill in from a link', () => {
    expect(['chat.whatsapp.com/AbC', 'http://afcd.test/x', 'me@example.org', 'https://a.org/b (1)', 'hello', 'javascript:alert(1)', ''].map(address))
      .toEqual(['https://chat.whatsapp.com/AbC', 'https://afcd.test/x', 'mailto:me@example.org', 'https://a.org/b%20%281%29', '', '', '']);
    expect(PLACEHOLDER.test('form: [Evaluation Form Link]')).toBe(true); expect(PLACEHOLDER.test('[our page](https://example.org)')).toBe(false);
  });
});
