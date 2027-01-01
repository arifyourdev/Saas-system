import js from '@eslint/js';
import next from '@next/eslint-plugin-next';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      'load/.data/**',
      'apps/web/.next/**',
      'apps/web/next-env.d.ts',
      'apps/web/src/api/schema.d.ts',
      'apps/web/test-results/**',
      'apps/web/playwright-report/**',
      'docs/**',
      'apps/core/src/platform/database/schema.ts',
      '.dependency-cruiser.cjs',
    ],
  },
  js.configs.recommended,
  { files: ['**/*.mjs'], languageOptions: { globals: { console: 'readonly', process: 'readonly' } } },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      // NestJS modules are classes with no members.
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // An unhandled promise is a lost error, and in a transaction a lost write.
      '@typescript-eslint/no-floating-promises': 'error',
      'no-console': 'error',
      // NestJS declares its option types as classes but takes plain objects.
      '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'Decorator > CallExpression[callee.name=/^(Body|Query|Param|Headers)$/]:not(:has(Property[key.name="schema"]))',
          message: 'Give the decorator a { schema }, or the input reaches the handler unchecked.',
        },
        {
          selector:
            'CallExpression[callee.object.name=/^(sql|CompiledQuery)$/][callee.property.name=/^(raw|lit|literal)$/]',
          message:
            'Nothing is escaped in text that becomes SQL. Pass values as parameters, or say why this is safe.',
        },
        {
          selector:
            'JSXAttribute[name.name="dangerouslySetInnerHTML"], MemberExpression[property.name=/^(inner|outer)HTML$|^insertAdjacentHTML$/]',
          message: 'Scripts in text would run. Let React show it, or the Markdown component.',
        },
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended, next.configs['core-web-vitals']],
    settings: { next: { rootDir: 'apps/web' } },
    // Taking a field out of an object names it without using it.
    rules: { '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }] },
  },
  {
    // Started by hand, and talks to whoever started it.
    files: ['apps/web/e2e/stack.ts', 'load/*.ts', 'infra/server/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    // What every feature uses knows no feature, so it can be read, tested and changed alone.
    files: ['apps/web/src/{api,lib,live,session,ui}/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': ['error', { patterns: ['@/features/*', '**/features/**'] }] },
  },
  {
    // Response bodies in tests are untyped on purpose: a wrong guess fails the assertion that follows.
    files: ['**/test/**/*.ts', 'apps/web/e2e/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
    },
  },
);
