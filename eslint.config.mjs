import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      'docs/**',
      'apps/core/src/platform/database/schema.ts',
      '.dependency-cruiser.cjs',
    ],
  },
  js.configs.recommended,
  { files: ['**/*.mjs'], languageOptions: { globals: { console: 'readonly', process: 'readonly' } } },
  {
    files: ['**/*.ts'],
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
      ],
    },
  },
  {
    // Response bodies in tests are untyped on purpose: a wrong guess fails the assertion that follows.
    files: ['**/test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
    },
  },
);
