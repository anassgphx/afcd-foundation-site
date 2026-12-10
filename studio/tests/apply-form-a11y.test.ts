// The public application form and the open-call popup for keyboard and screen-reader visitors: an error goes away once
// its answer is fixed (and only then), and a closed dialog left in the page does not keep the popup from opening.
import { describe, it, expect } from 'vitest';
import { errorsAfterChange } from '../src/public/form-errors.ts';
import { dialogOpen } from '../src/public/announce.ts';

const m = (en: string) => ({ en });
const all = () => true;

describe('form errors while the applicant corrects answers', () => {
  it('drops the error of an answer that is now valid and keeps the others', () => {
    expect(errorsAfterChange({ name: m('Required'), email: m('Required') }, 'name', [{ field: 'email', message: m('Required') }], all)).toEqual({ email: m('Required') });
  });
  it('shows the current problem of the answer being changed, not the old one', () => {
    expect(errorsAfterChange({ email: m('Required') }, 'email', [{ field: 'email', message: m('Not an email address') }], all)).toEqual({ email: m('Not an email address') });
  });
  it('never adds errors for questions the applicant has not been told about', () => {
    expect(errorsAfterChange({}, 'name', [{ field: 'name', message: m('Too short') }, { field: 'email', message: m('Required') }], all)).toEqual({});
  });
  it('keeps an error only the server found until that answer changes', () => {
    const server = { doc: m('The file could not be read'), name: m('Required') };
    expect(errorsAfterChange(server, 'name', [], all)).toEqual({ doc: m('The file could not be read') });
    expect(errorsAfterChange(server, 'doc', [], all)).toEqual({ name: m('Required') });
  });
  it('drops the error of a question a rule has hidden', () => {
    expect(errorsAfterChange({ other: m('Required'), email: m('Required') }, 'choice', [], (id) => id !== 'other')).toEqual({ email: m('Required') });
  });
  it('does not change the errors it was given', () => {
    const before = { name: m('Required') };
    errorsAfterChange(before, 'name', [], all);
    expect(before).toEqual({ name: m('Required') });
  });
});

describe('popup: is another dialog open?', () => {
  const el = (hidden: boolean) => ({ closest: (s: string) => (s === '[hidden]' && hidden ? {} : null) }) as unknown as Element;
  it('ignores dialogs that are closed but still in the page (the photo viewer)', () => {
    expect(dialogOpen([])).toBe(false);
    expect(dialogOpen([el(true)])).toBe(false);
  });
  it('waits while one is really open', () => {
    expect(dialogOpen([el(true), el(false)])).toBe(true);
  });
});
