// ESLint flat config: Vue + TypeScript recommended, Prettier last to disable style rules.
import js from '@eslint/js'
import pluginVue from 'eslint-plugin-vue'
import tseslint from 'typescript-eslint'
import prettier from 'eslint-config-prettier'

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  {
    files: ['**/*.vue'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
    // TypeScript already reports undefined names; no-undef doesn't know browser globals here.
    rules: { 'no-undef': 'off' },
  },
  { rules: { '@typescript-eslint/no-explicit-any': 'error' } },
  prettier,
)
