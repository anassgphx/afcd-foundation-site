import { expect, it } from 'vitest';
import { htmlText } from '../src/server/modules/inbox/html-text.ts';
it('keeps the words of an HTML email and nothing else', () => {
  expect(htmlText('<head><title>x</title><style>p{}</style></head><p>Hello&nbsp;<b>team</b></p><script>alert("<p>1</p>")</script><img src="https://t.example/p.gif"><div>Caf&eacute; &amp; th&#233;<br>a &lt;b&gt;</div><ul><li>one</li><li>two</li></ul><blockquote>old<br>mail</blockquote>'))
    .toBe('Hello team\n\nCafé & thé\na <b>\n- one\n- two\n\n> old\n> mail');
  expect(htmlText('2 < 3 and <b>bold</b> <!-- hidden --> end')).toBe('2 < 3 and bold end');
  expect(htmlText('<div dir="rtl">مرحبا</div><!-- never closed <p>x')).toBe('مرحبا');
});
it('stays fast on hostile input', () => {
  const t = Date.now(); htmlText('<script>'.repeat(120_000)); htmlText('<'.repeat(900_000)); htmlText('<!--'.repeat(200_000)); htmlText('<style></style>'.repeat(60_000)); expect(Date.now() - t).toBeLessThan(3000);
});
