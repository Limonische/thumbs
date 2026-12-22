import type { Database } from '#src/modules/database/createDatabase'
import { withDatabaseErrors } from '#src/modules/database/utils/toDatabaseError'

export default abstract class DatabaseRepository {
  constructor(private readonly database: Database) {}

  protected async query<T>(operation: (database: Database) => PromiseLike<T>) {
    return await withDatabaseErrors(() => operation(this.database))
  }
}
