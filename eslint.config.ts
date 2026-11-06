import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { defineConfig } from 'eslint/config';

const codeFiles = ['**/*.{js,mjs,cjs,ts,mts,cts}'];
const typescriptFiles = ['**/*.{ts,mts,cts}'];
const unusedVariables = {
  argsIgnorePattern: '^_',
  caughtErrorsIgnorePattern: '^_',
  destructuredArrayIgnorePattern: '^_',
  ignoreRestSiblings: true,
};

export default defineConfig([
  {
    ignores: [
      '**/node_modules/**',
      '.git/**',
      '.husky/_/**',
      'dist/**',
      'build/**',
      'local/**',
      'logs/**',
      'coverage/**',
      'mta_archives/**',
    ],
  },
  {
    files: codeFiles,
    extends: [js.configs.recommended],
    rules: { 'no-unused-vars': ['error', unusedVariables] },
  },
  {
    files: codeFiles,
    ignores: ['src/public/**'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/public/**/*.{js,mjs}'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
  },
  {
    files: typescriptFiles,
    extends: [tseslint.configs.recommended],
    languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } },
    rules: {
      // Existing interfaces are migrated gradually; warnings keep this debt visible.
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['error', unusedVariables],
    },
  },
  {
    files: [
      'src/utils/odata-*.ts',
      'src/utils/local-mcp-access.ts',
      'src/services/sap-discovery.ts',
    ],
    rules: { '@typescript-eslint/no-explicit-any': 'error' },
  },
  {
    // Only files selected by jest.config.js and its setup receive Jest globals.
    files: ['tests/**/*.test.{js,ts}', 'src/**/*.test.{js,ts}', 'tests/jest.setup.js'],
    languageOptions: { globals: globals.jest },
  },
]);
