import ConfigurationException from '#src/shared/exceptions/ConfigurationException'

export default class SourceMismatchException extends ConfigurationException {
  constructor(expected: string, actual: string) {
    super(
      `This database belongs to ${expected}, not ${actual}. Use another database and output location. If the folder has moved, run or scan it once with --relocate`,
    )
  }
}
