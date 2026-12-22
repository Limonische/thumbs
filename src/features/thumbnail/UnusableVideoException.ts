import PermanentException from '#src/shared/exceptions/PermanentException'

export default class UnusableVideoException extends PermanentException {
  public override readonly name = 'UnusableVideoException'

  constructor(
    message: string,
    public readonly errorOutput: string,
  ) {
    super(message)
  }
}
