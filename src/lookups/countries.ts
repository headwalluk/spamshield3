/**
 * lookups/countries.ts — country names and scores.
 *
 * Any positive score marks a country as tainted. An unknown code gives the `XX` placeholder, scored 0,
 * never null.
 */

import type { Knex } from 'knex';
import type { CountriesLookup, CountryMeta } from '../scoring/lookups.js';
import {
  createLookupStore,
  emptyRuleMap,
  toScore,
  type BuiltStore,
  type LookupStore,
} from './store.js';

export interface CountryRow {
  countryCode2: string;
  countryCode3: string | null;
  countryName: string;
  score: unknown;
}

export type CountriesStore = Record<string, CountryMeta>;

const EMPTY: CountriesStore = emptyRuleMap();

/** The stand-in for an unknown country code. Scored 0, so it is never tainted. */
export const UNKNOWN_COUNTRY: CountryMeta = {
  countryCode2: 'XX',
  countryCode3: 'XXX',
  name: 'No country',
  score: 0.0,
};

export function buildCountries(rows: readonly CountryRow[]): BuiltStore<CountriesStore> {
  const countries = emptyRuleMap<CountryMeta>();

  for (const row of rows) {
    countries[row.countryCode2] = {
      countryCode2: row.countryCode2,
      countryCode3: row.countryCode3,
      name: row.countryName,
      score: toScore(row.score),
    };
  }

  return { store: countries, count: Object.keys(countries).length };
}

export function createCountriesLookup(db: Knex): CountriesLookup & LookupStore<CountriesStore> {
  const store = createLookupStore<CountryRow, CountriesStore>(
    'countries',
    () =>
      db<CountryRow>('countries').select({
        countryCode2: 'country_code2',
        countryCode3: 'country_code3',
        countryName: 'name',
        score: 'score',
      }),
    buildCountries,
    EMPTY,
  );

  // ss2 merged each reload into the previous map and never removed anything, so
  // a country deleted from the table kept scoring until the process restarted.
  // The swap in `createLookupStore` drops it, which
  // only differs from ss2 when a rule is actually deleted.
  const getCountry = (countryCode2: string | null | undefined): CountryMeta =>
    (countryCode2 ? store.get()[countryCode2] : undefined) ?? UNKNOWN_COUNTRY;

  return {
    ...store,
    getValues: () => store.get(),
    getCountry,
    isValid: (countryCode2) =>
      typeof (countryCode2 ? store.get()[countryCode2] : undefined) !== 'undefined',
    isTainted: (countryCode2) => getCountry(countryCode2).score > 0.0,
    getName: (countryCode2) => getCountry(countryCode2).name,
  };
}
