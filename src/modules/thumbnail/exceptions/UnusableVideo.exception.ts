import PermanentException from '#src/common/exceptions/Permanent.exception'

export default class UnusableVideoException extends PermanentException {
  public override readonly name = 'UnusableVideoException'

  constructor(
    message: string,
    public readonly errorOutput: string,
  ) {
    super(message)
  }
}
