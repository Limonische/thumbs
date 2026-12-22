import FrozenOperationException from '#src/common/exceptions/FrozenOperation.exception'
import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import { settlesWithin } from '#src/common/utils/waiting'

export const FILE_SYSTEM_DEADLINE_MS = 30_000

export default class StuckOperationsTracker {
  private readonly stuck = new Map<Promise<unknown>, string | null>()

  private unfinishedCount = 0

  constructor(private readonly limit: number) {}

  public get count() {
    return this.stuck.size
  }

  public get isLimitReached() {
    return this.count >= this.limit
  }

  public get hasUnfinishedOperations() {
    return this.unfinishedCount > 0 || this.count > 0
  }

  public track(operation: Promise<unknown>, path: string | null = null) {
    const release = () => {
      this.stuck.delete(operation)
    }

    this.stuck.set(operation, path)
    operation.then(release, release)
  }

  public async runWithin<T>(deadlineMs: number, path: string, operation: () => Promise<T>) {
    if (this.isLimitReached || this.isStuck(path)) {
      throw new FrozenOperationException(`${path} was not accessed, because earlier operations are still stuck`)
    }

    const running = this.countUntilSettled(operation())

    if (await settlesWithin(running, deadlineMs)) return await running

    this.track(running, path)

    throw new FrozenOperationException(`${path} did not respond within ${deadlineMs / 1_000} seconds`)
  }

  public async assertAvailable() {
    await Promise.resolve()

    if (this.isLimitReached) throw new UnavailableException(`${this.count} operations are stuck`)
  }

  private isStuck(path: string) {
    return [...this.stuck.values()].includes(path)
  }

  private async countUntilSettled<T>(operation: Promise<T>) {
    this.unfinishedCount++

    try {
      return await operation
    } finally {
      this.unfinishedCount--
    }
  }
}
