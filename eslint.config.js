import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import { importX } from 'eslint-plugin-import-x'
import { defineConfig } from 'eslint/config'
import tseslint from 'typescript-eslint'

const LAYERS = ['commands', 'setup', 'features', 'infrastructure', 'shared']

const allowImportsFromLowerLayers = (layer, index) => ({
  files: [`src/${layer}/**/*.ts`],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            regex: `^#src/(cli$|program$|(${LAYERS.slice(0, index).join('|')})/)`,
            message: 'Import lower layers only',
          },
        ],
      },
    ],
  },
})

export default defineConfig(
  { ignores: ['dist', 'coverage', 'src/infrastructure/database/migrations'] },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/explicit-member-accessibility': ['error', { overrides: { constructors: 'no-public' } }],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/consistent-type-definitions': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
      '@typescript-eslint/prefer-nullish-coalescing': ['error', { ignorePrimitives: { string: true } }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  LAYERS.slice(1).map((layer, index) => allowImportsFromLowerLayers(layer, index + 1)),
  {
    files: ['test/**/*.ts'],
    rules: { '@typescript-eslint/unbound-method': 'off' },
  },
  {
    plugins: { 'import-x': importX },
    settings: { 'import-x/internal-regex': '^#(src|test)/' },
    rules: {
      'import-x/order': [
        'error',
        { groups: ['builtin', 'external', 'internal', ['parent', 'sibling', 'index']], 'newlines-between': 'always' },
      ],
      'import-x/no-duplicates': ['error', { 'prefer-inline': false }],
    },
  },
  prettier,
)
