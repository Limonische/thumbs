import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'

const MIGRATIONS_FOLDER = 'src/infrastructure/database/migrations'

it('keeps the names of existing thumbnails when it adds the widths', { timeout: 20_000 }, async () => {
  const database = await PGlite.create()
  const names = (await readdir(MIGRATIONS_FOLDER)).filter(name => name.endsWith('.sql')).sort()
  const apply = async (name: string) => database.exec(await readFile(join(MIGRATIONS_FOLDER, name), 'utf8'))

  for (const name of names.slice(0, 4)) await apply(name)

  await database.exec(`
    insert into videos (path, size, "modifiedAt", status, "thumbnailKey") values
      ('done.mp4', 1, 1, 'done', 'done.mp4.jpg'),
      ('crashed.mp4', 1, 1, 'pending', null)
  `)
  await apply(names[4] ?? '')

  const { rows } = await database.query('select "thumbnailWidths", "thumbnailKeys" from videos order by id')

  expect(rows).toEqual([
    { thumbnailWidths: [], thumbnailKeys: ['done.mp4.jpg'] },
    { thumbnailWidths: [], thumbnailKeys: ['crashed.mp4.jpg'] },
  ])
  await database.close()
})
