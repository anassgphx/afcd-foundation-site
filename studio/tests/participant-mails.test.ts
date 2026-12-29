// AFCD Apply → Participants tab: the same email sent one person at a time shows as one line (participantMails.ts).
import { describe, it, expect } from 'vitest';
import { together, type Batch } from '../src/admin/apply/participantMails.ts';

const at = (hm: string) => `2099-01-01T${hm}:00.000Z`;
const one = (id: string, who: string, hm: string, more: Partial<Batch> = {}): Batch => { const status = more.failed ? 'failed' : 'sent'; return { id, message: `m-${id}`, subject: 'Hello', about: null, at: at(hm), by: 'Staff', total: 1, sent: status === 'sent' ? 1 : 0, waiting: 0, failed: 0, cancelled: 0, problems: more.failed ? [{ id: `m-${id}`, to: who, error: 'x' }] : [], people: [{ id: `m-${id}`, who, to: who, status, at: at(hm), error: null, decision: !!more.about }], ...more }; };

describe('participant emails, put together', () => {
  it('one decision sent person by person, in three languages, is one line with everyone in it', () => {
    const w = { about: 'waitlisted' };
    const g = together([one('d', '4', '17:04', { ...w, subject: 'لائحة الانتظار' }), one('c', '3', '17:02', { ...w, subject: 'Liste', failed: 1 }), one('b', '2', '17:00', w), one('a', '1', '16:50', { about: 'selected' })]);
    expect(g.map((x) => [x.title, x.total, x.sent, x.failed, x.problems.length, x.from, x.at])).toEqual([['Decision: waiting list', 3, 2, 1, 1, at('17:00'), at('17:04')], ['Decision: selected', 1, 1, 0, 0, at('16:50'), at('16:50')]]);
    expect(g[0].people.map((p) => p.who)).toEqual(['4', '3', '2']); expect(g[0].id).toBe('b');
  });
  it('keeps apart: another subject, another sender, more than an hour later, and the same person written to again', () => {
    expect(together([one('b', '2', '10:05', { subject: 'Other' }), one('a', '1', '10:00')])).toHaveLength(2);
    expect(together([one('b', '2', '10:05', { by: 'Someone else' }), one('a', '1', '10:00')])).toHaveLength(2);
    expect(together([one('b', '2', '11:01'), one('a', '1', '10:00')])).toHaveLength(2);
    expect(together([one('b', '1', '10:05'), one('a', '1', '10:00')])).toHaveLength(2);
    expect(together([one('b', '2', '10:05', { about: 'selected' }), one('a', '1', '10:00')])).toHaveLength(2);   // a decision never joins an ordinary email
  });
  it('does not change what it was given', () => { const l = [one('b', '2', '10:05'), one('a', '1', '10:00')], was = JSON.stringify(l); expect(together(l)).toHaveLength(1); expect(JSON.stringify(l)).toBe(was); });
});
