// AFCD Apply → Participants tab: the numbers at the top and the Emails line. Invented people.
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { ParticipantSummary, scoreSteps } from '../src/admin/apply/ParticipantSummary.tsx';
import type { FilterRow } from '../src/admin/apply/participantFilter.ts';

const row = (who: string, x: Partial<FilterRow>): FilterRow => ({ who, id: who.split(':')[0], name: who, email: '', reference: who, role: 'Individual', status: 'selected', lang: 'fr', score: 70, phones: [], group: null, told: false, values: {}, ...x });
const ROWS = [row('a:', { role: 'Lead', score: 90, values: { gender: 'Male' } }), row('a:t1', { role: 'Member', score: 90 }), row('b:', { score: 60, values: { gender: 'Female' } }), row('c:', { score: null, values: { gender: 'Female' } })];
const html = (places: number | null, rows = ROWS) => renderToStaticMarkup(createElement(ParticipantSummary, { rows, places, waiting: { n: 2, avg: 48.25 }, isRole: () => false, onRole: () => {}, showWait: false, onWait: () => {} }));
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('participants in numbers', () => {
  it('puts each score in its step, the top score included', () => {
    expect(scoreSteps([])).toEqual([]);
    const s = scoreSteps([65, 69.9, 70, 100]); expect(s[0].from).toBe(60); expect(s.at(-1)).toEqual({ from: 95, n: 1 });
    expect(s.filter((x) => x.n)).toEqual([{ from: 65, n: 2 }, { from: 70, n: 1 }, { from: 95, n: 1 }]);
    expect(scoreSteps([0]).reduce((n, x) => n + x.n, 0)).toBe(1);
  });
  it('counts people for the places and applications for the scores', () => {
    const t = text(html(6)); expect(t).toContain('4 of 6 places filled, 2 free'); expect(t).toContain('2 on their own'); expect(t).toContain('2 in 1 team');
    expect(t).toContain('75.0 /100');   // 90 and 60: the teammate does not count the lead's score twice
    expect(t).toContain('48.3');
  });
  it('says when the places are full, exceeded or not set', () => {
    expect(text(html(4))).toContain('all filled'); expect(text(html(3))).toContain('1 too many'); expect(text(html(null))).toContain('4 people selected');
    expect(text(html(5, []))).toContain('0 of 5 places filled, 5 free');
  });
});
