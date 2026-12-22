import type { ProcessJob } from '#src/modules/queue/types/ProcessJob.type'

export default interface JobConsumerInterface {
  start(processJob: ProcessJob): void
  stop(deadlineMs: number): Promise<void>
}
