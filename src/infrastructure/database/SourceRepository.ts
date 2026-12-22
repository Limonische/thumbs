import DatabaseRepository from '#src/infrastructure/database/DatabaseRepository'
import type { Source } from '#src/infrastructure/database/schema'
import { sources } from '#src/infrastructure/database/schema'
import SourceMismatchException from '#src/infrastructure/database/SourceMismatchException'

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
