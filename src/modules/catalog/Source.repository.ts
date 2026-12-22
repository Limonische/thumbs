import SourceMismatchException from '#src/modules/catalog/exceptions/SourceMismatch.exception'
import DatabaseRepository from '#src/modules/database/Database.repository'
import { sources } from '#src/modules/database/Database.schema'

export default class SourceRepository extends DatabaseRepository {
  public async bind(sourceDir: string, { relocate }: { relocate: boolean }) {
    await this.query(database => database.insert(sources).values({ path: sourceDir }).onConflictDoNothing())

    const [source] = await this.query(database => database.select().from(sources))

    if (!source || source.path === sourceDir) return

    if (!relocate) throw new SourceMismatchException(source.path, sourceDir)

    await this.query(database => database.update(sources).set({ path: sourceDir }))
  }
}
