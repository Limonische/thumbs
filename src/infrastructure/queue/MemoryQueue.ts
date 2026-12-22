import { createJobId } from '#src/infrastructure/queue/createJobId'
import type JobConsumerInterface from '#src/infrastructure/queue/JobConsumerInterface'
import type { ProcessJob } from '#src/infrastructure/queue/JobConsumerInterface'
import type JobProducerInterface from '#src/infrastructure/queue/JobProducerInterface'
import type { ThumbnailJob } from '#src/infrastructure/queue/JobProducerInterface'
import { INTERRUPTED_JOBS_DEADLINE_MS, MAX_ATTEMPTS, RETRY_BACKOFF_MS } from '#src/infrastructure/queue/limits'
import InterruptedException from '#src/shared/exceptions/InterruptedException'
import PermanentException from '#src/shared/exceptions/PermanentException'
import { settlesWithin } from '#src/shared/utils/waiting'

export type QueueOptions = {
  concurrency: number
  maxAttempts?: number
  backoffMs?: number
}

type QueuedJob = {
  id: string
  job: ThumbnailJob
  attempt: number
}

export default class MemoryQueue implements JobProducerInterface, JobConsumerInterface {
  private readonly options: Required<QueueOptions>
  private readonly knownIds = new Set<string>()
  private readonly active = new Set<Promise<void>>()
  private readonly retryTimers = new Set<NodeJS.Timeout>()
  private readonly shutdown = new AbortController()

  private waiting: QueuedJob[] = []
  private idleListeners: (() => void)[] = []
  private processJob: ProcessJob | null = null
  private isStopped = false

  constructor({ concurrency, maxAttempts = MAX_ATTEMPTS, backoffMs = RETRY_BACKOFF_MS }: QueueOptions) {
    this.options = { concurrency, maxAttempts, backoffMs }
  }

  public async enqueue(jobs: ThumbnailJob[]) {
    for (const job of jobs) {
      const id = createJobId(job)

      if (this.knownIds.has(id)) continue

      this.knownIds.add(id)
      this.waiting.push({ id, job, attempt: 1 })
    }

    this.startWaitingJobs()

    await Promise.resolve()
  }

  public async countWaiting() {
    return await Promise.resolve(this.waiting.length + this.retryTimers.size)
  }

  public async close() {
    await this.stop(0)
  }

  public start(processJob: ProcessJob) {
    this.processJob = processJob
    this.startWaitingJobs()
  }

  public async stop(deadlineMs: number) {
    this.isStopped = true

    for (const timer of this.retryTimers) clearTimeout(timer)

    const activeJobs = Promise.all(this.active)

    if (!(await settlesWithin(activeJobs, deadlineMs))) {
      this.shutdown.abort()
      await settlesWithin(activeJobs, INTERRUPTED_JOBS_DEADLINE_MS)
    }

    this.notifyIdleListeners()
  }

  public async waitUntilIdle() {
    if (!this.knownIds.size || this.isStopped) return

    await new Promise<void>(resolve => {
      this.idleListeners.push(resolve)
    })
  }

  private startWaitingJobs() {
    while (this.processJob && !this.isStopped && this.active.size < this.options.concurrency) {
      const queuedJob = this.waiting.shift()

      if (!queuedJob) return

      const running = this.run(queuedJob, this.processJob).finally(() => {
        this.active.delete(running)
        this.startWaitingJobs()
      })

      this.active.add(running)
    }
  }

  private async run(queuedJob: QueuedJob, processJob: ProcessJob) {
    const { job, attempt } = queuedJob
    const isLastAttempt = attempt >= this.options.maxAttempts

    try {
      await processJob(job, { attempt, isLastAttempt, signal: this.shutdown.signal })
    } catch (error) {
      if (error instanceof InterruptedException) return

      if (!isLastAttempt && !(error instanceof PermanentException)) {
        this.scheduleRetry(queuedJob)

        return
      }
    }

    this.forget(queuedJob)
  }

  private scheduleRetry(queuedJob: QueuedJob) {
    if (this.isStopped) return

    const delayMs = this.options.backoffMs * 2 ** (queuedJob.attempt - 1) * (1 - Math.random() / 2)

    const timer = setTimeout(() => {
      this.retryTimers.delete(timer)
      this.waiting.push({ ...queuedJob, attempt: queuedJob.attempt + 1 })
      this.startWaitingJobs()
    }, delayMs)

    this.retryTimers.add(timer)
  }

  private forget({ id }: QueuedJob) {
    this.knownIds.delete(id)

    if (!this.knownIds.size) this.notifyIdleListeners()
  }

  private notifyIdleListeners() {
    for (const listener of this.idleListeners) listener()

    this.idleListeners = []
  }
}
