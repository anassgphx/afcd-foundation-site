// AFCD Apply → the Reminder email template (P2): in English, French and Arabic, only known variables, a placeholder the
// composer asks to fill before sending, and editable per call like every other template.
import { describe, it, expect } from 'vitest';
import { BUILT_IN, KEYS, KEY_GROUP, KEY_LABEL, unknownVariables } from '../src/server/modules/apply/messages.ts';

describe('reminder template', () => {
  it('exists in three languages, uses known variables, and asks for what the reminder is about', () => {
    expect(KEYS).toContain('reminder');
    expect(KEY_LABEL.reminder).toBe('Reminder'); expect(KEY_GROUP.reminder).toBe('review');
    for (const l of ['en', 'fr', 'ar'] as const) {
      const v = BUILT_IN.reminder[l];
      expect(v.subject).toContain('{{call_title}}');
      expect(unknownVariables(`${v.subject}\n${v.body}`)).toEqual([]);
      expect(v.body).toMatch(/\[[^\]]{10,}\]/);          // the placeholder the composer flags until it is replaced
    }
  });
});
