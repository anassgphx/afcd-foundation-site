// AFCD Apply → Participants tab: the filter's rules (participantFilter.ts). Invented people.
import { describe, it, expect } from 'vitest';
import { EMPTY, NONE, countsOf, facetsOf, filterRows, isOn, sayFilter, type FilterRow, type FilterState } from '../src/admin/apply/participantFilter.ts';

const row = (who: string, x: Partial<FilterRow>): FilterRow => ({ who, id: who.split(':')[0], name: who, email: `${who.split(':')[0]}@example.org`, reference: `REF-${who.split(':')[0]}`, role: 'Individual', status: 'selected', lang: 'fr', score: 60, phones: [], group: null, told: false, values: {}, ...x });
const COLS = [{ key: 'gender', label: ' Gender ', kind: 'choice', options: ['Female', 'Male'] }, { key: 'age', label: 'Age', kind: 'choice', options: ['Under 18', '18 to 25', '26 to 35'] }, { key: 'town', label: 'Town or city', kind: 'text', type: 'short_text' },
  { key: 'langs', label: 'Languages', kind: 'multi', options: ['Arabic', 'French, written'] }, { key: 'why', label: 'Why?', kind: 'text', type: 'long_text' }, { key: 'ok', label: 'I agree', kind: 'bool', type: 'consent' }, { key: 'kids', label: 'Children', kind: 'number' }];
const ROWS = [
  row('a:', { role: 'Lead', score: 82.5, phones: ['+212 6 12 34 56 78'], group: 'g1', told: true, last: 'sent', values: { gender: 'Male', age: '26 to 35', town: 'Marrakéch ', langs: 'Arabic, French, written', why: 'To plant trees', ok: 'Agreed', kids: '2' }, lists: { langs: ['Arabic', 'French, written'] } }),
  row('a:t1', { role: 'Member', name: 'Mate', email: '', score: 82.5, age: '18 to 25', values: {} }),
  row('b:', { score: 55, last: 'failed', values: { gender: 'Female', age: '18 to 25', town: 'marrakech', langs: 'Arabic', why: 'Water', ok: 'Agreed', kids: '0' }, lists: { langs: ['Arabic'] } }),
  row('c:', { score: null, lang: 'ar', values: { gender: 'Female', age: '26 to 35', town: 'Safi', why: 'Trees and water', ok: 'Agreed' } }),
];
const F = facetsOf(ROWS, COLS, [{ id: 'g1', name: 'Group 1' }], true), facet = (k: string) => F.find((f) => f.key === k)!;
const get = (by: FilterState['by'], more: Partial<FilterState> = {}) => filterRows(ROWS, F, COLS, { ...EMPTY, by, ...more }).map((r) => r.who);

describe('participants filter', () => {
  it('offers what can narrow the list: towns joined whatever their spelling, no question everyone answered the same', () => {
    expect(facet('town').choices.map((c) => c.value)).toEqual(['marrakech', 'safi', NONE]);
    expect(facet('ok')).toBeUndefined(); expect(facet('$status')).toBeUndefined();   // all agreed, all selected
    expect(facet('langs').choices.map((c) => c.label)).toEqual(['Arabic', 'French, written', 'No answer']);
    expect(F.filter((f) => f.pinned).map((f) => f.key)).toEqual(['$role', '$score', '$mail', '$group', 'gender', 'age', 'town']);
  });
  it('joins choices with or, conditions with and, and leaves out with "is not"', () => {
    expect(get({ town: { in: ['marrakech', 'safi'] } })).toEqual(['a:', 'b:', 'c:']);
    expect(get({ town: { in: ['marrakech'] }, gender: { in: ['female'] } })).toEqual(['b:']);
    expect(get({ gender: { in: ['female'], not: true } })).toEqual(['a:', 'a:t1']);
    expect(get({ langs: { in: ['french, written'] } })).toEqual(['a:']);
  });
  it('never gives a member the lead’s answers, but knows their own age, and can show whole teams', () => {
    expect(get({ gender: { in: ['male'] } })).toEqual(['a:']); expect(get({ gender: { in: [NONE] } })).toEqual(['a:t1']);
    expect(get({ age: { in: ['18 to 25'] } })).toEqual(['a:t1', 'b:']);
    expect(get({ gender: { in: ['male'] } }, { whole: true })).toEqual(['a:', 'a:t1']);
  });
  it('takes ranges, words, email state and group', () => {
    expect(get({ $score: { min: 70 } })).toEqual(['a:', 'a:t1']); expect(get({ $score: { max: 60 } })).toEqual(['b:']);
    expect(get({ kids: { min: 0, max: 1 } })).toEqual(['b:']);
    expect(get({ why: { text: 'TREES' } })).toEqual(['a:', 'c:']); expect(get({ why: { text: 'trees water' } })).toEqual(['c:']);
    expect(get({ $mail: { in: ['not told yet'] } })).toEqual(['b:', 'c:']); expect(get({ $mail: { in: ['last email not delivered'] } })).toEqual(['b:']);
    expect(get({ $mail: { in: ['no email address'] } })).toEqual(['a:t1']); expect(get({ $group: { in: ['group 1'] } })).toEqual(['a:']);
  });
  it('searches names, references, short answers and phone numbers written any way', () => {
    const q = (s: string) => get({}, { q: s });
    expect(q('mate')).toEqual(['a:t1']); expect(q('ref-c')).toEqual(['c:']); expect(q('MARRAKECH female')).toEqual(['b:']);
    for (const p of ['0612345678', '+212612345678', '06 12 34', '612-345']) expect(q(p)).toEqual(['a:']);
    expect(q('plant')).toEqual([]);   // long answers have their own filter
  });
  it('counts each choice with the other conditions kept, and says the filter in words', () => {
    const s: FilterState = { ...EMPTY, q: '', by: { gender: { in: ['female'] }, town: { in: ['safi'] } } };
    expect(Object.fromEntries(countsOf(ROWS, facet('town'), F, COLS, s))).toEqual({ marrakech: 1, safi: 1 });
    expect(sayFilter(F, { ...s, by: { ...s.by, $score: { min: 50 } } })).toBe('Score: 50 or more; Gender: Female; Town or city: Safi');
    expect(isOn(EMPTY)).toBe(false); expect(isOn({ ...EMPTY, by: { gender: { in: [] } } })).toBe(false); expect(isOn(s)).toBe(true);
  });
});
