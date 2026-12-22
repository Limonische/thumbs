export default class GenerationTimeoutException extends Error {
  public override readonly name = 'GenerationTimeoutException'

  constructor() {
    super('timed out')
  }
}
