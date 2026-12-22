import type { Logger } from 'pino'

import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import { delay } from '#src/common/utils/waiting'

export default class WatchService {
  constructor(
    private readonly scan: () => Promise<unknown>,
    private readonly options: { intervalMs: number },
    private readonly logger: Logger,
  ) {}

  public async watch(signal: AbortSignal) {
    try {
      await this.scan()

      for (;;) {
        await delay(this.options.intervalMs, signal)
        await this.scanAgain()
      }
    } catch (error) {
      if (!(error instanceof InterruptedException)) throw error
    }
  }

  private async scanAgain() {
    try {
      await this.scan()
    } catch (error) {
      if (error instanceof InterruptedException) throw error

      this.logger.error({ error }, 'The scan failed and will be repeated after the interval')
    }
  }
}
