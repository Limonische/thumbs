import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/modules/catalog/Catalog.schema.ts',
  out: './src/modules/database/migrations',
})
