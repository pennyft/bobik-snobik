import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/coverage/**', '.github/modernize/.runtime/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
