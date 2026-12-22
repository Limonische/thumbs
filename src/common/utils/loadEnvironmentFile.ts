import { loadEnvFile } from 'node:process'

import { hasErrorCode } from '#src/common/utils/hasErrorCode'

export const loadEnvironmentFile = () => {
  try {
    loadEnvFile()
  } catch (error) {
    if (!hasErrorCode(error, ['ENOENT'])) throw error
  }
}
