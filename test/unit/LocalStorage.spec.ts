import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import LocalStorage from '#src/infrastructure/storage/LocalStorage'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import { describeStorage } from '#test/contract/describeStorage'

describeStorage('local disk', async () => {
  const outputDir = await mkdtemp(join(tmpdir(), 'thumbs-output-'))

  return {
    storage: new LocalStorage(outputDir),
    read: key => readFile(join(outputDir, key), 'utf8'),
    clean: () => rm(outputDir, { recursive: true }),
  }
})

describe('LocalStorage', () => {
  let folder: string
  let filePath: string
  let outputDir: string
  let storage: LocalStorage

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'thumbs-local-'))
    filePath = join(folder, 'thumbnail.jpg')
    outputDir = join(folder, 'output')
    storage = new LocalStorage(outputDir)
    await writeFile(filePath, 'image')
  })

  afterEach(async () => {
    await chmod(outputDir, 0o755).catch(() => undefined)
    await rm(folder, { recursive: true })
  })

  it('is located in the output folder', () => {
    expect(storage.location).toBe(outputDir)
  })

  it('leaves only the thumbnail behind', async () => {
    await storage.store('a.jpg', filePath)

    expect(await readdir(outputDir)).toEqual(['a.jpg'])
  })

  it('replaces a thumbnail in one step instead of writing into it', async () => {
    await storage.store('a.jpg', filePath)

    const before = await stat(join(outputDir, 'a.jpg'))

    await storage.store('a.jpg', filePath)
    expect((await stat(join(outputDir, 'a.jpg'))).ino).not.toBe(before.ino)
  })

  it('accepts the longest file name the disk allows', async () => {
    const key = `${'x'.repeat(251)}.jpg`

    await storage.store(key, filePath)
    expect(await storage.exists(key)).toBe(true)
  })

  it('fails for one video when its name is too long, and leaves nothing behind', async () => {
    const storing = storage.store(`${'x'.repeat(255)}.jpg`, filePath)

    await expect(storing).rejects.toThrow('ENAMETOOLONG')
    await expect(storing).rejects.not.toThrow(UnavailableException)
    expect(await readdir(outputDir)).toEqual([])
  })

  it('fails for one video when its folder is taken by another thumbnail', async () => {
    await storage.store('a.mp4.jpg', filePath)

    await expect(storage.store('a.mp4.jpg/b.mp4.jpg', filePath)).rejects.not.toThrow(UnavailableException)
  })

  it('reports an outage when the output folder is not a folder', async () => {
    await writeFile(outputDir, 'not a folder')

    await expect(storage.store('a.jpg', filePath)).rejects.toThrow(UnavailableException)
  })

  it('reports an outage when the output folder is not writable', async () => {
    await storage.store('a.jpg', filePath)
    await chmod(outputDir, 0o555)

    await expect(storage.store('b.jpg', filePath)).rejects.toThrow(UnavailableException)
  })
})
