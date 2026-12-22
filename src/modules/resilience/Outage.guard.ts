import type { Logger } from 'pino'

import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import { abortable, delay, settlesWithin } from '#src/common/utils/waiting'
import OutageTimeoutException from '#src/modules/resilience/OutageTimeout.exception'

export type OutageGuardOptions = {
  maxWaitMs: number
  initialDelayMs?: number
  maxDelayMs?: number
  interruptGraceMs?: number
}

const DEFAULT_OPTIONS = { initialDelayMs: 1_000, maxDelayMs: 30_000, interruptGraceMs: 1_000 }

export default class OutageGuard {
  private readonly options: Required<OutageGuardOptions>
  private readonly ongoing = new Set<UnavailableException>()

  constructor(
    options: OutageGuardOptions,
    private readonly logger: Logger,
  ) {
    this.options = { ...DEFAULT_OPTIONS, ...options }
  }

  public get isAvailable() {
    return !this.ongoing.size
  }

  public async assertAvailable() {
    await Promise.resolve()

    for (const error of this.ongoing) throw error
  }

  public async run<T>(operation: () => Promise<T>, signal: AbortSignal) {
    const attempt = () => this.runUntilInterrupted(operation, signal)

    try {
      return await attempt()
    } catch (error) {
      if (!(error instanceof UnavailableException)) throw error

      return await this.waitForRecovery(attempt, error, signal)
    }
  }

  private async runUntilInterrupted<T>(operation: () => Promise<T>, signal: AbortSignal) {
    const running = operation()

    try {
      await abortable(Promise.allSettled([running]), signal)
    } catch (interruption) {
      if (!(await settlesWithin(running, this.options.interruptGraceMs))) throw interruption
    }

    return await running
  }

  private async waitForRecovery<T>(operation: () => Promise<T>, firstError: UnavailableException, signal: AbortSignal) {
    const deadline = Date.now() + this.options.maxWaitMs

    if (this.isAvailable) this.logger.warn({ error: firstError }, 'Waiting for an outage to end')

    this.ongoing.add(firstError)

    try {
      return await this.retryUntil(deadline, operation, firstError, signal)
    } finally {
      this.ongoing.delete(firstError)

      if (this.isAvailable) this.logger.info('No longer waiting for an outage')
    }
  }

  private async retryUntil<T>(
    deadline: number,
    operation: () => Promise<T>,
    firstError: UnavailableException,
    signal: AbortSignal,
  ) {
    let error = firstError

    for (let delayMs = this.options.initialDelayMs; ; delayMs = Math.min(delayMs * 2, this.options.maxDelayMs)) {
      if (Date.now() >= deadline) throw new OutageTimeoutException(error)

      await delay(delayMs, signal)

      try {
        return await operation()
      } catch (nextError) {
        if (!(nextError instanceof UnavailableException)) throw nextError

        error = nextError
      }
    }
  }
}
