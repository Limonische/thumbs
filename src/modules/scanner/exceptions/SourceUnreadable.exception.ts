export default class SourceUnreadableException extends Error {
  public override readonly name = 'SourceUnreadableException'

  constructor(sourceDir: string, cause: unknown) {
    super(`Cannot read the source folder ${sourceDir}`, { cause })
  }
}
