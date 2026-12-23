import type UnavailableException from '#src/shared/exceptions/UnavailableException'

export default class OutageTimeoutException extends Error {
  public override readonly name = 'OutageTimeoutException'

  constructor({ message, cause }: UnavailableException) {
    super(message, { cause })
  }
}
