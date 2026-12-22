import { describe, expect, it } from 'vitest'

import SourceFolder from '#src/infrastructure/filesystem/SourceFolder'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import MemoryFileSystem from '#test/helpers/MemoryFileSystem'

describe('SourceFolder', () => {
  it('is available when it has any content', async () => {
    const fileSystem = new MemoryFileSystem()

    fileSystem.addFile('/videos/notes.txt')
    await expect(new SourceFolder(fileSystem, '/videos').assertAvailable()).resolves.toBeUndefined()
  })

  it('is unavailable when empty, as a disconnected drive looks', async () => {
    await expect(new SourceFolder(new MemoryFileSystem(), '/videos').assertAvailable()).rejects.toThrow(
      UnavailableException,
    )
  })

  it('is unavailable when it cannot be listed', async () => {
    const fileSystem = new MemoryFileSystem()
    const error = new Error('input/output error')

    fileSystem.failOn('/videos', error)
    await expect(new SourceFolder(fileSystem, '/videos').assertAvailable()).rejects.toMatchObject({
      name: 'UnavailableException',
      cause: error,
    })
  })
})
