/** A new database gets every row the server needs, and the Spam Shield 2 import leaves them alone. */

import { RULE_TABLES } from '../src/db/import-ss2-rules.js';
import { CALL_TYPES } from '../src/db/migrations/012_base_data.js';
import { COUNTRIES } from '../src/db/seed-data/countries.js';
import { CALL_TYPE_NAMES } from '../src/http/metering.js';

describe('base data', () => {
  it('has a row for every call type the server meters', () => {
    expect(CALL_TYPES.map((callType) => callType.name).sort()).toEqual([...CALL_TYPE_NAMES].sort());
  });

  it('lists each country once, with codes that fit their columns', () => {
    expect(new Set(COUNTRIES.map(([code2]) => code2)).size).toBe(COUNTRIES.length);
    const malformed = COUNTRIES.filter(
      ([code2, code3, name]) =>
        !/^([A-Z]{2}|\?\?)$/.test(code2) ||
        (code3 !== null && !/^([A-Z]{3}|\?\?\?)$/.test(code3)) ||
        name.trim() === '',
    );
    expect(malformed).toEqual([]);
  });

  it('is not replaced by the Spam Shield 2 import', () => {
    expect(RULE_TABLES).not.toContain('api_call_types');
  });
});
