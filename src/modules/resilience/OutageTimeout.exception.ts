import type UnavailableException from '#src/common/exceptions/Unavailable.exception'

export default class OutageTimeoutException extends Error {
  public override readonly name = 'OutageTimeoutException'

  constructor(cause: UnavailableException) {
    super(cause.message, { cause })
  }
}
