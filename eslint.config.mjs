/**
 * ESLint flat config: the headwall-node-ts house rules and plugin, typescript-eslint with
 * type-aware rules, and Prettier as a rule.
 */

import js from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsparser from '@typescript-eslint/parser';
import prettier from 'eslint-plugin-prettier';
import prettierConfig from 'eslint-config-prettier';
import house from './tools/eslint-plugin-house/index.js';

export default [
  {
    ignores: ['node_modules', 'dist', 'build', 'coverage', 'var', '**/*.js', '**/*.mjs'],
  },
  js.configs.recommended,
  prettierConfig,
  {
    files: ['src/**/*.ts', 'tests/**/*.ts', 'tools/**/*.ts'],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        // Type-aware rules need a program; tsconfig.test.json spans src, tests and tools.
        project: './tsconfig.test.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
      prettier,
      house,
    },
    rules: {
      'prettier/prettier': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^unused', varsIgnorePattern: '^unused' },
      ],
      // A rejected promise nobody awaits leaves a request hanging.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      'id-length': ['error', { min: 2, properties: 'never' }],
      'no-empty': ['error', { allowEmptyCatch: false }],
      'house/no-swallowed-catch': 'error',
      'house/no-return-in-loop': 'error',
      'house/no-foreach-return': 'error',
      'no-restricted-properties': [
        'error',
        {
          object: 'process',
          property: 'env',
          message:
            'Read configuration from the config object. Only src/config.ts reads process.env.',
        },
      ],
      // The CLI is console-driven by design.
      'no-console': 'off',
      'no-undef': 'off', // TypeScript handles this
      'no-unused-vars': 'off', // Use the TypeScript version instead
    },
  },
  {
    files: ['src/config.ts'],
    rules: { 'no-restricted-properties': 'off' },
  },
];
