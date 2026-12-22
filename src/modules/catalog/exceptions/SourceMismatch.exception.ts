import ConfigurationException from '#src/common/exceptions/Configuration.exception'

export default class SourceMismatchException extends ConfigurationException {
  constructor(expected: string, actual: string) {
    super(
      `This database belongs to ${expected}, not ${actual}. Use another database and output folder, or --relocate if the folder has moved`,
    )
  }
}
