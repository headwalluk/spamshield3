/**
 * `ss3 accounts` argument parsing.
 */

import {
  accountLabel,
  parseAccountRef,
  parseCount,
  parseEmail,
  parseWeekday,
} from '../src/cli/commands/accounts.js';

describe('parseAccountRef', () => {
  it('reads an id or an email address', () => {
    expect(parseAccountRef('101')).toEqual({ id: 101 });
    expect(parseAccountRef(' Paul@Example.com ')).toEqual({ email: 'paul@example.com' });
  });

  it('rejects anything else', () => {
    expect(() => parseAccountRef('headwall')).toThrow(/account id or email/);
  });
});

describe('parseEmail', () => {
  it('lower-cases a valid address and names the option when invalid', () => {
    expect(parseEmail('Reports@Example.co.uk', '--email')).toBe('reports@example.co.uk');
    expect(() => parseEmail('not-an-email', '--reporting-email')).toThrow(/--reporting-email/);
  });
});

describe('parseWeekday', () => {
  it('maps names and abbreviations to ISO ids, and none to null', () => {
    expect(parseWeekday('Monday')).toBe(1);
    expect(parseWeekday('sun')).toBe(7);
    expect(parseWeekday('none')).toBeNull();
  });

  it('rejects an unknown or ambiguous day', () => {
    expect(() => parseWeekday('funday')).toThrow(/weekday/);
    expect(() => parseWeekday('t')).toThrow(/weekday/);
  });
});

describe('parseCount', () => {
  it('reads whole numbers, and none only where allowed', () => {
    expect(parseCount('25', '--max-sites', true)).toBe(25);
    expect(parseCount('none', '--max-sites', true)).toBeNull();
    expect(() => parseCount('none', '--quota')).toThrow(/--quota must be a whole number/);
    expect(() => parseCount('-1', '--quota')).toThrow(/whole number/);
  });
});

describe('accountLabel', () => {
  it('prefers the email, then the title, then the id', () => {
    expect(accountLabel({ id: 1, email: 'a@example.com', title: 'A' })).toBe('a@example.com');
    expect(accountLabel({ id: 1, email: null, title: 'A' })).toBe('A');
    expect(accountLabel({ id: 1, email: null, title: null })).toBe('#1');
  });
});
