import ConfigurationException from '#src/common/exceptions/Configuration.exception'
import UnavailableException from '#src/common/exceptions/Unavailable.exception'

const OUTAGE_CODES =
  /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|08\w{3}|53\w{3}|57P0[1-3]|58030|25006)$/
const OUTAGE_MESSAGES =
  /^(Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error|Query read timeout)/
const MISSING_TABLE_CODE = '42P01'
const WRONG_SETTING_CODES = /^(28\w{3}|3D000)$/

const getCauses = (error: unknown): Error[] => (error instanceof Error ? [error, ...getCauses(error.cause)] : [])

const getCode = (error: Error) => ('code' in error ? String(error.code) : '')

export const toDatabaseError = (error: unknown) => {
  for (const cause of getCauses(error)) {
    const code = getCode(cause)

    if (OUTAGE_CODES.test(code) || OUTAGE_MESSAGES.test(cause.message)) {
      return new UnavailableException('The database is unavailable', { cause })
    }

    if (code === MISSING_TABLE_CODE) {
      return new ConfigurationException('The database has no tables yet. Run "thumbs migrate" first', { cause })
    }

    if (WRONG_SETTING_CODES.test(code)) {
      return new ConfigurationException('The database refused the connection. Check DATABASE_URL', { cause })
    }
  }

  return error
}

export const withDatabaseErrors = async <T>(operation: () => PromiseLike<T>) => {
  try {
    return await operation()
  } catch (error) {
    throw toDatabaseError(error)
  }
}
