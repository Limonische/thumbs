#!/usr/bin/env node

import { loadEnvFile } from 'node:process'

import { hasErrorCode } from '#src/shared/utils/errors'

try {
  loadEnvFile()
} catch (error) {
  if (!hasErrorCode(error, ['ENOENT'])) throw error
}

process.env.UV_THREADPOOL_SIZE ??= '64'

process.stdout.on('error', error => {
  if (!hasErrorCode(error, ['EPIPE'])) throw error
})

// Imported dynamically, because Node reads the thread pool size once, when it is first needed.
const { program } = await import('#src/program')

await program.parseAsync()
