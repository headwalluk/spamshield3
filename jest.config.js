/**
 * Jest config for ES modules. The `test` script adds `--experimental-vm-modules`, which Jest needs.
 * Relative imports end in `.js` but the files are `.ts`, so `moduleNameMapper` strips the suffix.
 * One worker, so tests that use a database can't race each other.
 */

export default {
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/tests'],
  testMatch: ['**/__tests__/**/*.ts', '**/?(*.)+(spec|test).ts'],
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.ts$': ['ts-jest', { useESM: true, tsconfig: '<rootDir>/tsconfig.test.json' }],
  },
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/server.ts', // Entry point — exercised via app.ts instead.
  ],
  testTimeout: 10000,
  verbose: true,
  maxWorkers: 1,
};
