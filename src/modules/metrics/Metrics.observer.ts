import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client'

import type StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import { withDeadline } from '#src/common/utils/withDeadline'
import AttemptResult from '#src/modules/catalog/constants/AttemptResult.enum.constant'
import type ProcessingObserverInterface from '#src/modules/thumbnail/interfaces/ProcessingObserver.interface'
import type { JobDetails } from '#src/modules/thumbnail/interfaces/ProcessingObserver.interface'

const DURATION_BUCKETS = [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120]

export type MetricsObserverOptions = {
  stuck: StuckOperationsTracker
  countWaiting: () => Promise<number>
  deadlineMs: number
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

  constructor({ stuck, countWaiting, deadlineMs }: MetricsObserverOptions) {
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
