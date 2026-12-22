import type AttemptResult from '#src/modules/catalog/constants/AttemptResult.enum.constant'

export type JobDetails = {
  durationMs: number
  isFinal: boolean
}

export default interface ProcessingObserverInterface {
  jobStarted(): void
  jobFinished(result: AttemptResult, details: JobDetails): void
}
