import type AttemptResult from '#src/modules/catalog/constants/AttemptResult.enum.constant'
import type VideoStatus from '#src/modules/catalog/constants/VideoStatus.enum.constant'
import type { ThumbnailJob } from '#src/modules/queue/types/ThumbnailJob.type'

export type StartedAttempt = {
  id: number
  job: ThumbnailJob
  startedAt: Date
}

export type AttemptOutcome = {
  result: AttemptResult
  errorOutput?: string
  video?:
    | { status: VideoStatus.DONE; thumbnailKey: string; thumbnailLocation: string }
    | { status: VideoStatus.FAILED; error: string }
}
