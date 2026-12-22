import type { ThumbnailJob } from '#src/modules/queue/types/ThumbnailJob.type'

export type AttemptContext = {
  attempt: number
  isLastAttempt: boolean
  signal: AbortSignal
}

export type ProcessJob = (job: ThumbnailJob, context: AttemptContext) => Promise<void>
