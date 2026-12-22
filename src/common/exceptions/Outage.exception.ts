import type UnavailableException from '#src/common/exceptions/Unavailable.exception'

export default class OutageException extends Error {
  public override readonly name = 'OutageException'

  constructor(cause: UnavailableException) {
    super(cause.message, { cause })
  }
}
