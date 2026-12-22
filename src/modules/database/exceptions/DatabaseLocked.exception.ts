import ConfigurationException from '#src/common/exceptions/Configuration.exception'

export default class DatabaseLockedException extends ConfigurationException {
  constructor(dataDir: string, processId: number) {
    super(
      `The database in ${dataDir} is in use by process ${processId}. Wait for it to finish, or set DATABASE_URL to run several commands at once`,
    )
  }
}
