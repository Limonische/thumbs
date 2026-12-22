import type { ThumbnailJob } from '#src/infrastructure/queue/JobProducerInterface'

export type AttemptContext = {
  attempt: number
  isLastAttempt: boolean
  signal: AbortSignal
}

export type ProcessJob = (job: ThumbnailJob, context: AttemptContext) => Promise<void>

export default interface JobConsumerInterface {
  start(processJob: ProcessJob): void
  stop(deadlineMs: number): Promise<void>
}
