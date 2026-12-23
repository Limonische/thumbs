import { randomUUID } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import GenerationFailedException from '#src/features/thumbnail/GenerationFailedException'
import GenerationTimeoutException from '#src/features/thumbnail/GenerationTimeoutException'
import ThumbnailGenerator from '#src/features/thumbnail/ThumbnailGenerator'
import InterruptedException from '#src/shared/exceptions/InterruptedException'
import PermanentException from '#src/shared/exceptions/PermanentException'
import UnavailableException from '#src/shared/exceptions/UnavailableException'
import StuckOperationsTracker from '#src/shared/resilience/StuckOperationsTracker'
import type { ProcessBehaviour } from '#test/helpers/FakeThumbnailProcess'
import { failWith, FakeProcessStarter, succeed } from '#test/helpers/FakeThumbnailProcess'

const TEMPORARY_PREFIX = `thumbs-generator-${randomUUID()}-`

const listTemporaryFolders = async () => (await readdir(tmpdir())).filter(name => name.startsWith(TEMPORARY_PREFIX))

describe('ThumbnailGenerator', () => {
  let stuck: StuckOperationsTracker
  let starter: FakeProcessStarter

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    stuck = new StuckOperationsTracker(4)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  const generate = (behaviour: ProcessBehaviour, signal = new AbortController().signal) => {
    starter = new FakeProcessStarter(behaviour)

    const generator = new ThumbnailGenerator(starter.start, stuck, {
      timeoutMs: 120_000,
      killGraceMs: 5_000,
      temporaryPrefix: TEMPORARY_PREFIX,
    })

    const generating = generator.generate('/videos/a.mp4', [320, 640], signal)

    generating.catch(() => undefined)

    return generating
  }

  it('returns an image for each width and removes them on request', async () => {
    const { images, dispose } = await generate(succeed)

    expect(starter.videoPaths).toEqual(['/videos/a.mp4'])
    expect(images.map(({ width }) => width)).toEqual([320, 640])
    expect(await Promise.all(images.map(({ path }) => readFile(path, 'utf8')))).toEqual(['image 320', 'image 640'])

    await dispose()
    expect(await listTemporaryFolders()).toEqual([])
  })

  it.each<[string, ProcessBehaviour]>([
    [
      'missing',
      process => {
        process.exit(0)
      },
    ],
    [
      'empty',
      async (process, images) => {
        await Promise.all(images.map(({ path }) => writeFile(path, '')))
        process.exit(0)
      },
    ],
    [
      'missing in one size',
      async (process, [first]) => {
        if (first) await writeFile(first.path, 'image')

        process.exit(0)
      },
    ],
  ])('fails when ffmpeg succeeds but the image is %s', async (_, behaviour) => {
    await expect(generate(behaviour)).rejects.toThrow(GenerationFailedException)
    expect(await listTemporaryFolders()).toEqual([])
  })

  it('reports the last line and the last 4 KB of the error output', async () => {
    const error: unknown = await generate(failWith(`${'x'.repeat(5_000)}\nConversion failed!\0\n\n`)).catch(
      (reason: unknown) => reason,
    )

    expect(error).toBeInstanceOf(GenerationFailedException)
    expect(error).not.toBeInstanceOf(PermanentException)
    expect(error).toMatchObject({ message: 'Conversion failed!' })
    expect((error as GenerationFailedException).errorOutput).toHaveLength(4_096)
    expect((error as GenerationFailedException).errorOutput).not.toContain('\0')
    expect(await listTemporaryFolders()).toEqual([])
  })

  it('describes the exit code when there is no error output', async () => {
    await expect(generate(failWith(''))).rejects.toThrow('ffmpeg exited with code 1')
  })

  it.each([
    'Invalid data found when processing input',
    'moov atom not found',
    'Output file does not contain any stream',
  ])('treats "%s" as permanent', async message => {
    const generating = generate(failWith(`[in#0] Error opening input: ${message}\nError opening input files`))

    await expect(generating).rejects.toThrow(PermanentException)
    await expect(generating).rejects.toThrow(message.replace('Output file ', ''))
  })

  it('treats a process that cannot be started as an outage', async () => {
    const cause = new Error('spawn EAGAIN')
    const generating = generate(process => {
      process.crash(cause)
    })

    await expect(generating).rejects.toThrow(UnavailableException)
    await expect(generating).rejects.toMatchObject({ cause })
    expect(await listTemporaryFolders()).toEqual([])
  })

  it('treats an unusable temporary folder as an outage', async () => {
    vi.stubEnv('TMPDIR', '/missing')

    const generating = generate(succeed)

    await expect(generating).rejects.toThrow(UnavailableException)
    await expect(generating).rejects.toThrow('/missing')
    expect(starter.processes).toEqual([])
  })

  it.each(['No space left on device', 'Disk quota exceeded', 'Read-only file system'])(
    'treats "%s" as an outage of the temporary folder',
    async message => {
      const generating = generate(failWith(`Error writing trailer: ${message}\nConversion failed!`))

      await expect(generating).rejects.toThrow(UnavailableException)
      expect(await listTemporaryFolders()).toEqual([])
    },
  )

  it('kills the process when it takes too long', async () => {
    const generating = generate(vi.fn())
    const process = await starter.waitForStart()

    await vi.advanceTimersByTimeAsync(119_999)
    expect(process.isKilled).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await expect(generating).rejects.toThrow(GenerationTimeoutException)
    expect(process.isKilled).toBe(true)
    expect(stuck.count).toBe(0)
    expect(await listTemporaryFolders()).toEqual([])
  })

  it('keeps the error output of a process that takes too long', async () => {
    const generating = generate(process => {
      process.writeError('Could not seek to position 5.0\0\n')
    })

    await starter.waitForStart()
    await vi.advanceTimersByTimeAsync(120_000)
    await expect(generating).rejects.toMatchObject({
      message: 'timed out',
      errorOutput: 'Could not seek to position 5.0\n',
    })
  })

  it('stops waiting for a process that survives the kill and counts it as stuck', async () => {
    const onSettled = vi.fn()
    const generating = generate(process => {
      process.ignoresKill = true
    })

    generating.catch(onSettled)

    const process = await starter.waitForStart()

    await vi.advanceTimersByTimeAsync(124_999)
    expect(onSettled).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    await expect(generating).rejects.toThrow(GenerationTimeoutException)
    expect(stuck.count).toBe(1)

    process.exit(137)
    await vi.advanceTimersByTimeAsync(0)
    expect(stuck.count).toBe(0)
  })

  it('kills the process when interrupted', async () => {
    const controller = new AbortController()
    const generating = generate(vi.fn(), controller.signal)
    const process = await starter.waitForStart()

    controller.abort(new InterruptedException())

    await expect(generating).rejects.toThrow(InterruptedException)
    expect(process.isKilled).toBe(true)
    expect(await listTemporaryFolders()).toEqual([])
  })

  it('kills the process whatever the reason for the interruption is', async () => {
    const controller = new AbortController()
    const reason = new Error('the disk is full')
    const generating = generate(vi.fn(), controller.signal)
    const process = await starter.waitForStart()

    controller.abort(reason)

    await expect(generating).rejects.toBe(reason)
    expect(process.isKilled).toBe(true)
  })

  it('does not start a process when already interrupted', async () => {
    await expect(generate(succeed, AbortSignal.abort(new InterruptedException()))).rejects.toThrow(InterruptedException)
    expect(starter.processes).toEqual([])
  })
})
