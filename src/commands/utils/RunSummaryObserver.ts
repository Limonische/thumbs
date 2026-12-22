import AttemptResult from '#src/infrastructure/database/AttemptResult'
import type ProcessingObserverInterface from '#src/infrastructure/metrics/ProcessingObserverInterface'
import type { JobDetails } from '#src/infrastructure/metrics/ProcessingObserverInterface'

export default class RunSummaryObserver implements ProcessingObserverInterface {
  public generated = 0
  public failed = 0

  public jobStarted() {
    return
  }

  public jobFinished(result: AttemptResult, { isFinal }: JobDetails) {
    if (result === AttemptResult.SUCCEEDED) this.generated++

    if (isFinal && [AttemptResult.FAILED, AttemptResult.TIMED_OUT].includes(result)) this.failed++
  }
}
