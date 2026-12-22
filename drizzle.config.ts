import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/modules/database/Database.schema.ts',
  out: './src/modules/database/migrations',
})
