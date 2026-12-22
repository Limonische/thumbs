import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import NodeFileSystem from '#src/infrastructure/filesystem/NodeFileSystem'

describe('NodeFileSystem', () => {
  const fileSystem = new NodeFileSystem()
  let folder: string

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'thumbs-files-'))
  })

  afterEach(async () => {
    await rm(folder, { recursive: true })
  })

  it('lists files, folders and other entries', async () => {
    await writeFile(join(folder, 'a.mp4'), '')
    await mkdir(join(folder, 'trips'))
    await symlink(folder, join(folder, 'loop'))

    const entries = await Array.fromAsync(fileSystem.listDirectory(folder))

    expect(entries.sort((first, second) => first.name.localeCompare(second.name))).toEqual([
      { name: 'a.mp4', path: join(folder, 'a.mp4'), kind: 'file' },
      { name: 'loop', path: join(folder, 'loop'), kind: 'other' },
      { name: 'trips', path: join(folder, 'trips'), kind: 'directory' },
    ])
  })

  it('fails to list a missing folder', async () => {
    await expect(Array.fromAsync(fileSystem.listDirectory(join(folder, 'missing')))).rejects.toThrow('ENOENT')
  })

  it('reads file information with times in whole milliseconds', async () => {
    const path = join(folder, 'a.mp4')

    await writeFile(path, 'video')
    await utimes(path, 1_700_000_000.123_9, 1_700_000_000.123_9)

    const info = await fileSystem.getFileInfo(path)

    expect(info).toMatchObject({ path, size: 5, isDirectory: false })
    expect(info?.modifiedAt).toBe(1_700_000_000_123)
  })

  it('returns null for a missing file', async () => {
    expect(await fileSystem.getFileInfo(join(folder, 'missing.mp4'))).toBeNull()
  })
})
