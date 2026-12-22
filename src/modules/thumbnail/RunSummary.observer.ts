import AttemptResult from '#src/modules/catalog/constants/AttemptResult.enum.constant'
import type ProcessingObserverInterface from '#src/modules/thumbnail/interfaces/ProcessingObserver.interface'
import type { JobDetails } from '#src/modules/thumbnail/interfaces/ProcessingObserver.interface'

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
