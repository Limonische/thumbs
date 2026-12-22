#!/usr/bin/env node

import { loadEnvFile } from 'node:process'

import { hasErrorCode } from '#src/shared/utils/errors'

const loadEnvironmentFile = () => {
  try {
    loadEnvFile()
  } catch (error) {
    if (!hasErrorCode(error, ['ENOENT'])) throw error
  }
}

loadEnvironmentFile()

process.env.UV_THREADPOOL_SIZE ??= '64'

// Imported dynamically, because Node reads the thread pool size once, when it is first needed.
const { program } = await import('#src/program')

await program.parseAsync()
