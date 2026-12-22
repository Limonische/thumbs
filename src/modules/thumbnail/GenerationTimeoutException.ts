export default class GenerationTimeoutException extends Error {
  public override readonly name = 'GenerationTimeoutException'

  constructor(public readonly errorOutput: string) {
    super('timed out')
  }
}
