import ConfigurationException from '#src/common/exceptions/ConfigurationException'
import type { LockOwner } from '#src/modules/database/DatabaseLock'

export default class DatabaseLockedException extends ConfigurationException {
  constructor(lockPath: string, owner?: LockOwner) {
    const user = owner ? `process ${owner.processId} on ${owner.host} since ${owner.startedAt}` : 'an unknown process'

    super(
      `The database is in use by ${user}. Wait for it to finish, or set DATABASE_URL to run several commands at once. ` +
        `If that process is gone, delete ${lockPath}`,
    )
  }
}
