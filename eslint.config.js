// `npm run lint`. Errors are real bugs and block CI. The size and complexity warnings never block: they are
// there so new code stays small (ADO-612). No formatting rules on purpose.
// eslint-suppressions.json lists the errors that were there on December 21, 2026: only new ones block. After fixing
// some, run `npx eslint scripts netlify src --prune-suppressions`. Never add to that file to get a change through.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const unused = ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true, varsIgnorePattern: '^_' }];
const keepItSmall = {
  'max-lines': ['warn', { max: 500, skipBlankLines: true, skipComments: true }],
  'max-lines-per-function': ['warn', { max: 80, skipBlankLines: true, skipComments: true }],
  complexity: ['warn', 20],
  'max-depth': ['warn', 4],
};

export default tseslint.config(
  { ignores: ['node_modules/', 'dist/', 'public/', 'docs/', 'scripts/archive/', '.netlify/', 'supabase/'] },
  { linterOptions: { reportUnusedDisableDirectives: 'warn' } },
  {
    files: ['scripts/**/*.{js,mjs}', 'netlify/**/*.{js,mjs}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: {
      ...keepItSmall,
      'no-unused-vars': unused,
      // Only `${x}` on its own; !!x and +x are fine
      'no-implicit-coercion': ['error', { disallowTemplateShorthand: true, boolean: false, number: false, string: false }],
      'no-restricted-syntax': ['error', {
        selector: "TemplateLiteral:has(MemberExpression[object.name='item'])",
        message: 'Do not interpolate raw RSS item fields in template literals; use structured logging with toStr() instead.',
      }],
    },
  },
  { files: ['scripts/lib/*.test.js'], languageOptions: { globals: globals.vitest } },
  {
    files: ['netlify/edge-functions/**/*.{js,mjs}'],
    languageOptions: { globals: { ...globals.browser, Netlify: 'readonly', Deno: 'readonly' } },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: globals.browser },
    rules: {
      ...keepItSmall,
      '@typescript-eslint/no-unused-vars': unused,
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    files: ['src/**/*.jsx'],
    extends: [js.configs.recommended],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: globals.browser, parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      ...keepItSmall,
      'no-unused-vars': unused,
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  // the .js helpers beside the admin page are browser code too
  { files: ['src/admin/**/*.js'], extends: [js.configs.recommended], languageOptions: { globals: globals.browser }, rules: { ...keepItSmall, 'no-unused-vars': unused } },
);
