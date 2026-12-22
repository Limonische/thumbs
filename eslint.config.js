import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import { importX } from 'eslint-plugin-import-x'
import { defineConfig } from 'eslint/config'
import tseslint from 'typescript-eslint'

const MODULE_LAYERS = [
  ['resilience'],
  ['file-system', 'queue', 'storage'],
  ['database'],
  ['prune', 'scanner', 'thumbnail'],
  ['metrics'],
]

const restrictModuleImports = (module, layer) => {
  const forbidden = MODULE_LAYERS.slice(layer)
    .flat()
    .filter(name => name !== module)

  return {
    files: [`src/modules/${module}/**/*.ts`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { regex: `^#src/(commands|modules/(${forbidden.join('|')}))/`, message: 'Import lower layers only' },
          ],
        },
      ],
    },
  }
}

export default defineConfig(
  { ignores: ['dist', 'coverage', 'src/modules/database/migrations'] },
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
      '@typescript-eslint/prefer-nullish-coalescing': ['error', { ignorePrimitives: { string: true } }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['src/common/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ regex: '^#src/(modules|commands)/' }] }],
    },
  },
  MODULE_LAYERS.flatMap((modules, layer) => modules.map(module => restrictModuleImports(module, layer))),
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
