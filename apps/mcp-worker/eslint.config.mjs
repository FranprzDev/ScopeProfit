import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', '.build-shims/**', 'src/generated/**', '**/*.d.ts'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
);
