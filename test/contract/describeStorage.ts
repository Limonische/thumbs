import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type ThumbnailStorageInterface from '#src/modules/storage/interfaces/ThumbnailStorage.interface'

export type StorageUnderTest = {
  storage: ThumbnailStorageInterface
  read: (key: string) => Promise<string>
  clean?: () => Promise<void>
}

export const describeStorage = (name: string, createStorage: () => Promise<StorageUnderTest>) => {
  describe(`storage on ${name}`, () => {
    let folder: string
    let storage: ThumbnailStorageInterface
    let read: StorageUnderTest['read']
    let clean: StorageUnderTest['clean']

    beforeAll(async () => {
      folder = await mkdtemp(join(tmpdir(), 'thumbs-storage-'))
      ;({ storage, read, clean } = await createStorage())
    })

    afterAll(async () => {
      await clean?.()
      await rm(folder, { recursive: true })
    })

    const store = async (key: string, content = 'image') => {
      const filePath = join(folder, 'thumbnail.jpg')

      await writeFile(filePath, content)
      await storage.store(key, filePath)
    }

    it('stores a file and reports that it exists', async () => {
      expect(await storage.exists('trips/a.mp4.jpg')).toBe(false)

      await store('trips/a.mp4.jpg')

      expect(await storage.exists('trips/a.mp4.jpg')).toBe(true)
      expect(await read('trips/a.mp4.jpg')).toBe('image')
    })

    it('replaces an existing file', async () => {
      await store('replaced.jpg', 'old')
      await store('replaced.jpg', 'new')

      expect(await read('replaced.jpg')).toBe('new')
    })

    it('deletes a file, and accepts deleting it again', async () => {
      await store('deleted.jpg')
      await storage.delete('deleted.jpg')

      expect(await storage.exists('deleted.jpg')).toBe(false)
      await expect(storage.delete('deleted.jpg')).resolves.toBeUndefined()
      await expect(storage.delete('never/existed.jpg')).resolves.toBeUndefined()
    })

    it.each(['with space.jpg', 'a#b?c.jpg', '100%.jpg', '%20.jpg', 'a+b&c=d.jpg', "it's.jpg", 'видео/動画.jpg'])(
      'accepts the key %s',
      async key => {
        await store(key, key)

        expect(await storage.exists(key)).toBe(true)
        expect(await read(key)).toBe(key)
      },
    )
  })
}
