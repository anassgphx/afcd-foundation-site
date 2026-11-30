// AFCD Apply form engine: word limits on written answers (counted in any language), and video uploads recognised by
// their content (MP4, MOV, WebM), never by their name.
import { describe, it, expect } from 'vitest';
import { checkAnswer, wordCount, type Field } from '../src/server/modules/apply/engine.ts';
import { parseForm } from '../src/server/modules/apply/definition.ts';
import { detect } from '../src/server/modules/apply/files.ts';

const words = (n: number, w = 'word') => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');
const field: Field = { id: 'essay', type: 'long_text', label: { en: 'Essay' }, required: true, config: { minWords: 150, maxWords: 200, maxLength: 3000 } };

describe('word limits', () => {
  it('counts words in English, French and Arabic, whatever the spacing', () => {
    expect(wordCount('  one  two\nthree\tfour ')).toBe(4);
    expect(wordCount('l’engagement civique est essentiel')).toBe(4);
    expect(wordCount('يهدف هذا البرنامج إلى تمكين الشباب')).toBe(6);
    expect(wordCount('')).toBe(0);
  });
  it('refuses answers outside the limits, saying how many words there are, in the applicant’s language', () => {
    expect(checkAnswer(field, words(149), true)?.en).toBe('Write at least 150 words (now 149).');
    expect(checkAnswer(field, words(201), true)?.fr).toBe('Utilisez au plus 200 mots (actuellement 201).');
    expect(checkAnswer(field, words(150), true)).toBeNull();
    expect(checkAnswer(field, words(200), true)).toBeNull();
    expect(checkAnswer({ ...field, required: false }, '', false)).toBeNull();          // an optional empty answer is fine
  });
  it('accepts word limits and video in a form definition', () => {
    const def = { schema: 1, settings: { languages: ['en'], reviewStep: false, confirmation: { en: 'Thanks' } }, rules: [], pages: [{ id: 'p1', title: { en: 'Page' }, fields: [
      field, { id: 'video', type: 'file', label: { en: 'Video' }, required: true, config: { accept: ['video'], maxMb: 25, maxFiles: 1 } }] }] };
    expect(parseForm(def).ok).toBe(true);
  });
});

describe('video uploads', () => {
  const box = (brand: string) => { const b = new Uint8Array(64); b.set([0, 0, 0, 0x20], 0); b.set([...'ftyp'].map((c) => c.charCodeAt(0)), 4); b.set([...brand].map((c) => c.charCodeAt(0)), 8); return b; };
  it('recognises MP4, MOV and WebM from their bytes', async () => {
    expect(await detect(box('isom'))).toMatchObject({ kind: 'video', mime: 'video/mp4', ext: 'mp4' });
    expect(await detect(box('mp42'))).toMatchObject({ kind: 'video', ext: 'mp4' });
    expect(await detect(box('qt  '))).toMatchObject({ kind: 'video', mime: 'video/quicktime', ext: 'mov' });
    const webm = new Uint8Array(64); webm.set([0x1a, 0x45, 0xdf, 0xa3]); webm.set([...'webm'].map((c) => c.charCodeAt(0)), 20);
    expect(await detect(webm)).toMatchObject({ kind: 'video', mime: 'video/webm', ext: 'webm' });
  });
  it('refuses other formats, and a file merely named .mp4', async () => {
    expect(await detect(box('heic'))).toMatchObject({ problem: expect.stringMatching(/MP4, MOV or WebM/) });
    const mkv = new Uint8Array(64); mkv.set([0x1a, 0x45, 0xdf, 0xa3]); mkv.set([...'matroska'].map((c) => c.charCodeAt(0)), 20);
    expect(await detect(mkv)).toHaveProperty('problem');
    expect(await detect(new TextEncoder().encode('this is not a video, just text renamed to clip.mp4'))).toHaveProperty('problem');
  });
});
