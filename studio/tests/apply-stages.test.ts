// One definition of stage names and colours (stages.ts): it covers every status the database allows, and the brief's colours.
import { describe, expect, it } from 'vitest';
import { APPLICATION_STATUSES, ELIGIBILITY } from '../src/server/db/schema.ts';
import { BAR, ELIGIBILITY_STATES, OUTCOMES, STAGES, STAGE_KEYS, stageLabel } from '../src/server/modules/apply/stages.ts';
import { STATUS_LABEL } from '../src/server/modules/apply/submissions.ts';

describe('application stages', () => {
  it('covers every status and eligibility state, in pipeline order', () => {
    expect(STAGE_KEYS).toEqual([...APPLICATION_STATUSES]);
    expect(Object.keys(ELIGIBILITY_STATES).sort()).toEqual([...ELIGIBILITY].sort());
    for (const d of Object.values(STAGES)) expect(BAR[d.tone]).toMatch(/^#[0-9A-F]{6}$/);
  });
  it("uses the brief's colours and Studio's names everywhere", () => {
    expect([STAGES.under_evaluation.tone, STAGES.shortlisted.tone, STAGES.selected.tone, STAGES.waitlisted.tone, STAGES.not_selected.tone, STAGES.withdrawn.tone])
      .toEqual(['blue', 'violet', 'green', 'amber', 'red', 'dark']);
    expect(OUTCOMES.not_selected).toBe(STAGES.not_selected);
    expect(STATUS_LABEL.under_evaluation).toBe('In review');
    expect(stageLabel('eligibility_review')).toBe('Eligibility screening');
    expect(stageLabel('unknown')).toBe('unknown');
  });
});
