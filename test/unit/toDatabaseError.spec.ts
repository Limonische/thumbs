import { describe, expect, it } from 'vitest'

import ConfigurationException from '#src/common/exceptions/Configuration.exception'
import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import { toDatabaseError } from '#src/modules/database/utils/toDatabaseError'

const createError = (code: string) => Object.assign(new Error(`error ${code}`), { code })
const wrap = (cause: Error) => new Error('Failed query: select 1', { cause })

describe('toDatabaseError', () => {
  it.each([
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EAI_AGAIN',
    '08006',
    '57P01',
    '57P03',
    '53300',
    '53100',
    '53200',
    '25006',
    '58030',
  ])('treats %s as an outage, also when it is wrapped', code => {
    expect(toDatabaseError(createError(code))).toBeInstanceOf(UnavailableException)
    expect(toDatabaseError(wrap(createError(code)))).toBeInstanceOf(UnavailableException)
  })

  it.each([
    'Connection terminated unexpectedly',
    'Connection terminated due to connection timeout',
    'timeout exceeded when trying to connect',
    'Query read timeout',
  ])('treats "%s" as an outage, although it has no code', message => {
    expect(toDatabaseError(wrap(new Error(message)))).toBeInstanceOf(UnavailableException)
  })

  it('explains that the tables are missing', () => {
    const error = toDatabaseError(wrap(createError('42P01')))

    expect(error).toBeInstanceOf(ConfigurationException)
    expect(error).toHaveProperty('message', expect.stringContaining('thumbs migrate'))
  })

  it.each(['28P01', '3D000'])('treats %s as a wrong setting', code => {
    expect(toDatabaseError(createError(code))).toBeInstanceOf(ConfigurationException)
  })

  it('returns any other error unchanged', () => {
    const error = wrap(createError('23505'))

    expect(toDatabaseError(error)).toBe(error)
  })
})
