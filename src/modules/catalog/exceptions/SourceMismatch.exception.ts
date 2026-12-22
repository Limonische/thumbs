export default class SourceMismatchException extends Error {
  public override readonly name = 'SourceMismatchException'

  constructor(expected: string, actual: string) {
    super(
      `This database belongs to ${expected}, not ${actual}. Use another database and output folder, or --relocate if the folder has moved`,
    )
  }
}
