#!/usr/bin/env node
import { loadEnvironmentFile } from '#src/common/utils/loadEnvironmentFile'

loadEnvironmentFile()

process.env.UV_THREADPOOL_SIZE ??= '64'

// Imported dynamically, because Node reads the thread pool size once, when it is first needed.
const { program } = await import('#src/program')

await program.parseAsync()
