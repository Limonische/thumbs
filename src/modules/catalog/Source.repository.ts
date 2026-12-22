import SourceMismatchException from '#src/modules/catalog/exceptions/SourceMismatch.exception'
import type { Database } from '#src/modules/database/createDatabase'
import { sources } from '#src/modules/database/Database.schema'

export default class SourceRepository {
  constructor(private readonly database: Database) {}

  public async bind(sourceDir: string, { relocate }: { relocate: boolean }) {
    await this.database.insert(sources).values({ path: sourceDir }).onConflictDoNothing()

    const [source] = await this.database.select().from(sources)

    if (!source || source.path === sourceDir) return

    if (!relocate) throw new SourceMismatchException(source.path, sourceDir)

    await this.database.update(sources).set({ path: sourceDir })
  }
}
