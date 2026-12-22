import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client'

import { withDeadline } from '#src/common/utils/waiting'
import AttemptResult from '#src/modules/database/AttemptResult.enum.constant'
import type StuckOperationsTracker from '#src/modules/resilience/StuckOperations.tracker'
import type ProcessingObserverInterface from '#src/modules/thumbnail/ProcessingObserver.interface'
import type { JobDetails } from '#src/modules/thumbnail/ProcessingObserver.interface'

const DURATION_BUCKETS = [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120]

export const CHECK_DEADLINE_MS = 2_000

export type MetricsObserverOptions = {
  stuck: StuckOperationsTracker
  countWaiting: () => Promise<number>
  deadlineMs?: number
}

export default class MetricsObserver implements ProcessingObserverInterface {
  public readonly registry = new Registry()

  private readonly processed = new Counter({
    name: 'thumbnails_processed_total',
    help: 'Finished attempts by result',
    labelNames: ['result'],
    registers: [this.registry],
  })
  private readonly duration = new Histogram({
    name: 'thumbnails_duration_seconds',
    help: 'Duration of an attempt, including time spent waiting for outages',
    buckets: DURATION_BUCKETS,
    registers: [this.registry],
  })
  private readonly active = new Gauge({
    name: 'thumbnails_active',
    help: 'Videos being processed by this worker',
    registers: [this.registry],
  })

  constructor({ stuck, countWaiting, deadlineMs = CHECK_DEADLINE_MS }: MetricsObserverOptions) {
    const registers = [this.registry]

    for (const result of Object.values(AttemptResult)) this.processed.inc({ result }, 0)

    new Gauge({
      name: 'thumbnails_waiting',
      help: 'Jobs waiting in the queue, for all workers together',
      registers,
      async collect() {
        this.set(await withDeadline(countWaiting(), deadlineMs).catch(() => NaN))
      },
    })
    new Gauge({
      name: 'thumbnails_stuck',
      help: 'ffmpeg processes and file system calls that do not return',
      registers,
      collect() {
        this.set(stuck.count)
      },
    })
    collectDefaultMetrics({ register: this.registry })
  }

  public jobStarted() {
    this.active.inc()
  }

  public jobFinished(result: AttemptResult, { durationMs }: JobDetails) {
    this.active.dec()
    this.processed.inc({ result })
    this.duration.observe(durationMs / 1_000)
  }
}
