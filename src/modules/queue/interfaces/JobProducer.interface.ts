import type { ThumbnailJob } from '#src/modules/queue/types/ThumbnailJob.type'

export default interface JobProducerInterface {
  enqueue(jobs: ThumbnailJob[]): Promise<void>
  countWaiting(): Promise<number>
  close(): Promise<void>
}
