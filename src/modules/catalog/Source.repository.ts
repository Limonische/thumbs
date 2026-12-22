import SourceMismatchException from '#src/modules/catalog/exceptions/SourceMismatch.exception'
import type { Source } from '#src/modules/catalog/types/Source.type'
import DatabaseRepository from '#src/modules/database/Database.repository'
import { sources } from '#src/modules/database/Database.schema'

export default class SourceRepository extends DatabaseRepository {
  public async find(sourceDir: string): Promise<Source | null> {
    const [source] = await this.query(database => database.select().from(sources))

    if (source && source.path !== sourceDir) throw new SourceMismatchException(source.path, sourceDir)

    return source ?? null
  }

  public async bind(sourceDir: string, { relocate }: { relocate: boolean }): Promise<Source> {
    await this.query(database => {
      const insertion = database.insert(sources).values({ path: sourceDir })

      return relocate
        ? insertion.onConflictDoUpdate({ target: sources.id, set: { path: sourceDir } })
        : insertion.onConflictDoNothing()
    })

    const source = await this.find(sourceDir)

    if (!source) throw new Error('The source folder was not saved')

    return source
  }
}
