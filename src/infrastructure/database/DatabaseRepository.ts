import type { Database } from '#src/infrastructure/database/connectToDatabase'
import { withDatabaseErrors } from '#src/infrastructure/database/toDatabaseError'

export default abstract class DatabaseRepository {
  constructor(private readonly database: Database) {}

  protected async query<T>(operation: (database: Database) => PromiseLike<T>) {
    return await withDatabaseErrors(() => operation(this.database))
  }
}
