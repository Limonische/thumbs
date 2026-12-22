import { abortable } from '#src/common/utils/abortable'

export default class ExclusiveLock {
  private activeShared = 0
  private waitingExclusive = 0
  private isExclusive = false
  private nextRelease = Promise.withResolvers<undefined>()

  public async runShared<T>(task: () => Promise<T>, signal: AbortSignal) {
    await this.acquire(() => this.tryAcquireShared(), signal)

    try {
      return await task()
    } finally {
      this.activeShared--
      this.notify()
    }
  }

  public async runExclusive<T>(task: () => Promise<T>, signal: AbortSignal) {
    this.waitingExclusive++

    try {
      await this.acquire(() => this.tryAcquireExclusive(), signal)
    } finally {
      this.waitingExclusive--
      this.notify()
    }

    try {
      return await task()
    } finally {
      this.isExclusive = false
      this.notify()
    }
  }

  private async acquire(tryAcquire: () => boolean, signal: AbortSignal) {
    while (!tryAcquire()) await abortable(this.nextRelease.promise, signal)
  }

  private tryAcquireShared() {
    if (this.isExclusive || this.waitingExclusive) return false

    this.activeShared++

    return true
  }

  private tryAcquireExclusive() {
    if (this.isExclusive || this.activeShared) return false

    this.isExclusive = true

    return true
  }

  private notify() {
    this.nextRelease.resolve(undefined)
    this.nextRelease = Promise.withResolvers<undefined>()
  }
}
