export default class GenerationFailedException extends Error {
  public override readonly name = 'GenerationFailedException'

  constructor(
    message: string,
    public readonly errorOutput: string,
  ) {
    super(message)
  }
}
