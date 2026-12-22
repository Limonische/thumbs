import ExclusiveLock from '#src/modules/resilience/Exclusive.lock'

const MAX_CRASHES = 3

export default class CrashGuard {
  private readonly lock = new ExclusiveLock()

  constructor(private readonly maxCrashes = MAX_CRASHES) {}

  public isLimitReached(crashes: number) {
    return crashes >= this.maxCrashes
  }

  public async run<T>(crashes: number, task: () => Promise<T>, signal: AbortSignal) {
    const isLastTry = crashes === this.maxCrashes - 1

    return isLastTry ? await this.lock.runExclusive(task, signal) : await this.lock.runShared(task, signal)
  }
}
